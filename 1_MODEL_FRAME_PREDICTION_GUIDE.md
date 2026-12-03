# ImmunoAI — How the Model Predicts Everything About a Frame

This guide documents **where the frame-prediction code lives**, shows the **exact code**, and explains **step by step** how a live camera frame travels from the browser -> Node.js backend -> PyTorch AI Mini Server (`ImmunoAICNN v3` + `ImmunoAIActivityNet`) -> back to the UI & Snapshot Alerts.

---

## Architecture & Code Locations Map

| Stage | Purpose | Exact File Location |
|---|---|---|
| **1. Frame Capture & UI Loop** | Captures live `<video>`/`<img>` frame onto canvas every `500 ms` (`~2 FPS`), sends Base64 JPEG to backend, maps returned boxes & activity labels onto the stream overlay | `client/src/components/LiveStreamPlayer.jsx` (`L110–L226`) |
| **2. Frontend API Client** | Dispatches `POST /api/detect` with `{ image, alerts_enabled }` | `client/src/services/api.js` (`L56–L64`) |
| **3. UI State Telemetry** | Parses detection + activity fields (`prob`, `is_intruder`, `activity`, `requires_alert`) for sidebar logs | `client/src/context/SecurityContext.jsx` (`L377–L440`) |
| **4. Node.js Gatekeeper & Alert Engine** | Forwards frame to Python port `5001`, applies EMA probability smoothing, 2-frame grace window, 3-frame confirmation, suppresses alerts/snapshots on `Walking`, saves `.jpg`/`.json` snapshots & broadcasts WebSocket alerts | `server/server.js` (`L398–L596`) |
| **5. Python Mini HTTP Server** | Receives `POST /predict` on `127.0.0.1:5001` and calls `predictor.predict_frame(...)` | `server/ai_service/mini_server/server.py` (`L25–L138`) |
| **6. Model Architectures & Box Decoder** | Defines `ImmunoAICNN` (person + 7x7 bounding boxes), `nms_xyxy`, `decode_detections`, and `ImmunoAIActivityNet` (4-class activity BiGRU + Attention) | `server/ai_service/mini_server/model.py` (`L18–L445`) |
| **7. Core Frame Predictor Engine** | Auto-loads `immunoai_model.pth` & `immunoai_activity.pth`, runs person detection, runs per-person rolling `T=5` temporal tracking + `ImmunoAIActivityNet` inference (or GradCAM fallback), computes `requires_alert`, returns full JSON | `server/ai_service/mini_server/predictor.py` (`L1–L643`) |
| **8. Trained Weights (Saved Checkpoints)** | Step 1 COCO person+box model and Step 2 activity classifier weights | `server/ai_service/saved_model/immunoai_model.pth` & `immunoai_activity.pth` |

---

## Stage 1 — Core PyTorch Prediction Engine (`predictor.py`)

**Location:** `server/ai_service/mini_server/predictor.py`

### 1A. Imports, Directories, Device & Dynamic Weight Lookup (`L1–L150`)

```python
import os
import sys
import base64
import io
import time
from collections import deque
from pathlib import Path

import torch
import torch.nn.functional as F
import numpy as np
from torchvision import transforms
from PIL import Image

CURRENT_DIR = Path(__file__).resolve().parent
AI_SERVICE_DIR = CURRENT_DIR.parent
SAVED_MODEL_DIR = AI_SERVICE_DIR / "saved_model"
SNAPSHOTS_DIR = AI_SERVICE_DIR.parent / "snapshots"
SNAPSHOTS_DIR.mkdir(parents=True, exist_ok=True)

from model import (
    ImmunoAICNN,
    ImmunoAIActivityNet,
    ACTIVITY_CLASSES,
    ALERT_ACTIVITIES,
    ACTIVITY_SEVERITY,
    decode_detections,
)

# Device Selection (GPU if available, CPU fallback)
DEVICE = torch.device("cuda" if torch.cuda.is_available() else "cpu")
WEIGHTS_PATH = SAVED_MODEL_DIR / "immunoai_model.pth"

checkpoint_info = {
    "loaded": False,
    "path": None,
    "filename": None,
    "val_acc": None,
    "val_iou": None,
    "epoch": None,
    "has_detect_head": False,
    "architecture": "ImmunoAICNN v3 (Custom Deep CNN + Spatial BBox Head)",
}


def find_custom_weights() -> Path | None:
    """Finds the trained .pth weights file in saved_model or local directory"""
    candidates = [
        SAVED_MODEL_DIR / "immunoai_model.pth",
        SAVED_MODEL_DIR / "ImmunoAICNN_model.pth",
        CURRENT_DIR / "immunoai_model.pth",
        Path.cwd() / "immunoai_model.pth",
    ]
    for c in candidates:
        if c.exists() and c.is_file():
            return c

    # Scan for any non-activity .pth in saved_model
    if SAVED_MODEL_DIR.exists():
        pths = sorted(
            [p for p in SAVED_MODEL_DIR.glob("*.pth") if "activity" not in p.name.lower()],
            key=lambda p: p.stat().st_mtime,
            reverse=True,
        )
        if pths:
            return pths[0]

    # Check user's Downloads directory for recent Colab download
    downloads = Path.home() / "Downloads"
    if downloads.exists():
        dl_candidates = [
            downloads / "immunoai_model.pth",
            downloads / "ImmunoAICNN_model.pth",
            *[p for p in downloads.glob("*immuno*.pth") if "activity" not in p.name.lower()],
            *[p for p in downloads.glob("*model*.pth") if "activity" not in p.name.lower()],
        ]
        for c in dl_candidates:
            if c.exists() and c.is_file():
                return c

    return None


def find_activity_weights() -> Path | None:
    """Finds the trained Step 2 activity recognition .pth file."""
    candidates = [
        SAVED_MODEL_DIR / "immunoai_activity.pth",
        SAVED_MODEL_DIR / "immunoai_activity_best.pth",
        CURRENT_DIR / "immunoai_activity.pth",
        Path.cwd() / "immunoai_activity.pth",
    ]
    for c in candidates:
        if c.exists() and c.is_file():
            return c

    if SAVED_MODEL_DIR.exists():
        pths = sorted(
            list(SAVED_MODEL_DIR.glob("*activity*.pth")),
            key=lambda p: p.stat().st_mtime,
            reverse=True,
        )
        if pths:
            return pths[0]

    downloads = Path.home() / "Downloads"
    if downloads.exists():
        dl_pths = sorted(
            [
                *list(downloads.glob("immunoai_activity*.pth")),
                *list(downloads.glob("*activity*.pth")),
            ],
            key=lambda p: p.stat().st_mtime,
            reverse=True,
        )
        if dl_pths:
            return dl_pths[0]

    return None


custom_model = ImmunoAICNN(num_classes=1)
custom_model.to(DEVICE)
custom_model.eval()
_last_weights_mtime = 0.0

activity_model = ImmunoAIActivityNet(num_classes=len(ACTIVITY_CLASSES))
activity_model.to(DEVICE)
activity_model.eval()
_last_activity_mtime = 0.0
```

