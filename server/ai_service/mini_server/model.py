"""
ImmunoAI — YOLO-Inspired Deep Convolutional Neural Network (ImmunoAICNN v2)
Designed for Real-Time Intruder & Human Presence Detection.

Architectural Innovations (Inspired by modern YOLOv8 CSPDarknet):
  1. CBS Blocks: Conv2D -> Batch Normalization -> SiLU (Swish) activations for smooth gradient flow.
  2. C2f / CSP Residual Blocks: Cross-Stage Partial feature routing with residual shortcuts.
  3. SPPF (Spatial Pyramid Pooling - Fast): Multi-scale receptive field aggregation (k=5, 9, 13)
     allowing the model to detect humans whether standing close to the camera or far in the room.
  4. Dual-Pooling Classifier Head: Adaptive AvgPool + MaxPool concatenation -> Dense Head with Dropout.
"""

import torch
import torch.nn as nn
from pathlib import Path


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
    Allows capturing both broad full-body silhouettes and fine human facial/limb features.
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
    ImmunoAI YOLO-Inspired Deep Surveillance CNN (v2).
    Outputs a single logit representing P(Intruder / Person Present).
    """
    def __init__(self, num_classes: int = 1):
        super().__init__()

        # Stage 1: P1 (Stem Downsampler: 224x224 -> 112x112)
        self.stage1 = ConvBNSiLU(3, 32, kernel_size=3, stride=2, padding=1)

        # Stage 2: P2 (112x112 -> 56x56) + C2f
        self.stage2 = nn.Sequential(
            ConvBNSiLU(32, 64, kernel_size=3, stride=2, padding=1),
            C2fBlock(64, 64, n=1)
        )

        # Stage 3: P3 (56x56 -> 28x28) + C2f
        self.stage3 = nn.Sequential(
            ConvBNSiLU(64, 128, kernel_size=3, stride=2, padding=1),
            C2fBlock(128, 128, n=2)
        )

        # Stage 4: P4 (28x28 -> 14x14) + C2f
        self.stage4 = nn.Sequential(
            ConvBNSiLU(128, 256, kernel_size=3, stride=2, padding=1),
            C2fBlock(256, 256, n=2)
        )

        # Stage 5: P5 (14x14 -> 7x7) + SPPF (Multi-scale Receptive Field)
        self.stage5 = nn.Sequential(
            ConvBNSiLU(256, 512, kernel_size=3, stride=2, padding=1),
            SPPFBlock(512, 512, k=5)
        )

        # Dual Pooling Head: Combines Average Intensity and Peak Texture Features
        self.avg_pool = nn.AdaptiveAvgPool2d((1, 1))
        self.max_pool = nn.AdaptiveMaxPool2d((1, 1))

        # Classification Head (Regularized with Dropout and SiLU)
        self.classifier = nn.Sequential(
            nn.Flatten(),
            nn.Dropout(p=0.35),
            nn.Linear(512 * 2, 128),
            nn.SiLU(inplace=True),
            nn.Dropout(p=0.2),
            nn.Linear(128, num_classes)
        )

        # Spatial Detection Head (YOLO-style Anchor-Free Grid Head: [B, 5, G, G])
        # Predicts per-cell [objectness_logit, tx, ty, tw, th] trained on COCO person boxes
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

        # Dual pooling: 512 (avg) + 512 (max) = 1024-dim representation
        avg_feat = self.avg_pool(x5)
        max_feat = self.max_pool(x5)
        pooled = torch.cat([avg_feat, max_feat], dim=1)

        logits = self.classifier(pooled)
        if return_detections:
            det_grid = self.detect_head(x5)
            return logits, det_grid
        return logits


# Alias for clarity
ImmunoYoloCNN = ImmunoAICNN


def nms_xyxy(boxes: torch.Tensor, scores: torch.Tensor, iou_threshold: float = 0.45) -> torch.Tensor:
    """Pure-PyTorch Non-Maximum Suppression on [N, 4] (x1, y1, x2, y2) boxes."""
    if boxes.numel() == 0:
        return torch.empty((0,), dtype=torch.long, device=boxes.device)

    x1 = boxes[:, 0]
    y1 = boxes[:, 1]
    x2 = boxes[:, 2]
    y2 = boxes[:, 3]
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
        iou = inter / union
        order = rest[iou <= iou_threshold]

    return torch.tensor(keep, dtype=torch.long, device=boxes.device)


def decode_detections(
    det_grid: torch.Tensor,
    score_thresh: float = 0.35,
    iou_thresh: float = 0.45,
    max_boxes: int = 10,
    min_fallback_score: float = 0.15,
) -> list:
    """
    Decodes a single image's spatial detection grid [5, G, G] or [1, 5, G, G]
    into a list of detections sorted by descending confidence:
      [{"box": [x_pct, y_pct, w_pct, h_pct], "score": float}, ...]
    """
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
                round(bx1 * 100.0, 1),
                round(by1 * 100.0, 1),
                round(max(1.0, (bx2 - bx1) * 100.0), 1),
                round(max(1.0, (by2 - by1) * 100.0), 1),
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
            "box": [
                round(bx1 * 100.0, 1),
                round(by1 * 100.0, 1),
                round(w_pct, 1),
                round(h_pct, 1),
            ],
            "score": round(sc, 4),
            "confidence": round(sc * 100.0, 1),
        })
    return results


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


class ImmunoAIActivityNet(nn.Module):
    """
    ImmunoAI Step 2 — Spatio-Temporal Activity Recognition Network.
    Zero external pretrained models: initializes spatial backbone (stage1..stage5)
    from our own COCO-trained ImmunoAICNN weights, fuses bounding box geometry,
    and models motion across T=5 frames with a 2-layer BiGRU + temporal attention.

    Inputs:
      frames   : [B, T, 3, 128, 128] person crops over recent frames
      box_geom : [B, T, 4] normalized [bw, bh, aspect_ratio/3, cy]
    Outputs:
      logits   : [B, 4] over [Walking, Running, Crouching/Hiding, Fallen]
    """
    def __init__(self, num_classes: int = len(ACTIVITY_CLASSES)):
        super().__init__()
        self.num_classes = num_classes

        # Same custom CSPDarknet-inspired backbone as ImmunoAICNN (loaded from immunoai_model.pth)
        self.stage1 = ConvBNSiLU(3, 32, kernel_size=3, stride=2, padding=1)
        self.stage2 = nn.Sequential(
            ConvBNSiLU(32, 64, kernel_size=3, stride=2, padding=1),
            C2fBlock(64, 64, n=1),
        )
        self.stage3 = nn.Sequential(
            ConvBNSiLU(64, 128, kernel_size=3, stride=2, padding=1),
            C2fBlock(128, 128, n=2),
        )
        self.stage4 = nn.Sequential(
            ConvBNSiLU(128, 256, kernel_size=3, stride=2, padding=1),
            C2fBlock(256, 256, n=2),
        )
        self.stage5 = nn.Sequential(
            ConvBNSiLU(256, 512, kernel_size=3, stride=2, padding=1),
            SPPFBlock(512, 512, k=5),
        )

        self.avg_pool = nn.AdaptiveAvgPool2d((1, 1))
        self.max_pool = nn.AdaptiveMaxPool2d((1, 1))

        # Bounding box posture geometry encoder [bw, bh, aspect_ratio_norm, cy]
        self.geom_proj = nn.Sequential(
            nn.Linear(4, 32),
            nn.SiLU(inplace=True),
            nn.Linear(32, 64),
            nn.SiLU(inplace=True),
        )

        # Fuse visual (1024-dim) + box geometry (64-dim) per frame -> 256-dim
        self.frame_proj = nn.Sequential(
            nn.Dropout(p=0.3),
            nn.Linear(512 * 2 + 64, 256),
            nn.SiLU(inplace=True),
        )

        # Bidirectional temporal GRU across sequence T
        self.temporal_gru = nn.GRU(
            input_size=256,
            hidden_size=192,
            num_layers=2,
            batch_first=True,
            bidirectional=True,
            dropout=0.25,
        )

        # Temporal attention pooling across T frames
        self.attn = nn.Sequential(
            nn.Linear(384, 64),
            nn.Tanh(),
            nn.Linear(64, 1),
        )

        # 4-Class Activity Head
        self.head = nn.Sequential(
            nn.Dropout(p=0.35),
            nn.Linear(384, 128),
            nn.SiLU(inplace=True),
            nn.Dropout(p=0.2),
            nn.Linear(128, num_classes),
        )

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
        """Runs spatial backbone stage1..stage5 on [N, 3, H, W] -> [N, 1024]."""
        x = self.stage1(frames)
        x = self.stage2(x)
        x = self.stage3(x)
        x = self.stage4(x)
        x = self.stage5(x)
        pooled = torch.cat([self.avg_pool(x), self.max_pool(x)], dim=1)
        return pooled.flatten(1)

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


def get_model(weights_path: str = None, device: str = "cpu") -> ImmunoAICNN:
    """Factory function to instantiate ImmunoAICNN and load weights if available"""
    model = ImmunoAICNN()
    if weights_path and Path(weights_path).exists():
        try:
            checkpoint = torch.load(weights_path, map_location=device)
            if isinstance(checkpoint, dict) and "model_state_dict" in checkpoint:
                model.load_state_dict(checkpoint["model_state_dict"], strict=False)
            elif isinstance(checkpoint, dict) and "state_dict" in checkpoint:
                model.load_state_dict(checkpoint["state_dict"], strict=False)
            else:
                model.load_state_dict(checkpoint, strict=False)
            print(f"[ImmunoAI] Loaded trained model weights from: {weights_path}")
        except Exception as e:
            print(f"[ImmunoAI Warning] Could not load weights from {weights_path}: {e}")
    else:
        print("[ImmunoAI] Initialized fresh ImmunoAICNN architecture.")

    model.to(device)
    model.eval()
    return model


if __name__ == "__main__":
    dummy = torch.randn(2, 3, 224, 224)
    net = ImmunoAICNN()
    out, det = net(dummy, return_detections=True)
    params = sum(p.numel() for p in net.parameters() if p.requires_grad)
    print("ImmunoAICNN v3 (COCO Dual-Head) compiled successfully!")
    print(f"Input shape:     {dummy.shape}")
    print(f"Logits shape:    {out.shape}")
    print(f"Det Grid shape:  {det.shape}")
    print(f"Trainable Parameters: {params:,} (~{params/1e6:.2f}M)")

    act_net = ImmunoAIActivityNet()
    act_out = act_net(torch.randn(2, 5, 3, 128, 128), torch.randn(2, 5, 4))
    act_params = sum(p.numel() for p in act_net.parameters() if p.requires_grad)
    print(f"\nImmunoAIActivityNet compiled successfully! Output: {act_out.shape} | Params: {act_params:,} (~{act_params/1e6:.2f}M)")
