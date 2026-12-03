# Step 2 Training Guide — `immunoai_activity_colab.ipynb` (4-Class Activity Recognition)

**Notebook Location:** `/home/mohsin/Desktop/IDL Code/immunoai_activity_colab.ipynb`  
**Total Cells:** 15 (8 Markdown headers, 7 Code cells)  
**Classes:** `Walking` (Normal — No Alert/Snapshot) | `Running`, `Crouching/Hiding`, `Fallen` (Threat — Alert + Snapshot)  
**Output Weights:** `immunoai_activity.pth` -> place at `server/ai_service/saved_model/immunoai_activity.pth`

This document includes **every cell**, its **exact notebook cell number**, the **verbatim source code**, and a **line-by-line explanation**.

---

## Cell 0 (Markdown Header — 7 lines)

```markdown
# ImmunoAI Step 2 — Activity Monitoring Training Notebook (Colab T4)

- **Architecture:** `ImmunoAIActivityNet` (Custom `ImmunoAICNN` Backbone + Box Geometry + 2-Layer BiGRU + Temporal Attention)
- **Zero External Pretrained Weights:** Initializes `stage1..stage5` directly from **your own** Step 1 `immunoai_model.pth`
- **4 Target Classes:** `Walking` (Normal — No Alert) vs `Running`, `Crouching/Hiding`, `Fallen` (Alert + Snapshot Capture)
- **Datasets:** HMDB51 (`walk`, `run`, `pick`, `sit`, `fall_floor`) + HuggingFace CCTV Fall & Posture (`yhqs06/fall-detection-posture-classification`)
- **Output:** Saves `immunoai_activity.pth` to Google Drive & downloads it -> place at `server/ai_service/saved_model/immunoai_activity.pth`
```

## Cell 1 (Markdown Header — 1 line)

```markdown
### CELL 1: CONFIGURATION, GPU & GOOGLE DRIVE SETUP
```

## Cell 2 (Code — `immunoai_activity_colab.ipynb` Cell 2, `L001–L036`)

**What this cell does (`L001–L036`):**
- `L001–L008`: Configures Step 2 hyperparameters: `SAVE_TO_DRIVE = True`, temporal window `SEQ_LEN = 5` frames (`~2.5s` at 2 FPS), `CROP_SIZE = 128` (`128x128` person crops), `NUM_EPOCHS = 30`, `PATIENCE = 8`, `BATCH_SIZE = 64`, `MAX_CLIPS_CLASS = 1800` balanced cap per class, and `STEP1_CKPT_PATH = None` (auto-detect).
- `L010–L024`: Checks GPU with `nvidia-smi`, enables CUDA + `cudnn.benchmark = True`, or warns and falls back to CPU.
- `L026–L036`: Mounts Google Drive (if `SAVE_TO_DRIVE`) and creates `/content/drive/MyDrive/ImmunoAICNN_Checkpoints`.

```python
SAVE_TO_DRIVE   = True     # Saves checkpoints & final immunoai_activity.pth to Google Drive
SEQ_LEN         = 5        # Temporal window (5 frames ~= 2.5s at 2 FPS live stream)
CROP_SIZE       = 128      # Person crop size (128x128 keeps T4 fast & multi-person friendly)
NUM_EPOCHS      = 30
PATIENCE        = 8
BATCH_SIZE      = 64
MAX_CLIPS_CLASS = 1800     # Balanced cap per class so training stays ~10-18 mins on T4
STEP1_CKPT_PATH = None     # Leave None to auto-detect from Drive or prompt upload in Cell 2

import subprocess, shutil
from pathlib import Path
import torch

gpu_check = subprocess.run(["nvidia-smi"], capture_output=True, text=True)
print(gpu_check.stdout if gpu_check.returncode == 0 else "nvidia-smi not found")

if torch.cuda.is_available():
    props = torch.cuda.get_device_properties(0)
    print(f"GPU: {props.name} ({props.total_memory / 1024**3:.1f} GB VRAM)")
    DEVICE = torch.device("cuda")
    torch.backends.cudnn.benchmark = True
else:
    print("WARNING: No GPU found! Switch Runtime -> T4 GPU.")
    DEVICE = torch.device("cpu")

DRIVE_CKPT_DIR = None
if SAVE_TO_DRIVE:
    try:
        from google.colab import drive
        drive.mount("/content/drive", force_remount=False)
        DRIVE_CKPT_DIR = Path("/content/drive/MyDrive/ImmunoAICNN_Checkpoints")
        DRIVE_CKPT_DIR.mkdir(parents=True, exist_ok=True)
        print(f"Google Drive mounted -> {DRIVE_CKPT_DIR}")
    except Exception as e:
        print(f"Drive mount skipped ({e}). Will save locally in /content.")
        DRIVE_CKPT_DIR = None
```

---

## Cell 3 (Markdown Header — 1 line)

```markdown
### CELL 2: INSTALL DEPENDENCIES & LOAD STEP 1 MODEL (immunoai_model.pth)
```

## Cell 4 (Code — `immunoai_activity_colab.ipynb` Cell 4, `L001–L033`)

**What this cell does (`L001–L033`):**
- `L001–L007`: Installs system tools (`unrar` for HMDB51 `.rar` extraction, `aria2`) and Python dependencies (`tqdm`, `matplotlib`, `Pillow`, `opencv-python-headless`, `huggingface_hub`, `scikit-learn`).
- `L009–L023`: Searches candidate paths (`STEP1_CKPT_PATH`, Drive `immunoai_model_best.pth` / `immunoai_model.pth`, `/content/immunoai_model.pth`) to locate your trained Step 1 model.
- `L024–L033`: If not found on Drive or `/content`, opens a Colab file-upload dialog (`colab_files.upload()`), raises if canceled, and prints the resolved `STEP1_WEIGHTS` path.