**How this works:**
- Resolves `SAVED_MODEL_DIR` (`server/ai_service/saved_model/`) and selects CUDA GPU if present, otherwise CPU.
- `find_custom_weights()` locates the Step 1 detector checkpoint (`immunoai_model.pth`), deliberately skipping any file with `"activity"` in its name so Step 1 and Step 2 weights never collide. It also checks `~/Downloads` automatically.
- `find_activity_weights()` locates the Step 2 activity checkpoint (`immunoai_activity.pth`) in `saved_model/` or `~/Downloads`.
- Instantiates both models (`custom_model` and `activity_model`) once in `eval()` mode and tracks file modification timestamps (`_last_weights_mtime`, `_last_activity_mtime`) for hot-reloading.

---

### 1B. Hot-Reloading Weights & Image Normalization (`L153–L285`)

```python
def check_and_reload_custom_weights(force: bool = False):
    """Dynamically reloads custom CNN weights when file is updated on disk"""
    global _last_weights_mtime, custom_model, checkpoint_info
    weights_file = find_custom_weights()
    if not weights_file or not weights_file.exists():
        if force:
            print("[Predictor Notice] No custom .pth weights file found yet.")
            print(f"Place 'immunoai_model.pth' into '{SAVED_MODEL_DIR}'.")
        return False

    try:
        current_mtime = weights_file.stat().st_mtime
        if force or current_mtime != _last_weights_mtime:
            checkpoint = torch.load(str(weights_file), map_location=DEVICE)
            state_dict = None
            val_acc = None
            val_iou = None
            epoch = None
            has_detect_head = False

            if isinstance(checkpoint, dict):
                state_dict = checkpoint.get("model_state_dict") or checkpoint.get("state_dict") or checkpoint
                val_acc = checkpoint.get("val_acc")
                val_iou = checkpoint.get("val_iou")
                epoch = checkpoint.get("epoch")
                has_detect_head = bool(checkpoint.get("has_detect_head", False))
            else:
                state_dict = checkpoint

            if isinstance(state_dict, dict) and not has_detect_head:
                has_detect_head = any(k.startswith("detect_head.") for k in state_dict.keys())

            try:
                custom_model.load_state_dict(state_dict, strict=True)
                print(f"[Predictor Custom] ✅ Loaded weights strictly from: {weights_file.name}")
            except Exception as strict_err:
                print(f"[Predictor Custom] Strict load note: ({strict_err}). Attempting non-strict load...")
                custom_model.load_state_dict(state_dict, strict=False)
                print(f"[Predictor Custom] ✅ Loaded weights (non-strict) from: {weights_file.name}")

            custom_model.to(DEVICE)
            custom_model.eval()
            _last_weights_mtime = current_mtime
            checkpoint_info["loaded"] = True
            checkpoint_info["path"] = str(weights_file)
            checkpoint_info["filename"] = weights_file.name
            checkpoint_info["val_acc"] = val_acc
            checkpoint_info["val_iou"] = val_iou
            checkpoint_info["epoch"] = epoch
            checkpoint_info["has_detect_head"] = has_detect_head
            if val_acc is not None:
                iou_msg = f" | Mean IoU: {val_iou:.1f}%" if val_iou is not None else ""
                print(f"[Predictor Custom] 🏆 Model Val Accuracy: {val_acc:.2f}%{iou_msg} (Epoch {epoch})")
            box_mode = "Direct Spatial BBox Head (COCO-Trained)" if has_detect_head else "GradCAM Fallback (Legacy Weights)"
            print(f"[Predictor Custom] 📦 Localization Mode: {box_mode}")
            return True
    except Exception as e:
        print(f"[Predictor Error] Could not load custom state dict from {weights_file} ({e})")
        return False


def check_and_reload_activity_weights(force: bool = False):
    """Dynamically reloads Step 2 activity classifier weights when placed on disk."""
    global _last_activity_mtime, activity_model, activity_checkpoint_info
    weights_file = find_activity_weights()
    if not weights_file or not weights_file.exists():
        if force:
            print(f"[Predictor Activity] Waiting for Step 2 weights at '{SAVED_MODEL_DIR / 'immunoai_activity.pth'}' (Detection-only mode active).")
        return False

    try:
        current_mtime = weights_file.stat().st_mtime
        if force or current_mtime != _last_activity_mtime:
            checkpoint = torch.load(str(weights_file), map_location=DEVICE)
            if isinstance(checkpoint, dict):
                state_dict = checkpoint.get("model_state_dict") or checkpoint.get("state_dict") or checkpoint
                classes = checkpoint.get("classes") or list(ACTIVITY_CLASSES)
                seq_len = int(checkpoint.get("seq_len", 5))
                crop_size = int(checkpoint.get("crop_size", 128))
                val_acc = checkpoint.get("val_acc")
                epoch = checkpoint.get("epoch")
            else:
                state_dict = checkpoint
                classes = list(ACTIVITY_CLASSES)
                seq_len = 5
                crop_size = 128
                val_acc = None
                epoch = None

            if len(classes) != activity_model.num_classes:
                activity_model = ImmunoAIActivityNet(num_classes=len(classes))

            activity_model.load_state_dict(state_dict, strict=True)
            activity_model.to(DEVICE)
            activity_model.eval()
            _last_activity_mtime = current_mtime

            activity_checkpoint_info["loaded"] = True
            activity_checkpoint_info["path"] = str(weights_file)
            activity_checkpoint_info["filename"] = weights_file.name
            activity_checkpoint_info["val_acc"] = val_acc
            activity_checkpoint_info["epoch"] = epoch
            activity_checkpoint_info["classes"] = list(classes)
            activity_checkpoint_info["seq_len"] = seq_len
            activity_checkpoint_info["crop_size"] = crop_size

            acc_msg = f" (Val Acc: {val_acc:.2f}%, Epoch {epoch})" if val_acc is not None else ""
            print(f"[Predictor Activity] ✅ Loaded Step 2 ActivityNet from {weights_file.name}{acc_msg} | Classes: {classes}")
            return True
    except Exception as e:
        print(f"[Predictor Activity Error] Could not load activity weights from {weights_file}: {e}")
        return False


check_and_reload_custom_weights(force=True)
check_and_reload_activity_weights(force=True)

custom_transform = transforms.Compose([
    transforms.Resize((224, 224)),
    transforms.ToTensor(),
    transforms.Normalize(mean=[0.485, 0.456, 0.406], std=[0.229, 0.224, 0.225])
])

activity_crop_transform = transforms.Compose([
    transforms.Resize((128, 128)),
    transforms.ToTensor(),
    transforms.Normalize(mean=[0.485, 0.456, 0.406], std=[0.229, 0.224, 0.225])
])

_activity_tracks: dict = {}
_next_track_id: int = 1
```

