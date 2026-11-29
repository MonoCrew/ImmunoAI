"""
ImmunoAI — High-Performance YOLO11 Activity Monitoring & Intruder Detection Engine
Powered by Ultralytics YOLO11-Pose (17 skeletal keypoints) and Behavioral Analysis.
Classifies detected human activities into:
- 🚑 EMERGENCY: Person Fallen / Collapsed
- 🚨 SUSPICIOUS: Crouching/Sneaking, Loitering/Prowling, Climbing/Fence Scaling, Running
- 🟢 NORMAL: Walking, Standing (Passed silently, NO alarm or snapshot)
"""

import os
import sys
import base64
import io
import time
import math
from pathlib import Path
from typing import Dict, Any, List, Optional

import numpy as np
import torch
from PIL import Image

CURRENT_DIR = Path(__file__).resolve().parent
AI_SERVICE_DIR = CURRENT_DIR.parent
SNAPSHOTS_DIR = AI_SERVICE_DIR.parent / "snapshots"
SNAPSHOTS_DIR.mkdir(parents=True, exist_ok=True)

DEVICE = torch.device("cuda" if torch.cuda.is_available() else "cpu")
if DEVICE.type == "cpu":
    # Maximize CPU intra-op parallelism for fast inference
    torch.set_num_threads(min(4, os.cpu_count() or 4))

# ==============================================================================
# Model Initialization: YOLO11-Pose (yolo11s-pose with fallback to yolo11n-pose)
# ==============================================================================
HAS_MODEL = False
pose_model = None
MODEL_NAME = "YOLO11s-Pose (Ultralytics)"
POSE_WEIGHTS_S = CURRENT_DIR / "yolo11s-pose.pt"
POSE_WEIGHTS_N = CURRENT_DIR / "yolo11n-pose.pt"
OBJ_WEIGHTS = CURRENT_DIR / "yolo11s.pt"

try:
    from ultralytics import YOLO
    
    # Prefer YOLO11s-Pose for high-accuracy small/distant/night intruder detection
    if POSE_WEIGHTS_S.exists():
        MODEL_NAME = "YOLO11s-Pose (Ultralytics)"
        print(f"[Predictor] Loading {MODEL_NAME} from local weights...")
        pose_model = YOLO(str(POSE_WEIGHTS_S))
    elif POSE_WEIGHTS_N.exists():
        MODEL_NAME = "YOLO11n-Pose (Ultralytics)"
        print(f"[Predictor] Loading {MODEL_NAME} from local weights...")
        pose_model = YOLO(str(POSE_WEIGHTS_N))
    else:
        MODEL_NAME = "YOLO11s-Pose (Ultralytics)"
        print(f"[Predictor] Loading {MODEL_NAME}...")
        pose_model = YOLO("yolo11s-pose.pt")
        
    HAS_MODEL = True
    print(f"[Predictor] ✅ {MODEL_NAME} loaded successfully on {DEVICE}!")
except Exception as e:
    print(f"[Predictor Notice] Pose model init notice: {e}. Trying object model...")
    try:
        from ultralytics import YOLO
        pose_model = YOLO("yolo11n.pt")
        MODEL_NAME = "YOLO11n-Obj (Ultralytics)"
        HAS_MODEL = True
        print(f"[Predictor] ✅ {MODEL_NAME} loaded successfully on {DEVICE}!")
    except Exception as e2:
        print(f"[Predictor Error] Failed to load any YOLO model: {e2}")
        HAS_MODEL = False

HAS_YOLO = HAS_MODEL