```python
import subprocess
from pathlib import Path

subprocess.run(["apt-get", "update", "-qq"], check=False)
subprocess.run(["apt-get", "install", "-y", "-qq", "unrar", "aria2"], check=False)
subprocess.run(["pip", "install", "-q", "tqdm", "matplotlib", "Pillow", "opencv-python-headless", "huggingface_hub", "scikit-learn"], check=True)
print("Dependencies ready.")

# Locate Step 1 COCO model weights (checks Drive first, then /content, else prompts browser upload)
step1_candidates = []
if STEP1_CKPT_PATH:
    step1_candidates.append(Path(STEP1_CKPT_PATH))
if DRIVE_CKPT_DIR is not None:
    step1_candidates.extend([
        DRIVE_CKPT_DIR / "immunoai_model_best.pth",
        DRIVE_CKPT_DIR / "immunoai_model.pth",
    ])
step1_candidates.extend([
    Path("/content/immunoai_model.pth"),
    Path("/content/immunoai_model_best.pth"),
])

STEP1_WEIGHTS = next((p for p in step1_candidates if p and p.exists()), None)
if STEP1_WEIGHTS is None:
    from google.colab import files as colab_files
    print("Upload your Step 1 'immunoai_model.pth' file:")
    uploaded = colab_files.upload()
    if not uploaded:
        raise RuntimeError("Step 1 immunoai_model.pth is required to crop people & initialize backbone.")
    fname = next(iter(uploaded.keys()))
    STEP1_WEIGHTS = Path("/content") / fname if (Path("/content") / fname).exists() else Path(fname)

print(f"Using Step 1 weights: {STEP1_WEIGHTS}")
```

---

## Cell 5 (Markdown Header — 1 line)

```markdown
### CELL 3: DOWNLOAD HMDB51 & CCTV FALL/POSTURE DATASETS
```

## Cell 6 (Code — `immunoai_activity_colab.ipynb` Cell 6, `L001–L053`)

**What this cell does (`L001–L053`):**
- `L005–L009`: Creates `/content/activity_raw/hmdb51` and `/content/activity_raw/cctv_fall`.
- `L011–L037`: Downloads `hmdb51_org.rar` (~2 GB) from HuggingFace mirror (`Serrelab/hmdb51`) using 16-connection `aria2c`, selectively extracts ONLY the 5 relevant action archives (`walk`, `run`, `fall_floor`, `pick`, `sit`), unpacks `.avi` clips, deletes intermediate `.rar` archives to save disk space, and prints clip counts per folder.
- `L039–L053`: Uses `huggingface_hub.snapshot_download` to fetch `yhqs06/fall-detection-posture-classification` (filtering to `train/labels/*.csv`, `valid/labels/*.csv`, `train/*.mp4`, `valid/*.mp4`, `train/pose/*.jpg`) so CCTV surveillance camera angles, falls, crouching, and bending postures are thoroughly represented.

```python
import os, shutil, subprocess
from pathlib import Path
from huggingface_hub import snapshot_download

DATA_ROOT = Path("/content/activity_raw")
HMDB_DIR  = DATA_ROOT / "hmdb51"
CCTV_DIR  = DATA_ROOT / "cctv_fall"
HMDB_DIR.mkdir(parents=True, exist_ok=True)
CCTV_DIR.mkdir(parents=True, exist_ok=True)

# 1. Download HMDB51 archive (~2 GB) from HuggingFace mirror (no API key required)
HMDB_RAR = DATA_ROOT / "hmdb51_org.rar"
HMDB_URL = "https://huggingface.co/datasets/Serrelab/hmdb51/resolve/main/hmdb51_org.rar"
NEEDED_CLASSES = ["walk", "run", "fall_floor", "pick", "sit"]

if not all((HMDB_DIR / cls).exists() for cls in NEEDED_CLASSES):
    if not HMDB_RAR.exists():
        print("Downloading HMDB51 (~2 GB)...")
        if shutil.which("aria2c"):
            subprocess.run(["aria2c", "-x", "16", "-s", "16", "-k", "1M", "-c", "-d", str(DATA_ROOT), "-o", HMDB_RAR.name, HMDB_URL], check=True)
        else:
            subprocess.run(["wget", "-c", "-O", str(HMDB_RAR), HMDB_URL], check=True)

    print("Extracting selected HMDB51 classes (walk, run, fall_floor, pick, sit)...")
    for cls in NEEDED_CLASSES:
        subprocess.run(["unrar", "x", "-o+", str(HMDB_RAR), f"{cls}.rar", str(HMDB_DIR) + "/"], check=False)
        inner_rar = HMDB_DIR / f"{cls}.rar"
        if inner_rar.exists():
            subprocess.run(["unrar", "x", "-o+", str(inner_rar), str(HMDB_DIR) + "/"], check=True)
            inner_rar.unlink(missing_ok=True)
    HMDB_RAR.unlink(missing_ok=True)
else:
    print("[Skip] HMDB51 target classes already extracted.")

for cls in NEEDED_CLASSES:
    n_vids = len(list((HMDB_DIR / cls).glob("*.avi")))
    print(f"  HMDB51/{cls:12s}: {n_vids} video clips")

# 2. Download Surveillance Fall & Posture videos + labels + static pose crops from HuggingFace
print("\nDownloading CCTV Fall & Posture dataset from HuggingFace...")
snapshot_download(
    repo_id="yhqs06/fall-detection-posture-classification",
    repo_type="dataset",
    local_dir=str(CCTV_DIR),
    allow_patterns=[
        "train/labels/*.csv",
        "valid/labels/*.csv",
        "train/*.mp4",
        "valid/*.mp4",
        "train/pose/*.jpg",
    ],
)
print(f"CCTV dataset ready at {CCTV_DIR}")
```

---

## Cell 7 (Markdown Header — 1 line)

```markdown
### CELL 4: ImmunoAICNN v3 & ImmunoAIActivityNet ARCHITECTURES
```

## Cell 8 (Code — `immunoai_activity_colab.ipynb` Cell 8, `L001–L199`)

