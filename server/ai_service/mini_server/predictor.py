"""
ImmunoAI — Deep Learning Predictor Module
Engine: Custom ImmunoAICNN (PyTorch Binary Classification)
Trained from scratch for Human Intruder Detection.
Zero pretrained models used.
"""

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


# ==============================================================================
# ImmunoAICNN (Step 1) & ImmunoAIActivityNet (Step 2) Initialization
# ==============================================================================
custom_model = ImmunoAICNN(num_classes=1)
custom_model.to(DEVICE)
custom_model.eval()
_last_weights_mtime = 0.0

activity_model = ImmunoAIActivityNet(num_classes=len(ACTIVITY_CLASSES))
activity_model.to(DEVICE)
activity_model.eval()
_last_activity_mtime = 0.0

activity_checkpoint_info = {
    "loaded": False,
    "path": None,
    "filename": None,
    "val_acc": None,
    "epoch": None,
    "classes": list(ACTIVITY_CLASSES),
    "seq_len": 5,
    "crop_size": 128,
}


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

# Rolling per-person temporal crop buffer for Step 2 ActivityNet
_activity_tracks: dict = {}
_next_track_id: int = 1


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

ACTIVE_ENGINE = "custom"


def set_engine(engine_name: str = "custom") -> str:
    """Sole engine is custom ImmunoAICNN"""
    return "custom"


def get_active_engine() -> str:
    return "custom"



# ==============================================================================
# GradCAM Bounding Box — Real Model Attention (replaces hardcoded box)
# ==============================================================================
def compute_gradcam_box(img_tensor: torch.Tensor, threshold: float = 0.4) -> list:
    """
    Runs GradCAM on stage5[1] (SPPFBlock — deepest spatial feature map, 7x7)
    to compute WHERE in the frame the model is focusing.

    Returns [x_pct, y_pct, width_pct, height_pct] — all 0-100 percentages.
    This is the exact format consumed by the React frontend bounding box renderer.

    Args:
        img_tensor : [1, 3, 224, 224] on DEVICE — same tensor used for inference
        threshold  : CAM activation threshold for box extraction (0.0-1.0)

    Returns:
        list[float]: [x_pct, y_pct, w_pct, h_pct]
    """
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

        # Channel-wise weights: global average of gradients per channel
        weights = grads.mean(dim=(1, 2), keepdim=True)  # [512, 1, 1]

        # Weighted sum -> class activation map
        cam = (weights * acts).sum(dim=0)   # [7, 7]
        cam = torch.relu(cam)

        # Normalize to [0, 1]
        cam_min, cam_max = cam.min(), cam.max()
        if cam_max > cam_min:
            cam = (cam - cam_min) / (cam_max - cam_min)
        else:
            # Uniform activation — model isn't focusing anywhere specific
            return [15.0, 10.0, 70.0, 80.0]

        # Upsample 7x7 -> 224x224 for accurate pixel-level box extraction
        cam_upsampled = F.interpolate(
            cam.unsqueeze(0).unsqueeze(0),
            size=(224, 224),
            mode="bilinear",
            align_corners=False
        ).squeeze().detach().cpu().numpy()

        # Threshold heatmap to binary mask
        mask = cam_upsampled >= threshold
        if not mask.any():
            mask = cam_upsampled >= 0.25   # softer fallback threshold
        if not mask.any():
            return [15.0, 10.0, 70.0, 80.0]

        rows = np.where(mask.any(axis=1))[0]
        cols = np.where(mask.any(axis=0))[0]

        h, w = cam_upsampled.shape   # 224, 224
        y1 = float(rows.min()) / h * 100.0
        y2 = float(rows.max()) / h * 100.0
        x1 = float(cols.min()) / w * 100.0
        x2 = float(cols.max()) / w * 100.0

        # Add 5% padding around the activated region
        pad = 5.0
        x1 = max(0.0,   x1 - pad)
        y1 = max(0.0,   y1 - pad)
        x2 = min(100.0, x2 + pad)
        y2 = min(100.0, y2 + pad)

        return [round(x1, 1), round(y1, 1), round(x2 - x1, 1), round(y2 - y1, 1)]

    except Exception as e:
        print(f"[GradCAM] Error computing box: {e} — using fallback box.")
        return [15.0, 10.0, 70.0, 80.0]

    finally:
        h1.remove()
        h2.remove()


# ==============================================================================
# Main Prediction Pipeline (Custom ImmunoAICNN)
# ==============================================================================
def predict_frame(base64_data: str, threshold: float = 0.50, engine: str = None) -> dict:
    """
    Takes a base64 frame string from Node.js, runs inference on the custom
    ImmunoAICNN model, and returns formatted detection metadata.

    When COCO-trained detect_head weights are loaded (v3):
      Single fast forward pass -> frame logit + spatial grid bounding boxes (NMS)
    When legacy classification-only weights are loaded:
      Two-pass fallback -> classification + GradCAM box on positives
    """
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
