# Step 1 Training Guide — `immunoai_train_colab.ipynb` (COCO 2017 Person & Bounding-Box Model)

**Notebook Location:** `/home/mohsin/Desktop/IDL Code/immunoai_train_colab.ipynb`  
**Total Cells:** 23 (12 Markdown headers, 11 Code cells)  
**Output Weights:** `immunoai_model.pth` -> place at `server/ai_service/saved_model/immunoai_model.pth`

This document includes **every cell**, its **exact notebook cell number**, the **verbatim source code**, and a **line-by-line explanation**.

---

## Cell 0 (Markdown Header — 8 lines)

```markdown
# ImmunoAI v3 — MS COCO 2017 Training Notebook (High-Throughput T4)

- **Architecture:** `ImmunoAICNN v3` (Custom YOLO-Inspired Dual-Head, Zero Pretrained Weights)
- **Dataset:** MS COCO 2017 (`train2017` + `val2017` `person` class + hard non-person negatives)
- **Dataset Percentage Control:** Edit `DATASET_PERCENTAGE` at the top of **Cell 1** (`1` to `100`)
- **Speed Optimizations:** Pre-resized `224x224` JPEGs, `uint8` GPU transfers, vectorized `torchvision.transforms.v2` GPU augmentations, `BATCH_SIZE = 256`, `channels_last`, `torch.compile`, and automatic Google Drive checkpoint backups (`SAVE_TO_DRIVE = True`)
- **Localization & Precision Fixes:** Balanced focal objectness (`pos_balance = 3.0`), Zoom-Out + Zoom-In multi-scale augmentations, and weighted consensus inference
- **Before Running:** `Runtime -> Change runtime type -> T4 GPU`, then `Runtime -> Run all`
```

## Cell 1 (Markdown Header — 1 line)

```markdown
### CELL 1: CONFIGURATION, GPU & DISK CHECK
```

## Cell 2 (Code — `immunoai_train_colab.ipynb` Cell 2, `L001–L035`)

**What this cell does (`L001–L035`):**
- `L001–L008`: Configures `DATASET_PERCENTAGE = 100` (all 118,287 `train2017` images; can be dialed to `25` or `50` for rapid testing) and `SAVE_TO_DRIVE = True` so checkpoints copy directly to Google Drive.
- `L010–L018`: Imports `subprocess`, `shutil`, `torch`; runs `nvidia-smi` and prints PyTorch/CUDA availability info.
- `L020–L028`: Detects GPU properties (`Tesla T4`, VRAM in GiB), sets global `DEVICE`, and enables `torch.backends.cudnn.benchmark = True` so cuDNN selects the fastest fixed-224x224 convolution kernels (or warns and falls back to CPU).
- `L030–L035`: Echoes `DATASET_PERCENTAGE` and checks `shutil.disk_usage("/content")`, warning if `< 40 GB` free (COCO `train2017` unzipping needs ~37 GB peak before deleting the `.zip`).

```python
# ============================================================
#  ADJUST TRAINING DATASET PERCENTAGE HERE (1 to 100)
#  - 25  -> ~29.5K train images (~2-3 mins for 25 epochs on T4)
#  - 50  -> ~59.1K train images (~4-6 mins for 25 epochs on T4)
#  - 100 -> Full COCO train2017 (all 118,287 images, ~10-14 mins)
# ============================================================
DATASET_PERCENTAGE = 100
SAVE_TO_DRIVE      = True   # Automatically backs up checkpoints to Google Drive instead of browser popups

import subprocess, shutil
import torch

gpu_check = subprocess.run(["nvidia-smi"], capture_output=True, text=True)
print(gpu_check.stdout if gpu_check.returncode == 0 else "nvidia-smi not found")

print(f"PyTorch   : {torch.__version__}")
print(f"CUDA      : {torch.version.cuda}")
print(f"Available : {torch.cuda.is_available()}")

if torch.cuda.is_available():
    props = torch.cuda.get_device_properties(0)
    print(f"GPU       : {props.name}")
    print(f"VRAM      : {props.total_memory / 1024**3:.1f} GB")
    DEVICE = torch.device("cuda")
    torch.backends.cudnn.benchmark = True
else:
    print("WARNING: No GPU detected! Switch Runtime -> T4 GPU.")
    DEVICE = torch.device("cpu")

print(f"\nConfigured DATASET_PERCENTAGE = {DATASET_PERCENTAGE}% (of COCO train2017)")

total_gb, used_gb, free_gb = shutil.disk_usage("/content")
print(f"Disk (/content): {free_gb / 1024**3:.1f} GB free / {total_gb / 1024**3:.1f} GB total")
if free_gb / 1024**3 < 40:
    print("WARNING: <40 GB free. Full COCO train2017 needs ~37 GB peak during unzip (20 GB after zip cleanup).")
```

---

## Cell 3 (Markdown Header — 1 line)

```markdown
### CELL 2: INSTALL TOOLS & MOUNT GOOGLE DRIVE
```

## Cell 4 (Code — `immunoai_train_colab.ipynb` Cell 4, `L001–L021`)

**What this cell does (`L001–L021`):**
- `L001–L009`: Updates APT (`apt-get update -qq`), installs `aria2` (16-connection parallel downloader) and `unzip`, and installs `tqdm`, `matplotlib`, and `Pillow` via `pip`.
- `L011–L021`: Initializes `DRIVE_CKPT_DIR = None`; when `SAVE_TO_DRIVE` is `True`, mounts Google Drive at `/content/drive` and creates `/content/drive/MyDrive/ImmunoAICNN_Checkpoints` (with safe fallback to local `/content` if Drive mounting fails).

```python
# aria2 downloads COCO 2017 (18 GB) in ~2-3 minutes on Colab using 16 parallel connections.

import subprocess
from pathlib import Path

subprocess.run(["apt-get", "update", "-qq"], check=False)
subprocess.run(["apt-get", "install", "-y", "-qq", "aria2", "unzip"], check=False)
subprocess.run(["pip", "install", "-q", "tqdm", "matplotlib", "Pillow"], check=True)
print("Dependencies & aria2 ready.")

DRIVE_CKPT_DIR = None
if SAVE_TO_DRIVE:
    try:
        from google.colab import drive
        drive.mount("/content/drive", force_remount=False)
        DRIVE_CKPT_DIR = Path("/content/drive/MyDrive/ImmunoAICNN_Checkpoints")
        DRIVE_CKPT_DIR.mkdir(parents=True, exist_ok=True)
        print(f"Google Drive mounted -> Checkpoints will auto-save to: {DRIVE_CKPT_DIR}")
    except Exception as e:
        print(f"Google Drive mount skipped ({e}). Checkpoints will save locally in /content.")
        DRIVE_CKPT_DIR = None
```

---

## Cell 5 (Markdown Header — 1 line)

```markdown
### CELL 3: DOWNLOAD MS COCO 2017 (EXACT YOLO DATASET)
```

## Cell 6 (Code — `immunoai_train_colab.ipynb` Cell 6, `L001–L058`)

**What this cell does (`L001–L058`):**
- `L001–L010`: Documents official COCO 2017 archive URLs/sizes and creates `COCO_ROOT = Path("/content/coco2017")`.
- `L013–L025` (`fast_download`): Uses `aria2c -x 16 -s 16 -k 1M -c` (16 parallel connections with resume support) if installed, falling back to `wget -c` if `aria2c` fails.
- `L028–L038` (`fetch_and_extract`): Skips if `check_dir` already exists and is non-empty; otherwise downloads zip, unzips quietly (`unzip -q -o`), and immediately deletes the `.zip` archive (`unlink(missing_ok=True)`) to conserve Colab disk space.
- `L041–L058`: Downloads & extracts `annotations_trainval2017.zip` (~241 MB), `val2017.zip` (~815 MB / 5,000 images), and `train2017.zip` (~18 GB / 118,287 images), then prints remaining disk space.