**How this works:**
- On startup (and before every frame), both `check_and_reload_*` functions compare disk `st_mtime` against cached mtime so dropping a newly trained `.pth` file into `saved_model/` activates immediately without restarting Python.
- Detects whether Step 1 weights contain `detect_head.*` keys: if yes, uses direct YOLO-style spatial boxes; if legacy, automatically falls back to `compute_gradcam_box`.
- If `immunoai_activity.pth` is not yet present on disk, `activity_checkpoint_info["loaded"]` stays `False`, leaving the system seamlessly in Step 1 person-detection mode.
- `custom_transform` resizes full frames to `224x224` with ImageNet normalization; `activity_crop_transform` resizes each detected person crop to `128x128`.

---

### 1C. Per-Person Cropping, Geometry Features & Rolling Temporal Activity Inference (`L287–L394`)

```python
def _extract_person_crop_and_geom(pil_img: Image.Image, box_pct: list) -> tuple[torch.Tensor, torch.Tensor]:
    """Crops a detected person (with 10% context margin) and builds 4D geometry tensor."""
    img_w, img_h = pil_img.size
    bx, by, bw, bh = [float(v) for v in box_pct]

    pad_w = bw * 0.10
    pad_h = bh * 0.10
    x1_pct = max(0.0, bx - pad_w)
    y1_pct = max(0.0, by - pad_h)
    x2_pct = min(100.0, bx + bw + pad_w)
    y2_pct = min(100.0, by + bh + pad_h)

    px1 = max(0, int(round(x1_pct / 100.0 * img_w)))
    py1 = max(0, int(round(y1_pct / 100.0 * img_h)))
    px2 = min(img_w, max(px1 + 8, int(round(x2_pct / 100.0 * img_w))))
    py2 = min(img_h, max(py1 + 8, int(round(y2_pct / 100.0 * img_h))))

    crop = pil_img.crop((px1, py1, px2, py2))
    crop_t = activity_crop_transform(crop)

    bw_n = max(0.01, min(1.0, bw / 100.0))
    bh_n = max(0.01, min(1.0, bh / 100.0))
    ar_n = max(0.0, min(1.0, (bw_n / bh_n) / 3.0))
    cy_n = max(0.0, min(1.0, (by + bh * 0.5) / 100.0))
    geom_t = torch.tensor([bw_n, bh_n, ar_n, cy_n], dtype=torch.float32)
    return crop_t, geom_t


def classify_box_activities(pil_img: Image.Image, boxes: list) -> list:
    """
    Updates rolling T=5 temporal crop buffers per detected person box and runs
    ImmunoAIActivityNet in one batch. Attaches activity metadata to each box.
    """
    global _next_track_id
    if not boxes or not activity_checkpoint_info.get("loaded"):
        return boxes

    now_t = time.time()
    seq_len = activity_checkpoint_info.get("seq_len", 5)

    # Prune stale person tracks inactive for > 5 seconds
    stale_ids = [tid for tid, tr in _activity_tracks.items() if now_t - tr["last_seen"] > 5.0]
    for tid in stale_ids:
        _activity_tracks.pop(tid, None)

    seq_frames_list = []
    seq_geoms_list = []
    used_tracks = set()

    for b_item in boxes:
        bx, by, bw, bh = b_item["box"]
        cx, cy = bx + bw * 0.5, by + bh * 0.5

        best_tid = None
        best_dist = 22.0  # match within 22% screen center distance
        for tid, tr in _activity_tracks.items():
            if tid in used_tracks:
                continue
            tx, ty = tr["center"]
            dist = ((cx - tx) ** 2 + (cy - ty) ** 2) ** 0.5
            if dist < best_dist:
                best_dist = dist
                best_tid = tid

        if best_tid is None:
            best_tid = _next_track_id
            _next_track_id += 1
            _activity_tracks[best_tid] = {
                "center": (cx, cy),
                "last_seen": now_t,
                "history": deque(maxlen=seq_len),
            }
        else:
            _activity_tracks[best_tid]["center"] = (cx, cy)
            _activity_tracks[best_tid]["last_seen"] = now_t

        used_tracks.add(best_tid)
        crop_t, geom_t = _extract_person_crop_and_geom(pil_img, b_item["box"])
        hist = _activity_tracks[best_tid]["history"]
        hist.append((crop_t, geom_t))

        # Pad left with earliest frame if track is < seq_len frames old
        items = list(hist)
        while len(items) < seq_len:
            items.insert(0, items[0])

        seq_frames_list.append(torch.stack([it[0] for it in items], dim=0))
        seq_geoms_list.append(torch.stack([it[1] for it in items], dim=0))

    batch_frames = torch.stack(seq_frames_list, dim=0).to(DEVICE)
    batch_geoms = torch.stack(seq_geoms_list, dim=0).to(DEVICE)
    classes = activity_checkpoint_info.get("classes", ACTIVITY_CLASSES)

    with torch.no_grad():
        logits = activity_model(batch_frames, batch_geoms)
        probs = torch.softmax(logits, dim=-1).cpu()

    for idx, b_item in enumerate(boxes):
        p_vec = probs[idx]
        cls_idx = int(p_vec.argmax().item())
        cls_name = classes[cls_idx] if cls_idx < len(classes) else "Walking"
        act_conf = round(float(p_vec[cls_idx].item()) * 100.0, 1)
        b_item["activity"] = cls_name
        b_item["activity_confidence"] = act_conf
        b_item["is_alert_activity"] = cls_name in ALERT_ACTIVITIES

    return boxes
```

