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

# ==============================================================================
# Model Initialization: YOLO11-Pose with fallback to YOLO11-Object
# ==============================================================================
HAS_MODEL = False
pose_model = None
MODEL_NAME = "YOLO11n-Pose (Ultralytics)"
POSE_WEIGHTS = CURRENT_DIR / "yolo11n-pose.pt"
OBJ_WEIGHTS = CURRENT_DIR / "yolo11n.pt"

try:
    from ultralytics import YOLO
    
    # Prefer Pose model for real-time skeletal activity analysis
    if POSE_WEIGHTS.exists():
        print(f"[Predictor] Loading {MODEL_NAME} from local weights...")
        pose_model = YOLO(str(POSE_WEIGHTS))
    else:
        print(f"[Predictor] Loading {MODEL_NAME}...")
        pose_model = YOLO("yolo11n-pose.pt")
        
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
# In-Memory Temporal Tracking for Loitering & Velocity Analysis
# ==============================================================================
class TemporalTracker:
    def __init__(self):
        self.last_centroid = None
        self.last_timestamp = None
        self.frames_in_zone = 0
        self.zone_centroid = None
        self.history_velocities = []

    def update(self, current_centroid: tuple) -> dict:
        now = time.time()
        cx, cy = current_centroid
        
        if self.last_centroid is None or (now - (self.last_timestamp or now)) > 5.0:
            self.last_centroid = (cx, cy)
            self.zone_centroid = (cx, cy)
            self.last_timestamp = now
            self.frames_in_zone = 1
            self.history_velocities = []
            return {"velocity": 0.0, "dwell_frames": 1, "is_loitering": False, "is_running": False}

        # Calculate velocity (percentage displacement per second)
        dt = max(0.05, now - self.last_timestamp)
        dx = cx - self.last_centroid[0]
        dy = cy - self.last_centroid[1]
        dist = math.sqrt(dx * dx + dy * dy)
        velocity = dist / dt  # % per second
        self.history_velocities.append(velocity)
        if len(self.history_velocities) > 8:
            self.history_velocities.pop(0)

        avg_velocity = sum(self.history_velocities) / len(self.history_velocities)

        # Check drift from initial zone centroid
        zone_dx = cx - self.zone_centroid[0]
        zone_dy = cy - self.zone_centroid[1]
        zone_dist = math.sqrt(zone_dx * zone_dx + zone_dy * zone_dy)

        if zone_dist < 14.0:  # Staying within 14% frame radius
            self.frames_in_zone += 1
        else:
            # Shifted zone
            self.zone_centroid = (cx, cy)
            self.frames_in_zone = 1

        self.last_centroid = (cx, cy)
        self.last_timestamp = now

        # Loitering: remaining within zone for >= 10 frames (~4-5 seconds)
        is_loitering = self.frames_in_zone >= 10
        # Running: rapid displacement > 28% per second
        is_running = avg_velocity > 28.0

        return {
            "velocity": round(avg_velocity, 1),
            "dwell_frames": self.frames_in_zone,
            "is_loitering": is_loitering,
            "is_running": is_running,
        }

    def reset(self):
        self.last_centroid = None
        self.last_timestamp = None
        self.frames_in_zone = 0
        self.zone_centroid = None
        self.history_velocities = []


tracker = TemporalTracker()


def calculate_angle(p1, p2, p3) -> float:
    """Calculates angle (in degrees) at joint p2 formed by lines p1-p2 and p3-p2."""
    a = np.array(p1)
    b = np.array(p2)
    c = np.array(p3)
    ba = a - b
    bc = c - b
    norm_ba = np.linalg.norm(ba)
    norm_bc = np.linalg.norm(bc)
    if norm_ba < 1e-4 or norm_bc < 1e-4:
        return 180.0
    cosine = np.dot(ba, bc) / (norm_ba * norm_bc)
    cosine = np.clip(cosine, -1.0, 1.0)
    return float(np.degrees(np.arccos(cosine)))


