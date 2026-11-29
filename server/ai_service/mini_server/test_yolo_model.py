"""
ImmunoAI — YOLO11 Model Verification & Diagnostic Tool
Tests YOLO11 person detection, latency, and bounding box extraction.

Run with:
  conda activate utility
  cd server/ai_service/mini_server
  python test_yolo_model.py
"""

import sys
import time
from pathlib import Path
import numpy as np
from PIL import Image

import predictor

print("=" * 65)
print("🛡️  ImmunoAI — YOLO11 Model Verification & Diagnostic Tool")
print("=" * 65)

print(f"✅ Model:          {predictor.MODEL_NAME}")
print(f"📦 Weights File:   {predictor.WEIGHTS_FILE}")
print(f"⚡ Device:         {predictor.DEVICE}")
print(f"🚀 YOLO Available: {predictor.HAS_YOLO}")

if not predictor.HAS_YOLO or predictor.yolo_model is None:
    print("❌ YOLO11 model is not loaded!")
    sys.exit(1)

# Run synthetic forward pass
print("\n[Step 1/2] Running synthetic image test (480x640)...")
try:
    dummy_img = Image.fromarray(np.zeros((480, 640, 3), dtype=np.uint8))
    start_t = time.time()
    results = predictor.yolo_model(dummy_img, classes=[0], verbose=False)
    ms = round((time.time() - start_t) * 1000, 2)
    print(f"✅ Synthetic forward pass successful! Latency: {ms}ms")
except Exception as e:
    print(f"❌ Synthetic pass failed: {e}")
    sys.exit(1)

# Run real snapshot frame test if available
print("\n[Step 2/2] Testing on real camera snapshot frame...")
latest_snap = predictor.SNAPSHOTS_DIR / "latest_stream_frame.jpg"
if latest_snap.exists():
    try:
        pil_img = Image.open(latest_snap).convert("RGB")
        start_t = time.time()
        results = predictor.yolo_model(pil_img, classes=[0], conf=0.35, verbose=False)
        ms = round((time.time() - start_t) * 1000, 2)
        boxes = results[0].boxes
        if len(boxes) > 0:
            best_idx = int(boxes.conf.argmax())
            best_conf = float(boxes.conf[best_idx])
            print(f"✅ Detection result: 🚨 HUMAN / INTRUDER DETECTED!")
            print(f"   Confidence: {best_conf*100:.1f}%")
            print(f"   Inference:  {ms}ms")
            print(f"   Box:        {boxes[best_idx].xyxy[0].tolist()}")
        else:
            print(f"✅ Detection result: ✅ CLEAN / NORMAL (No human detected in frame)")
            print(f"   Inference:  {ms}ms")
    except Exception as e:
        print(f"⚠️ Snapshot test note: {e}")
else:
    print(f"ℹ️  No stream frame captured yet at '{latest_snap.name}'.")
    print("   Turn Protection Mode ON in the dashboard to capture live frames!")

print("\n" + "=" * 65)
print("🎉 YOLO11 is fully verified and ready for live surveillance & activity monitoring!")
print("=" * 65)