**How this works:**
- `_extract_person_crop_and_geom`: expands each percentage box by 10% context margin, crops from original high-res `pil_img`, resizes to `[3, 128, 128]`, and computes the 4D posture geometry vector `[bw_n, bh_n, (bw_n/bh_n)/3, cy_n]` (width, height, aspect ratio, vertical floor position).
- `classify_box_activities`:
  1. Drops tracks unseen for > 5 seconds.
  2. Matches each detected person box to its previous track by Euclidean box-center distance (`<= 22%` screen space), supporting multiple simultaneous people independently.
  3. Appends `(crop_t, geom_t)` into the track's `deque(maxlen=5)`; if fewer than 5 frames exist yet, left-pads with the earliest crop so inference works immediately from frame 1.
  4. Stacks all tracked people into one GPU batch (`[N_people, 5, 3, 128, 128]` and `[N_people, 5, 4]`) and runs `activity_model`.
  5. Writes `"activity"` (`Walking`, `Running`, `Crouching/Hiding`, or `Fallen`), `"activity_confidence"`, and `"is_alert_activity"` (`False` only for `Walking`, `True` for the other 3) directly onto each box dictionary.

---

### 1D. Legacy GradCAM Localization Fallback (`L411–L509`)

```python
def compute_gradcam_box(img_tensor: torch.Tensor, threshold: float = 0.4) -> list:
    activations: list = []
    gradients:   list = []

    def fwd_hook(module, inp, out):
        activations.append(out)

    def bwd_hook(module, grad_in, grad_out):
        gradients.append(grad_out[0])

    # Hook into stage5[1] = SPPFBlock (output: [B, 512, 7, 7])
    target_layer = custom_model.stage5[1]
    h1 = target_layer.register_forward_hook(fwd_hook)
    h2 = target_layer.register_full_backward_hook(bwd_hook)

    try:
        custom_model.eval()
        t = img_tensor.clone().detach().requires_grad_(True)

        with torch.enable_grad():
            logit = custom_model(t)
            custom_model.zero_grad()
            logit.backward(torch.ones_like(logit))

        if not activations or not gradients:
            return [15.0, 10.0, 70.0, 80.0]

        acts  = activations[0].squeeze(0)   # [512, 7, 7]
        grads = gradients[0].squeeze(0)     # [512, 7, 7]
        weights = grads.mean(dim=(1, 2), keepdim=True)  # [512, 1, 1]
        cam = torch.relu((weights * acts).sum(dim=0))   # [7, 7]

        cam_min, cam_max = cam.min(), cam.max()
        if cam_max > cam_min:
            cam = (cam - cam_min) / (cam_max - cam_min)
        else:
            return [15.0, 10.0, 70.0, 80.0]

        cam_upsampled = F.interpolate(
            cam.unsqueeze(0).unsqueeze(0),
            size=(224, 224),
            mode="bilinear",
            align_corners=False
        ).squeeze().detach().cpu().numpy()

        mask = cam_upsampled >= threshold
        if not mask.any():
            mask = cam_upsampled >= 0.25
        if not mask.any():
            return [15.0, 10.0, 70.0, 80.0]

        rows = np.where(mask.any(axis=1))[0]
        cols = np.where(mask.any(axis=0))[0]
        h, w = cam_upsampled.shape
        y1, y2 = float(rows.min()) / h * 100.0, float(rows.max()) / h * 100.0
        x1, x2 = float(cols.min()) / w * 100.0, float(cols.max()) / w * 100.0
        pad = 5.0
        x1, y1 = max(0.0, x1 - pad), max(0.0, y1 - pad)
        x2, y2 = min(100.0, x2 + pad), min(100.0, y2 + pad)
        return [round(x1, 1), round(y1, 1), round(x2 - x1, 1), round(y2 - y1, 1)]
    except Exception as e:
        print(f"[GradCAM] Error computing box: {e} — using fallback box.")
        return [15.0, 10.0, 70.0, 80.0]
    finally:
        h1.remove()
        h2.remove()
```

**How this works:**
- Only runs if legacy weights without `detect_head` are loaded. Backpropagates the frame logit into `stage5[1]` (`SPPFBlock`), weights the `7x7` feature maps by channel gradients, bilinearly upsamples to `224x224`, thresholds, and converts the bounding box into `[x%, y%, w%, h%]`.

---

### 1E. Main `predict_frame(...)` & `get_status()` Entrypoints (`L515–L643`)