def classify_human_activity(
    box_xyxy: list,
    keypoints_xy: Optional[np.ndarray],
    keypoints_conf: Optional[np.ndarray],
    img_w: int,
    img_h: int,
    track_meta: dict,
) -> dict:
    """
    Examines body posture geometry & temporal motion to classify human activity:
    - FALLEN (Emergency)
    - CROUCHING (Suspicious)
    - CLIMBING (Suspicious)
    - LOITERING (Suspicious)
    - RUNNING (Suspicious)
    - WALKING (Normal)
    - STANDING (Normal)
    """
    x1, y1, x2, y2 = box_xyxy
    box_w = max(1.0, x2 - x1)
    box_h = max(1.0, y2 - y1)
    aspect_ratio = box_w / box_h  # > 1.0 means wider than tall, < 0.6 means upright standing

    # -------------------------------------------------------------
    # 1. Check for Person Fallen / Collapsed (Emergency)
    # -------------------------------------------------------------
    # When a person collapses, aspect ratio flips horizontal (w > h)
    is_fallen = False
    if aspect_ratio > 1.15 and box_h < (img_h * 0.45):
        is_fallen = True

    # Validate spine tilt if keypoints available
    if keypoints_xy is not None and len(keypoints_xy) >= 17:
        # Keypoints: 5=L_Shoulder, 6=R_Shoulder, 11=L_Hip, 12=R_Hip, 15=L_Ankle, 16=R_Ankle
        sh_mid = (keypoints_xy[5] + keypoints_xy[6]) / 2.0
        hip_mid = (keypoints_xy[11] + keypoints_xy[12]) / 2.0
        spine_dx = abs(hip_mid[0] - sh_mid[0])
        spine_dy = abs(hip_mid[1] - sh_mid[1])
        # Horizontal spine angle
        if spine_dx > spine_dy * 1.2:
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
    # 2. Check for Crouching / Sneaking / Hiding (Suspicious)
    # -------------------------------------------------------------
    is_crouching = False
    if keypoints_xy is not None and len(keypoints_xy) >= 17:
        # Check knee angles: 11(Hip) -> 13(Knee) -> 15(Ankle) or 12 -> 14 -> 16
        l_knee_angle = calculate_angle(keypoints_xy[11], keypoints_xy[13], keypoints_xy[15])
        r_knee_angle = calculate_angle(keypoints_xy[12], keypoints_xy[14], keypoints_xy[16])
        
        # In deep crouch or squat, knee angle is < 112 degrees
        if (l_knee_angle < 112.0 and l_knee_angle > 20.0) or (r_knee_angle < 112.0 and r_knee_angle > 20.0):
            is_crouching = True

    # Geometry fallback for crouching: box is compressed (aspect ratio flatter than normal standing)
    if not is_crouching and (0.85 <= aspect_ratio <= 1.35) and box_h < (img_h * 0.55):
        is_crouching = True

    if is_crouching:
        return {
            "activity": "CROUCHING",
            "activity_label": "🚨 Suspicious: Crouching / Hiding",
            "threat_level": "SUSPICIOUS",
            "is_suspicious": True,
            "is_emergency": False,
            "is_intruder": True,
            "description": "Person ducking or sneaking close to ground level.",
        }

    # -------------------------------------------------------------
    # 3. Check for Climbing / Reaching Fence (Suspicious)
    # -------------------------------------------------------------
    is_climbing = False
    if keypoints_xy is not None and len(keypoints_xy) >= 17:
        # Keypoints: 9=L_Wrist, 10=R_Wrist, 0=Nose, 5=L_Shoulder, 6=R_Shoulder
        nose_y = keypoints_xy[0][1]
        l_wrist_y = keypoints_xy[9][1]
        r_wrist_y = keypoints_xy[10][1]
        sh_y = min(keypoints_xy[5][1], keypoints_xy[6][1])

        # Both wrists raised well above head/shoulders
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
    # 4. Check for Loitering / Prowling (Suspicious)
    # -------------------------------------------------------------
    if track_meta.get("is_loitering", False):
        dwell_sec = round(track_meta.get("dwell_frames", 10) * 0.45, 1)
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
    # 5. Check for Running / Fleeing (Suspicious)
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
    # 6. Normal Activity: Walking vs. Standing (Filtered out silently)
    # -------------------------------------------------------------
    vel = track_meta.get("velocity", 0.0)
    if vel > 2.0:
        return {
            "activity": "WALKING",
            "activity_label": "🟢 Normal: Walking",
            "threat_level": "NORMAL",
            "is_suspicious": False,
            "is_emergency": False,
            "is_intruder": False,  # DO NOT trigger snapshot or alarm!
            "description": "Authorized normal walking pace.",
        }
    else:
        return {
            "activity": "STANDING",
            "activity_label": "🟢 Normal: Standing",
            "threat_level": "NORMAL",
            "is_suspicious": False,
            "is_emergency": False,
            "is_intruder": False,  # DO NOT trigger snapshot or alarm!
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
    results = pose_model(pil_img, conf=threshold, verbose=False)
    inference_ms = round((time.time() - start_time) * 1000.0, 1)

    boxes = results[0].boxes
    has_person = len(boxes) > 0

    if has_person:
        best_idx = int(boxes.conf.argmax())
        best_conf = float(boxes.conf[best_idx])
        b = boxes[best_idx].xyxy[0].tolist()

        # Spatial percentage box coordinates [x, y, w, h]
        x_pct = round(max(0.0, (b[0] / img_w) * 100.0), 1)
        y_pct = round(max(0.0, (b[1] / img_h) * 100.0), 1)
        w_pct = round(min(100.0 - x_pct, ((b[2] - b[0]) / img_w) * 100.0), 1)
        h_pct = round(min(100.0 - y_pct, ((b[3] - b[1]) / img_h) * 100.0), 1)
        box = [x_pct, y_pct, w_pct, h_pct]

        # Centroid for tracking
        cx_pct = x_pct + w_pct / 2.0
        cy_pct = y_pct + h_pct / 2.0
        track_meta = tracker.update((cx_pct, cy_pct))

        # Extract 17 keypoints if available from pose model
        kpts_xy = None
        kpts_conf = None
        normalized_keypoints = []

        if results[0].keypoints is not None and len(results[0].keypoints.xy) > best_idx:
            kpts_xy = results[0].keypoints.xy[best_idx].cpu().numpy()
            if results[0].keypoints.conf is not None:
                kpts_conf = results[0].keypoints.conf[best_idx].cpu().numpy()
            
            for i in range(len(kpts_xy)):
                kx = round(float(kpts_xy[i][0] / img_w * 100.0), 1)
                ky = round(float(kpts_xy[i][1] / img_h * 100.0), 1)
                kc = round(float(kpts_conf[i]), 2) if kpts_conf is not None else 0.90
                normalized_keypoints.append([kx, ky, kc])

        # Classify activity (Normal vs. Suspicious vs. Emergency)
        act_info = classify_human_activity(b, kpts_xy, kpts_conf, img_w, img_h, track_meta)

        confidence = round(best_conf * 100.0, 1)
        prob = round(best_conf, 4)
        logit = round(float(torch.logit(torch.tensor(max(0.01, min(0.99, best_conf)))).item()), 2)

        activity = act_info["activity"]
        activity_label = act_info["activity_label"]
        threat_level = act_info["threat_level"]
        is_intruder = act_info["is_intruder"]  # True ONLY for SUSPICIOUS or EMERGENCY!

    else:
        tracker.reset()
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
        f"[Activity YOLO11] Conf: {confidence:4.1f}% | "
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
        "engine": "yolo11-pose",
        "model": MODEL_NAME,
        "timestamp": time.strftime("%I:%M:%S %p"),
    }


# Convenient alias
predict = predict_frame
