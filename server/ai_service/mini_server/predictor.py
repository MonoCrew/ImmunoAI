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

from model import ImmunoAICNN, decode_detections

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

    # Scan for any .pth in saved_model
    if SAVED_MODEL_DIR.exists():
        pths = sorted(list(SAVED_MODEL_DIR.glob("*.pth")), key=lambda p: p.stat().st_mtime, reverse=True)
        if pths:
            return pths[0]

    # Check user's Downloads directory for recent Colab download
    downloads = Path.home() / "Downloads"
    if downloads.exists():
        dl_candidates = [
            downloads / "immunoai_model.pth",
            downloads / "ImmunoAICNN_model.pth",
            *list(downloads.glob("*immuno*.pth")),
            *list(downloads.glob("*model*.pth")),
        ]
        for c in dl_candidates:
            if c.exists() and c.is_file():
                return c

    return None


# ==============================================================================
# ImmunoAICNN Initialization
# ==============================================================================
custom_model = ImmunoAICNN(num_classes=1)
custom_model.to(DEVICE)
custom_model.eval()
_last_weights_mtime = 0.0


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


check_and_reload_custom_weights(force=True)

custom_transform = transforms.Compose([
    transforms.Resize((224, 224)),
    transforms.ToTensor(),
    transforms.Normalize(mean=[0.485, 0.456, 0.406], std=[0.229, 0.224, 0.225])
])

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
    inference_ms = round((time.time() - start_time) * 1000.0, 1)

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

    status_tag = "🚨 INTRUDER" if is_intruder else "✅ NORMAL"
    mode_tag = "BBox-Head" if (use_detect_head and detections) else "GradCAM"
    box_str = f"box=[{', '.join(str(v) for v in box)}] ({len(boxes)} obj, {mode_tag})" if box else "box=None"
    print(
        f"[Predictor Custom CNN] Logit: {logits.item():+0.4f} | Prob: {prob:0.4f} ({confidence:5.1f}%) "
        f"| Threshold: {threshold:0.2f} -> {status_tag} ({inference_ms}ms) | {box_str}"
    )

    return {
        "is_intruder" : bool(is_intruder),
        "confidence"  : confidence,
        "prob"        : round(prob, 4),
        "logit"       : round(logits.item(), 4),
        "inference_ms": inference_ms,
        "box"         : box,
        "boxes"       : boxes,
        "engine"      : "custom",
        "model"       : "ImmunoAICNN (PyTorch Custom CNN)",
        "timestamp"   : time.strftime("%I:%M:%S %p")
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
    }