```python
def predict_frame(base64_data: str, threshold: float = 0.50, engine: str = None) -> dict:
    # Clean base64 header if present
    if "," in base64_data:
        base64_data = base64_data.split(",", 1)[1]

    img_bytes = base64.b64decode(base64_data)
    pil_img = Image.open(io.BytesIO(img_bytes)).convert("RGB")

    check_and_reload_custom_weights()
    check_and_reload_activity_weights()
    tensor = custom_transform(pil_img).unsqueeze(0).to(DEVICE)

    use_detect_head = checkpoint_info.get("has_detect_head", False)

    start_time = time.time()
    with torch.no_grad():
        if use_detect_head:
            logits, det_grid = custom_model(tensor, return_detections=True)
            cls_prob = torch.sigmoid(logits).item()
            detections = decode_detections(det_grid, score_thresh=0.36, iou_thresh=0.45)
            max_obj_prob = detections[0]["score"] if detections else float(torch.sigmoid(det_grid[0, 0]).max().item())
            consensus_prob = 0.55 * cls_prob + 0.45 * max_obj_prob
            # Guarded spatial rescue: trust localized box head when classifier isn't clearly empty (>= 0.25)
            if cls_prob >= 0.25 and max_obj_prob >= 0.52:
                prob = max(consensus_prob, 0.90 * max_obj_prob)
            else:
                prob = consensus_prob
        else:
            logits = custom_model(tensor)
            prob = torch.sigmoid(logits).item()
            detections = []

    confidence  = round(prob * 100.0, 1)
    is_intruder = prob >= threshold

    boxes = []
    if is_intruder:
        if use_detect_head and detections:
            boxes = detections
            box = detections[0]["box"]
        else:
            box = compute_gradcam_box(tensor, threshold=0.4)
            boxes = [{"box": box, "score": round(prob, 4), "confidence": confidence}]
    else:
        box = None

    has_activity_model = bool(activity_checkpoint_info.get("loaded", False))
    frame_activity = "INTRUSION" if is_intruder else "CLEAR"
    frame_activity_conf = confidence
    requires_alert = bool(is_intruder)

    if is_intruder and boxes and has_activity_model:
        boxes = classify_box_activities(pil_img, boxes)
        # Prioritize most critical non-walking activity across detected people
        top_box = max(
            boxes,
            key=lambda b: (
                ACTIVITY_SEVERITY.get(b.get("activity", "Walking"), 0),
                b.get("activity_confidence", 0.0),
            ),
        )
        frame_activity = top_box.get("activity", "Walking")
        frame_activity_conf = top_box.get("activity_confidence", confidence)
        requires_alert = any(b.get("is_alert_activity", False) for b in boxes)

    inference_ms = round((time.time() - start_time) * 1000.0, 1)

    if not is_intruder:
        status_tag = "✅ NORMAL"
    elif has_activity_model and not requires_alert:
        status_tag = f"🚶 {frame_activity.upper()} ({frame_activity_conf:.0f}%)"
    else:
        act_label = f" [{frame_activity.upper()} {frame_activity_conf:.0f}%]" if has_activity_model else ""
        status_tag = f"🚨 ALERT{act_label}"

    mode_tag = "BBox-Head" if (use_detect_head and detections) else "GradCAM"
    box_str = f"box=[{', '.join(str(v) for v in box)}] ({len(boxes)} obj, {mode_tag})" if box else "box=None"
    print(
        f"[Predictor Custom CNN] Logit: {logits.item():+0.4f} | Prob: {prob:0.4f} ({confidence:5.1f}%) "
        f"| Threshold: {threshold:0.2f} -> {status_tag} ({inference_ms}ms) | {box_str}"
    )

    return {
        "is_intruder"        : bool(is_intruder),
        "confidence"         : confidence,
        "prob"               : round(prob, 4),
        "logit"              : round(logits.item(), 4),
        "inference_ms"       : inference_ms,
        "box"                : box,
        "boxes"              : boxes,
        "activity"           : frame_activity,
        "activity_confidence": frame_activity_conf,
        "has_activity_model" : has_activity_model,
        "requires_alert"     : bool(requires_alert),
        "engine"             : "custom",
        "model"              : "ImmunoAICNN + ActivityNet (PyTorch)",
        "timestamp"          : time.strftime("%I:%M:%S %p")
    }


def get_status() -> dict:
    """Returns inference engine metadata"""
    return {
        "status": "online",
        "active_engine": "custom",
        "yolo_available": False,
        "model": "ImmunoAICNN (PyTorch Custom CNN)",
        "device": str(DEVICE),
        "custom_weights_loaded": checkpoint_info["loaded"],
        "custom_weights_file": checkpoint_info["filename"],
        "custom_val_acc": checkpoint_info["val_acc"],
        "custom_val_iou": checkpoint_info["val_iou"],
        "custom_epoch": checkpoint_info["epoch"],
        "has_detect_head": checkpoint_info["has_detect_head"],
        "activity_weights_loaded": activity_checkpoint_info["loaded"],
        "activity_weights_file": activity_checkpoint_info["filename"],
        "activity_val_acc": activity_checkpoint_info["val_acc"],
        "activity_classes": activity_checkpoint_info["classes"],
    }
```

**How `predict_frame` decides everything about a frame:**
1. Decodes the Base64 JPEG into an RGB `PIL.Image` and preprocesses it to `[1, 3, 224, 224]`.
2. Runs `ImmunoAICNN` (`return_detections=True`), producing global logit `[1, 1]` and `7x7` spatial detection grid `[1, 5, 7, 7]`.
3. Calls `decode_detections(det_grid, score_thresh=0.36, iou_thresh=0.45)` (with NMS) to extract all candidate person boxes `[x%, y%, w%, h%]`.
4. Computes weighted consensus probability `0.55 * cls_prob + 0.45 * max_obj_prob`; if a distant person causes `cls_prob >= 0.25` and localized `max_obj_prob >= 0.52`, elevates `prob` to `max(consensus_prob, 0.90 * max_obj_prob)` to prevent distant-person flickering.
5. Compares `prob >= threshold` (`0.70` default from Node.js) -> sets `is_intruder` and extracts `boxes` + primary `box`.
6. If Step 2 `immunoai_activity.pth` is loaded and people are present, calls `classify_box_activities(pil_img, boxes)`:
   - Selects the highest-severity activity across all detected people using `ACTIVITY_SEVERITY` (`Fallen: 3 > Crouching/Hiding: 2 > Running: 1 > Walking: 0`).
   - Sets `requires_alert = True` if **any** detected person is `Running`, `Crouching/Hiding`, or `Fallen`, and `False` if everyone detected is only `Walking`.
7. Returns the full JSON dictionary (`is_intruder`, `confidence`, `prob`, `logit`, `inference_ms`, `box`, `boxes`, `activity`, `activity_confidence`, `has_activity_model`, `requires_alert`).

---

## Stage 2 — Model Architectures & Box Decoding (`model.py`)

**Location:** `server/ai_service/mini_server/model.py` (`L178–L423`)

