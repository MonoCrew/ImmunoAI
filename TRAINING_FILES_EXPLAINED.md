# ImmunoAI Training Notebooks — Line-by-Line Reference Guide

This document explains **every cell and every line** of both Google Colab training notebooks in this repository:

1. **Part 1 — `immunoai_train_colab.ipynb`** (23 cells total: Cells `0`–`22`) — **Step 1**: Trains `ImmunoAICNN v3` from scratch on MS COCO 2017 (`person` vs non-person + 7x7 spatial bounding-box regression) to produce `immunoai_model.pth`.
2. **Part 2 — `immunoai_activity_colab.ipynb`** (15 cells total: Cells `0`–`14`) — **Step 2**: Transfers the Step 1 CNN backbone into `ImmunoAIActivityNet` (CNN + Box Geometry MLP + 2-layer BiGRU + Temporal Attention) and trains 4-class activity recognition (`Walking`, `Running`, `Crouching/Hiding`, `Fallen`) on HMDB51 + HuggingFace CCTV Fall/Posture data to produce `immunoai_activity.pth`.

> Line numbers (`L001`, `L002`, ...) refer to the 1-indexed line number inside each individual notebook cell.

---

# Part 1: `immunoai_train_colab.ipynb` (Step 1 — Person & Bounding-Box Detector)

## Cell 0 (Markdown — Notebook Overview, L001–L008)
- **L001**: Notebook title (`# ImmunoAI v3 — MS COCO 2017 Training Notebook (High-Throughput T4)`).
- **L002**: Blank separator line.
- **L003**: Summarizes the model architecture (`ImmunoAICNN v3`, custom YOLO-inspired dual-head CNN trained from scratch with zero pretrained weights).
- **L004**: Summarizes the dataset (`train2017` + `val2017`, COCO `person` class positives + hard non-person negatives).
- **L005**: Documents how to control dataset size via `DATASET_PERCENTAGE` (`1` to `100`) in Cell 2 (`### CELL 1`).
- **L006**: Summarizes T4 GPU throughput optimizations (224x224 pre-resized JPEGs, `uint8` transfers, GPU `torchvision.transforms.v2` augmentations, `BATCH_SIZE = 256`, `channels_last`, `torch.compile`, Google Drive backups).
- **L007**: Summarizes localization/precision tuning (`pos_balance = 3.0`, Zoom-Out + Zoom-In multi-scale crops, weighted consensus inference).
- **L008**: Colab pre-flight instruction (`Runtime -> Change runtime type -> T4 GPU`, then `Runtime -> Run all`).

## Cell 1 (Markdown — Section Header, L001)
- **L001**: Heading `### CELL 1: CONFIGURATION, GPU & DISK CHECK`.

## Cell 2 (Code — Configuration, GPU & Disk Check, L001–L035)
- **L001–L006**: Comment block documenting `DATASET_PERCENTAGE` options (`25%` ≈ 29.5K train images, `50%` ≈ 59.1K, `100%` = all 118,287 `train2017` images).
- **L007**: Sets `DATASET_PERCENTAGE = 100` so the full COCO `train2017` split is used.
- **L008**: Sets `SAVE_TO_DRIVE = True` to back up checkpoints to Google Drive automatically instead of relying only on Colab browser downloads.
- **L009**: Blank line.
- **L010**: Imports `subprocess` (to execute shell tools like `nvidia-smi`) and `shutil` (to check `/content` disk usage).
- **L011**: Imports PyTorch (`torch`).
- **L012**: Blank line.
- **L013**: Runs `nvidia-smi` as a subprocess and captures stdout/stderr as text to inspect the allocated GPU.
- **L014**: Prints `nvidia-smi` output if return code is `0`, otherwise prints `"nvidia-smi not found"`.
- **L015**: Blank line.
- **L016**: Prints the installed PyTorch version (`torch.__version__`).
- **L017**: Prints the CUDA toolkit version PyTorch was built against (`torch.version.cuda`).
- **L018**: Prints whether a CUDA GPU is usable (`torch.cuda.is_available()`).
- **L019**: Blank line.
- **L020**: Branches on GPU availability.
- **L021**: Queries CUDA device 0 hardware properties (name, VRAM).
- **L022**: Prints GPU model name (e.g., `Tesla T4`).
- **L023**: Converts total GPU memory bytes to GiB (`1024**3`) and prints it to 1 decimal place.
- **L024**: Sets global `DEVICE = torch.device("cuda")`.
- **L025**: Enables `torch.backends.cudnn.benchmark = True` so cuDNN auto-tunes the fastest convolution kernels for fixed 224x224 inputs.
- **L026–L028**: Fallback branch if no GPU is available: warns the user to select T4 GPU and sets `DEVICE = torch.device("cpu")`.
- **L029**: Blank line.
- **L030**: Echoes the active `DATASET_PERCENTAGE`.
- **L031**: Blank line.
- **L032**: Calls `shutil.disk_usage("/content")` returning `(total, used, free)` bytes.
- **L033**: Prints free and total disk space on `/content` in GiB.
- **L034–L035**: Warns if free space is `< 40 GB` because unzipping full COCO `train2017` requires ~37 GB peak before zip deletion (~20 GB after cleanup).

## Cell 3 (Markdown — Section Header, L001)
- **L001**: Heading `### CELL 2: INSTALL TOOLS & MOUNT GOOGLE DRIVE`.