**What this cell does (`L001–L199`):**
Matches `server/ai_service/mini_server/model.py` identically for `strict=True` deployment compatibility:
- `L007–L013`: Defines `ACTIVITY_CLASSES = ["Walking", "Running", "Crouching/Hiding", "Fallen"]` and `CLASS_TO_IDX`.
- `L016–L152`: Defines Step 1 detector (`ConvBNSiLU`, `ResidualBottleneck`, `C2fBlock`, `SPPFBlock`, `ImmunoAICNN`, `nms_xyxy`, `decode_detections`) so Cell 10 can run your Step 1 detector directly on raw videos to extract realistic person crops.
- `L155–L197` (`ImmunoAIActivityNet`):
  - `L159–L165`: Identical `stage1..stage5`, `avg_pool`, `max_pool` backbone to Step 1 so Step 1 CNN weights transfer directly (`stage1..5` -> `1024`-dim visual vector).
  - `L166` (`geom_proj`): Encodes 4D box geometry `[bw_n, bh_n, aspect_ratio/3, cy_n]` (`4 -> 32 -> 64`) so posture width/height/floor height reinforces visual cues.
  - `L167` (`frame_proj`): Fuses visual (`1024`) + geometry (`64`) -> `Dropout(0.3) -> Linear(1088, 256) -> SiLU`.
  - `L168` (`temporal_gru`): 2-layer bidirectional GRU (`hidden_size=192`, `384`-dim output, `dropout=0.25`) modeling motion across `T=5` frames.
  - `L169–L170` (`attn`, `head`): Temporal attention layer weighting key timesteps + classifier (`384 -> 128 -> 4`).
  - `L185–L197` (`encode_frames`, `forward`): Flattens `[B, T, 3, 128, 128]` crops, encodes all frames in parallel, runs BiGRU + temporal softmax pooling, and outputs `[B, 4]` logits.