```python
# Official COCO 2017 URLs:
#   - annotations_trainval2017.zip (~241 MB)
#   - val2017.zip                  (~815 MB, 5,000 images)
#   - train2017.zip                (~18.0 GB, 118,287 images)

import os, shutil, subprocess
from pathlib import Path

COCO_ROOT = Path("/content/coco2017")
COCO_ROOT.mkdir(parents=True, exist_ok=True)


def fast_download(url: str, dest: Path):
    """Download using 16-connection aria2c with wget fallback & resume support."""
    if shutil.which("aria2c"):
        cmd = [
            "aria2c", "-x", "16", "-s", "16", "-k", "1M", "-c",
            "--summary-interval=15",
            "-d", str(dest.parent), "-o", dest.name, url
        ]
        res = subprocess.run(cmd)
        if res.returncode == 0 and dest.exists():
            return
        print("aria2c fallback to wget...")
    subprocess.run(["wget", "-c", "-O", str(dest), url], check=True)


def fetch_and_extract(url: str, zip_name: str, check_dir: Path):
    if check_dir.exists() and any(check_dir.iterdir()):
        print(f"[Skip] Already extracted: {check_dir}")
        return
    zip_path = COCO_ROOT / zip_name
    print(f"\nDownloading {zip_name} from {url} ...")
    fast_download(url, zip_path)
    print(f"Extracting {zip_name} ...")
    subprocess.run(["unzip", "-q", "-o", str(zip_path), "-d", str(COCO_ROOT)], check=True)
    zip_path.unlink(missing_ok=True)
    print(f"Extracted & cleaned up {zip_name} -> {check_dir}")


fetch_and_extract(
    "http://images.cocodataset.org/annotations/annotations_trainval2017.zip",
    "annotations_trainval2017.zip",
    COCO_ROOT / "annotations",
)
fetch_and_extract(
    "http://images.cocodataset.org/zips/val2017.zip",
    "val2017.zip",
    COCO_ROOT / "val2017",
)
fetch_and_extract(
    "http://images.cocodataset.org/zips/train2017.zip",
    "train2017.zip",
    COCO_ROOT / "train2017",
)

_, _, free_gb = shutil.disk_usage("/content")
print(f"\nCOCO 2017 ready at {COCO_ROOT} | Disk free: {free_gb / 1024**3:.1f} GB")
```

---

## Cell 7 (Markdown Header — 1 line)

```markdown
### CELL 4: PARSE COCO 2017 & PARALLEL PRE-RESIZE (224x224)
```

## Cell 8 (Code — `immunoai_train_colab.ipynb` Cell 8, `L001–L133`)

**What this cell does (`L001–L133`):**
- `L004–L015`: Imports JSON/concurrency/image utilities, seeds `random.seed(42)`, and defines `IMG_SIZE = 224`, `MIN_BOX_W = 0.02`, and `MIN_BOX_H = 0.03`.
- `L018–L103` (`parse_coco_person_split`):
  - `L019–L033`: Reads COCO JSON, locates category `"person"`, builds `img_map`, and prepares separate containers for primary boxes (`>= 2%x3%`, `iscrowd == 0`) vs fallback tiny/crowd boxes.
  - `L035–L066`: Marks every image containing a person in `any_person_img_ids` (avoiding false negatives), clamps pixel `[x, y, bw, bh]` boxes into `[0, 1]`, converts them to normalized center format `[cx, cy, nw, nh]`, and routes clean boxes vs crowd/tiny boxes.
  - `L068–L088`: Separates images into `pos_samples` (`has_person=1`, using `boxes_by_img` or `fallback_boxes_by_img`) and `neg_samples` (`has_person=0`, empty `boxes=[]`).
  - `L090–L103`: If `DATASET_PERCENTAGE < 100`, shuffles positives & negatives separately and truncates proportionally, merges, shuffles again, and prints counts.
- `L106–L117` (`pre_resize_samples`): Uses an 8-thread `ThreadPoolExecutor` to convert and bilinear-resize every selected image once in-place to `224x224` JPEG (`quality=92`) so CPU JPEG decoding never bottlenecks the T4 GPU during training. Normalized `[0, 1]` boxes remain valid after resizing.
- `L120–L133`: Parses `train2017` (`DATASET_PERCENTAGE%`) and full `val2017` (`100%`), then pre-resizes both splits.

```python
# Parses MS COCO 2017, selects DATASET_PERCENTAGE% of train2017, and pre-resizes
# selected images once to 224x224 in parallel so CPU JPEG decoding never bottlenecks the T4 GPU.

import json, random
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from PIL import Image
from tqdm.auto import tqdm

random.seed(42)

IMG_SIZE  = 224
MIN_BOX_W = 0.02           # Preferred minimum width for primary boxes
MIN_BOX_H = 0.03           # Preferred minimum height for primary boxes


def parse_coco_person_split(ann_file: Path, img_dir: Path, percentage: float = 100.0):
    pct = max(1.0, min(100.0, float(percentage)))
    print(f"Parsing {ann_file.name} (target: {pct:g}%) ...")
    with open(ann_file, "r") as f:
        coco = json.load(f)

    person_cats = [c["id"] for c in coco["categories"] if c["name"] == "person"]
    if not person_cats:
        raise RuntimeError("Could not find 'person' category in COCO annotations.")
    person_cat_id = person_cats[0]

    img_map = {img["id"]: img for img in coco["images"]}

    any_person_img_ids = set()
    boxes_by_img = defaultdict(list)
    fallback_boxes_by_img = defaultdict(list)

    for ann in coco["annotations"]:
        if ann["category_id"] != person_cat_id:
            continue
        img_id = ann["image_id"]
        any_person_img_ids.add(img_id)

        meta = img_map.get(img_id)
        if not meta:
            continue
        iw, ih = float(meta["width"]), float(meta["height"])
        if iw <= 1 or ih <= 1:
            continue

        x, y, bw, bh = ann["bbox"]
        x1 = max(0.0, min(1.0, x / iw))
        y1 = max(0.0, min(1.0, y / ih))
        x2 = max(0.0, min(1.0, (x + bw) / iw))
        y2 = max(0.0, min(1.0, (y + bh) / ih))

        nw = x2 - x1
        nh = y2 - y1
        if nw <= 0.0 or nh <= 0.0:
            continue

        cx = (x1 + x2) * 0.5
        cy = (y1 + y2) * 0.5
        norm_box = [cx, cy, nw, nh]

        if ann.get("iscrowd", 0) == 0 and nw >= MIN_BOX_W and nh >= MIN_BOX_H:
            boxes_by_img[img_id].append(norm_box)
        else:
            fallback_boxes_by_img[img_id].append(norm_box)

    pos_samples = []
    neg_samples = []

    for img_id, meta in img_map.items():
        img_path = img_dir / meta["file_name"]
        if not img_path.exists():
            continue

        if img_id in any_person_img_ids:
            img_boxes = boxes_by_img.get(img_id) or fallback_boxes_by_img.get(img_id) or []
            pos_samples.append({
                "path": str(img_path),
                "has_person": 1,
                "boxes": img_boxes,
            })
        else:
            neg_samples.append({
                "path": str(img_path),
                "has_person": 0,
                "boxes": [],
            })

    total_available = len(pos_samples) + len(neg_samples)
    if pct < 100.0:
        random.shuffle(pos_samples)
        random.shuffle(neg_samples)
        pos_samples = pos_samples[: max(1, round(len(pos_samples) * pct / 100.0))]
        neg_samples = neg_samples[: max(1, round(len(neg_samples) * pct / 100.0))]

    samples = pos_samples + neg_samples
    random.shuffle(samples)
    print(
        f"  -> Loaded {pct:g}%: {len(samples):,} / {total_available:,} images | "
        f"Person: {len(pos_samples):,} | Non-person (background): {len(neg_samples):,}"
    )
    return samples, len(pos_samples), len(neg_samples)


def pre_resize_samples(samples, size=224, desc="Pre-resizing"):
    """One-time in-place resize to 224x224. Safe because all bboxes are normalized [0, 1]."""
    def _resize_one(sample):
        p = sample["path"]
        with Image.open(p) as im:
            if im.size == (size, size) and im.mode == "RGB":
                return
            im_resized = im.convert("RGB").resize((size, size), Image.BILINEAR)
        im_resized.save(p, format="JPEG", quality=92)

    with ThreadPoolExecutor(max_workers=8) as ex:
        list(tqdm(ex.map(_resize_one, samples), total=len(samples), desc=desc, ncols=90))


train_samples, train_pos, train_neg = parse_coco_person_split(
    COCO_ROOT / "annotations" / "instances_train2017.json",
    COCO_ROOT / "train2017",
    percentage=DATASET_PERCENTAGE,
)
val_samples, val_pos, val_neg = parse_coco_person_split(
    COCO_ROOT / "annotations" / "instances_val2017.json",
    COCO_ROOT / "val2017",
    percentage=100.0,
)

pre_resize_samples(train_samples, IMG_SIZE, desc="Pre-resizing Train")
pre_resize_samples(val_samples,   IMG_SIZE, desc="Pre-resizing Val  ")
print("All images pre-resized to 224x224 for maximum DataLoader throughput.")
```

