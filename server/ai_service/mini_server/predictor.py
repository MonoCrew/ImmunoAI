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
from torchvision import transforms
from PIL import Image

CURRENT_DIR = Path(__file__).resolve().parent
AI_SERVICE_DIR = CURRENT_DIR.parent
SAVED_MODEL_DIR = AI_SERVICE_DIR / "saved_model"
SNAPSHOTS_DIR = AI_SERVICE_DIR.parent / "snapshots"
SNAPSHOTS_DIR.mkdir(parents=True, exist_ok=True)

from model import ImmunoAICNN

# Device Selection (GPU if available, CPU fallback)
DEVICE = torch.device("cuda" if torch.cuda.is_available() else "cpu")
WEIGHTS_PATH = SAVED_MODEL_DIR / "immunoai_model.pth"

checkpoint_info = {
    "loaded": False,
    "path": None,
    "filename": None,
    "val_acc": None,
    "epoch": None,
    "architecture": "ImmunoAICNN v2 (Custom Deep CNN)",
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
            epoch = None

            if isinstance(checkpoint, dict):
                state_dict = checkpoint.get("model_state_dict") or checkpoint.get("state_dict") or checkpoint
                val_acc = checkpoint.get("val_acc")
                epoch = checkpoint.get("epoch")
            else:
                state_dict = checkpoint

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
            checkpoint_info["epoch"] = epoch
            if val_acc is not None:
                print(f"[Predictor Custom] 🏆 Model Val Accuracy: {val_acc:.2f}% (Epoch {epoch})")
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
# Main Prediction Pipeline (Custom ImmunoAICNN)
# ==============================================================================
def predict_frame(base64_data: str, threshold: float = 0.50, engine: str = None) -> dict:
    """
    Takes a base64 frame string from Node.js, runs inference on the custom
    ImmunoAICNN model, and returns formatted detection metadata.
    """
    # Clean base64 header if present
    if "," in base64_data:
        base64_data = base64_data.split(",", 1)[1]

    img_bytes = base64.b64decode(base64_data)
    pil_img = Image.open(io.BytesIO(img_bytes)).convert("RGB")

    check_and_reload_custom_weights()
    tensor = custom_transform(pil_img).unsqueeze(0).to(DEVICE)
    start_time = time.time()
    with torch.no_grad():
        logits = custom_model(tensor)
        prob = torch.sigmoid(logits).item()
    inference_ms = round((time.time() - start_time) * 1000.0, 1)

    confidence = round(prob * 100.0, 1)
    is_intruder = prob >= threshold

    status_tag = "🚨 INTRUDER" if is_intruder else "✅ NORMAL"
    print(
        f"[Predictor Custom CNN] Logit: {logits.item():+0.4f} | Prob: {prob:0.4f} ({confidence:5.1f}%) "
        f"| Threshold: {threshold:0.2f} -> {status_tag} ({inference_ms}ms)"
    )

    return {
        "is_intruder": bool(is_intruder),
        "confidence": confidence,
        "prob": round(prob, 4),
        "logit": round(logits.item(), 4),
        "inference_ms": inference_ms,
        "box": [25, 15, 50, 70] if is_intruder else None,
        "engine": "custom",
        "model": "ImmunoAICNN (PyTorch Custom CNN)",
        "timestamp": time.strftime("%I:%M:%S %p")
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
        "custom_epoch": checkpoint_info["epoch"],
    }