```python
# EXACT copy of server/ai_service/mini_server/model.py
# Ensures strict=True weight loading for both Step 1 detector and Step 2 activity classifier.

import torch
import torch.nn as nn

ACTIVITY_CLASSES = [
    "Walking",
    "Running",
    "Crouching/Hiding",
    "Fallen",
]
CLASS_TO_IDX = {name: i for i, name in enumerate(ACTIVITY_CLASSES)}


class ConvBNSiLU(nn.Module):
    def __init__(self, in_ch: int, out_ch: int, kernel_size: int = 3, stride: int = 1, padding: int = 1):
        super().__init__()
        self.conv = nn.Conv2d(in_ch, out_ch, kernel_size=kernel_size, stride=stride, padding=padding, bias=False)
        self.bn = nn.BatchNorm2d(out_ch)
        self.act = nn.SiLU(inplace=True)

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        return self.act(self.bn(self.conv(x)))


class ResidualBottleneck(nn.Module):
    def __init__(self, channels: int, shortcut: bool = True):
        super().__init__()
        mid_ch = channels // 2
        self.cv1 = ConvBNSiLU(channels, mid_ch, kernel_size=1, stride=1, padding=0)
        self.cv2 = ConvBNSiLU(mid_ch, channels, kernel_size=3, stride=1, padding=1)
        self.add = shortcut

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        return x + self.cv2(self.cv1(x)) if self.add else self.cv2(self.cv1(x))


class C2fBlock(nn.Module):
    def __init__(self, in_ch: int, out_ch: int, n: int = 1):
        super().__init__()
        self.c = in_ch // 2
        self.cv1 = ConvBNSiLU(in_ch, 2 * self.c, kernel_size=1, stride=1, padding=0)
        self.cv2 = ConvBNSiLU((2 + n) * self.c, out_ch, kernel_size=1, stride=1, padding=0)
        self.bottlenecks = nn.ModuleList([ResidualBottleneck(self.c) for _ in range(n)])

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        y = list(self.cv1(x).chunk(2, 1))
        for b in self.bottlenecks:
            y.append(b(y[-1]))
        return self.cv2(torch.cat(y, 1))


class SPPFBlock(nn.Module):
    def __init__(self, in_ch: int, out_ch: int, k: int = 5):
        super().__init__()
        mid_ch = in_ch // 2
        self.cv1 = ConvBNSiLU(in_ch, mid_ch, kernel_size=1, stride=1, padding=0)
        self.cv2 = ConvBNSiLU(mid_ch * 4, out_ch, kernel_size=1, stride=1, padding=0)
        self.m = nn.MaxPool2d(kernel_size=k, stride=1, padding=k // 2)

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        x = self.cv1(x)
        y1 = self.m(x)
        y2 = self.m(y1)
        y3 = self.m(y2)
        return self.cv2(torch.cat([x, y1, y2, y3], 1))


class ImmunoAICNN(nn.Module):
    def __init__(self, num_classes: int = 1):
        super().__init__()
        self.stage1 = ConvBNSiLU(3, 32, kernel_size=3, stride=2, padding=1)
        self.stage2 = nn.Sequential(ConvBNSiLU(32, 64, kernel_size=3, stride=2, padding=1), C2fBlock(64, 64, n=1))
        self.stage3 = nn.Sequential(ConvBNSiLU(64, 128, kernel_size=3, stride=2, padding=1), C2fBlock(128, 128, n=2))
        self.stage4 = nn.Sequential(ConvBNSiLU(128, 256, kernel_size=3, stride=2, padding=1), C2fBlock(256, 256, n=2))
        self.stage5 = nn.Sequential(ConvBNSiLU(256, 512, kernel_size=3, stride=2, padding=1), SPPFBlock(512, 512, k=5))
        self.avg_pool = nn.AdaptiveAvgPool2d((1, 1))
        self.max_pool = nn.AdaptiveMaxPool2d((1, 1))
        self.classifier = nn.Sequential(
            nn.Flatten(), nn.Dropout(p=0.35), nn.Linear(512 * 2, 128),
            nn.SiLU(inplace=True), nn.Dropout(p=0.2), nn.Linear(128, num_classes)
        )
        self.detect_head = nn.Sequential(
            ConvBNSiLU(512, 256, kernel_size=3, stride=1, padding=1),
            ConvBNSiLU(256, 128, kernel_size=3, stride=1, padding=1),
            nn.Conv2d(128, 5, kernel_size=1, stride=1, padding=0)
        )

    def forward(self, x: torch.Tensor, return_detections: bool = False):
        x5 = self.stage5(self.stage4(self.stage3(self.stage2(self.stage1(x)))))
        pooled = torch.cat([self.avg_pool(x5), self.max_pool(x5)], dim=1)
        logits = self.classifier(pooled)
        if return_detections:
            return logits, self.detect_head(x5)
        return logits


def nms_xyxy(boxes: torch.Tensor, scores: torch.Tensor, iou_threshold: float = 0.45) -> torch.Tensor:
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


def decode_detections(det_grid: torch.Tensor, score_thresh: float = 0.35, iou_thresh: float = 0.45, max_boxes: int = 5, min_fallback_score: float = 0.15) -> list:
    if det_grid.dim() == 4:
        det_grid = det_grid[0]
    _, g_h, g_w = det_grid.shape
    device = det_grid.device
    obj_probs = torch.sigmoid(det_grid[0])
    gy = torch.arange(g_h, device=device, dtype=det_grid.dtype).unsqueeze(1).expand(g_h, g_w)
    gx = torch.arange(g_w, device=device, dtype=det_grid.dtype).unsqueeze(0).expand(g_h, g_w)
    cx = (gx + torch.sigmoid(det_grid[1])) / float(g_w)
    cy = (gy + torch.sigmoid(det_grid[2])) / float(g_h)
    bw = torch.sigmoid(det_grid[3])
    bh = torch.sigmoid(det_grid[4])
    x1, y1 = (cx - bw * 0.5).clamp(0.0, 1.0), (cy - bh * 0.5).clamp(0.0, 1.0)
    x2, y2 = (cx + bw * 0.5).clamp(0.0, 1.0), (cy + bh * 0.5).clamp(0.0, 1.0)
    scores_flat = obj_probs.reshape(-1)
    boxes_flat = torch.stack([x1, y1, x2, y2], dim=-1).reshape(-1, 4)
    mask = scores_flat >= score_thresh
    if not mask.any():
        best_idx = int(scores_flat.argmax().item())
        best_score = float(scores_flat[best_idx].item())
        if best_score < min_fallback_score:
            return []
        bx1, by1, bx2, by2 = boxes_flat[best_idx].tolist()
        return [{"box": [round(bx1 * 100, 1), round(by1 * 100, 1), round(max(1.0, (bx2 - bx1) * 100), 1), round(max(1.0, (by2 - by1) * 100), 1)], "score": best_score}]
    cand_boxes, cand_scores = boxes_flat[mask], scores_flat[mask]
    keep = nms_xyxy(cand_boxes, cand_scores, iou_threshold=iou_thresh)[:max_boxes]
    results = []
    for idx in keep.tolist():
        bx1, by1, bx2, by2 = cand_boxes[idx].tolist()
        results.append({"box": [round(bx1 * 100, 1), round(by1 * 100, 1), round((bx2 - bx1) * 100, 1), round((by2 - by1) * 100, 1)], "score": float(cand_scores[idx].item())})
    return results


class ImmunoAIActivityNet(nn.Module):
    def __init__(self, num_classes: int = len(ACTIVITY_CLASSES)):
        super().__init__()
        self.num_classes = num_classes
        self.stage1 = ConvBNSiLU(3, 32, kernel_size=3, stride=2, padding=1)
        self.stage2 = nn.Sequential(ConvBNSiLU(32, 64, kernel_size=3, stride=2, padding=1), C2fBlock(64, 64, n=1))
        self.stage3 = nn.Sequential(ConvBNSiLU(64, 128, kernel_size=3, stride=2, padding=1), C2fBlock(128, 128, n=2))
        self.stage4 = nn.Sequential(ConvBNSiLU(128, 256, kernel_size=3, stride=2, padding=1), C2fBlock(256, 256, n=2))
        self.stage5 = nn.Sequential(ConvBNSiLU(256, 512, kernel_size=3, stride=2, padding=1), SPPFBlock(512, 512, k=5))
        self.avg_pool = nn.AdaptiveAvgPool2d((1, 1))
        self.max_pool = nn.AdaptiveMaxPool2d((1, 1))
        self.geom_proj = nn.Sequential(nn.Linear(4, 32), nn.SiLU(inplace=True), nn.Linear(32, 64), nn.SiLU(inplace=True))
        self.frame_proj = nn.Sequential(nn.Dropout(p=0.3), nn.Linear(512 * 2 + 64, 256), nn.SiLU(inplace=True))
        self.temporal_gru = nn.GRU(input_size=256, hidden_size=192, num_layers=2, batch_first=True, bidirectional=True, dropout=0.25)
        self.attn = nn.Sequential(nn.Linear(384, 64), nn.Tanh(), nn.Linear(64, 1))
        self.head = nn.Sequential(nn.Dropout(p=0.35), nn.Linear(384, 128), nn.SiLU(inplace=True), nn.Dropout(p=0.2), nn.Linear(128, num_classes))
        self._initialize_weights()

    def _initialize_weights(self):
        for m in self.modules():
            if isinstance(m, nn.Conv2d):
                nn.init.kaiming_normal_(m.weight, mode="fan_out", nonlinearity="relu")
            elif isinstance(m, nn.BatchNorm2d):
                nn.init.constant_(m.weight, 1.0)
                nn.init.constant_(m.bias, 0.0)
            elif isinstance(m, nn.Linear):
                nn.init.kaiming_uniform_(m.weight, nonlinearity="relu")
                if m.bias is not None:
                    nn.init.constant_(m.bias, 0.0)

    def encode_frames(self, frames: torch.Tensor) -> torch.Tensor:
        x = self.stage5(self.stage4(self.stage3(self.stage2(self.stage1(frames)))))
        return torch.cat([self.avg_pool(x), self.max_pool(x)], dim=1).flatten(1)

    def forward(self, frames: torch.Tensor, box_geom: torch.Tensor) -> torch.Tensor:
        b, t, c, h, w = frames.shape
        vis_feat = self.encode_frames(frames.reshape(b * t, c, h, w))
        geom_feat = self.geom_proj(box_geom.reshape(b * t, -1))
        fused = self.frame_proj(torch.cat([vis_feat, geom_feat], dim=1)).reshape(b, t, -1)
        gru_out, _ = self.temporal_gru(fused)
        attn_w = torch.softmax(self.attn(gru_out), dim=1)
        context = (gru_out * attn_w).sum(dim=1)
        return self.head(context)

print("Architectures loaded cleanly.")
```

---

## Cell 9 (Markdown Header — 1 line)

```markdown
### CELL 5: EXTRACT T=5 PERSON-CROP SEQUENCES USING STEP 1 MODEL
```

## Cell 10 (Code — `immunoai_activity_colab.ipynb` Cell 10, `L001–L198`)