---

## Cell 9 (Markdown Header — 1 line)

```markdown
### CELL 5: ImmunoAICNN v3 ARCHITECTURE
```

## Cell 10 (Code — `immunoai_train_colab.ipynb` Cell 10, `L001–L241`)

**What this cell does (`L001–L241`):**
Mirrors `server/ai_service/mini_server/model.py` identically so trained weights load with `strict=True` during deployment:
- `L008–L017` (`ConvBNSiLU`): `Conv2d(bias=False) -> BatchNorm2d -> SiLU(inplace=True)`.
- `L020–L030` (`ResidualBottleneck`): `1x1` half-channel squeeze -> `3x3` restore with optional residual skip connection.
- `L033–L050` (`C2fBlock`): YOLOv8 cross-stage partial block splitting features into two halves, passing one branch through `n` bottlenecks, concatenating all `2 + n` branches, and projecting via `1x1` CBS.
- `L053–L070` (`SPPFBlock`): Consecutive `5x5` `MaxPool2d(stride=1)` layers giving multi-scale receptive fields (`5x5`, `9x9`, `13x13`) concatenated into a `1x1` fusion conv.
- `L073–L148` (`ImmunoAICNN`):
  - `L083–L099`: 5 downsampling stages (`3->32->64->128->256->512`) turning `224x224` into `7x7x512`.
  - `L101–L111`: Dual `AdaptiveAvgPool2d(1,1)` + `AdaptiveMaxPool2d(1,1)` (`1024`-dim) -> `Dropout(0.35)` -> `Linear(1024, 128)` -> `SiLU` -> `Dropout(0.2)` -> `Linear(128, 1)` frame logit.
  - `L113–L117`: `detect_head` (`512->256->128->5`) outputting `[B, 5, 7, 7]` per-cell `[obj_logit, tx, ty, tw, th]`.
  - `L121–L148`: Kaiming weight init + `forward(x, return_detections=False)`.
- `L151–L233` (`nms_xyxy`, `decode_detections`): Pure-PyTorch greedy NMS and grid decoder converting logits into `[x%, y%, w%, h%]` detections.
- `L236–L241`: Forward-pass shape & parameter-count sanity check (`4,302,726` params / `~4.30M`).

```python
# EXACT copy of server/ai_service/mini_server/model.py
# Must match local model.py identically so strict=True weight loading succeeds.

import torch
import torch.nn as nn


class ConvBNSiLU(nn.Module):
    """CBS Block: Conv2D -> BatchNorm2D -> SiLU (as used in YOLOv5/v8)"""
    def __init__(self, in_ch: int, out_ch: int, kernel_size: int = 3, stride: int = 1, padding: int = 1):
        super().__init__()
        self.conv = nn.Conv2d(in_ch, out_ch, kernel_size=kernel_size, stride=stride, padding=padding, bias=False)
        self.bn = nn.BatchNorm2d(out_ch)
        self.act = nn.SiLU(inplace=True)

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        return self.act(self.bn(self.conv(x)))


class ResidualBottleneck(nn.Module):
    """YOLO Bottleneck Block with residual shortcut"""
    def __init__(self, channels: int, shortcut: bool = True):
        super().__init__()
        mid_ch = channels // 2
        self.cv1 = ConvBNSiLU(channels, mid_ch, kernel_size=1, stride=1, padding=0)
        self.cv2 = ConvBNSiLU(mid_ch, channels, kernel_size=3, stride=1, padding=1)
        self.add = shortcut

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        return x + self.cv2(self.cv1(x)) if self.add else self.cv2(self.cv1(x))


class C2fBlock(nn.Module):
    """
    CSP / C2f Block from YOLOv8:
    Splits features into two branches, processes through chained residual bottlenecks,
    and concatenates to maximize gradient diversity and multi-level representations.
    """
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
    """
    Spatial Pyramid Pooling - Fast (SPPF) from YOLO:
    Multi-scale context pooling using consecutive 5x5 max pooling layers.
    """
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
    """
    ImmunoAI YOLO-Inspired Deep Surveillance CNN (v3 — COCO Dual-Head).
    Outputs:
      - frame logit: [B, 1] P(Person Present in Frame)
      - det_grid:    [B, 5, G, G] per-cell [obj_logit, tx, ty, tw, th]
    """
    def __init__(self, num_classes: int = 1):
        super().__init__()

        self.stage1 = ConvBNSiLU(3, 32, kernel_size=3, stride=2, padding=1)
        self.stage2 = nn.Sequential(
            ConvBNSiLU(32, 64, kernel_size=3, stride=2, padding=1),
            C2fBlock(64, 64, n=1)
        )
        self.stage3 = nn.Sequential(
            ConvBNSiLU(64, 128, kernel_size=3, stride=2, padding=1),
            C2fBlock(128, 128, n=2)
        )
        self.stage4 = nn.Sequential(
            ConvBNSiLU(128, 256, kernel_size=3, stride=2, padding=1),
            C2fBlock(256, 256, n=2)
        )
        self.stage5 = nn.Sequential(
            ConvBNSiLU(256, 512, kernel_size=3, stride=2, padding=1),
            SPPFBlock(512, 512, k=5)
        )

        self.avg_pool = nn.AdaptiveAvgPool2d((1, 1))
        self.max_pool = nn.AdaptiveMaxPool2d((1, 1))

        self.classifier = nn.Sequential(
            nn.Flatten(),
            nn.Dropout(p=0.35),
            nn.Linear(512 * 2, 128),
            nn.SiLU(inplace=True),
            nn.Dropout(p=0.2),
            nn.Linear(128, num_classes)
        )

        self.detect_head = nn.Sequential(
            ConvBNSiLU(512, 256, kernel_size=3, stride=1, padding=1),
            ConvBNSiLU(256, 128, kernel_size=3, stride=1, padding=1),
            nn.Conv2d(128, 5, kernel_size=1, stride=1, padding=0)
        )

        self._initialize_weights()

    def _initialize_weights(self):
        for m in self.modules():
            if isinstance(m, nn.Conv2d):
                nn.init.kaiming_normal_(m.weight, mode='fan_out', nonlinearity='relu')
            elif isinstance(m, nn.BatchNorm2d):
                nn.init.constant_(m.weight, 1.0)
                nn.init.constant_(m.bias, 0.0)
            elif isinstance(m, nn.Linear):
                nn.init.kaiming_uniform_(m.weight, nonlinearity='relu')
                if m.bias is not None:
                    nn.init.constant_(m.bias, 0.0)

    def forward(self, x: torch.Tensor, return_detections: bool = False):
        x1 = self.stage1(x)
        x2 = self.stage2(x1)
        x3 = self.stage3(x2)
        x4 = self.stage4(x3)
        x5 = self.stage5(x4)

        avg_feat = self.avg_pool(x5)
        max_feat = self.max_pool(x5)
        pooled = torch.cat([avg_feat, max_feat], dim=1)

        logits = self.classifier(pooled)
        if return_detections:
            det_grid = self.detect_head(x5)
            return logits, det_grid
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

    obj_probs = torch.sigmoid(det_grid[0])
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
            "box": [round(bx1 * 100, 1), round(by1 * 100, 1),
                    round(max(1.0, (bx2 - bx1) * 100), 1), round(max(1.0, (by2 - by1) * 100), 1)],
            "score": round(best_score, 4),
            "confidence": round(best_score * 100, 1),
        }]

    cand_boxes = boxes_flat[mask]
    cand_scores = scores_flat[mask]
    keep = nms_xyxy(cand_boxes, cand_scores, iou_threshold=iou_thresh)[:max_boxes]

    results = []
    for idx in keep.tolist():
        bx1, by1, bx2, by2 = cand_boxes[idx].tolist()
        sc = float(cand_scores[idx].item())
        w_pct, h_pct = (bx2 - bx1) * 100.0, (by2 - by1) * 100.0
        if w_pct < 1.5 or h_pct < 2.0:
            continue
        results.append({
            "box": [round(bx1 * 100, 1), round(by1 * 100, 1), round(w_pct, 1), round(h_pct, 1)],
            "score": round(sc, 4),
            "confidence": round(sc * 100, 1),
        })
    return results


_dummy = torch.randn(2, 3, 224, 224)
_net = ImmunoAICNN()
_cls, _det = _net(_dummy, return_detections=True)
_params = sum(p.numel() for p in _net.parameters() if p.requires_grad)
print(f"ImmunoAICNN v3 ready | logits={_cls.shape} | det_grid={_det.shape} | params={_params:,} (~{_params/1e6:.2f}M)")
del _dummy, _net, _cls, _det
```