# ==============================================================================
# In-Memory Temporal Tracking for Multi-Person Loitering & Velocity Analysis
# ==============================================================================
class MultiPersonTracker:
    def __init__(self):
        self.tracks = {}  # { track_id: dict }
        self.next_id = 1

    def update_multiple(self, detected_centroids: list) -> list:
        now = time.time()
        # Clean up stale tracks older than 4.0 seconds
        stale_ids = [tid for tid, t in self.tracks.items() if (now - t["last_timestamp"]) > 4.0]
        for tid in stale_ids:
            del self.tracks[tid]

        results = []
        assigned_track_ids = set()

        for cx, cy in detected_centroids:
            best_id = None
            best_dist = 22.0  # Max percentage radius to associate same person
            for tid, t in self.tracks.items():
                if tid in assigned_track_ids:
                    continue
                lx, ly = t["last_centroid"]
                dist = math.sqrt((cx - lx) ** 2 + (cy - ly) ** 2)
                if dist < best_dist:
                    best_dist = dist
                    best_id = tid

            if best_id is not None:
                assigned_track_ids.add(best_id)
                t = self.tracks[best_id]
                dt = max(0.05, now - t["last_timestamp"])
                velocity = best_dist / dt
                t["history_velocities"].append(velocity)
                if len(t["history_velocities"]) > 8:
                    t["history_velocities"].pop(0)
                avg_velocity = sum(t["history_velocities"]) / len(t["history_velocities"])

                zone_dist = math.sqrt((cx - t["zone_centroid"][0]) ** 2 + (cy - t["zone_centroid"][1]) ** 2)
                if zone_dist < 14.0:
                    t["frames_in_zone"] += 1
                else:
                    t["zone_centroid"] = (cx, cy)
                    t["zone_start_time"] = now
                    t["frames_in_zone"] = 1

                t["last_centroid"] = (cx, cy)
                t["last_timestamp"] = now
                dwell_sec = round(now - t.get("zone_start_time", now), 1)

                results.append({
                    "track_id": best_id,
                    "velocity": round(avg_velocity, 1),
                    "dwell_frames": t["frames_in_zone"],
                    "dwell_seconds": dwell_sec,
                    "is_loitering": dwell_sec >= 6.0,
                    "is_running": avg_velocity > 28.0,
                })
            else:
                tid = self.next_id
                self.next_id += 1
                if self.next_id > 9999:
                    self.next_id = 1
                assigned_track_ids.add(tid)
                self.tracks[tid] = {
                    "last_centroid": (cx, cy),
                    "zone_centroid": (cx, cy),
                    "zone_start_time": now,
                    "last_timestamp": now,
                    "frames_in_zone": 1,
                    "history_velocities": [],
                }
                results.append({
                    "track_id": tid,
                    "velocity": 0.0,
                    "dwell_frames": 1,
                    "dwell_seconds": 0.0,
                    "is_loitering": False,
                    "is_running": False,
                })

        return results

    def update(self, current_centroid: tuple) -> dict:
        res = self.update_multiple([current_centroid])
        return res[0] if res else {"velocity": 0.0, "dwell_frames": 1, "is_loitering": False, "is_running": False, "track_id": 1}

    def reset(self):
        self.tracks.clear()
        self.next_id = 1


tracker = MultiPersonTracker()


def calculate_angle_with_conf(p1, p2, p3, c1: float = 1.0, c2: float = 1.0, c3: float = 1.0, min_conf: float = 0.35) -> Optional[float]:
    """Calculates angle (in degrees) at joint p2 formed by lines p1-p2 and p3-p2, requiring valid confidence."""
    if c1 < min_conf or c2 < min_conf or c3 < min_conf:
        return None
    a = np.array(p1)
    b = np.array(p2)
    c = np.array(p3)
    ba = a - b
    bc = c - b
    norm_ba = np.linalg.norm(ba)
    norm_bc = np.linalg.norm(bc)
    if norm_ba < 1e-4 or norm_bc < 1e-4:
        return None
    cosine = np.dot(ba, bc) / (norm_ba * norm_bc)
    cosine = np.clip(cosine, -1.0, 1.0)
    return float(np.degrees(np.arccos(cosine)))


def calculate_angle(p1, p2, p3) -> float:
    """Fallback legacy angle calculator."""
    ang = calculate_angle_with_conf(p1, p2, p3, 1.0, 1.0, 1.0, 0.0)
    return ang if ang is not None else 180.0