### 2A. Non-Maximum Suppression & Grid Box Decoding (`L178–L288`)

```python
def nms_xyxy(boxes: torch.Tensor, scores: torch.Tensor, iou_threshold: float = 0.45) -> torch.Tensor:
    """Pure-PyTorch Non-Maximum Suppression on [N, 4] (x1, y1, x2, y2) boxes."""
    if boxes.numel() == 0:
        return torch.empty((0,), dtype=torch.long, device=boxes.device)

    x1, y1, x2, y2 = boxes[:, 0], boxes[:, 1], boxes[:, 2], boxes[:, 3]
    areas = (x2 - x1).clamp(min=0) * (y2 - y1).clamp(min=0)
    order = scores.argsort(descending=True)
    keep = []

    while order.numel() > 0:
        i = order[0].item()
        keep.append(i)
        if order.numel() == 1:
            break
        rest = order[1:]
        xx1 = torch.maximum(x1[i], x1[rest])
        yy1 = torch.maximum(y1[i], y1[rest])
        xx2 = torch.minimum(x2[i], x2[rest])
        yy2 = torch.minimum(y2[i], y2[rest])
        inter = (xx2 - xx1).clamp(min=0) * (yy2 - yy1).clamp(min=0)
        union = areas[i] + areas[rest] - inter + 1e-6
        order = rest[(inter / union) <= iou_threshold]

    return torch.tensor(keep, dtype=torch.long, device=boxes.device)


def decode_detections(
    det_grid: torch.Tensor,
    score_thresh: float = 0.35,
    iou_thresh: float = 0.45,
    max_boxes: int = 10,
    min_fallback_score: float = 0.15,
) -> list:
    if det_grid.dim() == 4:
        det_grid = det_grid[0]
    _, g_h, g_w = det_grid.shape
    device = det_grid.device

    obj_probs = torch.sigmoid(det_grid[0])  # [G, G]
    gy = torch.arange(g_h, device=device, dtype=det_grid.dtype).unsqueeze(1).expand(g_h, g_w)
    gx = torch.arange(g_w, device=device, dtype=det_grid.dtype).unsqueeze(0).expand(g_h, g_w)

    cx = (gx + torch.sigmoid(det_grid[1])) / float(g_w)
    cy = (gy + torch.sigmoid(det_grid[2])) / float(g_h)
    bw = torch.sigmoid(det_grid[3])
    bh = torch.sigmoid(det_grid[4])

    x1 = (cx - bw * 0.5).clamp(0.0, 1.0)
    y1 = (cy - bh * 0.5).clamp(0.0, 1.0)
    x2 = (cx + bw * 0.5).clamp(0.0, 1.0)
    y2 = (cy + bh * 0.5).clamp(0.0, 1.0)

    scores_flat = obj_probs.reshape(-1)
    boxes_flat = torch.stack([x1, y1, x2, y2], dim=-1).reshape(-1, 4)

    mask = scores_flat >= score_thresh
    if not mask.any():
        best_idx = int(scores_flat.argmax().item())
        best_score = float(scores_flat[best_idx].item())
        if best_score < min_fallback_score:
            return []
        bx1, by1, bx2, by2 = boxes_flat[best_idx].tolist()
        return [{
            "box": [
                round(bx1 * 100.0, 1), round(by1 * 100.0, 1),
                round(max(1.0, (bx2 - bx1) * 100.0), 1), round(max(1.0, (by2 - by1) * 100.0), 1),
            ],
            "score": round(best_score, 4),
            "confidence": round(best_score * 100.0, 1),
        }]

    cand_boxes = boxes_flat[mask]
    cand_scores = scores_flat[mask]
    keep = nms_xyxy(cand_boxes, cand_scores, iou_threshold=iou_thresh)[:max_boxes]

    results = []
    for idx in keep.tolist():
        bx1, by1, bx2, by2 = cand_boxes[idx].tolist()
        sc = float(cand_scores[idx].item())
        w_pct = (bx2 - bx1) * 100.0
        h_pct = (by2 - by1) * 100.0
        if w_pct < 1.5 or h_pct < 2.0:
            continue
        results.append({
            "box": [round(bx1 * 100.0, 1), round(by1 * 100.0, 1), round(w_pct, 1), round(h_pct, 1)],
            "score": round(sc, 4),
            "confidence": round(sc * 100.0, 1),
        })
    return results
```

**How this works:**
- Converts raw `[5, 7, 7]` logits (`[obj_logit, tx, ty, tw, th]`) into normalized `[x1, y1, x2, y2]` boxes anchored to each cell `(gx, gy)`, filters cells `>= score_thresh`, runs greedy IoU suppression (`nms_xyxy`), discards tiny noise boxes `< 1.5% x 2.0%`, and formats coordinates as `0..100` percentages for CSS rendering.

### 2B. Activity Labels & Forward Pass (`L290–L302`, `L409–L423`)

```python
ACTIVITY_CLASSES = [
    "Walking",
    "Running",
    "Crouching/Hiding",
    "Fallen",
]
ALERT_ACTIVITIES = {"Running", "Crouching/Hiding", "Fallen"}
ACTIVITY_SEVERITY = {
    "Fallen": 3,
    "Crouching/Hiding": 2,
    "Running": 1,
    "Walking": 0,
}
```

```python
    def forward(self, frames: torch.Tensor, box_geom: torch.Tensor) -> torch.Tensor:
        b, t, c, h, w = frames.shape
        flat_frames = frames.reshape(b * t, c, h, w)
        flat_geom = box_geom.reshape(b * t, -1)

        vis_feat = self.encode_frames(flat_frames)        # [B*T, 1024]
        geom_feat = self.geom_proj(flat_geom)             # [B*T, 64]
        fused = self.frame_proj(torch.cat([vis_feat, geom_feat], dim=1))
        seq = fused.reshape(b, t, -1)                     # [B, T, 256]

        gru_out, _ = self.temporal_gru(seq)               # [B, T, 384]
        attn_w = torch.softmax(self.attn(gru_out), dim=1) # [B, T, 1]
        context = (gru_out * attn_w).sum(dim=1)           # [B, 384]
        return self.head(context)
```