## Cell 4 (Code — Install Tools & Mount Google Drive, L001–L021)
- **L001**: Comment explaining why `aria2` is installed (16 parallel connections download 18 GB COCO in ~2–3 min on Colab).
- **L002**: Blank line.
- **L003–L004**: Imports `subprocess` and `pathlib.Path`.
- **L005**: Blank line.
- **L006**: Quietly updates APT package index (`apt-get update -qq`, `check=False` so minor mirror warnings don't abort).
- **L007**: Installs `aria2` (multi-connection downloader) and `unzip` via APT.
- **L008**: Installs/verifies Python packages `tqdm` (progress bars), `matplotlib` (plots), and `Pillow` (image processing) via `pip`.
- **L009**: Confirms dependencies are ready.
- **L010**: Blank line.
- **L011**: Initializes `DRIVE_CKPT_DIR = None` as the default (local-only mode if Drive is disabled or fails).
- **L012**: Checks whether `SAVE_TO_DRIVE` is enabled.
- **L013**: Enters `try` block so running outside Colab or declining OAuth fails gracefully.
- **L014**: Imports Colab's `drive` helper.
- **L015**: Mounts Google Drive at `/content/drive` without forcing re-mount if already mounted.
- **L016**: Sets Drive backup directory path to `/content/drive/MyDrive/ImmunoAICNN_Checkpoints`.
- **L017**: Creates that folder (and parents) if it does not already exist.
- **L018**: Prints the mounted checkpoint backup path.
- **L019–L021**: Catches any mount exception, prints a fallback notice, and resets `DRIVE_CKPT_DIR = None`.

## Cell 5 (Markdown — Section Header, L001)
- **L001**: Heading `### CELL 3: DOWNLOAD MS COCO 2017 (EXACT YOLO DATASET)`.

## Cell 6 (Code — Download & Extract MS COCO 2017, L001–L058)
- **L001–L004**: Comment block listing the official COCO 2017 zip URLs and sizes (`annotations_trainval2017.zip` ~241 MB, `val2017.zip` ~815 MB / 5,000 images, `train2017.zip` ~18.0 GB / 118,287 images).
- **L005**: Blank line.
- **L006–L007**: Imports `os`, `shutil`, `subprocess`, and `Path`.
- **L008**: Blank line.
- **L009–L010**: Sets `COCO_ROOT = Path("/content/coco2017")` and ensures the directory exists.
- **L011–L012**: Blank lines.
- **L013–L014**: Defines `fast_download(url: str, dest: Path)` with docstring explaining 16-connection `aria2c` + `wget` resume fallback.
- **L015**: Checks if `aria2c` binary exists on `PATH`.
- **L016–L020**: Builds `aria2c` command: `-x 16` (max 16 connections per server), `-s 16` (16 splits), `-k 1M` (min 1 MB split size), `-c` (continue/resume), `--summary-interval=15`, output directory `-d`, output filename `-o`, and `url`.
- **L021**: Executes `aria2c`.
- **L022–L023**: Returns early if `aria2c` exited `0` and destination file exists.
- **L024**: Logs fallback message if `aria2c` failed.
- **L025**: Runs `wget -c -O <dest> <url>` with `check=True` (resumable fallback).
- **L026–L027**: Blank lines.
- **L028**: Defines `fetch_and_extract(url: str, zip_name: str, check_dir: Path)`.
- **L029–L031**: Idempotency guard: if `check_dir` already exists and is non-empty, skips downloading/unzipping.
- **L032**: Sets temporary archive path `COCO_ROOT / zip_name`.
- **L033–L034**: Prints download status and downloads via `fast_download`.
- **L035–L036**: Extracts zip quietly (`-q`) and overwrites (`-o`) into `COCO_ROOT`.
- **L037**: Deletes the `.zip` archive immediately (`unlink(missing_ok=True)`) to reclaim disk space.
- **L038**: Confirms extraction and cleanup.
- **L039–L040**: Blank lines.
- **L041–L045**: Downloads & extracts `annotations_trainval2017.zip` into `/content/coco2017/annotations`.
- **L046–L050**: Downloads & extracts `val2017.zip` into `/content/coco2017/val2017`.
- **L051–L055**: Downloads & extracts `train2017.zip` into `/content/coco2017/train2017`.
- **L056**: Blank line.
- **L057–L058**: Checks remaining free disk space on `/content` and prints a summary.

## Cell 7 (Markdown — Section Header, L001)
- **L001**: Heading `### CELL 4: PARSE COCO 2017 & PARALLEL PRE-RESIZE (224x224)`.

## Cell 8 (Code — Parse Annotations & Pre-Resize Images, L001–L133)
- **L001–L002**: Comment summarizing subset sampling (`DATASET_PERCENTAGE`) and parallel one-time pre-resizing to 224x224 so CPU JPEG decoding never starves the T4 GPU.
- **L003**: Blank line.
- **L004–L009**: Imports `json`, `random`, `defaultdict`, `ThreadPoolExecutor`, `Path`, `PIL.Image`, and `tqdm.auto.tqdm`.
- **L010**: Blank line.
- **L011**: Fixes Python's PRNG seed (`random.seed(42)`) for reproducible split sampling.
- **L012**: Blank line.
- **L013**: Sets target training resolution `IMG_SIZE = 224`.
- **L014–L015**: Sets preferred minimum normalized width (`MIN_BOX_W = 0.02`, 2%) and height (`MIN_BOX_H = 0.03`, 3%) for primary bounding boxes.
- **L016–L017**: Blank lines.
- **L018**: Defines `parse_coco_person_split(ann_file: Path, img_dir: Path, percentage: float = 100.0)`.
- **L019**: Clamps `percentage` to `[1.0, 100.0]`.
- **L020–L022**: Logs progress and loads the COCO JSON file into memory.
- **L023**: Blank line.
- **L024–L027**: Finds the COCO category ID whose `"name"` is `"person"` (raises `RuntimeError` if missing).
- **L028**: Blank line.
- **L029**: Builds lookup dict `img_map` mapping `image_id -> image metadata dict` (`width`, `height`, `file_name`).
- **L030**: Blank line.
- **L031–L033**: Initializes `any_person_img_ids` (all images containing any person annotation), `boxes_by_img` (clean non-crowd boxes `>= 2%x3%`), and `fallback_boxes_by_img` (tiny or `iscrowd` boxes).
- **L034**: Blank line.
- **L035–L037**: Loops over all COCO annotations, skipping any category other than `"person"`.
- **L038–L039**: Records `img_id` in `any_person_img_ids` so images with only small/crowd people are still labeled positive (`has_person=1`) rather than false negatives.
- **L040**: Blank line.
- **L041–L046**: Fetches image dimensions `(iw, ih)` and skips invalid/corrupt metadata (`<= 1px`).
- **L047**: Blank line.
- **L048**: Unpacks COCO `[x, y, bw, bh]` top-left pixel coordinates and size.
- **L049–L052**: Converts pixel box to `[x1, y1, x2, y2]` normalized into `[0.0, 1.0]`.
- **L053**: Blank line.
- **L054–L057**: Recomputes clamped normalized width `nw` and height `nh`, skipping degenerate zero-area boxes.
- **L058**: Blank line.
- **L059–L061**: Converts `[x1, y1, x2, y2]` to normalized center-format `[cx, cy, nw, nh]`.
- **L062**: Blank line.
- **L063–L066**: Routes clean, non-crowd boxes meeting minimum dimensions to `boxes_by_img`; puts crowd/tiny boxes in `fallback_boxes_by_img`.
- **L067**: Blank line.
- **L068–L069**: Initializes `pos_samples` and `neg_samples`.
- **L070**: Blank line.
- **L071–L074**: Iterates through every image in `img_map`, skipping if the image file is missing on disk.
- **L075**: Blank line.
- **L076–L082**: If `img_id` has a person annotation, selects `boxes_by_img` (or `fallback_boxes_by_img` if no primary box exists) and appends `{"path", "has_person": 1, "boxes"}` to `pos_samples`.
- **L083–L088**: Otherwise appends background/non-person entry (`"has_person": 0, "boxes": []`) to `neg_samples`.
- **L089**: Blank line.
- **L090–L095**: If `pct < 100.0`, shuffles positives and negatives separately and truncates both proportionally so class balance stays identical across percentages.
- **L096**: Blank line.
- **L097–L103**: Combines `pos_samples + neg_samples`, shuffles them, prints dataset counts, and returns `(samples, num_pos, num_neg)`.
- **L0104–L105**: Blank lines.
- **L106–L107**: Defines `pre_resize_samples(samples, size=224, desc="Pre-resizing")` with docstring explaining why in-place resizing is safe (normalized `[0, 1]` boxes are scale-invariant).
- **L108–L114**: Worker `_resize_one(sample)`: opens image, skips if already `(224, 224)` RGB, else converts to RGB, bilinear-resizes to `224x224`, and overwrites JPEG at `quality=92`.
- **L115**: Blank line.
- **L116–L117**: Runs `_resize_one` across all images using an 8-thread `ThreadPoolExecutor` with a `tqdm` progress bar.
- **L118–L119**: Blank lines.
- **L120–L124**: Parses COCO `instances_train2017.json` using `DATASET_PERCENTAGE`.
- **L125–L129**: Parses the full (`100.0%`) COCO `instances_val2017.json` for consistent benchmarking.
- **L130**: Blank line.
- **L131–L132**: Pre-resizes both `train_samples` and `val_samples` to `224x224`.
- **L133**: Confirms completion.

## Cell 9 (Markdown — Section Header, L001)
- **L001**: Heading `### CELL 5: ImmunoAICNN v3 ARCHITECTURE`.

## Cell 10 (Code — `ImmunoAICNN v3` Model & Inference Decoder, L001–L241)
- **L001–L002**: Comment noting this is an exact mirror of `server/ai_service/mini_server/model.py` so `strict=True` weight loading works seamlessly during deployment.
- **L003**: Blank line.
- **L004–L005**: Imports `torch` and `torch.nn as nn`.
- **L006–L007**: Blank lines.
- **L008–L017**: Defines `ConvBNSiLU(nn.Module)` (CBS building block):
  - **L008–L009**: Class declaration & docstring.
  - **L010–L014**: Constructor creates `Conv2d(..., bias=False)` -> `BatchNorm2d(out_ch)` -> `SiLU(inplace=True)`. (`bias=False` avoids redundant bias since BatchNorm already has a learnable shift).
  - **L015–L017**: `forward(x)` returns `act(bn(conv(x)))`.
- **L018–L019**: Blank lines.
- **L020–L030**: Defines `ResidualBottleneck(nn.Module)`:
  - **L020–L023**: Constructor computes `mid_ch = channels // 2`.
  - **L025**: `cv1`: `1x1` conv compressing channels `channels -> mid_ch`.
  - **L026**: `cv2`: `3x3` conv expanding back `mid_ch -> channels`.
  - **L027**: Stores `self.add = shortcut`.
  - **L029–L030**: `forward(x)` returns `x + cv2(cv1(x))` when `shortcut=True`, else `cv2(cv1(x))`.
- **L031–L032**: Blank lines.
- **L033–L050**: Defines `C2fBlock(nn.Module)` (YOLOv8 CSP cross-stage partial block):
  - **L033–L038**: Class declaration & docstring.
  - **L039–L041**: `self.c = in_ch // 2` sets half-channel split width.
  - **L042**: `cv1`: `1x1` conv producing `2 * self.c` channels (for 2 split branches).
  - **L043**: `cv2`: `1x1` conv fusing `(2 + n) * self.c` concatenated channels into `out_ch`.
  - **L044**: `self.bottlenecks`: `nn.ModuleList` of `n` chained `ResidualBottleneck(self.c)` modules.
  - **L046–L050**: `forward(x)` chunks `cv1(x)` into 2 tensors, passes the last chunk sequentially through each bottleneck appending each intermediate output to `y`, then concatenates `y` along channel dim `1` and projects via `cv2`.
- **L051–L052**: Blank lines.
- **L053–L070**: Defines `SPPFBlock(nn.Module)` (Spatial Pyramid Pooling - Fast):
  - **L053–L057**: Class declaration & docstring.
  - **L058–L060**: Sets `mid_ch = in_ch // 2`.
  - **L061**: `cv1`: `1x1` bottleneck compression.
  - **L062**: `cv2`: `1x1` fusion of 4 multi-scale maps (`mid_ch * 4 -> out_ch`).
  - **L063**: `self.m`: `MaxPool2d(kernel_size=k, stride=1, padding=k//2)` preserving spatial dimensions.
  - **L065–L070**: `forward(x)` compresses via `cv1`, applies `self.m` 3 consecutive times (`y1, y2, y3` giving effective `5x5`, `9x9`, `13x13` receptive fields), concatenates `[x, y1, y2, y3]`, and mixes via `cv2`.
- **L071–L072**: Blank lines.
- **L073–L148**: Defines `ImmunoAICNN(nn.Module)`:
  - **L073–L081**: Class docstring describing dual outputs: frame `logits` `[B, 1]` and `det_grid` `[B, 5, G, G]`.
  - **L083**: `stage1`: `3 -> 32`, stride-2 (`224 -> 112`).
  - **L084–L087**: `stage2`: stride-2 `32 -> 64` (`112 -> 56`) + `C2fBlock(64, 64, n=1)`.
  - **L088–L091**: `stage3`: stride-2 `64 -> 128` (`56 -> 28`) + `C2fBlock(128, 128, n=2)`.
  - **L092–L095**: `stage4`: stride-2 `128 -> 256` (`28 -> 14`) + `C2fBlock(256, 256, n=2)`.
  - **L096–L099**: `stage5`: stride-2 `256 -> 512` (`14 -> 7`) + `SPPFBlock(512, 512, k=5)`.
  - **L101–L102**: `avg_pool` and `max_pool` (`AdaptiveAvgPool2d(1,1)` and `AdaptiveMaxPool2d(1,1)`) extracting both global context and peak response.
  - **L104–L111**: `self.classifier` MLP head: flattens `[B, 1024, 1, 1]` -> `Dropout(0.35)` -> `Linear(1024, 128)` -> `SiLU` -> `Dropout(0.2)` -> `Linear(128, num_classes)`.
  - **L113–L117**: `self.detect_head` spatial conv head on `x5` (`[B, 512, 7, 7]`): `ConvBNSiLU(512->256)` -> `ConvBNSiLU(256->128)` -> `1x1 Conv2d(128->5)` predicting `[obj_logit, tx, ty, tw, th]` per cell.
  - **L119**: Calls `self._initialize_weights()`.
  - **L121–L131**: `_initialize_weights()`: Kaiming normal init on `Conv2d`, constant `1/0` on `BatchNorm2d`, Kaiming uniform + zero bias on `Linear`.
  - **L133–L148**: `forward(x, return_detections=False)`: passes `x` through `stage1..stage5` -> `x5`, concatenates avg+max pooled features -> `classifier(pooled) -> logits`; if `return_detections=True`, returns `(logits, self.detect_head(x5))`, else returns `logits`.
- **L149–L150**: Blank lines.
- **L151–L171**: Defines `nms_xyxy(boxes, scores, iou_threshold=0.45)` (pure PyTorch Non-Maximum Suppression):
  - **L152–L153**: Handles empty box tensor safely.
  - **L154–L155**: Unpacks `[x1, y1, x2, y2]` and computes each box area.
  - **L156–L157**: Sorts indices descending by confidence score; initializes `keep = []`.
  - **L158–L170**: Iteratively picks highest-scoring box `i`, computes pairwise intersection and union with remaining boxes, and keeps only boxes whose `IoU <= iou_threshold`.
  - **L171**: Returns kept indices as a `torch.long` tensor.
- **L172–L173**: Blank lines.
- **L174–L233**: Defines `decode_detections(det_grid, score_thresh=0.35, iou_thresh=0.45, max_boxes=10, min_fallback_score=0.15)`:
  - **L181–L184**: Removes batch dim if `[1, 5, H, W]`, extracts grid dimensions `(g_h, g_w)` and `device`.
  - **L186**: Applies sigmoid to channel 0 -> per-cell objectness probability.
  - **L187–L188**: Builds `gy` and `gx` coordinate index grids `[g_h, g_w]`.
  - **L190–L193**: Decodes normalized box coordinates: cell-relative center `(gx + sigmoid(tx)) / g_w`, `(gy + sigmoid(ty)) / g_h`, and full-image normalized `bw = sigmoid(tw)`, `bh = sigmoid(th)`.
  - **L195–L198**: Converts `(cx, cy, bw, bh)` to clamped `[x1, y1, x2, y2]` in `[0, 1]`.
  - **L200–L201**: Flattens all `G*G` cells into `scores_flat` and `boxes_flat`.
  - **L203–L215**: Filters cells `>= score_thresh`. If none pass, checks the highest-scoring cell; if it is `>= min_fallback_score`, returns that single fallback box formatted in `%` (`0..100`), else returns `[]`.
  - **L217–L219**: Applies `nms_xyxy` to passing candidates and caps to `max_boxes`.
  - **L221–L233**: Loops over kept boxes, drops micro-boxes `< 1.5%` wide or `< 2.0%` tall, formats each dict (`"box"`, `"score"`, `"confidence"`), and returns `results`.
- **L234–L235**: Blank lines.
- **L236–L241**: Sanity test: instantiates `ImmunoAICNN()`, passes dummy `(2, 3, 224, 224)` input with `return_detections=True`, counts trainable parameters (`~4.30M`), prints verification output, and deletes temporary variables.

## Cell 11 (Markdown — Section Header, L001)
- **L001**: Heading `### CELL 6: HIGH-THROUGHPUT GPU DATASET & MULTI-SCALE AUGMENTATION`.

## Cell 12 (Code — Dataset, Multi-Scale Crops & GPU Transforms, L001–L198)
- **L001–L005**: Comment explaining pipeline architecture (`BATCH_SIZE = 256`, CPU loads `uint8` + fast geometric crops/flip, GPU runs color/normalization via `transforms.v2`).
- **L006**: Blank line.
- **L007–L012**: Imports `random`, `PIL.Image`, `torch`, `Dataset`, `DataLoader`, `torchvision.transforms.functional as TF`, and `torchvision.transforms.v2 as T2`.
- **L013**: Blank line.
- **L014–L017**: Sets `IMG_SIZE = 224`, `GRID_SIZE = 224 // 32 = 7`, `BATCH_SIZE = 256`, `NUM_WORKERS = 2` (matched to Colab's 2 vCPUs).
- **L018**: Blank line.
- **L019–L020**: Defines standard `IMAGENET_MEAN` and `IMAGENET_STD` normalization constants.
- **L021–L022**: Blank lines.
- **L023–L157**: Defines `COCOPersonDetectionDataset(Dataset)`:
  - **L024–L028**: Stores `samples`, `img_size`, `grid_size`, and `augment` flag.
  - **L030–L031**: `__len__` returns number of image records.
  - **L033–L072**: `_random_crop_with_boxes(img, boxes)` (Zoom-In augmentation):
    - **L035–L042**: Picks random scale `0.70..0.98`, random crop origin `(left, top)`, and crops `img`.
    - **L044–L047**: Computes normalized crop origin/dimensions `(nx1_c, ny1_c, nw_c, nh_c)`.
    - **L049–L070**: Re-projects every `[cx, cy, bw, bh]` box into the cropped coordinate frame (`ix1..iy2`), skips boxes shrunk below `0.025 x 0.035` or `< 35%` visible (`kept_ratio < 0.35`), and keeps surviving boxes in normalized `[cx, cy, nbw, nbh]`.
    - **L072**: Returns `(img, new_boxes)`.
  - **L074–L103**: `_random_zoom_out_with_boxes(img, boxes)` (Zoom-Out augmentation for distant people):
    - **L076–L080**: Picks shrink scale `0.50..0.85` and resizes image smaller (`small`).
    - **L082–L086**: Creates a gray canvas (`pad_val` in `40..140`) of size `(W, H)` and pastes `small` at a random offset `(off_x, off_y)`.
    - **L088–L101**: Scales and translates every box into the canvas's `[0, 1]` coordinates, dropping boxes `< 0.02 x 0.03`.
    - **L103**: Returns `(canvas, new_boxes)`.
  - **L105–L157**: `__getitem__(idx)`:
    - **L106–L108**: Opens image safely in RGB mode.
    - **L110–L111**: Clones `boxes` list so augmentations don't mutate cached metadata; reads `has_person`.
    - **L113–L121**: If `self.augment`, rolls `r = random.random()`: `< 0.40` applies Zoom-In Crop, `< 0.70` (30% chance) applies Zoom-Out Pad, remaining 30% keeps full scale; updates `has_person = 1 if len(boxes) > 0 else 0` if a crop removed all people.
    - **L124–L127**: With 50% chance, horizontally flips image and mirrors box x-centers (`cx -> 1.0 - cx`).
    - **L129–L130**: Ensures final PIL size equals `(224, 224)` (needed after Zoom-In crop).
    - **L133**: Converts PIL image to raw `uint8` tensor `[3, 224, 224]` via `TF.pil_to_tensor` (4x less CPU->GPU bandwidth than `float32`).
    - **L136–L137**: Allocates empty `[5, 7, 7]` target tensor (`grid_target`) and per-cell `cell_area` tracker.
    - **L139–L149**: Assigns each ground-truth box to its center cell `(gx, gy)`; if multiple people fall in the same cell, keeps the largest area person (`area > cell_area[gy, gx]`) and writes `[1.0, cx, cy, bw, bh]`.
    - **L151–L157**: Builds `cls_target` `[1]` and variable-length `gt_boxes_tensor` `[N_gt, 4]` and returns `(img_tensor, cls_target, grid_target, gt_boxes_tensor)`.
- **L158–L159**: Blank lines.
- **L160–L167**: Defines `detection_collate_fn(batch)` so fixed-shape tensors (`imgs`, `clss`, `grids`) stack into batches while variable-length `gt_lists` stay a Python list of tensors.
- **L168–L169**: Blank lines.
- **L171–L176**: Builds `gpu_train_transform` on `DEVICE`: scales `uint8 -> float32 [0,1]`, runs vectorized `ColorJitter`, `RandomGrayscale(p=0.08)`, and ImageNet normalization.
- **L178–L181**: Builds `gpu_val_transform` on `DEVICE`: scales `uint8 -> float32 [0,1]` and normalizes.
- **L182–L183**: Blank lines.
- **L184–L185**: Instantiates `train_dataset` (`augment=True`) and `val_dataset` (`augment=False`).
- **L187–L196**: Creates `train_loader` (`shuffle=True`) and `val_loader` (`shuffle=False`) with `pin_memory=True`, `persistent_workers=True`, `prefetch_factor=2`, and `detection_collate_fn`.
- **L198**: Prints batch size and train/val batch counts.

## Cell 13 (Markdown — Section Header, L001)
- **L001**: Heading `### CELL 7: MULTI-TASK LOSS (CLASSIFICATION + BALANCED OBJECTNESS + CIoU)`.

## Cell 14 (Code — Multi-Task Loss Functions, L001–L104)
- **L001–L002**: Comments noting FP32 loss precision prevents AMP NaNs and `pos_balance = 3.0` prevents background vertical clutter false positives.
- **L003**: Blank line.
- **L004–L005**: Imports `math` and `torch.nn.functional as F`.
- **L006–L007**: Blank lines.
- **L008–L010**: `box_cxcywh_to_xyxy(box)` converts `[..., (cx, cy, w, h)]` into corner coordinates `[x1, y1, x2, y2]`.
- **L011–L012**: Blank lines.
- **L013–L053**: `compute_ciou(pred_cxcywh, gt_cxcywh)` (Complete IoU loss component):
  - **L018–L019**: Casts boxes to `float32`.
  - **L021–L022**: Converts predicted and target boxes to `xyxy`.
  - **L024–L033**: Computes intersection bounds, intersection area, clamped individual areas (`min=1e-4`), union (`+1e-6`), and `iou`.
  - **L035–L039**: Computes smallest enclosing box diagonal squared `c2`.
  - **L041**: Computes squared Euclidean distance `rho2` between predicted and GT box centers.
  - **L043–L048**: Computes aspect-ratio consistency penalty `v = (4 / pi^2) * (atan(gw/gh) - atan(pw/ph))^2`.
  - **L049–L050**: Computes aspect-ratio trade-off weight `alpha` inside `torch.no_grad()`.
  - **L052–L053**: Computes `ciou = iou - (rho2 / c2 + v * alpha)` and clamps to `[-1.0, 1.0]`.
- **L054–L055**: Blank lines.
- **L056–L104**: `compute_multitask_loss(frame_logits, det_grid, cls_targets, grid_targets)`:
  - **L063–L066**: Casts all four tensors to FP32.
  - **L069**: Computes frame binary classification loss `l_cls = BCEWithLogits(frame_logits, cls_targets)`.
  - **L072–L079**: Computes Balanced Focal Objectness loss `l_obj` on the `7x7` grid:
    - **L075**: Element-wise BCE (`reduction="none"`).
    - **L076–L077**: Focal modulation factor `(1 - exp(-bce))^1.5` down-weighting easy negative cells.
    - **L078**: Multiplies positive cell loss by `3.0` (`1.0` for negative cells).
    - **L079**: Averages over all batch cells.
  - **L082–L099**: Computes box regression loss `l_box` only where `obj_target > 0.5`:
    - **L084–L091**: Reconstructs predicted global `[cx, cy, bw, bh]` from `det_grid` channels `1..4` using `gx, gy` offsets.
    - **L093–L094**: Selects only positive cells (`[N_pos, 4]`).
    - **L096–L099**: Computes `l_ciou = (1 - CIoU).mean()`, `l_l1 = smooth_l1_loss(..., beta=0.05)`, and combines `l_box = l_ciou + 2.0 * l_l1`.
  - **L100–L101**: If a batch happens to contain zero person boxes, returns a zero tensor wired to the graph (`det_grid.sum() * 0.0`) so `.backward()` never breaks.
  - **L103–L104**: Combines weighted total loss `1.2 * l_cls + 1.5 * l_obj + 3.0 * l_box` and returns `(total, l_cls.item(), l_obj.item(), l_box.item())`.

## Cell 15 (Markdown — Section Header, L001)
- **L001**: Heading `### CELL 8: TRAINING & VALIDATION LOOP (CHANNELS_LAST + TORCH.COMPILE + DRIVE BACKUP)`.

## Cell 16 (Code — Training Loop, Validation, Checkpointing & Backup, L001–L255)
- **L001–L003**: Imports `time`, `shutil`, `Path`, and `tqdm`.
- **L005–L007**: Sets `NUM_EPOCHS = 25`, early-stopping `PATIENCE = 6`, and best checkpoint file `CKPT_PATH = Path("/content/immunoai_model.pth")`.
- **L009**: Enables AMP (`use_amp = (DEVICE.type == "cuda")`).
- **L012–L022**: Instantiates `base_model = ImmunoAICNN(num_classes=1)`. On CUDA, converts parameters to `torch.channels_last` layout for Tensor Core throughput and wraps with `torch.compile(base_model)` (falling back gracefully to eager `channels_last` if compilation errors).
- **L025–L026**: Sets `PEAK_LR = 2e-3` (scaled for batch 256) with `AdamW(..., weight_decay=1e-4)`.
- **L029–L035**: Defines `lr_lambda(epoch)` (2-epoch linear warmup `0.5 -> 1.0`, then cosine decay down to `5%` of peak LR) and creates `LambdaLR` scheduler.
- **L036**: Initializes `torch.amp.GradScaler("cuda", enabled=use_amp)`.
- **L039–L056**: Defines `best_iou_match(pred_xywh_pct, gt_cxcywh_list)`: converts `[x%, y%, w%, h%]` prediction to `[0, 1]` `xyxy` and returns maximum IoU against all ground-truth boxes in that image.
- **L059–L090**: Defines `train_one_epoch(epoch)`:
  - **L060–L062**: Sets train mode, zeroes accumulators, wraps `train_loader` in `tqdm`.
  - **L064–L071**: Transfers `uint8` images to GPU asynchronously, applies `gpu_train_transform`, switches tensor stride to `channels_last`, transfers targets.
  - **L073–L076**: Clears grads (`set_to_none=True`), runs `autocast` forward pass + FP32 `compute_multitask_loss`.
  - **L078–L082**: Scales backward pass, unscales before clipping gradients (`max_norm=5.0`), steps optimizer, updates scaler.
  - **L084–L088**: Tracks binary frame accuracy (`sigmoid >= 0.5`), weighted loss sum, and updates progress bar postfix.
  - **L090**: Returns `(avg_loss, acc_pct)`.
- **L093–L139**: Defines `@torch.no_grad() validate()`:
  - **L095–L111**: Sets eval mode, transforms `val_loader` batches with `gpu_val_transform`, runs AMP forward + loss.
  - **L113–L120**: Tracks accuracy and accumulates `tp`, `fp`, `fn` confusion counts.
  - **L122–L131**: Decodes `det_grid` boxes per positive image and logs best frame IoU across top-3 predictions into `ious`.
  - **L133–L139**: Computes Precision, Recall, F1, mean IoU (`%`), and `IoU@50` (`%` of person frames achieving `IoU >= 0.50`).
- **L142–L152**: Prints banner, initializes `history` dictionary and early-stopping trackers (`best_score`, `best_epoch`, `no_improve`, `train_start_time`).
- **L154–L158**: Checks whether running inside Google Colab (`IN_COLAB`).
- **L161–L166**: Defines `fmt_duration(seconds)` formatting elapsed seconds into `"Xh YYm ZZs"` or `"Ym ZZs"`.
- **L169–L252**: Main epoch loop (`1..NUM_EPOCHS`):
  - **L170–L175**: Records start time and LR, runs `train_one_epoch` and `validate`, steps LR scheduler.
  - **L177–L185**: Computes elapsed epoch/total duration and appends metrics to `history`.
  - **L187–L188**: Computes combined selection score `0.45 * val_acc + 0.55 * val_iou` and checks `is_best`.
  - **L191–L193**: Extracts unwrapped `base_model.state_dict()` on CPU with standard contiguous strides (stripping `_orig_mod.` compile prefixes and `channels_last` strides).
  - **L195–L214**: Builds `ckpt_payload` metadata dictionary (`model_state_dict`, `val_acc`, `val_iou`, `val_iou50`, `precision`, `recall`, `f1`, `grid_size`, `img_size`, `architecture`, `normalization`, etc.).
  - **L216–L228**: If `is_best`, resets `no_improve`, saves `CKPT_PATH` (`/content/immunoai_model.pth`), copies to Drive as `immunoai_model_best.pth`, and marks `✅ BEST`; otherwise increments `no_improve`.
  - **L230–L235**: Prints formatted epoch summary line.
  - **L237–L248**: Saves per-epoch snapshot `/content/immunoai_model_epoch_XX.pth` and backs up to Drive (or triggers browser download if Drive isn't mounted and epoch is best).
  - **L250–L252**: Triggers early stopping if `no_improve >= PATIENCE`.
- **L254–L255**: Prints final summary of best epoch, accuracy, mean IoU, and total training time.

## Cell 17 (Markdown — Section Header, L001)
- **L001**: Heading `### CELL 9: TRAINING CURVES`.

## Cell 18 (Code — Plot Loss, Accuracy & mIoU Curves, L001–L034)
- **L001**: Imports `matplotlib.pyplot as plt`.
- **L003–L004**: Creates 1x3 subplot figure (`18x5`) and epoch x-axis range.
- **L006–L012**: Subplot 0: plots `train_loss` vs `val_loss` with dashed vertical line at `best_epoch`.
- **L014–L020**: Subplot 1: plots `train_acc` vs `val_acc` (`%`) with `best_epoch` marker.
- **L022–L027**: Subplot 2: plots `val_iou` (`%`) across epochs with `best_epoch` marker.
- **L029–L034**: Sets suptitle, tight layout, saves `/content/training_curves.png` (copies to Drive if mounted), and renders figure inline.

## Cell 19 (Markdown — Section Header, L001)
- **L001**: Heading `### CELL 10: VISUAL COCO BOUNDING BOX CHECK`.

## Cell 20 (Code — 4x4 Visual Validation Grid, L001–L067)
- **L001–L002**: Color legend comments (Green Solid = model prediction, Cyan Dashed = COCO ground truth).
- **L004–L005**: Imports `plt` and `matplotlib.patches`.
- **L007–L010**: Instantiates fresh `ImmunoAICNN`, loads best `CKPT_PATH` weights with `strict=True`, sets `eval()`.
- **L012–L014**: Picks first 12 person validation samples and first 4 empty-scene samples (16 total).
- **L016–L020**: Creates 4x4 figure (`18x18`) with title.
- **L022–L061**: Loops over the 16 samples:
  - **L023–L024**: Maps linear index to subplot `(r, c)`.
  - **L026–L027**: Fetches raw `uint8` image and transforms to GPU tensor via `gpu_val_transform`.
  - **L028–L034**: Runs `model_eval`, computes `cls_prob`, decodes boxes (`score_thresh=0.42`, `iou_thresh=0.45`), and computes blended frame probability `0.60 * cls_prob + 0.40 * max_obj`.
  - **L036–L037**: Converts `[3, H, W]` -> `[H, W, 3]` numpy array and displays image.
  - **L040–L046**: Draws every ground-truth COCO box in dashed cyan (`#06B6D4`).
  - **L049–L056**: If `prob >= 0.5` and `dets` exist, draws each predicted box in solid green (`#22C55E`).
  - **L058–L061**: Formats subplot title with GT and prediction confidence/box count and hides axis ticks.
- **L063–L067**: Saves `/content/coco_bbox_predictions.png`, copies to Drive if mounted, and displays plot.

## Cell 21 (Markdown — Section Header, L001)
- **L001**: Heading `### CELL 11 & 12: VERIFY & DOWNLOAD MODEL`.

## Cell 22 (Code — Checkpoint Verification & Browser Download, L001–L021)
- **L001**: Imports `os`.
- **L003**: Reloads `CKPT_PATH` on CPU to verify integrity.
- **L004–L015**: Prints formatted metadata summary (file path, MB size, dataset string, Val Acc, Mean IoU, IoU@50, best epoch, `has_detect_head`, Drive backup path if enabled).
- **L016**: Prints closing divider.
- **L018–L019**: Imports `google.colab.files` and triggers browser download of `immunoai_model.pth`.
- **L020–L021**: Prints target deployment path (`server/ai_service/saved_model/immunoai_model.pth`).

---

# Part 2: `immunoai_activity_colab.ipynb` (Step 2 — 4-Class Activity Recognition)

## Cell 0 (Markdown — Notebook Overview, L001–L007)
- **L001**: Title (`# ImmunoAI Step 2 — Activity Monitoring Training Notebook (Colab T4)`).
- **L002**: Blank line.
- **L003**: Architecture overview (`ImmunoAIActivityNet`: custom `ImmunoAICNN` backbone + Box Geometry MLP + 2-Layer BiGRU + Temporal Attention).
- **L004**: Highlights weight initialization from Step 1 `immunoai_model.pth` (`stage1..stage5`) with zero external pretrained weights.
- **L005**: Lists the 4 target classes: `Walking` (Normal — No Alert) vs `Running`, `Crouching/Hiding`, `Fallen` (Alert + Snapshot Capture).
- **L006**: Documents datasets: HMDB51 (`walk`, `run`, `pick`, `sit`, `fall_floor`) + HuggingFace `yhqs06/fall-detection-posture-classification`.
- **L007**: Output deployment path (`server/ai_service/saved_model/immunoai_activity.pth`).

## Cell 1 (Markdown — Section Header, L001)
- **L001**: Heading `### CELL 1: CONFIGURATION, GPU & GOOGLE DRIVE SETUP`.

## Cell 2 (Code — Config, GPU & Drive Mount, L001–L036)
- **L001**: `SAVE_TO_DRIVE = True` enables Drive backup for `immunoai_activity.pth`.
- **L002**: `SEQ_LEN = 5` sets temporal clip window to 5 frames (~2.5 seconds at the live dashboard's ~2 FPS inference rate).
- **L003**: `CROP_SIZE = 128` sets per-person crop resolution (`128x128`) for fast multi-person inference.
- **L004–L005**: Sets `NUM_EPOCHS = 30` and early-stopping `PATIENCE = 8`.
- **L006**: Sets `BATCH_SIZE = 64` (64 sequences * 5 frames = 320 crops per step).
- **L007**: `MAX_CLIPS_CLASS = 1800` caps training sequences per class so dataset stays balanced and trains in ~10–18 min on T4.
- **L008**: `STEP1_CKPT_PATH = None` lets Cell 4 auto-locate `immunoai_model.pth` on Drive or `/content` (or prompt upload).
- **L009**: Blank line.
- **L010–L012**: Imports `subprocess`, `shutil`, `Path`, and `torch`.
- **L014–L015**: Runs and prints `nvidia-smi`.
- **L017–L024**: Sets `DEVICE = torch.device("cuda")` + `cudnn.benchmark = True` if GPU is available, else warns and falls back to CPU.
- **L026–L036**: Initializes `DRIVE_CKPT_DIR = None`; if `SAVE_TO_DRIVE`, mounts `/content/drive` and creates `/content/drive/MyDrive/ImmunoAICNN_Checkpoints` with exception fallback.

## Cell 3 (Markdown — Section Header, L001)
- **L001**: Heading `### CELL 2: INSTALL DEPENDENCIES & LOAD STEP 1 MODEL (immunoai_model.pth)`.

## Cell 4 (Code — Dependencies & Step 1 Checkpoint Resolution, L001–L033)
- **L001–L002**: Imports `subprocess` and `Path`.
- **L004–L005**: Runs `apt-get update` and installs `unrar` (for HMDB51 `.rar` archives) and `aria2`.
- **L006**: Installs `tqdm`, `matplotlib`, `Pillow`, `opencv-python-headless`, `huggingface_hub`, and `scikit-learn`.
- **L007**: Prints confirmation.
- **L009–L021**: Builds ordered candidate path list `step1_candidates`: optional manual `STEP1_CKPT_PATH`, Drive checkpoints (`immunoai_model_best.pth`, `immunoai_model.pth`), then `/content/`.
- **L023**: Picks the first existing checkpoint path using `next(..., None)`.
- **L024–L031**: If none is found on disk, triggers `google.colab.files.upload()`, verifies upload succeeded, and resolves `STEP1_WEIGHTS`.
- **L033**: Prints resolved Step 1 checkpoint path.

## Cell 5 (Markdown — Section Header, L001)
- **L001**: Heading `### CELL 3: DOWNLOAD HMDB51 & CCTV FALL/POSTURE DATASETS`.

## Cell 6 (Code — Dataset Download & Extraction, L001–L053)
- **L001–L003**: Imports `os`, `shutil`, `subprocess`, `Path`, and `huggingface_hub.snapshot_download`.
- **L005–L009**: Sets `DATA_ROOT = Path("/content/activity_raw")`, `HMDB_DIR`, and `CCTV_DIR`, creating both directories.
- **L011–L014**: Sets HMDB51 archive path (`hmdb51_org.rar`), HuggingFace mirror URL (`Serrelab/hmdb51`, no auth required), and `NEEDED_CLASSES = ["walk", "run", "fall_floor", "pick", "sit"]`.
- **L016–L022**: If any needed HMDB51 class folder is missing and the `.rar` isn't downloaded yet, downloads it with 16-connection `aria2c` (or `wget` fallback).
- **L024–L031**: Loops through `NEEDED_CLASSES`, extracts only the `<cls>.rar` sub-archive from `hmdb51_org.rar` (`unrar x -o+`), unpacks each `<cls>.rar` into `HMDB_DIR/<cls>/`, deletes each inner `.rar`, and finally deletes `hmdb51_org.rar` to save disk space.
- **L032–L033**: Skips extraction if all 5 class folders already exist.
- **L035–L037**: Counts `.avi` video clips in each HMDB51 class folder and prints totals.
- **L039–L052**: Uses `snapshot_download` to pull `yhqs06/fall-detection-posture-classification` into `CCTV_DIR`, filtering strictly to `train/labels/*.csv`, `valid/labels/*.csv`, `train/*.mp4`, `valid/*.mp4`, and `train/pose/*.jpg`.
- **L053**: Confirms CCTV dataset path.

## Cell 7 (Markdown — Section Header, L001)
- **L001**: Heading `### CELL 4: ImmunoAICNN v3 & ImmunoAIActivityNet ARCHITECTURES`.

## Cell 8 (Code — Model Definitions for Step 1 & Step 2, L001–L199)
- **L001–L002**: Notes exact alignment with `server/ai_service/mini_server/model.py` for `strict=True` weight compatibility.
- **L004–L005**: Imports `torch` and `torch.nn as nn`.
- **L007–L013**: Defines `ACTIVITY_CLASSES = ["Walking", "Running", "Crouching/Hiding", "Fallen"]` and reverse lookup dict `CLASS_TO_IDX`.
- **L016–L152**: Re-defines Step 1 building blocks (`ConvBNSiLU`, `ResidualBottleneck`, `C2fBlock`, `SPPFBlock`), `ImmunoAICNN`, `nms_xyxy`, and `decode_detections` identically so the notebook can run Step 1 detection on video frames to auto-crop people.
  - Note: on **L122**, `decode_detections` defaults `max_boxes: int = 5`, returning `[bx, by, bw, bh]` percentage boxes and `"score"`.
- **L155–L197**: Defines `ImmunoAIActivityNet(nn.Module)`:
  - **L156–L158**: Constructor initializes `num_classes` (`4`).
  - **L159–L165**: Copies the exact `stage1..stage5`, `avg_pool`, and `max_pool` definitions from `ImmunoAICNN` so Step 1 backbone weights load directly.
  - **L166**: `self.geom_proj`: 2-layer MLP projecting 4D normalized bounding-box geometry `[bw_n, bh_n, ar_n, cy_n]` -> `32` -> `64` features with `SiLU`.
  - **L167**: `self.frame_proj`: combines `1024`-D CNN pooled appearance (`512*2`) + `64`-D box geometry (`1088` dims total) -> `Dropout(0.3)` -> `Linear(1088, 256)` -> `SiLU`.
  - **L168**: `self.temporal_gru`: 2-layer bidirectional GRU (`input_size=256`, `hidden_size=192`, bidirectional output dim = `384`, `dropout=0.25`) capturing motion dynamics across the `T=5` frame sequence.
  - **L169**: `self.attn`: temporal attention scorer (`Linear(384, 64) -> Tanh -> Linear(64, 1)`) weighting the most informative timesteps.
  - **L170**: `self.head`: final classifier (`Dropout(0.35) -> Linear(384, 128) -> SiLU -> Dropout(0.2) -> Linear(128, num_classes)`).
  - **L171–L183**: Calls `_initialize_weights()` applying Kaiming/constant init before Step 1 backbone weights are transferred.
  - **L185–L187**: `encode_frames(frames)` passes `[B*T, 3, H, W]` crops through `stage1..stage5`, concatenates avg+max pooling, and flattens to `[B*T, 1024]`.
  - **L189–L197**: `forward(frames, box_geom)`: reshapes `(b, t)` into `b*t`, computes `vis_feat` and `geom_feat`, fuses per-frame representation -> `(b, t, 256)`, runs `temporal_gru` -> `(b, t, 384)`, computes softmax attention weights across dim `1`, forms attention-pooled `context` `[b, 384]`, and returns class logits `[b, 4]`.
- **L199**: Prints `"Architectures loaded cleanly."`.

## Cell 9 (Markdown — Section Header, L001)
- **L001**: Heading `### CELL 5: EXTRACT T=5 PERSON-CROP SEQUENCES USING STEP 1 MODEL`.

## Cell 10 (Code — Automated Person Cropping & Sequence Building, L001–L198)
- **L001–L003**: Comments explaining that the user's own Step 1 model crops person boxes and builds `[5, 3, 128, 128]` `uint8` sequences + `[5, 4]` box geometry with strict clip-level train/val separation (zero clip leakage).
- **L005–L010**: Imports `csv`, `random`, `cv2`, `numpy as np`, `Image`, `tqdm`, and `TF`.
- **L012**: Fixes random seed (`42`).
- **L014–L015**: Pre-creates broadcastable `IMAGENET_MEAN` and `IMAGENET_STD` tensors `[1, 3, 1, 1]` on `DEVICE`.
- **L017–L023**: Loads `STEP1_WEIGHTS`, unwraps `model_state_dict`, instantiates `ImmunoAICNN(num_classes=1)` on `DEVICE`, loads weights (`strict=True`), sets `eval()`, and logs readiness.
- **L026–L042**: Defines `@torch.no_grad() detect_person_boxes_batch(rgb_frames)`:
  - **L029–L030**: Handles empty input list.
  - **L031–L036**: Resizes each RGB frame to `224x224`, converts to `[3, 224, 224]` normalized GPU batch tensor.
  - **L037**: Runs Step 1 `detector(batch, return_detections=True)`.
  - **L038–L042**: Decodes top box per frame (`score_thresh=0.25`, `min_fallback_score=0.12`) and returns list of `[bx, by, bw, bh]` or `None`.
- **L045–L059**: Defines `crop_and_geom_np(rgb_frame, box_pct)` (matching `predictor.py`'s `_extract_person_crop_and_geom` formula):
  - **L047–L053**: Expands `[bx, by, bw, bh]` by 10% padding on each side (`pad_w, pad_h`), clamps within image pixel bounds `(w, h)`, ensures minimum 8px crop width/height.
  - **L054**: Crops and resizes region to `(128, 128)`.
  - **L055–L058**: Computes 4 normalized geometry features: `bw_n` (clamped `[0.01, 1]`), `bh_n` (clamped `[0.01, 1]`), aspect ratio `ar_n = (bw_n / bh_n) / 3.0` clamped `[0, 1]` (tall standing ≈ `0.15`, wide fallen ≈ `0.5–1.0`), and normalized vertical center `cy_n` (`0.0` top -> `1.0` floor).
  - **L059**: Returns `(CHW uint8 crop, [bw_n, bh_n, ar_n, cy_n])`.
- **L062–L082**: Defines `sample_video_segments(video_path, t_start=None, t_end=None, target_fps=3.0, max_frames=30)`:
  - **L063–L070**: Opens video with OpenCV, computes frame step `round(fps / target_fps)`, and converts optional `[t_start, t_end]` seconds into `[f_start, f_end]` frame indices.
  - **L072–L082**: Seeks to `f_start`, reads frames sampling every `step` frames up to `max_frames`, converts `BGR -> RGB`, releases capture, and returns RGB frame list.
- **L085–L111**: Defines `frames_to_sequences(rgb_frames, label_idx, split, stride=3)`:
  - **L087–L088**: Skips clips shorter than 2 frames.
  - **L089–L097**: Batch-detects boxes with Step 1; if a frame misses detection, carries forward `last_box` (initial default `[15, 10, 70, 80]`); extracts `(crop, geom)` for every frame.
  - **L099–L101**: Pads short sequences (< 5 frames) by repeating the last crop/geometry.
  - **L103–L111**: Slides a `SEQ_LEN = 5` window with step `stride` and appends `(crops [5, 3, 128, 128], geoms [5, 4], label_idx, split)` tuples.
- **L114–L121**: Maps HMDB51 folders (`walk`, `run`, `pick`, `sit`, `fall_floor`) onto our 4 target classes (`pick` + `sit` -> `Crouching/Hiding`, `fall_floor` -> `Fallen`).
- **L123**: Initializes `train_seqs, val_seqs = [], []`.
- **L125–L134**: Iterates through HMDB51 folders, shuffles clips per folder, allocates the first 15% of whole video files to `"val"` and remaining 85% to `"train"` (preventing overlapping windows across splits), samples at `3.5 FPS` (`max_frames=20`), and extracts sequences.
- **L136–L160**: Parses CCTV Fall/Posture CSV annotations (`train/labels/*.csv` -> `"train"`, `valid/labels/*.csv` -> `"val"`):
  - **L149–L156**: Maps rows where `is_fall == "true"` or `"lie"`/`"fall"` in `action` to `Fallen`; `"sit"` to `Crouching/Hiding`; skips unrelated rows.
  - **L157–L160**: Samples `[start_time, end_time + 1.0]` segments from the paired `.mp4` at `3.0 FPS` (`max_frames=18`) and extracts sequences.
- **L162–L177**: Adds static posture crops (`CCTV_DIR/train/pose/*.jpg`) to `train_seqs` only: filenames containing `fall/lie/lying` map to `Fallen`, `squat/bend` map to `Crouching/Hiding`, repeated across `SEQ_LEN = 5` frames.
- **L180–L191**: Defines `balance_sequences(seq_list, max_per_class)` to shuffle and cap each class independently so no single class dominates training/validation.
- **L194–L198**: Balances `train_seqs` (cap `MAX_CLIPS_CLASS = 1800`) and `val_seqs` (cap `400` per class), printing per-class and total counts.

## Cell 11 (Markdown — Section Header, L001)
- **L001**: Heading `### CELL 6: DATASET, TRAINING LOOP & DRIVE BACKUP`.

## Cell 12 (Code — Dataset, Two-Phase Transfer Training & Checkpointing, L001–L165)
- **L001–L004**: Imports `time`, `math`, `shutil`, `Path`, `Dataset`, `DataLoader`, and `torchvision.transforms.v2 as T2`.
- **L006–L022**: Defines `ActivitySequenceDataset(Dataset)`:
  - **L007–L012**: Stores `seqs` and `augment` flag; implements `__len__`.
  - **L014–L022**: `__getitem__` copies `[5, 3, 128, 128]` `uint8` crops and `[5, 4]` `float32` geometries into PyTorch tensors; if `augment` (50% probability), calls `torch.flip(frames_t, dims=[3])` so all 5 frames flip consistently along width; returns `(frames_t, geoms_t, label_tensor)`.
- **L025–L035**: Defines vectorized GPU transforms `gpu_seq_train_tf` (`ToDtype` -> `ColorJitter` -> `RandomGrayscale(0.08)` -> ImageNet `Normalize`) and `gpu_seq_val_tf` (`ToDtype` -> `Normalize`). `transforms.v2` natively supports `[B, T, C, H, W]` tensors, jittering colors consistently per clip.
- **L037–L040**: Instantiates `train_ds` (`augment=True`), `val_ds` (`augment=False`), and `DataLoader`s (`BATCH_SIZE = 64`, `num_workers = 2`, `pin_memory = True`).
- **L043–L046**: Instantiates `act_model = ImmunoAIActivityNet(num_classes=4)` on `DEVICE`, filters `step1_sd` to `stage1..stage5` backbone weights, loads them with `strict=False`, and prints tensor count transferred.
- **L049–L051**: **Phase 1 freeze**: freezes `stage1..stage3` early spatial filters so randomly initialized `geom_proj`, `temporal_gru`, `attn`, and `head` stabilize first without destroying low-level edge detectors.
- **L054–L056**: Computes inverse-frequency class weights (`cls_weights`) across `train_seqs` and builds `nn.CrossEntropyLoss(weight=cls_weights, label_smoothing=0.05)`.
- **L058–L061**: Initializes `AdamW` over trainable parameters (`lr=1e-3`, `weight_decay=1e-4`), `CosineAnnealingLR` (`eta_min=5e-5`), AMP flag `use_amp`, and `GradScaler`.
- **L063–L068**: Sets output checkpoint `/content/immunoai_activity.pth`, `history` tracker, `best_val_acc`, `best_epoch`, `no_improve`, and `t_start`.
- **L071–L073**: Defines `fmt_duration(sec)` helper (`"Xm YYs"`).
- **L076–L163**: Training loop (`1..NUM_EPOCHS`):
  - **L080–L088**: **Phase 2 unfreeze at Epoch 7**: unfreezes all weights and switches to differential learning rates (`1e-4` for `stage1..stage3`, `4e-4` for `stage4..stage5` + temporal/head layers) with a fresh `CosineAnnealingLR` (`eta_min=2e-5`) over remaining epochs.
  - **L091–L110**: Training pass: applies `gpu_seq_train_tf` on GPU, runs `autocast` forward `act_model(fr, gm)` -> `CrossEntropyLoss`, scales/unscales/clips gradients (`5.0`), updates weights, and accumulates loss + accuracy.
  - **L113–L125**: Validation pass under `torch.no_grad()` using `gpu_seq_val_tf` and `autocast`.
  - **L127–L133**: Steps LR scheduler, computes epoch `tr_acc` and `va_acc` (`%`), appends history metrics.
  - **L135–L145**: Checks `va_acc > best_val_acc` and packs checkpoint `payload` (`model_state_dict`, `classes`, `seq_len`, `crop_size`, `val_acc`, `train_acc`, `epoch`, `architecture`).
  - **L146–L156**: If best, updates `best_val_acc`, resets `no_improve`, writes `/content/immunoai_activity.pth`, and copies to Google Drive if mounted; else increments `no_improve`.
  - **L158–L159**: Logs epoch time, train accuracy, val accuracy, and best/patience tag.
  - **L161–L163**: Applies early stopping only if `no_improve >= PATIENCE` **and** `epoch >= 12` (guaranteeing Phase 2 always gets several fine-tuning epochs).
- **L165**: Prints best validation accuracy, epoch, and total runtime.

## Cell 13 (Markdown — Section Header, L001)
- **L001**: Heading `### CELL 7: CONFUSION MATRIX, TRAINING CURVES & DOWNLOAD`.

## Cell 14 (Code — Evaluation Report, Confusion Matrix & Download, L001–L041)
- **L001–L002**: Imports `matplotlib.pyplot as plt`, `classification_report`, `confusion_matrix`, and `ConfusionMatrixDisplay`.
- **L004–L006**: Reloads the best saved `/content/immunoai_activity.pth` into `act_model` (`strict=True`) in `eval()` mode.
- **L008–L015**: Runs inference across the entire `val_loader` collecting ground-truth labels `y_true` and predicted class indices `y_pred`.
- **L017**: Prints per-class Precision, Recall, F1-score, and support via `classification_report(..., digits=3)`.
- **L019–L026**: Subplot 0: plots `train_acc` vs `val_acc` with dashed vertical marker at `best_epoch`.
- **L028–L030**: Subplot 1: computes and renders 4x4 `ConfusionMatrixDisplay` across `ACTIVITY_CLASSES`.
- **L032–L036**: Saves `/content/activity_evaluation.png` (copies to Drive if mounted) and renders plot inline.
- **L038–L041**: Downloads `immunoai_activity.pth` via `google.colab.files.download` and prints local target destination (`server/ai_service/saved_model/immunoai_activity.pth`).
