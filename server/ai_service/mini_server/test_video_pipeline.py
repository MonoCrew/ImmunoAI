import subprocess
import time
import cv2
import base64
import requests
import sys
import os

PYTHON_BIN = "/home/mohsin/anaconda3/envs/utility/bin/python"

def run_test():
    print("=" * 65)
    print("🎬 Testing Video Analysis & Snapshot Pipeline with YOLO11")
    print("=" * 65)

    # 1. Start Python AI Server
    print("\n[Step 1/5] Launching Python AI Mini Server...")
    py_proc = subprocess.Popen(
        [PYTHON_BIN, "server.py"],
        cwd="server/ai_service/mini_server",
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE
    )

    # 2. Start Node.js Express Server
    print("[Step 2/5] Launching Node.js Express Backend...")
    node_proc = subprocess.Popen(
        ["node", "server.js"],
        cwd="server",
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE
    )

    # Wait for servers to spin up
    time.sleep(3)

    try:
        # Check Health
        res = requests.get("http://localhost:8000/api/health", timeout=3)
        print("  ✓ Backend Health:", res.json())

        # Enable Protection Mode
        print("\n[Step 3/5] Arming Protection Mode...")
        prot_res = requests.post("http://localhost:8000/api/protection-mode", json={"enabled": True}, timeout=3)
        print("  ✓ Protection Mode Status:", prot_res.json())

        # Extract frame from demo video
        print("\n[Step 4/5] Extracting video frame from client/public/videos/demo_surveillance.mp4...")
        cap = cv2.VideoCapture("client/public/videos/demo_surveillance.mp4")
        ret, frame = cap.read()
        cap.release()
        if not ret:
            print("  ❌ Failed to read frame from demo video")
            return False

        _, buffer = cv2.imencode(".jpg", frame)
        b64_frame = "data:image/jpeg;base64," + base64.b64encode(buffer).decode("utf-8")
        print(f"  ✓ Frame extracted successfully ({len(b64_frame)} base64 chars)")

        # Send 3 frames to trigger consecutive intruder confirmation
        print("\n[Step 5/5] Streaming 3 consecutive video frames to /api/detect with YOLO11...")
        for i in range(1, 4):
            det_res = requests.post(
                "http://localhost:8000/api/detect",
                json={
                    "image": b64_frame,
                    "camera_name": "Video: demo_surveillance.mp4"
                },
                timeout=5
            )
            data = det_res.json()
            print(f"  Frame {i}/3 -> Alert: {data.get('alert_triggered')}, Conf: {data.get('confidence')}%, Frames: {data.get('consecutive_frames')}/3, Latency: {data.get('inference_ms')}ms")
            time.sleep(0.5)

        # Check Snapshots
        snaps_res = requests.get("http://localhost:8000/api/intruders/snapshots", timeout=3)
        snaps = snaps_res.json()
        print(f"\n📸 Stored Snapshots on Disk: {len(snaps)}")
        if snaps:
            latest = snaps[0]
            print(f"  ✓ Latest Snapshot ID:   {latest.get('id')}")
            print(f"  ✓ Snapshot Camera:      {latest.get('camera')}")
            print(f"  ✓ Snapshot Confidence:  {latest.get('confidence')}")
            print(f"  ✓ Snapshot Image URL:   {latest.get('image')}")
            if "Video: demo_surveillance.mp4" in latest.get('camera', ''):
                print("\n🎉 SUCCESS! Video frame triggered YOLO11 intruder detection and captured snapshot!")
                return True

        return False

    finally:
        print("\nCleaning up test processes...")
        py_proc.terminate()
        node_proc.terminate()
        py_proc.wait()
        node_proc.wait()
        print("✓ All test processes stopped.")

if __name__ == "__main__":
    success = run_test()
    sys.exit(0 if success else 1)