**What this cell does (`L001–L198`):**
Uses **your own Step 1 model** to automatically extract training sequences with zero clip-level train/val leakage:
- `L014–L023`: Loads `STEP1_WEIGHTS` into `ImmunoAICNN` (`strict=True`, `eval()`).
- `L026–L042` (`detect_person_boxes_batch`): Batches video RGB frames at `224x224` through Step 1 `detector` and decodes the top person box per frame.
- `L045–L059` (`crop_and_geom_np`): Exact NumPy/OpenCV match to `predictor.py`'s `_extract_person_crop_and_geom`—adds 10% box padding, resizes crop to `128x128` `CHW uint8`, and computes normalized `[bw_n, bh_n, ar_n, cy_n]`.
- `L062–L082` (`sample_video_segments`): Reads optional `[t_start, t_end]` windows at `target_fps` (`3.0–3.5 FPS`) into RGB frame lists.
- `L085–L111` (`frames_to_sequences`): Detects person boxes across frames (carrying `last_box` over brief misses), left/end-pads clips shorter than `5` frames, and slides a `T=5` window (`stride=3`) producing `(crops [5, 3, 128, 128], geoms [5, 4], label_idx, split)`.
- `L114–L134`: Splits HMDB51 videos cleanly by file (15% clips -> `val`, 85% -> `train`), mapping `walk->Walking`, `run->Running`, `pick+sit->Crouching/Hiding`, `fall_floor->Fallen`.
- `L136–L160`: Reads CCTV `train/labels/*.csv` and `valid/labels/*.csv`, mapping `is_fall/lie/fall` -> `Fallen` and `sit` -> `Crouching/Hiding`.
- `L162–L177`: Appends static posture JPEGs (`CCTV_DIR/train/pose/*.jpg`) (`fall/lie/lying` -> `Fallen`, `squat/bend` -> `Crouching/Hiding`) into `train_seqs` only.
- `L180–L198` (`balance_sequences`): Caps `train_seqs` at `1800` per class and `val_seqs` at `400` per class, then prints class distributions.