def classify_human_activity(
    box_xyxy: list,
    keypoints_xy: Optional[np.ndarray],
    keypoints_conf: Optional[np.ndarray],
    img_w: int,
    img_h: int,
    track_meta: dict,
) -> dict:
    """
    Examines body posture geometry, facial features & temporal motion to classify human activity:
    - FALLEN (Emergency: Medical Collapse)
    - MASKED (Suspicious: Face Concealed / Masked)
    - CROUCHING (Suspicious: Deep Crouch / Sneaking)
    - HIDING (Suspicious: Concealed / Ducking Behind Obstacle)
    - CLIMBING (Suspicious: Wall / Fence Scaling)
    - LOITERING (Suspicious: Monitored Perimeter Linger)
    - RUNNING (Suspicious: Sprinting / Fleeing)
    - WALKING (Normal: Authorized Walking Pace)
    - STANDING (Normal: Neutral Standing)
    """
    x1, y1, x2, y2 = box_xyxy
    box_w = max(1.0, x2 - x1)
    box_h = max(1.0, y2 - y1)
    aspect_ratio = box_w / box_h

    # -------------------------------------------------------------
    # 0. Frame Boundary / Partial Body Visibility Check
    # -------------------------------------------------------------
    # When a person walks at the edge of the camera frame, their lower body
    # (knees, ankles) is clipped by the camera frame border.
    # We must NOT confuse frame edge truncation with crouching or falling!
    is_bottom_clipped = y2 >= (img_h * 0.88)
    is_top_clipped = y1 <= (img_h * 0.04)
    is_left_clipped = x1 <= (img_w * 0.04)
    is_right_clipped = x2 >= (img_w * 0.96)
    is_edge_clipped = is_bottom_clipped or is_left_clipped or is_right_clipped

    has_kpts = keypoints_xy is not None and len(keypoints_xy) >= 17
    k_conf = keypoints_conf if (keypoints_conf is not None and len(keypoints_conf) >= 17) else np.zeros(17)

    # Check if upper body is upright
    is_upright_torso = False
    if has_kpts and (k_conf[5] > 0.3 or k_conf[6] > 0.3) and (k_conf[11] > 0.3 or k_conf[12] > 0.3):
        sh_y = (keypoints_xy[5][1] + keypoints_xy[6][1]) / 2.0
        hip_y = (keypoints_xy[11][1] + keypoints_xy[12][1]) / 2.0
        spine_dy = hip_y - sh_y
        spine_dx = abs(((keypoints_xy[11][0] + keypoints_xy[12][0]) / 2.0) - ((keypoints_xy[5][0] + keypoints_xy[6][0]) / 2.0))
        if spine_dy > 10.0 and spine_dy > (spine_dx * 0.9):
            is_upright_torso = True

    # -------------------------------------------------------------
    # 1. Check for Person Fallen / Collapsed (Emergency) vs Crouching / Tampering
    # -------------------------------------------------------------
    is_fallen = False
    is_bent_crouching = False
    if has_kpts and (k_conf[5] > 0.25 or k_conf[6] > 0.25) and (k_conf[11] > 0.25 or k_conf[12] > 0.25):
        sh_mid = (keypoints_xy[5] + keypoints_xy[6]) / 2.0
        hip_mid = (keypoints_xy[11] + keypoints_xy[12]) / 2.0
        spine_dx = abs(hip_mid[0] - sh_mid[0])
        spine_dy = abs(hip_mid[1] - sh_mid[1])

        # Leg drop: check if feet/knees are supporting the person from below
        has_legs = (k_conf[13] > 0.25 or k_conf[14] > 0.25) or (k_conf[15] > 0.25 or k_conf[16] > 0.25)
        ankle_y = max(keypoints_xy[15][1], keypoints_xy[16][1]) if has_kpts else hip_mid[1]
        knee_y = max(keypoints_xy[13][1], keypoints_xy[14][1]) if has_kpts else hip_mid[1]
        leg_vertical_drop = max(ankle_y, knee_y) - hip_mid[1]

        # Horizontal spine angle (person bending forward or lying on ground)
        if spine_dx > spine_dy * 1.25 and not is_upright_torso:
            if has_legs and leg_vertical_drop > 20.0:
                # Feet/knees are on ground beneath hips -> Crouching / sneaking / tampering!
                is_bent_crouching = True
            else:
                # Flat on ground -> Medical fall emergency!
                is_fallen = True

    # Geometry fallback for fallen: ONLY valid when NOT clipped at frame edge!
    if not is_fallen and not is_bent_crouching and not is_edge_clipped and (aspect_ratio > 1.30) and (box_h < img_h * 0.35) and not is_upright_torso:
        is_fallen = True

    if is_fallen:
        return {
            "activity": "FALLEN",
            "activity_label": "🚑 Medical Emergency: Fall Detected",
            "threat_level": "EMERGENCY",
            "is_suspicious": False,
            "is_emergency": True,
            "is_intruder": True,
            "description": "Person detected in prone / horizontal fallen position.",
        }

    # -------------------------------------------------------------
    # 2. Check for Face Mask / Concealment (Suspicious)
    # -------------------------------------------------------------
    # In YOLO-Pose: 0=Nose, 1=L_Eye, 2=R_Eye, 3=L_Ear, 4=R_Ear, 5=L_Shoulder, 6=R_Shoulder
    # When a mask, balaclava, or bandana is worn, eyes/shoulders have high confidence
    # but the nose/mouth keypoint (0) is obscured or has near-zero confidence (< 0.25).
    is_masked = False
    if has_kpts:
        nose_c = float(k_conf[0])
        eyes_c = max(float(k_conf[1]), float(k_conf[2]))
        shoulders_c = min(float(k_conf[5]), float(k_conf[6]))
        # Facing camera with eyes and shoulders clearly visible, but lower face covered
        if (eyes_c > 0.45 and shoulders_c > 0.40) and (nose_c < 0.25):
            is_masked = True

    if is_masked:
        return {
            "activity": "MASKED",
            "activity_label": "🚨 Suspicious: Face Masked / Concealed",
            "threat_level": "SUSPICIOUS",
            "is_suspicious": True,
            "is_emergency": False,
            "is_intruder": True,
            "description": "Subject wearing face mask or facial concealment.",
        }

    # -------------------------------------------------------------
    # 3. Check for Crouching / Sneaking (Suspicious)
    # -------------------------------------------------------------
    is_crouching = False
    if is_bent_crouching:
        is_crouching = True

    if not is_crouching and has_kpts:
        # Check knee angles with confidence validation: 11(Hip)->13(Knee)->15(Ankle) or 12->14->16
        l_knee_angle = calculate_angle_with_conf(
            keypoints_xy[11], keypoints_xy[13], keypoints_xy[15],
            k_conf[11], k_conf[13], k_conf[15], min_conf=0.30
        )
        r_knee_angle = calculate_angle_with_conf(
            keypoints_xy[12], keypoints_xy[14], keypoints_xy[16],
            k_conf[12], k_conf[14], k_conf[16], min_conf=0.30
        )

        if l_knee_angle is not None and (35.0 <= l_knee_angle <= 135.0):
            is_crouching = True
        elif r_knee_angle is not None and (35.0 <= r_knee_angle <= 135.0):
            is_crouching = True

        # Check hip-to-ankle vertical compression (hips sink downward close to ankles)
        if not is_crouching and (k_conf[11] > 0.30 or k_conf[12] > 0.30) and (k_conf[15] > 0.30 or k_conf[16] > 0.30):
            sh_y = (keypoints_xy[5][1] + keypoints_xy[6][1]) / 2.0
            hip_y = (keypoints_xy[11][1] + keypoints_xy[12][1]) / 2.0
            ankle_y = max(keypoints_xy[15][1], keypoints_xy[16][1])
            torso_len = abs(hip_y - sh_y)
            leg_len = abs(ankle_y - hip_y)
            if torso_len > 12.0 and leg_len < (torso_len * 0.95):
                is_crouching = True

    # Geometry fallback for crouching: person ducking or hunched low
    if not is_crouching and not is_edge_clipped and (0.60 <= aspect_ratio <= 1.55) and (box_h < img_h * 0.50) and not is_upright_torso:
        is_crouching = True

    if is_crouching:
        return {
            "activity": "CROUCHING",
            "activity_label": "🚨 Suspicious: Crouching / Tampering",
            "threat_level": "SUSPICIOUS",
            "is_suspicious": True,
            "is_emergency": False,
            "is_intruder": True,
            "description": "Person ducking, crouching, hunched or tampering low to ground.",
        }

    # -------------------------------------------------------------
    # 4. Check for Hiding / Concealed Behind Obstacle (Suspicious)
    # -------------------------------------------------------------
    # A person hiding behind an interior obstacle (counter, desk, sofa)
    # is NOT at the frame edge, but their lower body is occluded by the obstacle.
    is_hiding = False
    if not is_edge_clipped and y2 < (img_h * 0.85) and box_h < (img_h * 0.40):
        if has_kpts:
            upper_vis = max(k_conf[0], k_conf[1], k_conf[2], k_conf[5], k_conf[6])
            lower_vis = max(k_conf[13], k_conf[14], k_conf[15], k_conf[16])
            # Upper body/head peeking out, but lower body concealed behind obstacle
            if upper_vis > 0.40 and lower_vis < 0.28:
                is_hiding = True

    if is_hiding:
        return {
            "activity": "HIDING",
            "activity_label": "🚨 Suspicious: Hiding Behind Object",
            "threat_level": "SUSPICIOUS",
            "is_suspicious": True,
            "is_emergency": False,
            "is_intruder": True,
            "description": "Subject concealed or ducking behind furniture / obstacle.",
        }

    # -------------------------------------------------------------
    # 5. Check for Climbing / Reaching Fence (Suspicious)
    # -------------------------------------------------------------
    is_climbing = False
    if has_kpts and (k_conf[9] > 0.35 and k_conf[10] > 0.35):
        nose_y = keypoints_xy[0][1]
        l_wrist_y = keypoints_xy[9][1]
        r_wrist_y = keypoints_xy[10][1]
        if (l_wrist_y < nose_y and r_wrist_y < nose_y) and (nose_y > 10):
            is_climbing = True

    if is_climbing:
        return {
            "activity": "CLIMBING",
            "activity_label": "🚨 Suspicious: Climbing / Wall Scaling",
            "threat_level": "SUSPICIOUS",
            "is_suspicious": True,
            "is_emergency": False,
            "is_intruder": True,
            "description": "Both hands elevated above head in scaling position.",
        }

    # -------------------------------------------------------------
    # 6. Check for Loitering / Prowling (Suspicious)
    # -------------------------------------------------------------
    if track_meta.get("is_loitering", False):
        dwell_sec = track_meta.get("dwell_seconds", 6.0)
        return {
            "activity": "LOITERING",
            "activity_label": f"🚨 Suspicious: Loitering ({dwell_sec}s)",
            "threat_level": "SUSPICIOUS",
            "is_suspicious": True,
            "is_emergency": False,
            "is_intruder": True,
            "description": f"Subject lingering in monitored perimeter for {dwell_sec} seconds.",
        }

    # -------------------------------------------------------------
    # 7. Check for Running / Fleeing (Suspicious)
    # -------------------------------------------------------------
    if track_meta.get("is_running", False):
        return {
            "activity": "RUNNING",
            "activity_label": "🚨 Suspicious: Running / Fleeing",
            "threat_level": "SUSPICIOUS",
            "is_suspicious": True,
            "is_emergency": False,
            "is_intruder": True,
            "description": "High-velocity sprint movement detected.",
        }

    # -------------------------------------------------------------
    # 8. Normal Activity: Walking vs. Standing (Filtered out silently)
    # -------------------------------------------------------------
    # Even if at frame edge or partial body, upright posture is NORMAL.
    vel = track_meta.get("velocity", 0.0)
    if vel > 1.8:
        return {
            "activity": "WALKING",
            "activity_label": "🟢 Normal: Walking",
            "threat_level": "NORMAL",
            "is_suspicious": False,
            "is_emergency": False,
            "is_intruder": False,
            "description": "Authorized normal walking pace.",
        }
    else:
        return {
            "activity": "STANDING",
            "activity_label": "🟢 Normal: Standing",
            "threat_level": "NORMAL",
            "is_suspicious": False,
            "is_emergency": False,
            "is_intruder": False,
            "description": "Stationary neutral standing posture.",
        }