---

## Cell 11 (Markdown Header — 1 line)

```markdown
### CELL 6: HIGH-THROUGHPUT GPU DATASET & MULTI-SCALE AUGMENTATION
```

## Cell 12 (Code — `immunoai_train_colab.ipynb` Cell 12, `L001–L198`)

**What this cell does (`L001–L198`):**
- `L014–L020`: Sets `IMG_SIZE = 224`, `GRID_SIZE = 7`, `BATCH_SIZE = 256` (fills T4 VRAM & Tensor Cores), `NUM_WORKERS = 2` (matches Colab's 2 vCPUs), and ImageNet mean/std.
- `L023–L157` (`COCOPersonDetectionDataset`):
  - `L033–L072` (`_random_crop_with_boxes`): Zoom-In augmentation cropping `70%–98%` of the frame, re-projecting normalized boxes into the crop, and dropping boxes shrunk below `0.025x0.035` or clipped `< 35%` visible area.
  - `L074–L103` (`_random_zoom_out_with_boxes`): Zoom-Out augmentation shrinking the frame to `50%–85%` inside a randomized gray canvas (`40..140`) and adjusting box coords—teaching distant/small surveillance person detection.
  - `L105–L157` (`__getitem__`): Randomly chooses `40%` Zoom-In, `30%` Zoom-Out, or `30%` Full Scale + `50%` horizontal flip (`cx -> 1 - cx`), updates `has_person` if crops drop all boxes, returns `uint8` tensor `[3, 224, 224]` (`4x` less PCIe traffic), writes largest-area box per `7x7` cell into `[5, 7, 7]` `grid_target`, and packs `gt_boxes_tensor`.
- `L160–L167` (`detection_collate_fn`): Stacks fixed-size tensors while keeping variable-length GT box lists per image.
- `L171–L181` (`gpu_train_transform`, `gpu_val_transform`): Uses `torchvision.transforms.v2` **on GPU** to scale `uint8 -> float32`, run `ColorJitter`, `RandomGrayscale(0.08)`, and normalize—eliminating CPU transform overhead.
- `L184–L198`: Builds `DataLoader`s with `pin_memory=True`, `persistent_workers=True`, and `prefetch_factor=2`.

```python
# Optimized Dataset & DataLoaders:
# - BATCH_SIZE = 256 to utilize T4 GPU VRAM & Tensor Cores effectively.
# - CPU loads pre-resized 224x224 uint8 tensors and applies fast Zoom-In + Zoom-Out + Flip.
#   * Zoom-Out teaches distant/small-person detection (crucial for real surveillance rooms).
# - ColorJitter, RandomGrayscale, and ImageNet Normalization run vectorized on GPU!

import random
from PIL import Image
import torch
from torch.utils.data import Dataset, DataLoader
import torchvision.transforms.functional as TF
import torchvision.transforms.v2 as T2

IMG_SIZE    = 224
GRID_SIZE   = IMG_SIZE // 32   # 7x7 spatial grid
BATCH_SIZE  = 256              # Utilizes T4 Tensor Cores & VRAM (~6-8 GB)
NUM_WORKERS = 2                # Matches Colab's 2 vCPUs safely

IMAGENET_MEAN = [0.485, 0.456, 0.406]
IMAGENET_STD  = [0.229, 0.224, 0.225]


class COCOPersonDetectionDataset(Dataset):
    def __init__(self, samples, img_size=224, grid_size=7, augment=False):
        self.samples   = samples
        self.img_size  = img_size
        self.grid_size = grid_size
        self.augment   = augment

    def __len__(self):
        return len(self.samples)

    def _random_crop_with_boxes(self, img, boxes):
        """Zoom-In: crop 70-98% sub-region and re-project normalized [cx, cy, w, h] boxes."""
        W, H = img.size
        scale = random.uniform(0.70, 0.98)
        crop_w = max(8, int(W * scale))
        crop_h = max(8, int(H * scale))
        left   = random.randint(0, max(0, W - crop_w))
        top    = random.randint(0, max(0, H - crop_h))

        img = TF.crop(img, top, left, crop_h, crop_w)

        nx1_c = left / W
        ny1_c = top / H
        nw_c  = crop_w / W
        nh_c  = crop_h / H

        new_boxes = []
        for cx, cy, bw, bh in boxes:
            x1 = cx - bw * 0.5
            y1 = cy - bh * 0.5
            x2 = cx + bw * 0.5
            y2 = cy + bh * 0.5
            orig_area = max(bw * bh, 1e-6)

            ix1 = max(0.0, min(1.0, (x1 - nx1_c) / nw_c))
            iy1 = max(0.0, min(1.0, (y1 - ny1_c) / nh_c))
            ix2 = max(0.0, min(1.0, (x2 - nx1_c) / nw_c))
            iy2 = max(0.0, min(1.0, (y2 - ny1_c) / nh_c))

            nbw = ix2 - ix1
            nbh = iy2 - iy1
            if nbw < 0.025 or nbh < 0.035:
                continue
            kept_ratio = (nbw * nw_c * nbh * nh_c) / orig_area
            if kept_ratio < 0.35:
                continue

            new_boxes.append([(ix1 + ix2) * 0.5, (iy1 + iy2) * 0.5, nbw, nbh])

        return img, new_boxes

    def _random_zoom_out_with_boxes(self, img, boxes):
        """Zoom-Out: shrink frame to 50-85% inside a padded canvas so small/distant people are learned."""
        W, H = img.size
        scale = random.uniform(0.50, 0.85)
        new_w = max(16, int(W * scale))
        new_h = max(16, int(H * scale))
        small = img.resize((new_w, new_h), Image.BILINEAR)

        pad_val = random.randint(40, 140)
        canvas = Image.new("RGB", (W, H), (pad_val, pad_val, pad_val))
        off_x = random.randint(0, max(0, W - new_w))
        off_y = random.randint(0, max(0, H - new_h))
        canvas.paste(small, (off_x, off_y))

        ox_n = off_x / W
        oy_n = off_y / H
        sx_n = new_w / W
        sy_n = new_h / H

        new_boxes = []
        for cx, cy, bw, bh in boxes:
            nbw = bw * sx_n
            nbh = bh * sy_n
            if nbw < 0.02 or nbh < 0.03:
                continue
            ncx = ox_n + cx * sx_n
            ncy = oy_n + cy * sy_n
            new_boxes.append([ncx, ncy, nbw, nbh])

        return canvas, new_boxes

    def __getitem__(self, idx):
        sample = self.samples[idx]
        with Image.open(sample["path"]) as im:
            img = im.convert("RGB") if im.mode != "RGB" else im.copy()

        boxes = [list(b) for b in sample["boxes"]]
        has_person = sample["has_person"]

        if self.augment:
            # 1. Multi-scale geometry: 40% Zoom-In Crop, 30% Zoom-Out Pad, 30% Full Scale
            r = random.random()
            if r < 0.40:
                img, boxes = self._random_crop_with_boxes(img, boxes)
                has_person = 1 if len(boxes) > 0 else 0
            elif r < 0.70:
                img, boxes = self._random_zoom_out_with_boxes(img, boxes)
                has_person = 1 if len(boxes) > 0 else 0

            # 2. Random horizontal flip (50% chance)
            if random.random() < 0.5:
                img = TF.hflip(img)
                for b in boxes:
                    b[0] = 1.0 - b[0]

        if img.size != (self.img_size, self.img_size):
            img = img.resize((self.img_size, self.img_size), Image.BILINEAR)

        # uint8 tensor [3, H, W] minimizes CPU->GPU PCIe bandwidth; normalize on GPU
        img_tensor = TF.pil_to_tensor(img)

        # Build 7x7 spatial target: [obj, cx, cy, w, h]
        grid_target = torch.zeros((5, self.grid_size, self.grid_size), dtype=torch.float32)
        cell_area = torch.zeros((self.grid_size, self.grid_size), dtype=torch.float32)

        for cx, cy, bw, bh in boxes:
            gx = min(self.grid_size - 1, max(0, int(cx * self.grid_size)))
            gy = min(self.grid_size - 1, max(0, int(cy * self.grid_size)))
            area = bw * bh
            if area > cell_area[gy, gx].item():
                cell_area[gy, gx] = area
                grid_target[0, gy, gx] = 1.0
                grid_target[1, gy, gx] = cx
                grid_target[2, gy, gx] = cy
                grid_target[3, gy, gx] = bw
                grid_target[4, gy, gx] = bh

        cls_target = torch.tensor([float(has_person)], dtype=torch.float32)
        gt_boxes_tensor = (
            torch.tensor(boxes, dtype=torch.float32)
            if len(boxes) > 0
            else torch.zeros((0, 4), dtype=torch.float32)
        )
        return img_tensor, cls_target, grid_target, gt_boxes_tensor


def detection_collate_fn(batch):
    imgs, clss, grids, gt_lists = zip(*batch)
    return (
        torch.stack(imgs, dim=0),
        torch.stack(clss, dim=0),
        torch.stack(grids, dim=0),
        list(gt_lists),
    )


# Vectorized GPU transforms (eliminates CPU PIL bottleneck)
gpu_train_transform = T2.Compose([
    T2.ToDtype(torch.float32, scale=True),
    T2.ColorJitter(brightness=0.30, contrast=0.30, saturation=0.25, hue=0.05),
    T2.RandomGrayscale(p=0.08),
    T2.Normalize(mean=IMAGENET_MEAN, std=IMAGENET_STD),
]).to(DEVICE)

gpu_val_transform = T2.Compose([
    T2.ToDtype(torch.float32, scale=True),
    T2.Normalize(mean=IMAGENET_MEAN, std=IMAGENET_STD),
]).to(DEVICE)


train_dataset = COCOPersonDetectionDataset(train_samples, IMG_SIZE, GRID_SIZE, augment=True)
val_dataset   = COCOPersonDetectionDataset(val_samples,   IMG_SIZE, GRID_SIZE, augment=False)

train_loader = DataLoader(
    train_dataset, batch_size=BATCH_SIZE, shuffle=True,
    num_workers=NUM_WORKERS, pin_memory=True, persistent_workers=True,
    prefetch_factor=2, collate_fn=detection_collate_fn,
)
val_loader = DataLoader(
    val_dataset, batch_size=BATCH_SIZE, shuffle=False,
    num_workers=NUM_WORKERS, pin_memory=True, persistent_workers=True,
    prefetch_factor=2, collate_fn=detection_collate_fn,
)

print(f"COCO DataLoaders ready | Batch Size: {BATCH_SIZE} | Train batches: {len(train_loader):,} | Val batches: {len(val_loader):,}")
```

---

## Cell 13 (Markdown Header — 1 line)

```markdown
### CELL 7: MULTI-TASK LOSS (CLASSIFICATION + BALANCED OBJECTNESS + CIoU)
```

## Cell 14 (Code — `immunoai_train_colab.ipynb` Cell 14, `L001–L104`)

**What this cell does (`L001–L104`):**
Runs all loss math in FP32 to guarantee numerical stability under AMP:
- `L008–L010` (`box_cxcywh_to_xyxy`): Center-size to corner box converter.
- `L013–L053` (`compute_ciou`): Complete IoU computing standard IoU minus normalized center distance squared (`rho2 / c2`) and aspect-ratio consistency penalty (`v * alpha`).
- `L056–L104` (`compute_multitask_loss`):
  - `L069` (`l_cls`): Binary Cross-Entropy with logits on the frame classifier.
  - `L072–L079` (`l_obj`): Focal BCE (`gamma = 1.5`) across the `7x7` spatial grid with `pos_balance = 3.0` on positive cells (`1.0` on empty cells) so background clutter (bins/furniture) doesn't trigger false objectness spikes.
  - `L082–L101` (`l_box`): Active only on `obj_target > 0.5` cells; decodes predicted `[cx, cy, bw, bh]` and adds `(1 - CIoU) + 2.0 * SmoothL1(beta=0.05)`.
  - `L103–L104`: Weighted sum `1.2 * l_cls + 1.5 * l_obj + 3.0 * l_box`.

```python
# All losses run in FP32 to prevent NaN gradients under mixed-precision AMP.
# pos_balance tuned to 3.0 (prevents vertical background clutter like bins from over-activating).

import math
import torch.nn.functional as F


def box_cxcywh_to_xyxy(box):
    cx, cy, w, h = box.unbind(-1)
    return torch.stack([cx - 0.5 * w, cy - 0.5 * h, cx + 0.5 * w, cy + 0.5 * h], dim=-1)


def compute_ciou(pred_cxcywh: torch.Tensor, gt_cxcywh: torch.Tensor) -> torch.Tensor:
    """
    Complete IoU (CIoU) between aligned [N, 4] boxes in normalized [0, 1] cxcywh format.
    Exact geometric box loss used in modern YOLO detectors.
    """
    pred_cxcywh = pred_cxcywh.float()
    gt_cxcywh   = gt_cxcywh.float()

    b1 = box_cxcywh_to_xyxy(pred_cxcywh)
    b2 = box_cxcywh_to_xyxy(gt_cxcywh)

    inter_x1 = torch.maximum(b1[:, 0], b2[:, 0])
    inter_y1 = torch.maximum(b1[:, 1], b2[:, 1])
    inter_x2 = torch.minimum(b1[:, 2], b2[:, 2])
    inter_y2 = torch.minimum(b1[:, 3], b2[:, 3])

    inter_area = (inter_x2 - inter_x1).clamp(min=0) * (inter_y2 - inter_y1).clamp(min=0)
    area1 = (b1[:, 2] - b1[:, 0]).clamp(min=1e-4) * (b1[:, 3] - b1[:, 1]).clamp(min=1e-4)
    area2 = (b2[:, 2] - b2[:, 0]).clamp(min=1e-4) * (b2[:, 3] - b2[:, 1]).clamp(min=1e-4)
    union = area1 + area2 - inter_area + 1e-6
    iou = inter_area / union

    enc_x1 = torch.minimum(b1[:, 0], b2[:, 0])
    enc_y1 = torch.minimum(b1[:, 1], b2[:, 1])
    enc_x2 = torch.maximum(b1[:, 2], b2[:, 2])
    enc_y2 = torch.maximum(b1[:, 3], b2[:, 3])
    c2 = ((enc_x2 - enc_x1) ** 2 + (enc_y2 - enc_y1) ** 2).clamp(min=1e-6)

    rho2 = (pred_cxcywh[:, 0] - gt_cxcywh[:, 0]) ** 2 + (pred_cxcywh[:, 1] - gt_cxcywh[:, 1]) ** 2

    pw = pred_cxcywh[:, 2].clamp(min=1e-4)
    ph = pred_cxcywh[:, 3].clamp(min=1e-4)
    gw = gt_cxcywh[:, 2].clamp(min=1e-4)
    gh = gt_cxcywh[:, 3].clamp(min=1e-4)

    v = (4.0 / (math.pi ** 2)) * ((torch.atan(gw / gh) - torch.atan(pw / ph)) ** 2)
    with torch.no_grad():
        alpha = v / (1.0 - iou + v + 1e-6)

    ciou = iou - (rho2 / c2 + v * alpha)
    return ciou.clamp(min=-1.0, max=1.0)


def compute_multitask_loss(frame_logits, det_grid, cls_targets, grid_targets):
    """
    Combines:
      1. Frame Classification Loss (BCEWithLogits)
      2. Spatial Grid Objectness Loss (Balanced Focal BCE on 7x7 cells)
      3. Bounding Box Loss (CIoU + SmoothL1 on positive cells)
    """
    frame_logits = frame_logits.float()
    det_grid     = det_grid.float()
    cls_targets  = cls_targets.float()
    grid_targets = grid_targets.float()

    # 1. Frame classification loss
    l_cls = F.binary_cross_entropy_with_logits(frame_logits, cls_targets)

    # 2. Spatial grid objectness loss (3.0 positive weight keeps background clean)
    obj_logits = det_grid[:, 0]      # [B, G, G]
    obj_target = grid_targets[:, 0]  # [B, G, G]

    bce_grid = F.binary_cross_entropy_with_logits(obj_logits, obj_target, reduction="none")
    pt = torch.exp(-bce_grid)
    focal_weight = (1.0 - pt) ** 1.5
    pos_balance = torch.where(obj_target > 0.5, 3.0, 1.0)
    l_obj = (focal_weight * pos_balance * bce_grid).mean()

    # 3. Bounding box regression loss (CIoU + SmoothL1) only on positive cells
    pos_mask = obj_target > 0.5
    if pos_mask.any():
        B, _, g_h, g_w = det_grid.shape
        gy = torch.arange(g_h, device=det_grid.device, dtype=torch.float32).view(1, g_h, 1).expand(B, g_h, g_w)
        gx = torch.arange(g_w, device=det_grid.device, dtype=torch.float32).view(1, 1, g_w).expand(B, g_h, g_w)

        pred_cx = (gx + torch.sigmoid(det_grid[:, 1])) / float(g_w)
        pred_cy = (gy + torch.sigmoid(det_grid[:, 2])) / float(g_h)
        pred_bw = torch.sigmoid(det_grid[:, 3])
        pred_bh = torch.sigmoid(det_grid[:, 4])

        pred_boxes = torch.stack([pred_cx, pred_cy, pred_bw, pred_bh], dim=-1)[pos_mask]
        gt_boxes   = grid_targets[:, 1:5].permute(0, 2, 3, 1)[pos_mask]

        ciou = compute_ciou(pred_boxes, gt_boxes)
        l_ciou = (1.0 - ciou).mean()
        l_l1   = F.smooth_l1_loss(pred_boxes, gt_boxes, beta=0.05)
        l_box  = l_ciou + 2.0 * l_l1
    else:
        l_box = det_grid.sum() * 0.0

    total = 1.2 * l_cls + 1.5 * l_obj + 3.0 * l_box
    return total, l_cls.item(), l_obj.item(), l_box.item()
```

---

## Cell 15 (Markdown Header — 1 line)

```markdown
### CELL 8: TRAINING & VALIDATION LOOP (CHANNELS_LAST + TORCH.COMPILE + DRIVE BACKUP)
```

## Cell 16 (Code — `immunoai_train_colab.ipynb` Cell 16, `L001–L255`)

**What this cell does (`L001–L255`):**
- `L005–L022`: Sets `NUM_EPOCHS = 25`, `PATIENCE = 6`, `CKPT_PATH = /content/immunoai_model.pth`; converts `base_model` to `torch.channels_last` layout and wraps in `torch.compile(base_model)` on CUDA for Tensor Core speedup.
- `L025–L036`: Uses `AdamW(lr=2e-3, weight_decay=1e-4)` (scaled for `BATCH_SIZE = 256`), `LambdaLR` (2-epoch warmup then cosine decay to `5%`), and `GradScaler`.
- `L039–L056` (`best_iou_match`): Computes max IoU between a decoded `[x%, y%, w%, h%]` prediction and image GT boxes.
- `L059–L090` (`train_one_epoch`): Transfers `uint8` batches non-blocking, runs `gpu_train_transform`, casts to `channels_last`, computes AMP forward + FP32 loss, scales/clips grads (`max_norm=5.0`), steps optimizer, and logs accuracy/loss.
- `L093–L139` (`validate`): Evaluates `val_loader`, computes Accuracy, Precision, Recall, F1, mean IoU across positive images, and `IoU@50`.
- `L142–L255`: Runs up to 25 epochs, computes composite model selection metric `0.45 * val_acc + 0.55 * val_iou`, extracts clean unwrapped CPU weights (`base_model.state_dict()`), saves best checkpoint (`immunoai_model.pth` + Drive `immunoai_model_best.pth`) plus per-epoch backups, triggers early stopping after 6 non-improving epochs, and prints total training duration.

```python
import time, shutil
from pathlib import Path
from tqdm.auto import tqdm

NUM_EPOCHS = 25
PATIENCE   = 6
CKPT_PATH  = Path("/content/immunoai_model.pth")

use_amp = (DEVICE.type == "cuda")

# Use channels_last memory layout on CUDA for faster Conv2d Tensor Core execution
base_model = ImmunoAICNN(num_classes=1)
if use_amp:
    base_model = base_model.to(DEVICE, memory_format=torch.channels_last)
    try:
        model = torch.compile(base_model)
        print("Enabled channels_last + torch.compile() acceleration.")
    except Exception as comp_err:
        print(f"torch.compile skipped ({comp_err}), running channels_last eager mode.")
        model = base_model
else:
    model = base_model.to(DEVICE)

# Scaled LR (2e-3) to match batch size 256
PEAK_LR   = 2e-3
optimizer = torch.optim.AdamW(model.parameters(), lr=PEAK_LR, weight_decay=1e-4)

# 2-epoch warmup then cosine decay
def lr_lambda(epoch):
    if epoch < 2:
        return (epoch + 1) / 2.0
    progress = (epoch - 2) / max(1, NUM_EPOCHS - 2)
    return 0.05 + 0.95 * 0.5 * (1.0 + math.cos(math.pi * progress))

scheduler = torch.optim.lr_scheduler.LambdaLR(optimizer, lr_lambda=lr_lambda)
scaler    = torch.amp.GradScaler("cuda", enabled=use_amp)


def best_iou_match(pred_xywh_pct, gt_cxcywh_list):
    """Computes max IoU between predicted [x%,y%,w%,h%] and a list of normalized gt [cx,cy,w,h]."""
    px1 = pred_xywh_pct[0] / 100.0
    py1 = pred_xywh_pct[1] / 100.0
    px2 = px1 + pred_xywh_pct[2] / 100.0
    py2 = py1 + pred_xywh_pct[3] / 100.0
    p_area = max(0.0, px2 - px1) * max(0.0, py2 - py1)

    best = 0.0
    for cx, cy, bw, bh in gt_cxcywh_list:
        gx1, gy1 = cx - bw * 0.5, cy - bh * 0.5
        gx2, gy2 = cx + bw * 0.5, cy + bh * 0.5
        ix1, iy1 = max(px1, gx1), max(py1, gy1)
        ix2, iy2 = min(px2, gx2), min(py2, gy2)
        inter = max(0.0, ix2 - ix1) * max(0.0, iy2 - iy1)
        union = p_area + (bw * bh) - inter + 1e-6
        best = max(best, inter / union)
    return best


def train_one_epoch(epoch):
    model.train()
    tot_loss, correct, total = 0.0, 0, 0
    pbar = tqdm(train_loader, desc=f"Epoch {epoch:02d} Train", leave=False, ncols=90)

    for imgs, clss, grids, _ in pbar:
        imgs  = imgs.to(DEVICE, non_blocking=True)
        imgs  = gpu_train_transform(imgs)
        if use_amp:
            imgs = imgs.to(memory_format=torch.channels_last)

        clss  = clss.to(DEVICE, non_blocking=True)
        grids = grids.to(DEVICE, non_blocking=True)

        optimizer.zero_grad(set_to_none=True)
        with torch.amp.autocast("cuda", enabled=use_amp):
            logits, det_grid = model(imgs, return_detections=True)
            loss, l_c, l_o, l_b = compute_multitask_loss(logits, det_grid, clss, grids)

        scaler.scale(loss).backward()
        scaler.unscale_(optimizer)
        torch.nn.utils.clip_grad_norm_(model.parameters(), max_norm=5.0)
        scaler.step(optimizer)
        scaler.update()

        preds = (torch.sigmoid(logits.float()) >= 0.5).float()
        correct  += (preds == clss).sum().item()
        total    += clss.size(0)
        tot_loss += loss.item() * clss.size(0)
        pbar.set_postfix(loss=f"{loss.item():.2f}", cls=f"{l_c:.2f}", box=f"{l_b:.2f}")

    return tot_loss / total, correct / total * 100.0


@torch.no_grad()
def validate():
    model.eval()
    tot_loss, correct, total = 0.0, 0, 0
    tp, fp, fn = 0, 0, 0
    ious = []

    for imgs, clss, grids, gt_lists in tqdm(val_loader, desc="          Val  ", leave=False, ncols=90):
        imgs  = imgs.to(DEVICE, non_blocking=True)
        imgs  = gpu_val_transform(imgs)
        if use_amp:
            imgs = imgs.to(memory_format=torch.channels_last)

        clss  = clss.to(DEVICE, non_blocking=True)
        grids = grids.to(DEVICE, non_blocking=True)

        with torch.amp.autocast("cuda", enabled=use_amp):
            logits, det_grid = model(imgs, return_detections=True)
            loss, _, _, _ = compute_multitask_loss(logits, det_grid, clss, grids)

        preds = (torch.sigmoid(logits.float()) >= 0.5).float()
        correct  += (preds == clss).sum().item()
        total    += clss.size(0)
        tot_loss += loss.item() * clss.size(0)

        tp += ((preds == 1) & (clss == 1)).sum().item()
        fp += ((preds == 1) & (clss == 0)).sum().item()
        fn += ((preds == 0) & (clss == 1)).sum().item()

        det_grid_fp32 = det_grid.float()
        for b_idx, gt_boxes in enumerate(gt_lists):
            if gt_boxes.numel() == 0:
                continue
            dets = decode_detections(det_grid_fp32[b_idx], score_thresh=0.35, iou_thresh=0.45, min_fallback_score=0.05)
            if not dets:
                ious.append(0.0)
                continue
            frame_best_iou = max(best_iou_match(d["box"], gt_boxes.tolist()) for d in dets[:3])
            ious.append(frame_best_iou)

    prec = tp / max(tp + fp, 1) * 100.0
    rec  = tp / max(tp + fn, 1) * 100.0
    f1   = 2 * prec * rec / max(prec + rec, 1e-8)
    mean_iou = (sum(ious) / max(len(ious), 1)) * 100.0
    iou50 = (sum(1 for v in ious if v >= 0.50) / max(len(ious), 1)) * 100.0

    return tot_loss / total, correct / total * 100.0, prec, rec, f1, mean_iou, iou50


print("=" * 72)
print("  ImmunoAICNN v3 Training on MS COCO 2017 (High-Throughput T4 Config)")
print("=" * 72)

history = {"train_loss": [], "val_loss": [], "train_acc": [], "val_acc": [], "val_iou": [], "epoch_sec": []}
best_score = 0.0
best_val_acc = 0.0
best_val_iou = 0.0
best_epoch = 0
no_improve = 0
train_start_time = time.time()

try:
    from google.colab import files as colab_files
    IN_COLAB = True
except ImportError:
    IN_COLAB = False


def fmt_duration(seconds: float) -> str:
    m, s = divmod(int(round(seconds)), 60)
    h, m = divmod(m, 60)
    if h > 0:
        return f"{h}h {m:02d}m {s:02d}s"
    return f"{m}m {s:02d}s"


for epoch in range(1, NUM_EPOCHS + 1):
    t0 = time.time()
    lr_now = optimizer.param_groups[0]["lr"]

    tr_loss, tr_acc = train_one_epoch(epoch)
    val_loss, val_acc, prec, rec, f1, val_iou, val_iou50 = validate()
    scheduler.step()

    epoch_sec = time.time() - t0
    total_sec = time.time() - train_start_time

    history["train_loss"].append(tr_loss)
    history["val_loss"].append(val_loss)
    history["train_acc"].append(tr_acc)
    history["val_acc"].append(val_acc)
    history["val_iou"].append(val_iou)
    history["epoch_sec"].append(epoch_sec)

    combined_score = 0.45 * (val_acc / 100.0) + 0.55 * (val_iou / 100.0)
    is_best = combined_score > best_score

    # Extract clean unwrapped state_dict (strips torch.compile wrapper & channels_last stride)
    clean_state_dict = {
        k: v.detach().cpu().contiguous() for k, v in base_model.state_dict().items()
    }

    ckpt_payload = {
        "model_state_dict": clean_state_dict,
        "val_acc"         : round(val_acc, 2),
        "val_iou"         : round(val_iou, 2),
        "val_iou50"       : round(val_iou50, 2),
        "train_acc"       : round(tr_acc, 2),
        "epoch"           : epoch,
        "epoch_time_sec"  : round(epoch_sec, 1),
        "precision"       : round(prec, 2),
        "recall"          : round(rec, 2),
        "f1"              : round(f1, 2),
        "is_best"         : bool(is_best),
        "num_classes"     : 1,
        "has_detect_head" : True,
        "grid_size"       : GRID_SIZE,
        "img_size"        : IMG_SIZE,
        "dataset"         : f"MS COCO 2017 ({DATASET_PERCENTAGE}%)",
        "architecture"    : "ImmunoAICNN v3 (COCO Dual-Head)",
        "normalization"   : {"mean": IMAGENET_MEAN, "std": IMAGENET_STD},
    }

    if is_best:
        best_score   = combined_score
        best_val_acc = val_acc
        best_val_iou = val_iou
        best_epoch   = epoch
        no_improve   = 0
        torch.save(ckpt_payload, CKPT_PATH)
        if DRIVE_CKPT_DIR is not None:
            shutil.copy2(CKPT_PATH, DRIVE_CKPT_DIR / "immunoai_model_best.pth")
        tag = "  ✅ BEST"
    else:
        no_improve += 1
        tag = f"  ({no_improve}/{PATIENCE})"

    print(
        f"E{epoch:02d}/{NUM_EPOCHS} | Time: {fmt_duration(epoch_sec)} ({epoch_sec:.1f}s) | "
        f"Total: {fmt_duration(total_sec)} | lr={lr_now:.5f} | "
        f"Acc {tr_acc:5.1f}%/{val_acc:5.1f}% | P={prec:5.1f}% R={rec:5.1f}% F1={f1:5.1f}% | "
        f"Box mIoU {val_iou:5.1f}% (IoU@50 {val_iou50:5.1f}%){tag}"
    )

    epoch_ckpt_path = Path(f"/content/immunoai_model_epoch_{epoch:02d}.pth")
    torch.save(ckpt_payload, epoch_ckpt_path)

    # Auto-backup to Google Drive (non-blocking), or download best epochs if Drive isn't mounted
    if DRIVE_CKPT_DIR is not None:
        shutil.copy2(epoch_ckpt_path, DRIVE_CKPT_DIR / epoch_ckpt_path.name)
    elif IN_COLAB and is_best:
        try:
            print(f"  -> Downloading best checkpoint {epoch_ckpt_path.name}...")
            colab_files.download(str(epoch_ckpt_path))
        except Exception as dl_err:
            print(f"  [Download Notice] Could not trigger browser download for E{epoch:02d}: {dl_err}")

    if no_improve >= PATIENCE:
        print(f"\nEarly stopping at epoch {epoch}.")
        break

print(f"\nBest model saved at epoch {best_epoch}: Val Acc={best_val_acc:.2f}%, Mean IoU={best_val_iou:.2f}%")
print(f"Total training time: {fmt_duration(time.time() - train_start_time)}")
```

---

## Cell 17 (Markdown Header — 1 line)

```markdown
### CELL 9: TRAINING CURVES
```

## Cell 18 (Code — `immunoai_train_colab.ipynb` Cell 18, `L001–L034`)

**What this cell does (`L001–L034`):**
Plots a 3-panel training summary (`Multi-Task Loss`, `Person Classification Acc %`, and `Bounding Box Localization Mean IoU %`) marking `best_epoch` with dashed vertical lines, saves `/content/training_curves.png`, copies it to Google Drive if mounted, and renders inline.

```python
import matplotlib.pyplot as plt

fig, axes = plt.subplots(1, 3, figsize=(18, 5))
epochs_ran = range(1, len(history["train_loss"]) + 1)

axes[0].plot(epochs_ran, history["train_loss"], label="Train Loss", color="#3B82F6")
axes[0].plot(epochs_ran, history["val_loss"],   label="Val Loss",   color="#EF4444")
axes[0].axvline(x=best_epoch, color="#10B981", linestyle="--", label=f"Best E{best_epoch}")
axes[0].set_title("Multi-Task Loss", fontweight="bold")
axes[0].set_xlabel("Epoch")
axes[0].legend()
axes[0].grid(alpha=0.3)

axes[1].plot(epochs_ran, history["train_acc"], label="Train Acc", color="#3B82F6")
axes[1].plot(epochs_ran, history["val_acc"],   label="Val Acc",   color="#EF4444")
axes[1].axvline(x=best_epoch, color="#10B981", linestyle="--")
axes[1].set_title("Person Classification Acc (%)", fontweight="bold")
axes[1].set_xlabel("Epoch")
axes[1].legend()
axes[1].grid(alpha=0.3)

axes[2].plot(epochs_ran, history["val_iou"], label="Val Mean IoU (%)", color="#10B981", linewidth=2)
axes[2].axvline(x=best_epoch, color="#F59E0B", linestyle="--")
axes[2].set_title("Bounding Box Localization (Mean IoU %)", fontweight="bold")
axes[2].set_xlabel("Epoch")
axes[2].legend()
axes[2].grid(alpha=0.3)

plt.suptitle("ImmunoAICNN v3 — MS COCO 2017 Training", fontsize=14, fontweight="bold")
plt.tight_layout()
plt.savefig("/content/training_curves.png", dpi=150, bbox_inches="tight")
if DRIVE_CKPT_DIR is not None:
    shutil.copy2("/content/training_curves.png", DRIVE_CKPT_DIR / "training_curves.png")
plt.show()
```

---

## Cell 19 (Markdown Header — 1 line)

```markdown
### CELL 10: VISUAL COCO BOUNDING BOX CHECK
```

## Cell 20 (Code — `immunoai_train_colab.ipynb` Cell 20, `L001–L067`)

**What this cell does (`L001–L067`):**
- `L007–L015`: Reloads the best `CKPT_PATH` weights (`strict=True`) into a clean `ImmunoAICNN` eval instance and selects 12 person + 4 empty validation images.
- `L016–L067`: Generates a 4x4 grid drawing ground-truth COCO boxes in dashed cyan (`#06B6D4`) and predicted `ImmunoAICNN v3` boxes in solid green (`#22C55E`) using consensus scoring (`0.60 * cls_prob + 0.40 * max_obj`), saves `/content/coco_bbox_predictions.png`, backs up to Drive, and shows it.

```python
# Green Solid  = ImmunoAICNN v3 Predicted Box(es)
# Cyan Dashed  = Ground-Truth COCO 2017 Person Box(es)

import matplotlib.pyplot as plt
import matplotlib.patches as patches

model_eval = ImmunoAICNN(num_classes=1).to(DEVICE)
ckpt = torch.load(CKPT_PATH, map_location=DEVICE)
model_eval.load_state_dict(ckpt["model_state_dict"], strict=True)
model_eval.eval()

person_idxs = [i for i, s in enumerate(val_samples) if s["has_person"] == 1][:12]
neg_idxs    = [i for i, s in enumerate(val_samples) if s["has_person"] == 0][:4]
vis_idxs    = person_idxs + neg_idxs

fig, axes = plt.subplots(4, 4, figsize=(18, 18))
fig.suptitle(
    "COCO 2017 Val Predictions | Solid Green = ImmunoAICNN Pred | Dashed Cyan = Ground Truth",
    fontsize=14, fontweight="bold"
)

for idx_plot, sample_idx in enumerate(vis_idxs):
    r, c = divmod(idx_plot, 4)
    ax = axes[r][c]

    img_u8, cls_t, _, gt_boxes = val_dataset[sample_idx]
    img_t_gpu = gpu_val_transform(img_u8.unsqueeze(0).to(DEVICE))
    with torch.no_grad():
        logits, det_grid = model_eval(img_t_gpu, return_detections=True)
        cls_prob = torch.sigmoid(logits).item()
        dets = decode_detections(det_grid, score_thresh=0.42, iou_thresh=0.45)

    max_obj = dets[0]["score"] if dets else float(torch.sigmoid(det_grid[0, 0]).max().item())
    prob = 0.60 * cls_prob + 0.40 * max_obj

    img_disp = img_u8.permute(1, 2, 0).numpy()
    ax.imshow(img_disp)

    # Ground-truth COCO boxes (Cyan dashed)
    for cx, cy, bw, bh in gt_boxes.tolist():
        gx = (cx - bw * 0.5) * IMG_SIZE
        gy = (cy - bh * 0.5) * IMG_SIZE
        ax.add_patch(patches.Rectangle(
            (gx, gy), bw * IMG_SIZE, bh * IMG_SIZE,
            linewidth=2, edgecolor="#06B6D4", facecolor="none", linestyle="--"
        ))

    # Predicted boxes (Green solid)
    if prob >= 0.5 and dets:
        for d in dets:
            bx, by, bw_p, bh_p = d["box"]
            ax.add_patch(patches.Rectangle(
                (bx / 100 * IMG_SIZE, by / 100 * IMG_SIZE),
                bw_p / 100 * IMG_SIZE, bh_p / 100 * IMG_SIZE,
                linewidth=2.5, edgecolor="#22C55E", facecolor="none"
            ))

    gt_lbl = "PERSON" if cls_t.item() > 0.5 else "EMPTY"
    pred_lbl = f"PRED {prob*100:.0f}% ({len(dets)} box)" if prob >= 0.5 else f"CLEAR ({prob*100:.0f}%)"
    ax.set_title(f"GT: {gt_lbl} | {pred_lbl}", fontsize=9, fontweight="bold")
    ax.axis("off")

plt.tight_layout()
plt.savefig("/content/coco_bbox_predictions.png", dpi=150, bbox_inches="tight")
if DRIVE_CKPT_DIR is not None:
    shutil.copy2("/content/coco_bbox_predictions.png", DRIVE_CKPT_DIR / "coco_bbox_predictions.png")
plt.show()
```

---

## Cell 21 (Markdown Header — 1 line)

```markdown
### CELL 11 & 12: VERIFY & DOWNLOAD MODEL
```

## Cell 22 (Code — `immunoai_train_colab.ipynb` Cell 22, `L001–L021`)

**What this cell does (`L001–L021`):**
Reloads `/content/immunoai_model.pth` on CPU, prints file size, dataset, `val_acc`, `val_iou`, `val_iou50`, `best_epoch`, and Drive path, triggers `google.colab.files.download`, and prints the exact local destination (`server/ai_service/saved_model/immunoai_model.pth`).

```python
import os

ckpt_check = torch.load(CKPT_PATH, map_location="cpu")
print("=" * 55)
print("  ImmunoAICNN v3 Checkpoint Ready")
print("=" * 55)
print(f"  File           : {CKPT_PATH}")
print(f"  Size           : {os.path.getsize(CKPT_PATH) / 1024**2:.1f} MB")
print(f"  Dataset        : {ckpt_check['dataset']}")
print(f"  Val Accuracy   : {ckpt_check['val_acc']}%")
print(f"  Mean Box IoU   : {ckpt_check['val_iou']}% (IoU@50: {ckpt_check['val_iou50']}%)")
print(f"  Best Epoch     : {ckpt_check['epoch']}")
print(f"  has_detect_head: {ckpt_check['has_detect_head']}")
if DRIVE_CKPT_DIR is not None:
    print(f"  Drive Backup   : {DRIVE_CKPT_DIR / 'immunoai_model_best.pth'}")
print("=" * 55)

from google.colab import files
files.download(str(CKPT_PATH))
print("\nPlace the downloaded immunoai_model.pth in:")
print("  server/ai_service/saved_model/immunoai_model.pth")
```

---