---

## Stage 3 — Python Mini HTTP Bridge (`server.py`)

**Location:** `server/ai_service/mini_server/server.py` (`L58–L90`)

```python
    def do_POST(self):
        clean_path = self.path.split("?")[0].rstrip("/")
        if clean_path == "/predict":
            try:
                content_length = int(self.headers.get("Content-Length", 0))
                body = self.rfile.read(content_length).decode("utf-8")
                payload = json.loads(body)

                base64_image = payload.get("image", "")
                threshold = float(payload.get("threshold", 0.70))

                if not base64_image:
                    self.send_response(400)
                    self.send_header("Content-Type", "application/json")
                    self.end_headers()
                    self.wfile.write(json.dumps({"error": "No image data provided"}).encode("utf-8"))
                    return

                # Delegate prediction to the isolated predictor module
                result = predictor.predict_frame(base64_image, threshold=threshold)

                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Access-Control-Allow-Origin", "*")
                self.end_headers()
                self.wfile.write(json.dumps(result).encode("utf-8"))
```

**How this works:** Listens on `http://127.0.0.1:5001/predict`, parses the JSON payload `{ image, threshold }`, delegates directly to `predictor.predict_frame`, and responds with JSON.

---

## Stage 4 — Node.js Backend Smoothing, Activity Gating & Snapshot Capture (`server.js`)

**Location:** `server/server.js` (`L398–L596`)