```python
# Runs YOUR Step 1 COCO detector over HMDB51 + CCTV Fall videos to pre-extract
# [5, 3, 128, 128] uint8 person-crop sequences + [5, 4] box geometry.
# Splits strictly by source video clip (zero clip leakage between train and val).

import csv, random
import cv2
import numpy as np
from PIL import Image
from tqdm.auto import tqdm
import torchvision.transforms.functional as TF

random.seed(42)

IMAGENET_MEAN = torch.tensor([0.485, 0.456, 0.406], device=DEVICE).view(1, 3, 1, 1)
IMAGENET_STD  = torch.tensor([0.229, 0.224, 0.225], device=DEVICE).view(1, 3, 1, 1)

# Load Step 1 detector
step1_ckpt = torch.load(str(STEP1_WEIGHTS), map_location=DEVICE)
step1_sd = step1_ckpt.get("model_state_dict") or step1_ckpt.get("state_dict") or step1_ckpt
detector = ImmunoAICNN(num_classes=1).to(DEVICE)
detector.load_state_dict(step1_sd, strict=True)
detector.eval()
print(f"Step 1 detector loaded for sequence extraction.")


@torch.no_grad()
def detect_person_boxes_batch(rgb_frames: list) -> list:
    """Runs batched Step 1 inference on RGB numpy frames -> best [bx, by, bw, bh] pct per frame."""
    if not rgb_frames:
        return []
    tensors = []
    for fr in rgb_frames:
        resized = cv2.resize(fr, (224, 224), interpolation=cv2.INTER_LINEAR)
        tensors.append(torch.from_numpy(resized).permute(2, 0, 1))
    batch = torch.stack(tensors, dim=0).to(DEVICE).float() / 255.0
    batch = (batch - IMAGENET_MEAN) / IMAGENET_STD
    _, det_grid = detector(batch, return_detections=True)
    boxes_out = []
    for i in range(det_grid.size(0)):
        dets = decode_detections(det_grid[i], score_thresh=0.25, iou_thresh=0.45, min_fallback_score=0.12)
        boxes_out.append(dets[0]["box"] if dets else None)
    return boxes_out


def crop_and_geom_np(rgb_frame: np.ndarray, box_pct: list) -> tuple[np.ndarray, list]:
    """Matches predictor.py _extract_person_crop_and_geom exactly."""
    h, w, _ = rgb_frame.shape
    bx, by, bw, bh = box_pct
    pad_w, pad_h = bw * 0.10, bh * 0.10
    x1 = max(0, int(round(max(0.0, bx - pad_w) / 100.0 * w)))
    y1 = max(0, int(round(max(0.0, by - pad_h) / 100.0 * h)))
    x2 = min(w, max(x1 + 8, int(round(min(100.0, bx + bw + pad_w) / 100.0 * w))))
    y2 = min(h, max(y1 + 8, int(round(min(100.0, by + bh + pad_h) / 100.0 * h))))
    crop = cv2.resize(rgb_frame[y1:y2, x1:x2], (CROP_SIZE, CROP_SIZE), interpolation=cv2.INTER_LINEAR)
    bw_n = max(0.01, min(1.0, bw / 100.0))
    bh_n = max(0.01, min(1.0, bh / 100.0))
    ar_n = max(0.0, min(1.0, (bw_n / bh_n) / 3.0))
    cy_n = max(0.0, min(1.0, (by + bh * 0.5) / 100.0))
    return np.transpose(crop, (2, 0, 1)).astype(np.uint8), [bw_n, bh_n, ar_n, cy_n]


def sample_video_segments(video_path: Path, t_start=None, t_end=None, target_fps: float = 3.0, max_frames: int = 30):
    cap = cv2.VideoCapture(str(video_path))
    if not cap.isOpened():
        return []
    fps = cap.get(cv2.CAP_PROP_FPS) or 25.0
    total_frames = int(cap.get(cv2.CAP_PROP_FRAME_COUNT) or 0)
    f_start = int(max(0, (t_start * fps))) if t_start is not None else 0
    f_end   = int(min(total_frames - 1, (t_end * fps))) if t_end is not None and total_frames > 0 else max(0, total_frames - 1)
    step = max(1, int(round(fps / target_fps)))
    frames = []
    cap.set(cv2.CAP_PROP_POS_FRAMES, f_start)
    idx = f_start
    while idx <= f_end and len(frames) < max_frames:
        ok, bgr = cap.read()
        if not ok:
            break
        if (idx - f_start) % step == 0:
            frames.append(cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB))
        idx += 1
    cap.release()
    return frames


def frames_to_sequences(rgb_frames: list, label_idx: int, split: str, stride: int = 3):
    """Detects person boxes and extracts T=5 temporal sequences."""
    if len(rgb_frames) < 2:
        return []
    boxes = detect_person_boxes_batch(rgb_frames)
    last_box = [15.0, 10.0, 70.0, 80.0]
    crops, geoms = [], []
    for fr, b in zip(rgb_frames, boxes):
        use_box = b if b is not None else last_box
        last_box = use_box
        c_arr, g_arr = crop_and_geom_np(fr, use_box)
        crops.append(c_arr)
        geoms.append(g_arr)

    while len(crops) < SEQ_LEN:
        crops.append(crops[-1])
        geoms.append(geoms[-1])

    seqs = []
    for start in range(0, len(crops) - SEQ_LEN + 1, stride):
        seqs.append((
            np.stack(crops[start : start + SEQ_LEN], axis=0),               # [5, 3, 128, 128] uint8
            np.array(geoms[start : start + SEQ_LEN], dtype=np.float32),     # [5, 4]
            label_idx,
            split,
        ))
    return seqs


# Gather all raw video clips & segments
HMDB_MAP = {
    "walk": CLASS_TO_IDX["Walking"],
    "run": CLASS_TO_IDX["Running"],
    "pick": CLASS_TO_IDX["Crouching/Hiding"],
    "sit": CLASS_TO_IDX["Crouching/Hiding"],
    "fall_floor": CLASS_TO_IDX["Fallen"],
}

train_seqs, val_seqs = [], []

print("Extracting HMDB51 sequences...")
for folder, cls_idx in HMDB_MAP.items():
    vids = sorted((HMDB_DIR / folder).glob("*.avi"))
    random.shuffle(vids)
    n_val = max(1, int(len(vids) * 0.15))
    for i, vp in enumerate(tqdm(vids, desc=f"  HMDB/{folder}", leave=False, ncols=85)):
        split = "val" if i < n_val else "train"
        frs = sample_video_segments(vp, target_fps=3.5, max_frames=20)
        seqs = frames_to_sequences(frs, cls_idx, split, stride=3)
        (val_seqs if split == "val" else train_seqs).extend(seqs)

print("Extracting CCTV Fall & Posture sequences + static pose crops...")
for split_dir, split_name in [(CCTV_DIR / "train", "train"), (CCTV_DIR / "valid", "val")]:
    lbl_dir = split_dir / "labels"
    if not lbl_dir.exists():
        continue
    for csv_path in sorted(lbl_dir.glob("*.csv")):
        vid_name = csv_path.stem + ".mp4"
        vid_path = split_dir / vid_name
        if not vid_path.exists():
            continue
        with open(csv_path, "r") as f:
            reader = csv.DictReader(f)
            for row in reader:
                act_raw = (row.get("action") or "").lower()
                is_fall = str(row.get("is_fall", "")).lower() == "true"
                if is_fall or "lie" in act_raw or "fall" in act_raw:
                    cls_idx = CLASS_TO_IDX["Fallen"]
                elif "sit" in act_raw:
                    cls_idx = CLASS_TO_IDX["Crouching/Hiding"]
                else:
                    continue
                t0, t1 = float(row["start_time"]), float(row["end_time"]) + 1.0
                frs = sample_video_segments(vid_path, t_start=t0, t_end=t1, target_fps=3.0, max_frames=18)
                seqs = frames_to_sequences(frs, cls_idx, split_name, stride=3)
                (val_seqs if split_name == "val" else train_seqs).extend(seqs)

# Static CCTV pose images for Fallen & Crouching/Hiding (train split only)
pose_dir = CCTV_DIR / "train" / "pose"
if pose_dir.exists():
    for jpg in sorted(pose_dir.glob("*.jpg")):
        nm = jpg.name.lower()
        if any(k in nm for k in ["fall", "lie", "lying"]):
            cls_idx = CLASS_TO_IDX["Fallen"]
        elif any(k in nm for k in ["squat", "bend"]):
            cls_idx = CLASS_TO_IDX["Crouching/Hiding"]
        else:
            continue
        bgr = cv2.imread(str(jpg))
        if bgr is None:
            continue
        rgb = cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB)
        train_seqs.extend(frames_to_sequences([rgb] * SEQ_LEN, cls_idx, "train", stride=1))


def balance_sequences(seq_list, max_per_class):
    by_cls = {i: [] for i in range(len(ACTIVITY_CLASSES))}
    for s in seq_list:
        by_cls[s[2]].append(s)
    balanced = []
    for i, items in by_cls.items():
        random.shuffle(items)
        kept = items[:max_per_class] if max_per_class else items
        balanced.extend(kept)
        print(f"    {ACTIVITY_CLASSES[i]:18s}: {len(kept)} sequences (raw {len(items)})")
    random.shuffle(balanced)
    return balanced


print("\nTrain class distribution:")
train_seqs = balance_sequences(train_seqs, MAX_CLIPS_CLASS)
print("Val class distribution:")
val_seqs = balance_sequences(val_seqs, max_per_class=400)
print(f"\nTotal Train: {len(train_seqs):,} | Total Val: {len(val_seqs):,}")
```

---

## Cell 11 (Markdown Header — 1 line)

```markdown
### CELL 6: DATASET, TRAINING LOOP & DRIVE BACKUP
```

## Cell 12 (Code — `immunoai_activity_colab.ipynb` Cell 12, `L001–L165`)

