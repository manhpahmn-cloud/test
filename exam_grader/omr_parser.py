"""Pure Pillow + NumPy OMR engine and structured sheet parser for Vietnamese GDPT 2025 sheets.

This module is strictly decoupled from grading/scoring (`scorer.py`): it converts
photographed/scanned answer sheets (or pre-extracted JSON/CSV records) into
typed `StudentSheet` instances with full per-bubble diagnostics.
"""

from __future__ import annotations

from collections import deque
import csv
from dataclasses import dataclass
import json
import math
from pathlib import Path
from typing import Any, Dict, Iterable, List, Mapping, Optional, Sequence, Tuple, Union

import numpy as np
from PIL import Image, ImageOps

from .schema import (
    AnchorPoint,
    BubbleRadius,
    BubbleRead,
    BubbleStatus,
    ExamCodeRead,
    OMRThresholds,
    Part2ItemRead,
    Part2QuestionRead,
    Part3QuestionRead,
    StudentSheet,
    TemplateSpec,
    _parse_bool_choice,
)


class OMRParseError(ValueError):
    """Raised when an answer sheet image cannot be read or registered."""


@dataclass(frozen=True)
class DetectedComponent:
    """Connected-component candidate for a printed black square fiducial anchor."""

    cx: float
    cy: float
    x0: int
    y0: int
    x1: int
    y1: int
    width: int
    height: int
    area: int
    fill_ratio: float
    contrast: float
    halo_brightness: float
    halo_cleanliness: float


@dataclass(frozen=True)
class AnchorDetectionResult:
    """Detected outer corner coordinates in original image space and quality metrics."""

    corners: Dict[str, Tuple[float, float]]  # "TL", "TR", "BR", "BL"
    homography_dst_to_src: Tuple[float, float, float, float, float, float, float, float]
    secondary_matched: int
    confidence: float


# ---------------------------------------------------------------------------
# Low-level fast pure-NumPy image primitives (no OpenCV/SciPy dependency)
# ---------------------------------------------------------------------------


def _load_grayscale_image(image_or_path: Union[str, Path, Image.Image]) -> Tuple[Image.Image, Optional[str]]:
    """Open an image path or PIL Image, normalize EXIF orientation, and convert to L."""
    source_name: Optional[str] = None
    if isinstance(image_or_path, (str, Path)):
        path = Path(image_or_path)
        source_name = str(path)
        if not path.is_file():
            raise OMRParseError(f"Image file not found: {path}")
        try:
            with Image.open(path) as raw_im:
                transposed = ImageOps.exif_transpose(raw_im)
                gray_im = transposed.convert("L")
        except Exception as exc:
            raise OMRParseError(f"Failed to open image '{path}': {exc}") from exc
        return gray_im, source_name

    if isinstance(image_or_path, Image.Image):
        try:
            transposed = ImageOps.exif_transpose(image_or_path)
            gray_im = transposed.convert("L")
        except Exception as exc:
            raise OMRParseError(f"Failed to process PIL image: {exc}") from exc
        return gray_im, getattr(image_or_path, "filename", None) or None

    raise OMRParseError(f"Unsupported image input type: {type(image_or_path).__name__}")