```javascript
app.post('/api/detect', async (req, res) => {
  const { image, alerts_enabled = true } = req.body;
  const isAlertsActive = Boolean(alerts_enabled);

  if (!image) {
    return res.status(400).json({ error: 'No image base64 string provided' });
  }

  // If protection mode is OFF, do not run inference to save resources
  if (!protectionMode) {
    return res.json({
      status: 'standby',
      is_intruder: false,
      message: 'Protection Mode is in STANDBY',
    });
  }

  try {
    try {
      const cleanBase64 = image.includes(',') ? image.split(',')[1] : image;
      fs.writeFileSync(path.join(SNAPSHOTS_DIR, 'latest_stream_frame.jpg'), Buffer.from(cleanBase64, 'base64'));
    } catch {}

    const pyResponse = await fetch(`${PYTHON_AI_URL}/predict`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        image,
        threshold: confidenceThreshold,
      }),
      signal: AbortSignal.timeout(3500),
    });

    if (!pyResponse.ok) {
      throw new Error(`Python server returned status ${pyResponse.status}`);
    }

    const result = await pyResponse.json();
    const now = Date.now();
    const isInCooldown = now < cooldownUntil;
    let alertTriggered = false;
    let newIncident = null;

    // EMA probability smoothing across frames to absorb brief mid-stride / blur dips
    const rawProb = typeof result.prob === 'number' ? result.prob : (result.confidence || 0) / 100;
    smoothedProb = smoothedProb === 0 && !result.is_intruder ? rawProb : (0.65 * rawProb + 0.35 * smoothedProb);
    const hasDirectHit = Boolean(result.is_intruder);
    const effectiveIntruder = hasDirectHit || (smoothedProb >= confidenceThreshold && lastKnownBox !== null);
    const isAlertActivity = result.requires_alert !== false;

    if (effectiveIntruder) {
      consecutiveMisses = 0;

      if (result.box) {
        lastKnownBox = result.box;
        lastKnownBoxes = normalizeBoxesList(result.boxes, result.box, result.confidence);
      } else if (lastKnownBox) {
        result.box = lastKnownBox;
        result.boxes = lastKnownBoxes;
      }

      if (!hasDirectHit) {
        result.is_intruder = true;
        result.prob = Number(Math.max(rawProb, smoothedProb).toFixed(4));
        result.confidence = Number((result.prob * 100).toFixed(1));
      }

      if (!isAlertActivity) {
        // Normal activity (Walking): keep tracking on live stream, do NOT alert or save snapshots
        consecutiveIntruderFrames = 0;
        console.log(
          `[Detection - Normal Activity] 🚶 ${result.activity || 'Walking'} Tracked (${result.activity_confidence || result.confidence}%) — Alerts & Snapshots Suppressed`
        );
      } else {
        consecutiveIntruderFrames += 1;

        if (isAlertsActive) {
          if (!isInCooldown) {
            if (consecutiveIntruderFrames >= REQUIRED_CONSECUTIVE_FRAMES && hasDirectHit) {
              alertTriggered = true;
              cooldownUntil = now + COOLDOWN_DURATION_MS;
              consecutiveIntruderFrames = 0;

              const timestampStr = `Today, ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
              const snapshotFilename = `snap_${now}.jpg`;
              const imageUrl = `http://localhost:${PORT}/snapshots/${snapshotFilename}`;

              const primaryBox = result.box || [30, 20, 35, 60];
              const detectedBoxes = normalizeBoxesList(result.boxes, primaryBox, result.confidence);
              const targetSummary = detectedBoxes.length > 1 ? `${detectedBoxes.length} persons` : 'Subject';
              const detectedActivity = result.activity || 'INTRUSION';
              const threatLevel = detectedActivity === 'Fallen' ? 'Critical Alert' : 'High Alert';

              newIncident = {
                id: `snap-${now}`,
                timestamp: timestampStr,
                camera: 'Attached System Camera',
                confidence: `${result.confidence}%`,
                activity: detectedActivity,
                activityConfidence: result.activity_confidence ?? result.confidence,
                threatLevel,
                image: imageUrl,
                details: `${targetSummary} flagged for ${detectedActivity} after 3 continuous frames (${result.confidence}% confidence).`,
                box: primaryBox,
                boxes: detectedBoxes,
              };

              fs.writeFileSync(path.join(SNAPSHOTS_DIR, snapshotFilename), Buffer.from(image.includes(',') ? image.split(',')[1] : image, 'base64'));
              fs.writeFileSync(path.join(SNAPSHOTS_DIR, `snap_${now}.json`), JSON.stringify(newIncident, null, 2));
              incidents.unshift(newIncident);

              broadcast({
                type: 'INTRUDER_DETECTED',
                id: newIncident.id,
                confidence: result.confidence,
                activity: newIncident.activity,
                activityConfidence: newIncident.activityConfidence,
                box: newIncident.box,
                boxes: newIncident.boxes,
                imageUrl: newIncident.image,
                threatLevel: newIncident.threatLevel,
                timestamp: timestampStr,
                message: `🚨 ${detectedActivity} Confirmed (${result.confidence}%)`,
              });
            }
          }
        } else {
          if (consecutiveIntruderFrames > REQUIRED_CONSECUTIVE_FRAMES) {
            consecutiveIntruderFrames = REQUIRED_CONSECUTIVE_FRAMES;
          }
        }
      }
    } else {
      consecutiveMisses += 1;
      if (consecutiveMisses > GRACE_MISS_LIMIT) {
        consecutiveIntruderFrames = 0;
        lastKnownBox = null;
        lastKnownBoxes = [];
      }
    }

    return res.json({
      success: true,
      ...result,
      alerts_enabled: isAlertsActive,
      consecutive_frames: consecutiveIntruderFrames,
      required_frames: REQUIRED_CONSECUTIVE_FRAMES,
      alert_triggered: alertTriggered,
      in_cooldown: isInCooldown,
      cooldown_remaining_seconds: isInCooldown ? Math.ceil((cooldownUntil - now) / 1000) : 0,
      new_incident: newIncident,
    });
  } catch (err) {
    return res.json({
      success: false,
      ai_service_online: false,
      is_intruder: false,
      message: 'Python Deep Learning server is offline on port 5001.',
    });
  }
});
```

**How Node.js processes each AI prediction:**
1. **EMA Smoothing + Grace Window (`L447–L469`, `L559–L570`)**: Blends `0.65 * current + 0.35 * previous` and preserves `lastKnownBoxes` for up to `GRACE_MISS_LIMIT = 2` missed frames so bounding boxes don't flicker mid-stride.
2. **Activity Alert Gating (`L451`, `L471–L476`)**: When Python returns `requires_alert: false` (e.g., `Walking`), Node.js keeps returning the live bounding box so the green UI overlay tracks the person, **resets** `consecutiveIntruderFrames = 0`, and never saves a snapshot or triggers an alarm.
3. **3-Frame Threat Confirmation & Multi-Box Snapshots (`L489–L543`)**: Only when `Running`, `Crouching/Hiding`, or `Fallen` (or Step 1 intruder when Step 2 isn't loaded) persists for 3 consecutive frames outside the 5-second cooldown does it save `snap_<ts>.jpg` + `snap_<ts>.json` (storing ALL detected `boxes`) and push a WebSocket alert.

---

## Stage 5 — React Frame Capture & UI Overlay Mapping (`LiveStreamPlayer.jsx` & `api.js`)

**Locations:**
- `client/src/services/api.js` (`L57–L64`)
- `client/src/components/LiveStreamPlayer.jsx` (`L115–L225`)
- `client/src/context/SecurityContext.jsx` (`L377–L440`)

```javascript
// client/src/services/api.js (L57-L64)
export const apiDetectFrame = async (base64Image, options = {}) => {
  try {
    const res = await client.post('/api/detect', { image: base64Image, ...options });
    return res.data;
  } catch (err) {
    return { error: err.message };
  }
};
```

```javascript
// client/src/components/LiveStreamPlayer.jsx (L139-L206)
        isSending = true;
        const res = await apiDetectFrame(base64Image, { alerts_enabled: alertsEnabled });

        if (res) {
          updateDlTelemetry(res);
          if (res.is_intruder && (res.box || (Array.isArray(res.boxes) && res.boxes.length > 0))) {
            missedPollCount = 0;
            const isConfirmedIntruder = (res.consecutive_frames ?? 0) >= 3;
            const hasActivityModel = Boolean(res.has_activity_model);

            const rawBoxes =
              Array.isArray(res.boxes) && res.boxes.length > 0
                ? res.boxes
                : [{ box: res.box, confidence: res.confidence, activity: res.activity }];

            const mappedBoxes = rawBoxes
              .filter((item) => Array.isArray(item?.box) && item.box.length === 4)
              .map((item, idx) => {
                const actName = item.activity || res.activity;
                const isThreatAct = hasActivityModel
                  ? item.is_alert_activity !== undefined
                    ? Boolean(item.is_alert_activity)
                    : actName !== 'Walking'
                  : true;

                let boxLabel;
                if (hasActivityModel && actName) {
                  boxLabel = actName.toUpperCase();
                } else {
                  boxLabel = !alertsEnabled
                    ? isConfirmedIntruder
                      ? 'PERSON TRACKED'
                      : 'MONITORING'
                    : isConfirmedIntruder
                    ? 'INTRUDER CONFIRMED'
                    : 'ANALYZING';
                }

                return {
                  x: item.box[0], y: item.box[1], w: item.box[2], h: item.box[3],
                  label: boxLabel,
                  confidence:
                    hasActivityModel && item.activity_confidence !== undefined
                      ? item.activity_confidence
                      : item.confidence ?? res.confidence,
                  isConfirmed: isThreatAct && alertsEnabled && isConfirmedIntruder,
                  isMonitoringOnly: !alertsEnabled || !isThreatAct,
                  isThreatActivity: isThreatAct,
                  frames: isThreatAct ? res.consecutive_frames ?? 0 : 0,
                  personIndex: idx + 1,
                };
              });

            setLiveBoxes(mappedBoxes);
            setLiveBox(mappedBoxes[0] || null);
          } else {
            missedPollCount += 1;
            if (missedPollCount > 1) {
              setLiveBoxes([]);
              setLiveBox(null);
            }
          }
```

**How the frontend renders predictions:**
- Every `500 ms`, draws the live video frame to an offscreen `<canvas>`, encodes as JPEG Base64, and calls `apiDetectFrame`.
- Logs telemetry in `SecurityContext.jsx` (`updateDlTelemetry`).
- Renders one overlay rectangle per person in `mappedBoxes`: green dashed/monitoring style for `Walking` (no snapshot), amber/red warning styling for `Running`, `Crouching/Hiding`, or `Fallen`, and coasts for 1 missed poll (`missedPollCount <= 1`) so boxes remain rock-steady.