**What this cell does (`L001–L165`):**
- `L006–L022` (`ActivitySequenceDataset`): Returns `[5, 3, 128, 128]` `uint8` tensors + `[5, 4]` geometry; during training, applies a 50% consistent horizontal flip (`torch.flip(..., dims=[3])`) across all 5 frames simultaneously.
- `L025–L040`: Builds GPU `transforms.v2` pipelines (`gpu_seq_train_tf`, `gpu_seq_val_tf`) and `DataLoader`s (`BATCH_SIZE = 64`).
- `L043–L046`: Transfers `stage1..stage5` weights from your Step 1 `step1_sd` directly into `ImmunoAIActivityNet` (`strict=False` skips classifier/detect_head).
- `L049–L051` (**Phase 1 Freeze**): Freezes `stage1..stage3` for Epochs 1–6 so the randomly initialized BiGRU, attention, and heads warm up smoothly without corrupting Step 1 spatial filters.
- `L054–L061`: Computes inverse-frequency class weights (`cls_weights`), configures `CrossEntropyLoss(weight=cls_weights, label_smoothing=0.05)`, `AdamW(lr=1e-3)`, `CosineAnnealingLR`, and AMP `GradScaler`.
- `L076–L165`:
  - `L080–L088` (**Phase 2 Unfreeze at Epoch 7**): Unfreezes `stage1..stage3` with differential learning rates (`1e-4` for early spatial layers, `4e-4` for upper layers + BiGRU/head) and a fresh cosine schedule.
  - `L090–L133`: Runs AMP train & val passes, logging train/val accuracy & loss.
  - `L135–L163`: Saves best checkpoint (`immunoai_activity.pth` + Google Drive backup) whenever `va_acc` improves, using `PATIENCE = 8` (gated behind `epoch >= 12` so Phase 2 always trains at least 6 epochs).

```python
import time, math, shutil
from pathlib import Path
from torch.utils.data import Dataset, DataLoader
import torchvision.transforms.v2 as T2

class ActivitySequenceDataset(Dataset):
    def __init__(self, seqs, augment=False):
        self.seqs = seqs
        self.augment = augment

    def __len__(self):
        return len(self.seqs)

    def __getitem__(self, idx):
        crops, geoms, label, _ = self.seqs[idx]
        frames_t = torch.from_numpy(crops.copy())         # [5, 3, 128, 128] uint8
        geoms_t  = torch.from_numpy(geoms.copy())         # [5, 4] float32

        if self.augment and random.random() < 0.5:
            frames_t = torch.flip(frames_t, dims=[3])     # Consistent horizontal flip across all 5 frames

        return frames_t, geoms_t, torch.tensor(label, dtype=torch.long)


gpu_seq_train_tf = T2.Compose([
    T2.ToDtype(torch.float32, scale=True),
    T2.ColorJitter(brightness=0.30, contrast=0.30, saturation=0.25, hue=0.05),
    T2.RandomGrayscale(p=0.08),
    T2.Normalize(mean=[0.485, 0.456, 0.406], std=[0.229, 0.224, 0.225]),
]).to(DEVICE)

gpu_seq_val_tf = T2.Compose([
    T2.ToDtype(torch.float32, scale=True),
    T2.Normalize(mean=[0.485, 0.456, 0.406], std=[0.229, 0.224, 0.225]),
]).to(DEVICE)

train_ds = ActivitySequenceDataset(train_seqs, augment=True)
val_ds   = ActivitySequenceDataset(val_seqs,   augment=False)
train_loader = DataLoader(train_ds, batch_size=BATCH_SIZE, shuffle=True,  num_workers=2, pin_memory=True)
val_loader   = DataLoader(val_ds,   batch_size=BATCH_SIZE, shuffle=False, num_workers=2, pin_memory=True)

# Build ImmunoAIActivityNet and initialize backbone stage1..stage5 from YOUR Step 1 immunoai_model.pth
act_model = ImmunoAIActivityNet(num_classes=len(ACTIVITY_CLASSES)).to(DEVICE)
backbone_keys = {k: v for k, v in step1_sd.items() if k.startswith(("stage1.", "stage2.", "stage3.", "stage4.", "stage5."))}
missing, unexpected = act_model.load_state_dict(backbone_keys, strict=False)
print(f"Transferred {len(backbone_keys)} custom Step 1 backbone tensors into ImmunoAIActivityNet.")

# Phase 1: freeze early stages (stage1..stage3) so BiGRU temporal head stabilizes cleanly
for name, p in act_model.named_parameters():
    if name.startswith(("stage1.", "stage2.", "stage3.")):
        p.requires_grad = False

# Class weights to handle any slight imbalance cleanly
cls_counts = torch.bincount(torch.tensor([s[2] for s in train_seqs]), minlength=len(ACTIVITY_CLASSES)).float()
cls_weights = (cls_counts.sum() / (len(ACTIVITY_CLASSES) * cls_counts.clamp(min=1.0))).to(DEVICE)
criterion = nn.CrossEntropyLoss(weight=cls_weights, label_smoothing=0.05)

optimizer = torch.optim.AdamW([p for p in act_model.parameters() if p.requires_grad], lr=1e-3, weight_decay=1e-4)
scheduler = torch.optim.lr_scheduler.CosineAnnealingLR(optimizer, T_max=NUM_EPOCHS, eta_min=5e-5)
use_amp = (DEVICE.type == "cuda")
scaler = torch.amp.GradScaler("cuda", enabled=use_amp)

ACT_CKPT_PATH = Path("/content/immunoai_activity.pth")
history = {"train_loss": [], "val_loss": [], "train_acc": [], "val_acc": []}
best_val_acc = 0.0
best_epoch = 0
no_improve = 0
t_start = time.time()


def fmt_duration(sec):
    m, s = divmod(int(round(sec)), 60)
    return f"{m}m {s:02d}s"


for epoch in range(1, NUM_EPOCHS + 1):
    t0 = time.time()

    # Phase 2 (Epoch 7): unfreeze stage1..3 at low LR for full end-to-end tuning
    if epoch == 7:
        for p in act_model.parameters():
            p.requires_grad = True
        optimizer = torch.optim.AdamW([
            {"params": [p for n, p in act_model.named_parameters() if n.startswith(("stage1.", "stage2.", "stage3."))], "lr": 1e-4},
            {"params": [p for n, p in act_model.named_parameters() if not n.startswith(("stage1.", "stage2.", "stage3."))], "lr": 4e-4},
        ], weight_decay=1e-4)
        scheduler = torch.optim.lr_scheduler.CosineAnnealingLR(optimizer, T_max=max(1, NUM_EPOCHS - 6), eta_min=2e-5)
        print("  [Phase 2] Unfroze full backbone for end-to-end spatio-temporal fine-tuning.")

    # --- Train ---
    act_model.train()
    tr_loss, tr_ok, tr_n = 0.0, 0, 0
    for fr_u8, gm, lbl in train_loader:
        fr = gpu_seq_train_tf(fr_u8.to(DEVICE, non_blocking=True))
        gm = gm.to(DEVICE, non_blocking=True)
        lbl = lbl.to(DEVICE, non_blocking=True)

        optimizer.zero_grad(set_to_none=True)
        with torch.amp.autocast("cuda", enabled=use_amp):
            out = act_model(fr, gm)
            loss = criterion(out, lbl)
        scaler.scale(loss).backward()
        scaler.unscale_(optimizer)
        torch.nn.utils.clip_grad_norm_(act_model.parameters(), 5.0)
        scaler.step(optimizer)
        scaler.update()

        tr_loss += loss.item() * lbl.size(0)
        tr_ok   += (out.argmax(dim=1) == lbl).sum().item()
        tr_n    += lbl.size(0)

    # --- Val ---
    act_model.eval()
    va_loss, va_ok, va_n = 0.0, 0, 0
    with torch.no_grad():
        for fr_u8, gm, lbl in val_loader:
            fr = gpu_seq_val_tf(fr_u8.to(DEVICE, non_blocking=True))
            gm = gm.to(DEVICE, non_blocking=True)
            lbl = lbl.to(DEVICE, non_blocking=True)
            with torch.amp.autocast("cuda", enabled=use_amp):
                out = act_model(fr, gm)
                loss = criterion(out, lbl)
            va_loss += loss.item() * lbl.size(0)
            va_ok   += (out.argmax(dim=1) == lbl).sum().item()
            va_n    += lbl.size(0)

    scheduler.step()
    tr_acc = tr_ok / max(tr_n, 1) * 100.0
    va_acc = va_ok / max(va_n, 1) * 100.0
    history["train_loss"].append(tr_loss / max(tr_n, 1))
    history["val_loss"].append(va_loss / max(va_n, 1))
    history["train_acc"].append(tr_acc)
    history["val_acc"].append(va_acc)

    is_best = va_acc > best_val_acc
    payload = {
        "model_state_dict": {k: v.detach().cpu().contiguous() for k, v in act_model.state_dict().items()},
        "classes": ACTIVITY_CLASSES,
        "seq_len": SEQ_LEN,
        "crop_size": CROP_SIZE,
        "val_acc": round(va_acc, 2),
        "train_acc": round(tr_acc, 2),
        "epoch": epoch,
        "architecture": "ImmunoAIActivityNet (Custom CNN + BiGRU)",
    }
    if is_best:
        best_val_acc = va_acc
        best_epoch = epoch
        no_improve = 0
        torch.save(payload, ACT_CKPT_PATH)
        if DRIVE_CKPT_DIR is not None:
            shutil.copy2(ACT_CKPT_PATH, DRIVE_CKPT_DIR / "immunoai_activity.pth")
        tag = "  ✅ BEST"
    else:
        no_improve += 1
        tag = f"  ({no_improve}/{PATIENCE})"

    ep_sec = time.time() - t0
    print(f"E{epoch:02d}/{NUM_EPOCHS} ({fmt_duration(ep_sec)}) | Train Acc: {tr_acc:5.1f}% | Val Acc: {va_acc:5.1f}%{tag}")

    if no_improve >= PATIENCE and epoch >= 12:
        print(f"Early stopping at epoch {epoch}.")
        break

print(f"\nBest Activity Val Accuracy: {best_val_acc:.2f}% at Epoch {best_epoch} | Total Time: {fmt_duration(time.time() - t_start)}")
```

