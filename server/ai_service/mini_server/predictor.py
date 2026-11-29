"""
ImmunoAI — High-Performance YOLO11 Intruder Detection Engine
Powered exclusively by the latest Ultralytics YOLO11 model trained on MS COCO.
Detects humans with high confidence and provides spatial percentage bounding boxes.
Prepared for downstream Activity Monitoring and Pose Estimation.
"""

import os
import sys
import base64
import io
import time
from pathlib import Path

import torch
from PIL import Image

CURRENT_DIR = Path(__file__).resolve().parent
AI_SERVICE_DIR = CURRENT_DIR.parent
SNAPSHOTS_DIR = AI_SERVICE_DIR.parent / "snapshots"
SNAPSHOTS_DIR.mkdir(parents=True, exist_ok=True)

# Device Selection (GPU if available, CPU fallback)
DEVICE = torch.device("cuda" if torch.cuda.is_available() else "cpu")

# ==============================================================================
# YOLO11 Human Detection Initialization (State-of-the-Art)
# ==============================================================================
HAS_YOLO = False
yolo_model = None
MODEL_NAME = "YOLO11n (Ultralytics)"
WEIGHTS_FILE = "yolo11n.pt"

try:
    from ultralytics import YOLO
    print(f"[Predictor] Loading {MODEL_NAME} ({WEIGHTS_FILE})...")
    # Load YOLO11 Nano model
    yolo_model = YOLO(WEIGHTS_FILE)
    HAS_YOLO = True
    print(f"[Predictor] ✅ {MODEL_NAME} loaded successfully on {DEVICE}!")
except ImportError:
    print("[Predictor Error] 'ultralytics' is not installed in the active environment.")
    HAS_YOLO = False
except Exception as e:
    print(f"[Predictor Error] Failed to load YOLO11: {e}")
    HAS_YOLO = False


def get_active_engine() -> str:
    return "yolo11"


def get_status() -> dict:
    """Returns inference engine metadata"""
    return {
        "status": "online",
        "active_engine": "yolo11",
        "yolo_available": HAS_YOLO,
        "model": MODEL_NAME,
        "weights": WEIGHTS_FILE,
        "device": str(DEVICE),
    }


# ==============================================================================
# Inference Pipeline
# ==============================================================================
def predict_frame(base64_data: str, threshold: float = 0.35, **kwargs) -> dict:
    """
    Takes a base64 frame string from Node.js, runs inference on YOLO11,
    and returns formatted detection metadata with bounding boxes.
    """
    if not HAS_YOLO or yolo_model is None:
        return {
            "is_intruder": False,
            "confidence": 0.0,
            "prob": 0.0,
            "logit": -5.0,
            "inference_ms": 0.0,
            "box": None,
            "engine": "yolo11",
            "model": MODEL_NAME,
            "error": "YOLO11 not initialized",
            "timestamp": time.strftime("%I:%M:%S %p"),
        }

    # Clean base64 header if present
    if "," in base64_data:
        base64_data = base64_data.split(",", 1)[1]

    img_bytes = base64.b64decode(base64_data)
    pil_img = Image.open(io.BytesIO(img_bytes)).convert("RGB")
    img_w, img_h = pil_img.size

    start_time = time.time()
    # Class 0 in MS COCO is strictly 'person'
    results = yolo_model(pil_img, classes=[0], conf=threshold, verbose=False)
    inference_ms = round((time.time() - start_time) * 1000.0, 1)

    boxes = results[0].boxes
    if len(boxes) > 0:
        # Pick the detected person with highest confidence
        best_idx = int(boxes.conf.argmax())
        best_conf = float(boxes.conf[best_idx])
        b = boxes[best_idx].xyxy[0].tolist()

        # Convert pixel coordinates [x1, y1, x2, y2] to percentages [x, y, w, h] for UI overlay
        x_pct = round(max(0.0, (b[0] / img_w) * 100.0), 1)
        y_pct = round(max(0.0, (b[1] / img_h) * 100.0), 1)
        w_pct = round(min(100.0 - x_pct, ((b[2] - b[0]) / img_w) * 100.0), 1)
        h_pct = round(min(100.0 - y_pct, ((b[3] - b[1]) / img_h) * 100.0), 1)

        confidence = round(best_conf * 100.0, 1)
        is_intruder = True
        box = [x_pct, y_pct, w_pct, h_pct]
        prob = round(best_conf, 4)
        logit = round(float(torch.logit(torch.tensor(max(0.01, min(0.99, best_conf)))).item()), 2)
    else:
        confidence = 0.0
        prob = 0.0
        logit = -4.5
        is_intruder = False
        box = None

    status_tag = "🚨 INTRUDER" if is_intruder else "✅ NORMAL"
    print(
        f"[Predictor YOLO11] Conf: {confidence:5.1f}% | "
        f"Box: {box} | "
        f"Status: {status_tag} ({inference_ms}ms)"
    )

    return {
        "is_intruder": bool(is_intruder),
        "confidence": confidence,
        "prob": prob,
        "logit": logit,
        "inference_ms": inference_ms,
        "box": box,
        "engine": "yolo11",
        "model": MODEL_NAME,
        "timestamp": time.strftime("%I:%M:%S %p"),
    }