def get_active_engine() -> str:
    return "yolo11-pose"


def get_status() -> dict:
    return {
        "status": "online",
        "active_engine": "yolo11-pose",
        "yolo_available": HAS_MODEL,
        "model": MODEL_NAME,
        "device": str(DEVICE),
        "activity_monitoring": True,
    }


# ==============================================================================
# Inference Pipeline with Activity Monitoring
# ==============================================================================
def predict_frame(base64_data: str, threshold: float = 0.35, **kwargs) -> dict:
    """
    Takes a base64 frame string, runs YOLO11-Pose inference,
    extracts 17 keypoints, classifies the human activity (Normal vs. Suspicious),
    and filters alerts to only capture suspicious/emergency events.
    """
    if not HAS_MODEL or pose_model is None:
        return {
            "is_intruder": False,
            "confidence": 0.0,
            "prob": 0.0,
            "logit": -5.0,
            "inference_ms": 0.0,
            "box": None,
            "keypoints": [],
            "activity": "STANDBY",
            "activity_label": "System Idle",
            "threat_level": "NORMAL",
            "engine": "yolo11-pose",
            "model": MODEL_NAME,
            "error": "Model not initialized",
            "timestamp": time.strftime("%I:%M:%S %p"),
        }

    if "," in base64_data:
        base64_data = base64_data.split(",", 1)[1]

    img_bytes = base64.b64decode(base64_data)
    pil_img = Image.open(io.BytesIO(img_bytes)).convert("RGB")
    img_w, img_h = pil_img.size

    start_time = time.time()
    effective_conf = min(0.20, threshold) if (threshold and threshold < 0.40) else 0.20
    results = pose_model(pil_img, imgsz=480, conf=effective_conf, verbose=False)
    inference_ms = round((time.time() - start_time) * 1000.0, 1)

    boxes = results[0].boxes
    num_boxes = len(boxes)
    has_person = num_boxes > 0

    if has_person:
        centroids = []
        raw_detections = []

        for i in range(num_boxes):
            conf = float(boxes.conf[i])
            b = boxes[i].xyxy[0].tolist()

            # Spatial percentage box coordinates [x, y, w, h]
            x_pct = round(max(0.0, (b[0] / img_w) * 100.0), 1)
            y_pct = round(max(0.0, (b[1] / img_h) * 100.0), 1)
            w_pct = round(min(100.0 - x_pct, ((b[2] - b[0]) / img_w) * 100.0), 1)
            h_pct = round(min(100.0 - y_pct, ((b[3] - b[1]) / img_h) * 100.0), 1)
            box_item = [x_pct, y_pct, w_pct, h_pct]

            # Centroid for tracking
            cx_pct = x_pct + w_pct / 2.0
            cy_pct = y_pct + h_pct / 2.0
            centroids.append((cx_pct, cy_pct))

            # Extract 17 keypoints if available from pose model
            kpts_xy = None
            kpts_conf = None
            normalized_keypoints = []

            if results[0].keypoints is not None and len(results[0].keypoints.xy) > i:
                kpts_xy = results[0].keypoints.xy[i].cpu().numpy()
                if results[0].keypoints.conf is not None:
                    kpts_conf = results[0].keypoints.conf[i].cpu().numpy()

                for k in range(len(kpts_xy)):
                    kx = round(float(kpts_xy[k][0] / img_w * 100.0), 1)
                    ky = round(float(kpts_xy[k][1] / img_h * 100.0), 1)
                    kc = round(float(kpts_conf[k]), 2) if kpts_conf is not None else 0.90
                    normalized_keypoints.append([kx, ky, kc])

            raw_detections.append({
                "index": i,
                "conf": conf,
                "xyxy": b,
                "box": box_item,
                "kpts_xy": kpts_xy,
                "kpts_conf": kpts_conf,
                "keypoints": normalized_keypoints,
            })

        # Update multi-person tracker with all centroids simultaneously
        track_metas = tracker.update_multiple(centroids)

        # Classify each person's activity independently
        people = []
        for d, t_meta in zip(raw_detections, track_metas):
            act_info = classify_human_activity(
                d["xyxy"], d["kpts_xy"], d["kpts_conf"], img_w, img_h, t_meta
            )
            person_conf = round(d["conf"] * 100.0, 1)
            person_obj = {
                "id": t_meta.get("track_id", 1),
                "track_id": t_meta.get("track_id", 1),
                "confidence": person_conf,
                "prob": round(d["conf"], 4),
                "box": d["box"],
                "keypoints": d["keypoints"],
                "activity": act_info["activity"],
                "activity_label": act_info["activity_label"],
                "threat_level": act_info["threat_level"],
                "is_suspicious": act_info["is_suspicious"],
                "is_emergency": act_info["is_emergency"],
                "is_intruder": act_info["is_intruder"],
                "description": act_info.get("description", ""),
                "velocity": t_meta.get("velocity", 0.0),
                "dwell_frames": t_meta.get("dwell_frames", 1),
            }
            people.append(person_obj)

        # Threat sorting priority: EMERGENCY (3) > SUSPICIOUS (2) > NORMAL (1)
        threat_rank = {"EMERGENCY": 3, "SUSPICIOUS": 2, "NORMAL": 1}
        people.sort(key=lambda p: (threat_rank.get(p["threat_level"], 0), p["confidence"]), reverse=True)

        # Primary detection represents the highest threat person
        primary = people[0]
        confidence = primary["confidence"]
        prob = primary["prob"]
        logit = round(float(torch.logit(torch.tensor(max(0.01, min(0.99, prob)))).item()), 2)
        box = primary["box"]
        normalized_keypoints = primary["keypoints"]
        activity = primary["activity"]
        activity_label = primary["activity_label"]
        threat_level = primary["threat_level"]
        is_intruder = any(p["is_intruder"] for p in people)

    else:
        tracker.reset()
        people = []
        confidence = 0.0
        prob = 0.0
        logit = -4.5
        is_intruder = False
        box = None
        normalized_keypoints = []
        activity = "NORMAL"
        activity_label = "Perimeter Clear"
        threat_level = "NORMAL"

    print(
        f"[Activity YOLO11] People: {len(people)} | Conf: {confidence:4.1f}% | "
        f"Act: {activity} ({threat_level}) | "
        f"Intruder: {'🚨 YES' if is_intruder else '🟢 NO'} | "
        f"Latency: {inference_ms}ms"
    )

    return {
        "is_intruder": bool(is_intruder),       # Only captures SUSPICIOUS or EMERGENCY!
        "confidence": confidence,
        "prob": prob,
        "logit": logit,
        "inference_ms": inference_ms,
        "box": box,
        "keypoints": normalized_keypoints,     # Sent to React to draw real-time skeleton!
        "activity": activity,
        "activity_label": activity_label,
        "threat_level": threat_level,          # 'EMERGENCY' | 'SUSPICIOUS' | 'NORMAL'
        "people": people,                      # Complete list of all detected people!
        "detections": people,                  # Alias for frontend convenience
        "person_count": len(people),           # Real-time multi-person count
        "engine": "yolo11-pose",
        "model": MODEL_NAME,
        "timestamp": time.strftime("%I:%M:%S %p"),
    }


# Convenient alias
predict = predict_frame