---

## Cell 13 (Markdown Header — 1 line)

```markdown
### CELL 7: CONFUSION MATRIX, TRAINING CURVES & DOWNLOAD
```

## Cell 14 (Code — `immunoai_activity_colab.ipynb` Cell 14, `L001–L041`)

**What this cell does (`L001–L041`):**
- `L004–L017`: Loads the best `/content/immunoai_activity.pth` (`strict=True`), runs full validation inference, and prints per-class Precision, Recall, F1-score, and accuracy via `sklearn.metrics.classification_report`.
- `L019–L036`: Plots `Train/Val Accuracy` alongside the `4x4` `ConfusionMatrixDisplay` across `["Walking", "Running", "Crouching/Hiding", "Fallen"]`, saves `/content/activity_evaluation.png`, backs up to Drive, and displays inline.
- `L038–L041`: Triggers browser download of `immunoai_activity.pth` and prints the deployment location (`server/ai_service/saved_model/immunoai_activity.pth`).

```python
import matplotlib.pyplot as plt
from sklearn.metrics import classification_report, confusion_matrix, ConfusionMatrixDisplay

best_ckpt = torch.load(ACT_CKPT_PATH, map_location=DEVICE)
act_model.load_state_dict(best_ckpt["model_state_dict"], strict=True)
act_model.eval()

y_true, y_pred = [], []
with torch.no_grad():
    for fr_u8, gm, lbl in val_loader:
        fr = gpu_seq_val_tf(fr_u8.to(DEVICE))
        gm = gm.to(DEVICE)
        preds = act_model(fr, gm).argmax(dim=1).cpu().tolist()
        y_pred.extend(preds)
        y_true.extend(lbl.tolist())

print(classification_report(y_true, y_pred, target_names=ACTIVITY_CLASSES, digits=3))

fig, axes = plt.subplots(1, 2, figsize=(14, 5))
ep_range = range(1, len(history["train_acc"]) + 1)
axes[0].plot(ep_range, history["train_acc"], label="Train Acc")
axes[0].plot(ep_range, history["val_acc"],   label="Val Acc")
axes[0].axvline(best_epoch, color="#10B981", linestyle="--", label=f"Best E{best_epoch}")
axes[0].set_title("Activity Recognition Accuracy (%)")
axes[0].legend()
axes[0].grid(alpha=0.3)

cm = confusion_matrix(y_true, y_pred)
ConfusionMatrixDisplay(cm, display_labels=ACTIVITY_CLASSES).plot(ax=axes[1], cmap="Blues", xticks_rotation=20)
axes[1].set_title("Validation Confusion Matrix")

plt.tight_layout()
plt.savefig("/content/activity_evaluation.png", dpi=150)
if DRIVE_CKPT_DIR is not None:
    shutil.copy2("/content/activity_evaluation.png", DRIVE_CKPT_DIR / "activity_evaluation.png")
plt.show()

from google.colab import files
files.download(str(ACT_CKPT_PATH))
print("\nPlace downloaded immunoai_activity.pth into:")
print("  server/ai_service/saved_model/immunoai_activity.pth")
```

---