def _box_mean_integral(gray: np.ndarray, radius: int) -> np.ndarray:
    """Fast O(H*W) local box mean using a 2D integral image (edge-padded)."""
    h, w = gray.shape
    r = max(1, min(radius, min(h, w) // 2))
    padded = np.pad(gray.astype(np.float64, copy=False), ((r, r), (r, r)), mode="edge")
    integ = np.pad(padded, ((1, 0), (1, 0)), mode="constant", constant_values=0.0)
    np.cumsum(integ, axis=0, out=integ)
    np.cumsum(integ, axis=1, out=integ)
    k = float((2 * r + 1) * (2 * r + 1))
    s = (
        integ[2 * r + 1 :, 2 * r + 1 :]
        - integ[:h, 2 * r + 1 :]
        - integ[2 * r + 1 :, :w]
        + integ[:h, :w]
    )
    return (s / k).astype(np.float32)


def _adaptive_dark_mask(gray: np.ndarray, window_radius: int) -> np.ndarray:
    """Detect locally dark ink pixels robustly under uneven lighting and shadows."""
    local_mean = _box_mean_integral(gray, window_radius)
    # A pixel is dark ink if it is significantly darker than its local neighborhood
    # both in absolute terms (>= 18 gray levels) and proportionally (<= 80% of local mean).
    diff = local_mean - gray
    return (diff >= 18.0) & (gray <= local_mean * 0.80)


def _connected_components_from_mask(
    mask: np.ndarray,
    min_side: int,
    max_side: int,
    min_area: int,
    max_area: int,
) -> List[Tuple[int, int, int, int, int, float, float]]:
    """Fast run-length 4-connected component extractor in pure Python + NumPy.

    Returns list of (x0, y0, x1, y1, area, cx, cy) for components within size bounds.
    """
    h, w = mask.shape
    padded = np.zeros((h, w + 2), dtype=np.int8)
    padded[:, 1:-1] = mask
    diffs = np.diff(padded, axis=1)

    start_rows, start_cols = np.nonzero(diffs == 1)
    _, end_cols = np.nonzero(diffs == -1)
    num_runs = len(start_rows)
    if num_runs == 0:
        return []

    # Union-Find over runs
    parent = list(range(num_runs))

    def find(i: int) -> int:
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i

    # Group runs by row using searchsorted
    row_offsets = np.searchsorted(start_rows, np.arange(h + 1))
    s_cols = start_cols.tolist()
    e_cols = end_cols.tolist()
    r_offs = row_offsets.tolist()

    for r in range(1, h):
        p_start, p_end = r_offs[r - 1], r_offs[r]
        c_start, c_end = r_offs[r], r_offs[r + 1]
        if p_start == p_end or c_start == c_end:
            continue
        i = p_start
        j = c_start
        while i < p_end and j < c_end:
            if e_cols[i] <= s_cols[j]:
                i += 1
            elif e_cols[j] <= s_cols[i]:
                j += 1
            else:
                ri = find(i)
                rj = find(j)
                if ri != rj:
                    if ri < rj:
                        parent[rj] = ri
                    else:
                        parent[ri] = rj
                if e_cols[i] < e_cols[j]:
                    i += 1
                else:
                    j += 1

    # Accumulate bounding boxes and moments per root
    # stats[root] = [x0, y0, x1, y1, area, sum_x, sum_y]
    stats: Dict[int, List[float]] = {}
    s_rows = start_rows.tolist()
    for idx in range(num_runs):
        root = find(idx)
        x0 = s_cols[idx]
        x1_ex = e_cols[idx]
        y = s_rows[idx]
        length = x1_ex - x0
        # sum of x in [x0, x1_ex - 1] = length * (x0 + x1_ex - 1) / 2
        sx = 0.5 * length * (x0 + x1_ex - 1)
        sy = float(length * y)
        rec = stats.get(root)
        if rec is None:
            stats[root] = [x0, y, x1_ex - 1, y, length, sx, sy]
        else:
            if x0 < rec[0]:
                rec[0] = x0
            if y < rec[1]:
                rec[1] = y
            if x1_ex - 1 > rec[2]:
                rec[2] = x1_ex - 1
            if y > rec[3]:
                rec[3] = y
            rec[4] += length
            rec[5] += sx
            rec[6] += sy

    results: List[Tuple[int, int, int, int, int, float, float]] = []
    for rec in stats.values():
        x0_i, y0_i, x1_i, y1_i = int(rec[0]), int(rec[1]), int(rec[2]), int(rec[3])
        area_i = int(rec[4])
        bw = x1_i - x0_i + 1
        bh = y1_i - y0_i + 1
        if bw < min_side or bh < min_side or bw > max_side or bh > max_side:
            continue
        if area_i < min_area or area_i > max_area:
            continue
        results.append((x0_i, y0_i, x1_i, y1_i, area_i, rec[5] / area_i, rec[6] / area_i))
    return results


# ---------------------------------------------------------------------------
# Projective homography solver (pure NumPy)
# ---------------------------------------------------------------------------


def solve_homography_matrix(
    src_pts: Sequence[Tuple[float, float]],
    dst_pts: Sequence[Tuple[float, float]],
) -> np.ndarray:
    """Solve 3x3 projective homography H such that dst ~ H @ [src_x, src_y, 1]^T."""
    if len(src_pts) != 4 or len(dst_pts) != 4:
        raise ValueError("Exactly 4 point correspondences are required")

    a_rows = np.zeros((8, 8), dtype=np.float64)
    b_vec = np.zeros(8, dtype=np.float64)
    for idx, ((x, y), (u, v)) in enumerate(zip(src_pts, dst_pts)):
        a_rows[2 * idx] = [x, y, 1.0, 0.0, 0.0, 0.0, -u * x, -u * y]
        b_vec[2 * idx] = u
        a_rows[2 * idx + 1] = [0.0, 0.0, 0.0, x, y, 1.0, -v * x, -v * y]
        b_vec[2 * idx + 1] = v

    try:
        sol = np.linalg.solve(a_rows, b_vec)
    except np.linalg.LinAlgError as exc:
        raise OMRParseError(f"Degenerate corner geometry; cannot solve homography: {exc}") from exc

    return np.array(
        [
            [sol[0], sol[1], sol[2]],
            [sol[3], sol[4], sol[5]],
            [sol[6], sol[7], 1.0],
        ],
        dtype=np.float64,
    )


def apply_homography(H: np.ndarray, pts: np.ndarray) -> np.ndarray:
    """Apply 3x3 homography H to an (N, 2) array of (x, y) points."""
    ones = np.ones((pts.shape[0], 1), dtype=np.float64)
    hom = np.hstack([pts.astype(np.float64, copy=False), ones])
    proj = hom @ H.T
    denom = np.where(np.abs(proj[:, 2:3]) < 1e-12, 1e-12, proj[:, 2:3])
    return proj[:, :2] / denom


# ---------------------------------------------------------------------------
# Fiducial anchor detection & subpixel refinement
# ---------------------------------------------------------------------------


def _verify_square_candidate(
    gray: np.ndarray,
    x0: int,
    y0: int,
    x1: int,
    y1: int,
    area: int,
    cx: float,
    cy: float,
) -> Optional[DetectedComponent]:
    """Filter a connected component for square geometry, solid core, and clean paper halo."""
    h, w = gray.shape
    bw = x1 - x0 + 1
    bh = y1 - y0 + 1
    aspect = bw / max(bh, 1)
    if aspect < 0.55 or aspect > 1.82:
        return None

    fill_ratio = area / float(bw * bh)
    # A solid square rotated up to ~20 deg has bbox fill >= 0.56; hollow circles are < 0.42
    if fill_ratio < 0.52:
        return None

    # Check inner core darkness (central 50% of bbox should be solidly dark, rejecting hollow O's)
    rx = max(1, int(round(bw * 0.25)))
    ry = max(1, int(round(bh * 0.25)))
    ix0 = max(0, int(round(cx)) - rx)
    ix1 = min(w, int(round(cx)) + rx + 1)
    iy0 = max(0, int(round(cy)) - ry)
    iy1 = min(h, int(round(cy)) + ry + 1)
    core_patch = gray[iy0:iy1, ix0:ix1]
    if core_patch.size == 0:
        return None
    core_p75 = float(np.percentile(core_patch, 75))
    core_median = float(np.median(core_patch))

    # Paper-halo verification: ring around the square from 1.25x to 2.15x half-size
    pad_out_x = max(4, int(round(bw * 0.85)))
    pad_out_y = max(4, int(round(bh * 0.85)))
    pad_in_x = max(2, int(round(bw * 0.22)))
    pad_in_y = max(2, int(round(bh * 0.22)))

    ox0 = max(0, x0 - pad_out_x)
    ox1 = min(w, x1 + pad_out_x + 1)
    oy0 = max(0, y0 - pad_out_y)
    oy1 = min(h, y1 + pad_out_y + 1)
    outer_patch = gray[oy0:oy1, ox0:ox1]
    if outer_patch.size < 16:
        return None

    ring_mask = np.ones(outer_patch.shape, dtype=bool)
    ex0 = max(0, (x0 - pad_in_x) - ox0)
    ex1 = min(outer_patch.shape[1], (x1 + pad_in_x + 1) - ox0)
    ey0 = max(0, (y0 - pad_in_y) - oy0)
    ey1 = min(outer_patch.shape[0], (y1 + pad_in_y + 1) - oy0)
    ring_mask[ey0:ey1, ex0:ex1] = False
    halo_pixels = outer_patch[ring_mask]
    if halo_pixels.size < 12:
        return None

    halo_p80 = float(np.percentile(halo_pixels, 80))
    halo_p50 = float(np.percentile(halo_pixels, 50))
    contrast = halo_p80 - core_median
    if contrast < 42.0:
        return None
    # Core must stay predominantly dark (rejects hollow circles / characters)
    if (halo_p80 - core_p75) < 28.0:
        return None
    # Paper halo must be predominantly bright (rejects dark desk blobs & thick borders)
    halo_clean = float(np.mean(halo_pixels >= (halo_p80 - max(38.0, 0.30 * contrast))))
    if halo_clean < 0.60 or halo_p50 < core_median + 0.45 * contrast:
        return None

    return DetectedComponent(
        cx=cx,
        cy=cy,
        x0=x0,
        y0=y0,
        x1=x1,
        y1=y1,
        width=bw,
        height=bh,
        area=area,
        fill_ratio=fill_ratio,
        contrast=contrast,
        halo_brightness=halo_p80,
        halo_cleanliness=halo_clean,
    )


def _refine_square_centroid_fullres(
    gray_full: np.ndarray,
    approx_x: float,
    approx_y: float,
    approx_w: float,
    approx_h: float,
) -> Tuple[float, float]:
    """Subpixel intensity-weighted centroid refinement of a dark square at full resolution."""
    h, w = gray_full.shape
    half_x = max(6, int(round(approx_w * 0.95)))
    half_y = max(6, int(round(approx_h * 0.95)))

    cx_i = int(round(approx_x))
    cy_i = int(round(approx_y))
    x0 = max(0, cx_i - half_x)
    x1 = min(w, cx_i + half_x + 1)
    y0 = max(0, cy_i - half_y)
    y1 = min(h, cy_i + half_y + 1)
    patch = gray_full[y0:y1, x0:x1].astype(np.float64)
    ph, pw = patch.shape
    if ph < 5 or pw < 5:
        return (approx_x, approx_y)

    # Estimate local paper background from patch border and dark core from inner center
    border = np.concatenate([patch[0, :], patch[-1, :], patch[1:-1, 0], patch[1:-1, -1]])
    bg = float(np.percentile(border, 80))
    seed_y = min(max(cy_i - y0, 0), ph - 1)
    seed_x = min(max(cx_i - x0, 0), pw - 1)
    core_r = max(1, int(round(min(approx_w, approx_h) * 0.25)))
    core = patch[
        max(0, seed_y - core_r) : min(ph, seed_y + core_r + 1),
        max(0, seed_x - core_r) : min(pw, seed_x + core_r + 1),
    ]
    fg = float(np.percentile(core, 25)) if core.size else float(np.min(patch))
    if bg - fg < 20.0:
        return (approx_x, approx_y)

    thresh = fg + 0.52 * (bg - fg)
    dark = patch < thresh

    # BFS from the seed pixel (or nearest dark pixel within small radius) to isolate only the anchor
    if not dark[seed_y, seed_x]:
        ys, xs = np.nonzero(dark)
        if ys.size == 0:
            return (approx_x, approx_y)
        d2 = (xs - seed_x) ** 2 + (ys - seed_y) ** 2
        best = int(np.argmin(d2))
        if d2[best] > max(approx_w, approx_h) ** 2:
            return (approx_x, approx_y)
        seed_y, seed_x = int(ys[best]), int(xs[best])

    visited = np.zeros_like(dark, dtype=bool)
    q: deque[Tuple[int, int]] = deque([(seed_y, seed_x)])
    visited[seed_y, seed_x] = True
    while q:
        ry, rx = q.popleft()
        for ny, nx in ((ry - 1, rx), (ry + 1, rx), (ry, rx - 1), (ry, rx + 1)):
            if 0 <= ny < ph and 0 <= nx < pw and dark[ny, nx] and not visited[ny, nx]:
                visited[ny, nx] = True
                q.append((ny, nx))

    weights = np.where(visited, np.clip((bg - patch) / max(bg - fg, 1.0), 0.0, 1.0), 0.0)
    total_w = float(np.sum(weights))
    if total_w <= 1e-6:
        return (approx_x, approx_y)

    yy, xx = np.mgrid[y0:y1, x0:x1]
    rx_f = float(np.sum(xx * weights) / total_w)
    ry_f = float(np.sum(yy * weights) / total_w)
    return (rx_f, ry_f)


def _quad_geometry_score(
    tl: DetectedComponent,
    tr: DetectedComponent,
    br: DetectedComponent,
    bl: DetectedComponent,
    img_w: int,
    img_h: int,
    target_ar_hw: float,
    max_cand_area: float,
    corner_size_u: float = 0.02625,
) -> Optional[float]:
    """Score a candidate (TL, TR, BR, BL) corner quadrilateral; return None if invalid."""
    # Ensure distinct candidates
    ids = {id(tl), id(tr), id(br), id(bl)}
    if len(ids) != 4:
        return None

    # Edge vectors
    top_dx, top_dy = tr.cx - tl.cx, tr.cy - tl.cy
    bot_dx, bot_dy = br.cx - bl.cx, br.cy - bl.cy
    left_dx, left_dy = bl.cx - tl.cx, bl.cy - tl.cy
    right_dx, right_dy = br.cx - tr.cx, br.cy - tr.cy

    top_len = math.hypot(top_dx, top_dy)
    bot_len = math.hypot(bot_dx, bot_dy)
    left_len = math.hypot(left_dx, left_dy)
    right_len = math.hypot(right_dx, right_dy)

    min_w = 0.25 * img_w
    min_h = 0.30 * img_h
    avg_w = 0.5 * (top_len + bot_len)
    avg_h = 0.5 * (left_len + right_len)
    if avg_w < min_w or avg_h < min_h:
        return None

    # Opposite edge ratios (allows strong perspective trapezoid while rejecting triangles)
    w_ratio = min(top_len, bot_len) / max(top_len, bot_len, 1e-6)
    h_ratio = min(left_len, right_len) / max(left_len, right_len, 1e-6)
    if w_ratio < 0.62 or h_ratio < 0.62:
        return None

    # Convexity & clockwise ordering check via cross products
    pts = [(tl.cx, tl.cy), (tr.cx, tr.cy), (br.cx, br.cy), (bl.cx, bl.cy)]
    for i in range(4):
        p0 = pts[i]
        p1 = pts[(i + 1) % 4]
        p2 = pts[(i + 2) % 4]
        v1 = (p1[0] - p0[0], p1[1] - p0[1])
        v2 = (p2[0] - p1[0], p2[1] - p1[1])
        cross = v1[0] * v2[1] - v1[1] * v2[0]
        if cross <= 0:  # Must turn clockwise in image coords (y down)
            return None
        # Interior angle near 90 deg (allow [55, 125] deg for perspective)
        n1 = math.hypot(*v1)
        n2 = math.hypot(*v2)
        cos_ext = (v1[0] * v2[0] + v1[1] * v2[1]) / max(n1 * n2, 1e-6)
        if abs(cos_ext) > 0.58:
            return None

    # Orientation sanity: top edge goes mostly right, left edge goes mostly down
    if top_dx <= 0 or bot_dx <= 0 or left_dy <= 0 or right_dy <= 0:
        return None

    # Aspect ratio check (H / W vs template aspect_ratio_hw ~ 1.4615)
    ar = avg_h / max(avg_w, 1e-6)
    if ar < target_ar_hw * 0.65 or ar > target_ar_hw * 1.45:
        return None

    # Area of quad via shoelace formula
    quad_area = 0.5 * abs(
        sum(pts[i][0] * pts[(i + 1) % 4][1] - pts[(i + 1) % 4][0] * pts[i][1] for i in range(4))
    )
    area_frac = quad_area / float(img_w * img_h)

    # Per-corner size check normalized by local edge length (factors out perspective taper
    # while rejecting quads that mix large corner anchors with smaller filled bubbles).
    exp_top = corner_size_u * top_len
    exp_bot = corner_size_u * bot_len
    corner_ratios = [
        math.sqrt(tl.area) / max(exp_top, 1.0),
        math.sqrt(tr.area) / max(exp_top, 1.0),
        math.sqrt(bl.area) / max(exp_bot, 1.0),
        math.sqrt(br.area) / max(exp_bot, 1.0),
    ]
    if min(corner_ratios) < 0.62 or max(corner_ratios) > 1.75:
        return None
    norm_consistency = min(corner_ratios) / max(max(corner_ratios), 1e-6)
    if norm_consistency < 0.62:
        return None

    areas = [tl.area, tr.area, br.area, bl.area]
    size_consistency = min(areas) / max(max(areas), 1.0)
    if size_consistency < 0.42:
        return None
    avg_marker_area = sum(areas) / 4.0
    min_marker_area = float(min(areas))
    rel_marker_size = 0.5 * min(1.0, avg_marker_area / max(max_cand_area, 1.0)) + 0.5 * min(
        1.0, min_marker_area / max(max_cand_area, 1.0)
    )

    corner_matches = [math.exp(-((r - 1.0) / 0.35) ** 2) for r in corner_ratios]
    side_match = 0.5 * min(corner_matches) + 0.5 * (sum(corner_matches) / 4.0)

    ar_match = math.exp(-((ar - target_ar_hw) / (0.28 * target_ar_hw)) ** 2)
    halo_score = 0.25 * (tl.halo_cleanliness + tr.halo_cleanliness + br.halo_cleanliness + bl.halo_cleanliness)
    fill_score = 0.25 * (tl.fill_ratio + tr.fill_ratio + br.fill_ratio + bl.fill_ratio)

    return (
        2.5 * ar_match
        + 2.2 * area_frac
        + 2.2 * side_match
        + 1.6 * rel_marker_size
        + 1.2 * norm_consistency
        + 0.8 * w_ratio * h_ratio
        + 0.6 * halo_score
        + 0.4 * fill_score
    )


def _count_matching_secondary_anchors(
    candidates: Sequence[DetectedComponent],
    tl: DetectedComponent,
    tr: DetectedComponent,
    br: DetectedComponent,
    bl: DetectedComponent,
    template: TemplateSpec,
) -> int:
    """Count how many template secondary anchors align with detected square components."""
    if not template.secondary_anchors or len(candidates) < 5:
        return 0
    try:
        H_uv_to_img = solve_homography_matrix(
            [(0.0, 0.0), (1.0, 0.0), (1.0, 1.0), (0.0, 1.0)],
            [(tl.cx, tl.cy), (tr.cx, tr.cy), (br.cx, br.cy), (bl.cx, bl.cy)],
        )
    except OMRParseError:
        return 0

    corner_ids = {id(tl), id(tr), id(br), id(bl)}
    quad_w = 0.5 * (math.hypot(tr.cx - tl.cx, tr.cy - tl.cy) + math.hypot(br.cx - bl.cx, br.cy - bl.cy))
    quad_h = 0.5 * (math.hypot(bl.cx - tl.cx, bl.cy - tl.cy) + math.hypot(br.cx - tr.cx, br.cy - tr.cy))
    sample_sec = template.secondary_anchors[0]
    exp_sec_area = (sample_sec.size_u * quad_w) * (sample_sec.size_v * quad_h)

    # Filter to non-corner candidates whose area matches secondary anchors
    sec_cands = [
        c
        for c in candidates
        if id(c) not in corner_ids and (0.40 * exp_sec_area <= c.area <= 2.10 * exp_sec_area)
    ]
    if not sec_cands:
        return 0

    sec_uv = np.array([[a.u, a.v] for a in template.secondary_anchors], dtype=np.float64)
    expected_xy = apply_homography(H_uv_to_img, sec_uv)
    cand_xy = np.array([[c.cx, c.cy] for c in sec_cands], dtype=np.float64)

    tol_sq = (max(7.0, 0.018 * quad_w)) ** 2

    # Vectorized pairwise squared distance (N_sec x N_cand)
    diff = expected_xy[:, None, :] - cand_xy[None, :, :]
    d2 = np.sum(diff * diff, axis=2)
    min_d2 = np.min(d2, axis=1)
    return int(np.sum(min_d2 <= tol_sq))


def detect_outer_corners(
    gray_im: Image.Image,
    template: TemplateSpec,
) -> AnchorDetectionResult:
    """Detect the 4 outer corner black square anchors (TL, TR, BR, BL) with subpixel precision."""
    orig_w, orig_h = gray_im.size
    if orig_w < 200 or orig_h < 200:
        raise OMRParseError(f"Image too small for OMR ({orig_w}x{orig_h})")

    # Work at <= 1200px max dimension for fast connected-component search
    scale = min(1.0, 1200.0 / float(max(orig_w, orig_h)))
    if scale < 1.0:
        work_w = max(1, int(round(orig_w * scale)))
        work_h = max(1, int(round(orig_h * scale)))
        work_im = gray_im.resize((work_w, work_h), Image.Resampling.BILINEAR)
    else:
        work_w, work_h = orig_w, orig_h
        work_im = gray_im

    work_arr = np.asarray(work_im, dtype=np.float32)
    min_dim = min(work_w, work_h)
    win_radius = max(15, int(round(min_dim * 0.04)))
    dark_mask = _adaptive_dark_mask(work_arr, win_radius)

    min_side = max(5, int(round(min_dim * 0.008)))
    max_side = max(24, int(round(min_dim * 0.085)))
    min_area = max(20, int(round(min_side * min_side * 0.55)))
    max_area = int(round(max_side * max_side * 1.15))

    raw_comps = _connected_components_from_mask(dark_mask, min_side, max_side, min_area, max_area)
    candidates: List[DetectedComponent] = []
    for x0, y0, x1, y1, area, cx, cy in raw_comps:
        comp = _verify_square_candidate(work_arr, x0, y0, x1, y1, area, cx, cy)
        if comp is not None:
            candidates.append(comp)

    if len(candidates) < 4:
        raise OMRParseError(
            f"Could not detect 4 outer corner fiducial anchors (found only {len(candidates)} square candidates)"
        )

    max_cand_area = float(max(c.area for c in candidates))

    # Build compact pools of best candidates for each corner quadrant
    # Combine corner-extremity score with marker-size preference
    def corner_pool(sign_x: float, sign_y: float, top_k: int = 10) -> List[DetectedComponent]:
        # Prefer candidates near the respective corner AND larger squares
        scored = []
        for c in candidates:
            nx = c.cx / work_w
            ny = c.cy / work_h
            corner_dist = (nx if sign_x < 0 else 1.0 - nx) + (ny if sign_y < 0 else 1.0 - ny)
            size_bonus = 0.25 * (c.area / max_cand_area)
            scored.append((corner_dist - size_bonus, c))
        scored.sort(key=lambda item: item[0])
        pool = [c for _, c in scored[:top_k]]
        # Also include top largest candidates in that half of the image
        for c in sorted(candidates, key=lambda x: x.area, reverse=True)[:12]:
            in_x = (c.cx < work_w * 0.55) if sign_x < 0 else (c.cx > work_w * 0.45)
            in_y = (c.cy < work_h * 0.55) if sign_y < 0 else (c.cy > work_h * 0.45)
            if in_x and in_y and c not in pool:
                pool.append(c)
        return pool[:14]

    tl_pool = corner_pool(-1.0, -1.0)
    tr_pool = corner_pool(+1.0, -1.0)
    br_pool = corner_pool(+1.0, +1.0)
    bl_pool = corner_pool(-1.0, +1.0)

    corner_size_u = template.outer_corners["TL"].size_u
    scored_quads: List[Tuple[float, Tuple[DetectedComponent, DetectedComponent, DetectedComponent, DetectedComponent]]] = []
    for tl in tl_pool:
        for tr in tr_pool:
            if tr.cx <= tl.cx + 0.20 * work_w:
                continue
            for bl in bl_pool:
                if bl.cy <= tl.cy + 0.25 * work_h:
                    continue
                for br in br_pool:
                    if br.cx <= bl.cx + 0.20 * work_w or br.cy <= tr.cy + 0.25 * work_h:
                        continue
                    gscore = _quad_geometry_score(
                        tl,
                        tr,
                        br,
                        bl,
                        work_w,
                        work_h,
                        template.aspect_ratio_hw,
                        max_cand_area,
                        corner_size_u=corner_size_u,
                    )
                    if gscore is not None:
                        scored_quads.append((gscore, (tl, tr, br, bl)))

    if not scored_quads:
        raise OMRParseError("Failed to form a valid quadrilateral from detected square anchors")

    scored_quads.sort(key=lambda item: item[0], reverse=True)
    # Re-rank top geometric candidates with secondary-anchor verification bonus.
    # Require a minimum floor of matching secondary anchors so accidental alignments
    # with filled bubbles (when secondary anchors are omitted) cannot override a stronger quad.
    sec_floor = max(6, int(len(template.secondary_anchors) * 0.28))
    best_total = -1e9
    best_quad = scored_quads[0][1]
    best_sec = 0
    for gscore, quad in scored_quads[:16]:
        sec_hits = _count_matching_secondary_anchors(candidates, *quad, template)
        sec_bonus = 0.25 * max(0, sec_hits - sec_floor)
        total = gscore + sec_bonus
        if total > best_total:
            best_total = total
            best_quad = quad
            best_sec = sec_hits

    tl_c, tr_c, br_c, bl_c = best_quad

    # Refine all 4 outer corner centroids to subpixel accuracy at full image resolution
    full_arr = np.asarray(gray_im, dtype=np.float32)
    inv_scale = 1.0 / scale
    refined_corners: Dict[str, Tuple[float, float]] = {}
    for name, comp in (("TL", tl_c), ("TR", tr_c), ("BR", br_c), ("BL", bl_c)):
        rx, ry = _refine_square_centroid_fullres(
            full_arr,
            comp.cx * inv_scale,
            comp.cy * inv_scale,
            comp.width * inv_scale,
            comp.height * inv_scale,
        )
        refined_corners[name] = (rx, ry)

    # Solve homography mapping canonical canvas (dst) -> original image (src) for Pillow PERSPECTIVE
    dst_pts = [
        template.uv_to_canvas(0.0, 0.0),
        template.uv_to_canvas(1.0, 0.0),
        template.uv_to_canvas(1.0, 1.0),
        template.uv_to_canvas(0.0, 1.0),
    ]
    src_pts = [
        refined_corners["TL"],
        refined_corners["TR"],
        refined_corners["BR"],
        refined_corners["BL"],
    ]
    H_dst_to_src = solve_homography_matrix(dst_pts, src_pts)
    coeffs = (
        float(H_dst_to_src[0, 0]),
        float(H_dst_to_src[0, 1]),
        float(H_dst_to_src[0, 2]),
        float(H_dst_to_src[1, 0]),
        float(H_dst_to_src[1, 1]),
        float(H_dst_to_src[1, 2]),
        float(H_dst_to_src[2, 0]),
        float(H_dst_to_src[2, 1]),
    )
    confidence = min(1.0, 0.65 + 0.35 * min(1.0, best_sec / max(len(template.secondary_anchors) * 0.6, 1.0)))
    return AnchorDetectionResult(
        corners=refined_corners,
        homography_dst_to_src=coeffs,
        secondary_matched=best_sec,
        confidence=confidence,
    )


def rectify_sheet_image(
    gray_im: Image.Image,
    template: TemplateSpec,
    detection: AnchorDetectionResult,
) -> np.ndarray:
    """Warp the original grayscale image to the canonical padded canvas as float32 array."""
    canvas_w = template.canonical_width + 2 * template.pad_x
    canvas_h = template.canonical_height + 2 * template.pad_y
    warped = gray_im.transform(
        (canvas_w, canvas_h),
        Image.Transform.PERSPECTIVE,
        detection.homography_dst_to_src,
        resample=Image.Resampling.BICUBIC,
    )
    return np.asarray(warped, dtype=np.float32)


# ---------------------------------------------------------------------------
# Secondary-anchor micro-alignment (handles subtle paper curl / lens warp)
# ---------------------------------------------------------------------------


def _detect_secondary_anchor_offsets(
    canvas: np.ndarray,
    template: TemplateSpec,
    max_shift_px: float = 18.0,
) -> Dict[str, Tuple[float, float]]:
    """Measure local (dx, dy) residual displacement at each printed fiducial anchor on the canvas."""
    h, w = canvas.shape
    offsets: Dict[str, Tuple[float, float]] = {}

    for anchor_id, anchor in template.all_anchors_by_id.items():
        ex, ey = template.uv_to_canvas(anchor.u, anchor.v)
        sw = anchor.size_u * template.canonical_width
        sh = anchor.size_v * template.canonical_height

        # Outer corners are already aligned by homography (~0 offset), still verify cheaply
        search_r = max(14, int(round(max(sw, sh) * 0.95 + max_shift_px * 0.5)))
        cx_i, cy_i = int(round(ex)), int(round(ey))
        x0 = max(0, cx_i - search_r)
        x1 = min(w, cx_i + search_r + 1)
        y0 = max(0, cy_i - search_r)
        y1 = min(h, cy_i + search_r + 1)
        patch = canvas[y0:y1, x0:x1]
        if patch.shape[0] < 12 or patch.shape[1] < 12:
            continue

        bg = float(np.percentile(patch, 85))
        fg = float(np.percentile(patch, 5))
        contrast = bg - fg
        if contrast < 45.0:
            continue

        thresh = fg + 0.45 * contrast
        dark = patch < thresh
        # Find dark component closest to expected center matching expected square area
        exp_area = sw * sh
        comps = _connected_components_from_mask(
            dark,
            min_side=max(6, int(round(min(sw, sh) * 0.55))),
            max_side=int(round(max(sw, sh) * 1.55)),
            min_area=int(round(exp_area * 0.40)),
            max_area=int(round(exp_area * 1.75)),
        )
        best_comp = None
        best_dist = max_shift_px + 1.0
        local_ex = ex - x0
        local_ey = ey - y0
        for bx0, by0, bx1, by1, area, ccx, ccy in comps:
            bw = bx1 - bx0 + 1
            bh = by1 - by0 + 1
            fill = area / float(bw * bh)
            if fill < 0.62:
                continue
            dist = math.hypot(ccx - local_ex, ccy - local_ey)
            if dist <= max_shift_px and dist < best_dist:
                best_dist = dist
                best_comp = (ccx, ccy)

        if best_comp is not None:
            dx = (x0 + best_comp[0]) - ex
            dy = (y0 + best_comp[1]) - ey
            offsets[anchor_id] = (dx, dy)

    return offsets


def _interpolate_block_offset(
    u: float,
    v: float,
    anchor_ids: Sequence[str],
    all_anchors: Mapping[str, AnchorPoint],
    detected_offsets: Mapping[str, Tuple[float, float]],
    max_clamp_px: float = 16.0,
) -> Tuple[float, float]:
    """Interpolate local (dx, dy) canvas shift for point (u, v) from block's detected anchors."""
    pts: List[Tuple[float, float, float, float]] = []
    for aid in anchor_ids:
        if aid in detected_offsets and aid in all_anchors:
            anc = all_anchors[aid]
            dx, dy = detected_offsets[aid]
            pts.append((anc.u, anc.v, dx, dy))
    if not pts:
        return (0.0, 0.0)

    if len(pts) == 1:
        dx, dy = pts[0][2], pts[0][3]
    else:
        # Inverse-distance weighted interpolation (smooth, bounded, immune to collinearity)
        w_sum = 0.0
        dx_sum = 0.0
        dy_sum = 0.0
        for au, av, adx, ady in pts:
            d2 = (u - au) ** 2 + (v - av) ** 2 + 1e-5
            weight = 1.0 / d2
            w_sum += weight
            dx_sum += weight * adx
            dy_sum += weight * ady
        dx = dx_sum / w_sum
        dy = dy_sum / w_sum

    dx = max(-max_clamp_px, min(max_clamp_px, dx))
    dy = max(-max_clamp_px, min(max_clamp_px, dy))
    return (dx, dy)


# ---------------------------------------------------------------------------
# Bubble fill sampling & classification
# ---------------------------------------------------------------------------


def sample_bubble_fill(
    canvas: np.ndarray,
    cx: float,
    cy: float,
    rx: float,
    ry: float,
    thresholds: OMRThresholds,
) -> float:
    """Measure normalized fill score in [0, 1] of a bubble core relative to local paper ring.

    Excludes the printed circle border by sampling only inside `inner_radius_ratio * R`
    and estimating local paper brightness from the 80th percentile of the outer ring
    `[bg_inner_ratio * R, bg_outer_ratio * R]`.
    """
    h, w = canvas.shape
    outer_rx = rx * thresholds.bg_outer_ratio
    outer_ry = ry * thresholds.bg_outer_ratio
    x0 = max(0, int(math.floor(cx - outer_rx)))
    x1 = min(w, int(math.ceil(cx + outer_rx)) + 1)
    y0 = max(0, int(math.floor(cy - outer_ry)))
    y1 = min(h, int(math.ceil(cy + outer_ry)) + 1)
    if x1 <= x0 or y1 <= y0:
        return 0.0

    patch = canvas[y0:y1, x0:x1]
    yy, xx = np.ogrid[y0:y1, x0:x1]
    norm_r2 = ((xx - cx) / max(rx, 1.0)) ** 2 + ((yy - cy) / max(ry, 1.0)) ** 2

    core_mask = norm_r2 <= (thresholds.inner_radius_ratio ** 2)
    bg_mask = (norm_r2 >= (thresholds.bg_inner_ratio ** 2)) & (
        norm_r2 <= (thresholds.bg_outer_ratio ** 2)
    )
    core_pixels = patch[core_mask]
    bg_pixels = patch[bg_mask]
    if core_pixels.size == 0 or bg_pixels.size == 0:
        return 0.0

    local_bg = float(np.percentile(bg_pixels, 80))
    denom = max(local_bg, 30.0)
    darkness = np.clip((local_bg - core_pixels) / denom, 0.0, 1.0)
    return float(np.mean(darkness))


def classify_bubble_group(
    scores: Mapping[str, float],
    fill_threshold: float,
    ambiguous_low: float,
    min_margin: float,
    multiple_ratio: float,
    label_context: str = "",
) -> BubbleRead:
    """Classify a single bubble row or column into SELECTED / BLANK / MULTIPLE / AMBIGUOUS."""
    score_dict = {str(k): float(v) for k, v in scores.items()}
    if not score_dict:
        return BubbleRead(
            value=None,
            status=BubbleStatus.BLANK,
            confidence=1.0,
            selected_options=[],
            fill_scores={},
        )

    ranked = sorted(score_dict.items(), key=lambda kv: kv[1], reverse=True)
    top_opt, s1 = ranked[0]
    s2 = ranked[1][1] if len(ranked) > 1 else 0.0
    margin = s1 - s2

    above_fill = [opt for opt, sc in ranked if sc >= fill_threshold]
    above_ambig = [opt for opt, sc in ranked if sc >= ambiguous_low]

    prefix = f"{label_context}: " if label_context else ""

    if len(above_fill) >= 2:
        return BubbleRead(
            value=None,
            status=BubbleStatus.MULTIPLE,
            confidence=round(min(1.0, s2 / max(s1, 1e-6)), 4),
            selected_options=above_fill,
            fill_scores=score_dict,
            warning=f"{prefix}Multiple bubbles marked ({', '.join(above_fill)})",
        )

    if len(above_fill) == 1:
        # Check if second bubble is suspiciously close (poor erasure or faint double mark)
        if margin < min_margin or (s2 >= ambiguous_low and s2 >= s1 * multiple_ratio):
            return BubbleRead(
                value=None,
                status=BubbleStatus.AMBIGUOUS,
                confidence=round(max(0.0, min(0.5, margin / max(min_margin, 1e-6) * 0.5)), 4),
                selected_options=above_ambig or [top_opt],
                fill_scores=score_dict,
                warning=(
                    f"{prefix}Ambiguous mark between {', '.join(above_ambig or [top_opt])} "
                    f"(top={s1:.3f}, second={s2:.3f}, margin={margin:.3f})"
                ),
            )
        conf = min(
            1.0,
            0.55
            + 0.25 * min(1.0, (s1 - fill_threshold) / max(fill_threshold, 0.1))
            + 0.20 * min(1.0, margin / max(min_margin * 2.5, 0.1)),
        )
        return BubbleRead(
            value=top_opt,
            status=BubbleStatus.SELECTED,
            confidence=round(conf, 4),
            selected_options=[top_opt],
            fill_scores=score_dict,
        )

    # No bubble reached fill_threshold
    if s1 >= ambiguous_low:
        conf = max(
            0.0,
            min(0.5, (s1 - ambiguous_low) / max(fill_threshold - ambiguous_low, 1e-6) * 0.5),
        )
        return BubbleRead(
            value=None,
            status=BubbleStatus.AMBIGUOUS,
            confidence=round(conf, 4),
            selected_options=above_ambig,
            fill_scores=score_dict,
            warning=(
                f"{prefix}Faint/ambiguous mark on {', '.join(above_ambig)} "
                f"(max_fill={s1:.3f} < threshold={fill_threshold:.3f})"
            ),
        )

    conf = max(0.0, min(1.0, 1.0 - s1 / max(ambiguous_low, 1e-6)))
    return BubbleRead(
        value=None,
        status=BubbleStatus.BLANK,
        confidence=round(conf, 4),
        selected_options=[],
        fill_scores=score_dict,
    )


# ---------------------------------------------------------------------------
# High-level OMR Sheet Parser
# ---------------------------------------------------------------------------


class OMRParser:
    """End-to-end OMR reader converting an answer sheet image into a `StudentSheet`."""

    def __init__(
        self,
        template: Optional[TemplateSpec] = None,
        enable_micro_alignment: bool = True,
    ) -> None:
        self.template = template or TemplateSpec.default()
        self.enable_micro_alignment = enable_micro_alignment

    def parse_image(
        self,
        image_or_path: Union[str, Path, Image.Image],
        student_id: Optional[str] = None,
        sequence_number: Optional[str] = None,
    ) -> StudentSheet:
        """Read all bubbles (Exam Code, Part I, II, III) from an answer sheet image."""
        gray_im, source_file = _load_grayscale_image(image_or_path)
        detection = detect_outer_corners(gray_im, self.template)
        canvas = rectify_sheet_image(gray_im, self.template, detection)

        sec_offsets: Dict[str, Tuple[float, float]] = {}
        if self.enable_micro_alignment:
            sec_offsets = _detect_secondary_anchor_offsets(canvas, self.template)

        all_anchors = self.template.all_anchors_by_id
        thr = self.template.omr_thresholds
        sheet_warnings: List[str] = []

        # Helper to sample a bubble at normalized (u, v) with block micro-alignment
        def sample_uv(u: float, v: float, radius: BubbleRadius, anchor_ids: Sequence[str]) -> float:
            cx, cy = self.template.uv_to_canvas(u, v)
            if sec_offsets and anchor_ids:
                dx, dy = _interpolate_block_offset(u, v, anchor_ids, all_anchors, sec_offsets)
                cx += dx
                cy += dy
            rx = radius.ru * self.template.canonical_width
            ry = radius.rv * self.template.canonical_height
            return sample_bubble_fill(canvas, cx, cy, rx, ry, thr)

        # 1. Read 8. Mã đề thi (4 digits x rows 0..9)
        ec_layout = self.template.exam_code
        ec_digits: List[BubbleRead] = []
        for col_idx, col_u in enumerate(ec_layout.cols_u):
            col_scores = {
                row_label: sample_uv(col_u, row_v, ec_layout.radius, ec_layout.anchor_ids)
                for row_label, row_v in zip(ec_layout.rows, ec_layout.rows_v)
            }
            digit_read = classify_bubble_group(
                col_scores,
                fill_threshold=thr.exam_code_fill_threshold,
                ambiguous_low=thr.exam_code_ambiguous_low,
                min_margin=thr.exam_code_min_margin,
                multiple_ratio=thr.multiple_ratio,
                label_context=f"ExamCode col {col_idx + 1}",
            )
            ec_digits.append(digit_read)

        ec_read = self._assemble_exam_code(ec_digits)
        sheet_warnings.extend(ec_read.warnings)

        # 2. Read PHẦN I (40 multiple choice questions A/B/C/D)
        part1_answers: Dict[int, Optional[str]] = {}
        part1_details: Dict[int, BubbleRead] = {}
        p1_layout = self.template.part1
        for block in p1_layout.blocks:
            for row_idx, row_v in enumerate(block.rows_v):
                q_num = block.start_question + row_idx
                if q_num > block.end_question:
                    break
                row_scores = {
                    opt: sample_uv(col_u, row_v, p1_layout.radius, block.anchor_ids)
                    for opt, col_u in zip(p1_layout.options, block.cols_u)
                }
                q_read = classify_bubble_group(
                    row_scores,
                    fill_threshold=thr.fill_threshold,
                    ambiguous_low=thr.ambiguous_low,
                    min_margin=thr.min_margin,
                    multiple_ratio=thr.multiple_ratio,
                    label_context=f"Part1 Q{q_num}",
                )
                part1_answers[q_num] = q_read.value
                part1_details[q_num] = q_read
                if q_read.warning:
                    sheet_warnings.append(q_read.warning)

        # 3. Read PHẦN II (8 True/False questions x 4 sub-items a..d)
        part2_answers: Dict[int, Dict[str, Optional[bool]]] = {}
        part2_details: Dict[int, Part2QuestionRead] = {}
        p2_layout = self.template.part2
        true_label = p2_layout.choices[0] if len(p2_layout.choices) >= 1 else "Đúng"
        false_label = p2_layout.choices[1] if len(p2_layout.choices) >= 2 else "Sai"
        for q_layout in p2_layout.questions:
            q_num = q_layout.question_number
            q_map: Dict[str, Optional[bool]] = {}
            item_reads: Dict[str, Part2ItemRead] = {}
            q_warnings: List[str] = []
            for sub_label, row_v in zip(p2_layout.sub_items, q_layout.rows_v):
                s_true = sample_uv(q_layout.true_u, row_v, p2_layout.radius, q_layout.anchor_ids)
                s_false = sample_uv(q_layout.false_u, row_v, p2_layout.radius, q_layout.anchor_ids)
                b_read = classify_bubble_group(
                    {true_label: s_true, false_label: s_false},
                    fill_threshold=thr.fill_threshold,
                    ambiguous_low=thr.ambiguous_low,
                    min_margin=thr.min_margin,
                    multiple_ratio=thr.multiple_ratio,
                    label_context=f"Part2 Q{q_num}.{sub_label}",
                )
                bool_val: Optional[bool] = None
                if b_read.status == BubbleStatus.SELECTED:
                    bool_val = b_read.value == true_label
                q_map[sub_label] = bool_val
                item_reads[sub_label] = Part2ItemRead(
                    value=bool_val,
                    status=b_read.status,
                    confidence=b_read.confidence,
                    fill_scores=b_read.fill_scores,
                    warning=b_read.warning,
                )
                if b_read.warning:
                    q_warnings.append(b_read.warning)

            statuses = [it.status for it in item_reads.values()]
            if any(st == BubbleStatus.MULTIPLE for st in statuses):
                q_status = BubbleStatus.MULTIPLE
            elif any(st == BubbleStatus.AMBIGUOUS for st in statuses):
                q_status = BubbleStatus.AMBIGUOUS
            elif all(st == BubbleStatus.BLANK for st in statuses):
                q_status = BubbleStatus.BLANK
            else:
                q_status = BubbleStatus.SELECTED

            q_conf = min((it.confidence for it in item_reads.values()), default=0.0)
            part2_answers[q_num] = q_map
            part2_details[q_num] = Part2QuestionRead(
                items=item_reads,
                status=q_status,
                confidence=round(q_conf, 4),
                warnings=q_warnings,
            )
            sheet_warnings.extend(q_warnings)

        # 4. Read PHẦN III (6 short-answer questions x 4 columns x valid rows)
        part3_answers: Dict[int, Optional[str]] = {}
        part3_details: Dict[int, Part3QuestionRead] = {}
        p3_layout = self.template.part3
        for q_layout in p3_layout.questions:
            q_num = q_layout.question_number
            col_reads: List[BubbleRead] = []
            for col_idx, col_u in enumerate(q_layout.cols_u):
                col_scores: Dict[str, float] = {}
                for row_label, row_v in zip(p3_layout.rows, q_layout.rows_v):
                    valid_cols = p3_layout.valid_cols_by_row.get(row_label, [])
                    if col_idx in valid_cols:
                        col_scores[row_label] = sample_uv(
                            col_u, row_v, p3_layout.radius, q_layout.anchor_ids
                        )
                c_read = classify_bubble_group(
                    col_scores,
                    fill_threshold=thr.fill_threshold,
                    ambiguous_low=thr.ambiguous_low,
                    min_margin=thr.min_margin,
                    multiple_ratio=thr.multiple_ratio,
                    label_context=f"Part3 Q{q_num} col {col_idx + 1}",
                )
                col_reads.append(c_read)

            p3_read = self._assemble_part3_question(q_num, col_reads)
            part3_answers[q_num] = p3_read.value
            part3_details[q_num] = p3_read
            sheet_warnings.extend(p3_read.warnings)

        return StudentSheet(
            source_file=source_file,
            student_id=student_id,
            sequence_number=sequence_number,
            exam_code=ec_read.value,
            exam_code_detail=ec_read,
            part1=part1_answers,
            part1_details=part1_details,
            part2=part2_answers,
            part2_details=part2_details,
            part3=part3_answers,
            part3_details=part3_details,
            warnings=sheet_warnings,
            metadata={
                "template_id": self.template.template_id,
                "image_size": [gray_im.size[0], gray_im.size[1]],
                "outer_corners": {
                    k: [round(v[0], 2), round(v[1], 2)] for k, v in detection.corners.items()
                },
                "secondary_anchors_matched": detection.secondary_matched,
                "micro_aligned_anchors": len(sec_offsets),
                "registration_confidence": round(detection.confidence, 4),
            },
        )

    @staticmethod
    def _assemble_exam_code(digits: List[BubbleRead]) -> ExamCodeRead:
        warnings: List[str] = [d.warning for d in digits if d.warning]
        statuses = [d.status for d in digits]
        min_conf = min((d.confidence for d in digits), default=0.0)

        if all(st == BubbleStatus.SELECTED for st in statuses):
            code = "".join(d.value or "" for d in digits)
            return ExamCodeRead(
                value=code,
                digits=digits,
                status=BubbleStatus.SELECTED,
                confidence=round(min_conf, 4),
                warnings=warnings,
            )

        if all(st == BubbleStatus.BLANK for st in statuses):
            warnings.append("ExamCode: All exam code columns are blank")
            return ExamCodeRead(
                value=None,
                digits=digits,
                status=BubbleStatus.BLANK,
                confidence=round(min_conf, 4),
                warnings=warnings,
            )

        if any(st == BubbleStatus.MULTIPLE for st in statuses):
            return ExamCodeRead(
                value=None,
                digits=digits,
                status=BubbleStatus.MULTIPLE,
                confidence=round(min_conf, 4),
                warnings=warnings or ["ExamCode: Multiple bubbles marked in exam code"],
            )

        if any(st == BubbleStatus.AMBIGUOUS for st in statuses):
            return ExamCodeRead(
                value=None,
                digits=digits,
                status=BubbleStatus.AMBIGUOUS,
                confidence=round(min_conf, 4),
                warnings=warnings or ["ExamCode: Ambiguous mark in exam code"],
            )

        # Mix of SELECTED and BLANK (incomplete exam code)
        partial = "".join(d.value if d.status == BubbleStatus.SELECTED and d.value else "?" for d in digits)
        warnings.append(f"ExamCode: Incomplete exam code ({partial})")
        return ExamCodeRead(
            value=None,
            digits=digits,
            status=BubbleStatus.AMBIGUOUS,
            confidence=round(min_conf, 4),
            warnings=warnings,
        )

    @staticmethod
    def _assemble_part3_question(q_num: int, col_reads: List[BubbleRead]) -> Part3QuestionRead:
        warnings: List[str] = [c.warning for c in col_reads if c.warning]
        statuses = [c.status for c in col_reads]
        min_conf = min((c.confidence for c in col_reads), default=0.0)

        if all(st == BubbleStatus.BLANK for st in statuses):
            return Part3QuestionRead(
                value=None,
                columns=col_reads,
                status=BubbleStatus.BLANK,
                confidence=round(min_conf, 4),
                warnings=warnings,
            )

        if any(st == BubbleStatus.MULTIPLE for st in statuses):
            return Part3QuestionRead(
                value=None,
                columns=col_reads,
                status=BubbleStatus.MULTIPLE,
                confidence=round(min_conf, 4),
                warnings=warnings or [f"Part3 Q{q_num}: Multiple bubbles marked in a column"],
            )

        if any(st == BubbleStatus.AMBIGUOUS for st in statuses):
            return Part3QuestionRead(
                value=None,
                columns=col_reads,
                status=BubbleStatus.AMBIGUOUS,
                confidence=round(min_conf, 4),
                warnings=warnings or [f"Part3 Q{q_num}: Ambiguous mark in a column"],
            )

        # Assemble selected characters across columns
        selected_indices = [
            idx for idx, c in enumerate(col_reads) if c.status == BubbleStatus.SELECTED and c.value is not None
        ]
        chars = [col_reads[idx].value or "" for idx in selected_indices]
        assembled = "".join(chars)

        # Check for non-contiguous columns (internal blank gap like "1 _ 7 _")
        if len(selected_indices) >= 2:
            expected_span = list(range(selected_indices[0], selected_indices[-1] + 1))
            if selected_indices != expected_span:
                warnings.append(
                    f"Part3 Q{q_num}: Non-contiguous columns marked ({selected_indices}) -> '{assembled}'"
                )

        # Check for multiple commas (e.g., both col 1 and col 2 marked as ',')
        if assembled.count(",") > 1:
            warnings.append(f"Part3 Q{q_num}: Invalid multiple decimal commas ('{assembled}')")

        sel_conf = min((col_reads[idx].confidence for idx in selected_indices), default=0.0)
        return Part3QuestionRead(
            value=assembled,
            columns=col_reads,
            status=BubbleStatus.SELECTED,
            confidence=round(sel_conf, 4),
            warnings=warnings,
        )


def parse_sheet_image(
    image_or_path: Union[str, Path, Image.Image],
    template: Optional[TemplateSpec] = None,
    student_id: Optional[str] = None,
    sequence_number: Optional[str] = None,
    enable_micro_alignment: bool = True,
) -> StudentSheet:
    """Convenience wrapper to parse a single answer sheet image into a `StudentSheet`."""
    parser = OMRParser(template=template, enable_micro_alignment=enable_micro_alignment)
    return parser.parse_image(
        image_or_path=image_or_path,
        student_id=student_id,
        sequence_number=sequence_number,
    )


# ---------------------------------------------------------------------------
# Structured JSON / CSV student sheet loaders (non-OMR input path)
# ---------------------------------------------------------------------------


def _normalize_structured_bubble(raw_val: Any, context: str) -> Tuple[Optional[str], BubbleRead]:
    """Normalize a single answer token from JSON/CSV into (value, BubbleRead)."""
    if raw_val is None:
        return None, BubbleRead(value=None, status=BubbleStatus.BLANK, confidence=1.0)
    if isinstance(raw_val, list):
        cleaned = [str(x).strip().upper() for x in raw_val if str(x).strip()]
        if not cleaned:
            return None, BubbleRead(value=None, status=BubbleStatus.BLANK, confidence=1.0)
        if len(cleaned) == 1:
            return cleaned[0], BubbleRead(
                value=cleaned[0], status=BubbleStatus.SELECTED, confidence=1.0, selected_options=cleaned
            )
        return None, BubbleRead(
            value=None,
            status=BubbleStatus.MULTIPLE,
            confidence=1.0,
            selected_options=cleaned,
            warning=f"{context}: Multiple options provided ({', '.join(cleaned)})",
        )

    s = str(raw_val).strip()
    upper = s.upper()
    if upper in ("", "NONE", "NULL", "BLANK", "-"):
        return None, BubbleRead(value=None, status=BubbleStatus.BLANK, confidence=1.0)
    if upper == "MULTIPLE":
        return None, BubbleRead(
            value=None,
            status=BubbleStatus.MULTIPLE,
            confidence=1.0,
            warning=f"{context}: Marked as MULTIPLE",
        )
    if upper == "AMBIGUOUS":
        return None, BubbleRead(
            value=None,
            status=BubbleStatus.AMBIGUOUS,
            confidence=0.0,
            warning=f"{context}: Marked as AMBIGUOUS",
        )
    return upper, BubbleRead(value=upper, status=BubbleStatus.SELECTED, confidence=1.0, selected_options=[upper])


def parse_student_sheet_from_dict(data: Mapping[str, Any]) -> StudentSheet:
    """Parse a `StudentSheet` from either full serialized schema or simplified answer dict."""
    if not isinstance(data, Mapping):
        raise ValueError(f"Expected mapping for StudentSheet, got {type(data).__name__}")

    # If full detail maps are already present, delegate directly to StudentSheet.from_dict
    if any(k in data for k in ("part1_details", "part2_details", "part3_details", "exam_code_detail")):
        return StudentSheet.from_dict(data)

    warnings: List[str] = [str(w) for w in data.get("warnings", [])]

    ec_raw = data.get("exam_code")
    ec_val = None if ec_raw is None or str(ec_raw).strip() == "" else str(ec_raw).strip()
    ec_status = BubbleStatus.SELECTED if ec_val else BubbleStatus.BLANK
    ec_detail = ExamCodeRead(
        value=ec_val,
        status=ec_status,
        confidence=1.0 if ec_val else 0.0,
    )

    p1: Dict[int, Optional[str]] = {}
    p1_details: Dict[int, BubbleRead] = {}
    for k, v in data.get("part1", {}).items():
        q_num = int(k)
        val, detail = _normalize_structured_bubble(v, f"Part1 Q{q_num}")
        p1[q_num] = val
        p1_details[q_num] = detail
        if detail.warning:
            warnings.append(detail.warning)

    p2: Dict[int, Dict[str, Optional[bool]]] = {}
    p2_details: Dict[int, Part2QuestionRead] = {}
    for k, submap in data.get("part2", {}).items():
        q_num = int(k)
        q_map: Dict[str, Optional[bool]] = {}
        item_reads: Dict[str, Part2ItemRead] = {}
        q_warns: List[str] = []
        for sk, sv in submap.items():
            sub_key = str(sk).strip().lower()
            if isinstance(sv, str) and sv.strip().upper() in ("MULTIPLE", "AMBIGUOUS"):
                st = BubbleStatus(sv.strip().upper())
                w_msg = f"Part2 Q{q_num}.{sub_key}: Marked as {st.value}"
                q_map[sub_key] = None
                item_reads[sub_key] = Part2ItemRead(value=None, status=st, confidence=0.0, warning=w_msg)
                q_warns.append(w_msg)
            else:
                parsed = _parse_bool_choice(sv)
                st = BubbleStatus.SELECTED if parsed is not None else BubbleStatus.BLANK
                q_map[sub_key] = parsed
                item_reads[sub_key] = Part2ItemRead(value=parsed, status=st, confidence=1.0)
        statuses = [it.status for it in item_reads.values()]
        if any(st == BubbleStatus.MULTIPLE for st in statuses):
            q_st = BubbleStatus.MULTIPLE
        elif any(st == BubbleStatus.AMBIGUOUS for st in statuses):
            q_st = BubbleStatus.AMBIGUOUS
        elif all(st == BubbleStatus.BLANK for st in statuses):
            q_st = BubbleStatus.BLANK
        else:
            q_st = BubbleStatus.SELECTED
        p2[q_num] = q_map
        p2_details[q_num] = Part2QuestionRead(items=item_reads, status=q_st, confidence=1.0, warnings=q_warns)
        warnings.extend(q_warns)

    p3: Dict[int, Optional[str]] = {}
    p3_details: Dict[int, Part3QuestionRead] = {}
    for k, v in data.get("part3", {}).items():
        q_num = int(k)
        if v is None or str(v).strip() == "":
            p3[q_num] = None
            p3_details[q_num] = Part3QuestionRead(value=None, status=BubbleStatus.BLANK, confidence=1.0)
        else:
            s_val = str(v).strip()
            upper = s_val.upper()
            if upper in ("MULTIPLE", "AMBIGUOUS"):
                st = BubbleStatus(upper)
                w_msg = f"Part3 Q{q_num}: Marked as {st.value}"
                p3[q_num] = None
                p3_details[q_num] = Part3QuestionRead(value=None, status=st, confidence=0.0, warnings=[w_msg])
                warnings.append(w_msg)
            else:
                p3[q_num] = s_val
                p3_details[q_num] = Part3QuestionRead(value=s_val, status=BubbleStatus.SELECTED, confidence=1.0)

    return StudentSheet(
        source_file=data.get("source_file"),
        student_id=data.get("student_id"),
        sequence_number=data.get("sequence_number"),
        exam_code=ec_val,
        exam_code_detail=ec_detail,
        part1=p1,
        part1_details=p1_details,
        part2=p2,
        part2_details=p2_details,
        part3=p3,
        part3_details=p3_details,
        warnings=warnings,
        metadata=dict(data.get("metadata", {})),
    )


def load_student_sheets_from_json(path: Union[str, Path]) -> List[StudentSheet]:
    """Load one or more pre-extracted `StudentSheet` records from a JSON file."""
    p = Path(path)
    raw = json.loads(p.read_text(encoding="utf-8"))
    if isinstance(raw, list):
        return [parse_student_sheet_from_dict(item) for item in raw]
    if isinstance(raw, Mapping):
        if "sheets" in raw and isinstance(raw["sheets"], list):
            return [parse_student_sheet_from_dict(item) for item in raw["sheets"]]
        if "students" in raw and isinstance(raw["students"], list):
            return [parse_student_sheet_from_dict(item) for item in raw["students"]]
        return [parse_student_sheet_from_dict(raw)]
    raise ValueError(f"Unsupported student sheets JSON format in {p}")


def load_student_sheets_from_csv(path: Union[str, Path]) -> List[StudentSheet]:
    """Load pre-extracted `StudentSheet` records from a flat CSV file.

    Recognized columns:
      - `source_file`, `student_id`, `sequence_number`, `exam_code`
      - Part I: `p1_1`..`p1_40` (or `q1`..`q40`)
      - Part II: `p2_1a`..`p2_8d` (or `p2_1_a`..`p2_8_d`)
      - Part III: `p3_1`..`p3_6`
    """
    p = Path(path)
    sheets: List[StudentSheet] = []
    with p.open("r", encoding="utf-8-sig", newline="") as fh:
        reader = csv.DictReader(fh)
        for row in reader:
            payload: Dict[str, Any] = {
                "source_file": row.get("source_file") or str(p),
                "student_id": row.get("student_id") or None,
                "sequence_number": row.get("sequence_number") or None,
                "exam_code": row.get("exam_code") or None,
                "part1": {},
                "part2": {},
                "part3": {},
            }
            for col_name, cell_val in row.items():
                if not col_name:
                    continue
                key = col_name.strip().lower()
                if key.startswith("p1_") and key[3:].isdigit():
                    payload["part1"][int(key[3:])] = cell_val
                elif key.startswith("q") and key[1:].isdigit():
                    payload["part1"][int(key[1:])] = cell_val
                elif key.startswith("p2_"):
                    rest = key[3:].replace("_", "")
                    if len(rest) >= 2 and rest[:-1].isdigit() and rest[-1] in ("a", "b", "c", "d"):
                        q_num = int(rest[:-1])
                        sub = rest[-1]
                        payload["part2"].setdefault(q_num, {})[sub] = cell_val
                elif key.startswith("p3_") and key[3:].isdigit():
                    payload["part3"][int(key[3:])] = cell_val
            sheets.append(parse_student_sheet_from_dict(payload))
    return sheets


__all__ = [
    "AnchorDetectionResult",
    "DetectedComponent",
    "OMRParseError",
    "OMRParser",
    "apply_homography",
    "classify_bubble_group",
    "detect_outer_corners",
    "load_student_sheets_from_csv",
    "load_student_sheets_from_json",
    "parse_sheet_image",
    "parse_student_sheet_from_dict",
    "rectify_sheet_image",
    "sample_bubble_fill",
    "solve_homography_matrix",
]
