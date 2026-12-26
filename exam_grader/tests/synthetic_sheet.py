"""Synthetic OMR answer sheet image generator built directly from `TemplateSpec`.

Generates realistic Vietnamese GDPT 2025 answer sheet images for automated QA
testing, supporting:
  - Normal dark marks, faint/ambiguous marks, double-marked (MULTIPLE) bubbles,
    and completely blank rows/columns across Exam Code, Part I, Part II, Part III.
  - Optional secondary fiducial anchors (to test both micro-aligned and fallback paths).
  - Controlled geometric & photometric degradations:
      * Rotation (e.g. +/-8 degrees)
      * Perspective trapezoid warp (angled camera view)
      * Uneven lighting / directional shadow gradients
      * Additive Gaussian noise & slight defocus blur
      * Resolution scaling
"""

from __future__ import annotations

import math
from typing import Dict, List, Mapping, Optional, Sequence, Tuple

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

from exam_grader.omr_parser import solve_homography_matrix
from exam_grader.schema import TemplateSpec


DEFAULT_PAPER_BG: int = 242
DEFAULT_DESK_BG: int = 165
DEFAULT_DARK_FILL: float = 0.78
DEFAULT_FAINT_FILL: float = 0.175
DEFAULT_EXAM_CODE_FAINT_FILL: float = 0.095


def _draw_filled_bubble(
    draw: ImageDraw.ImageDraw,
    cx: float,
    cy: float,
    rx: float,
    ry: float,
    fill_strength: float,
    paper_bg: int,
) -> None:
    """Draw a realistic shaded bubble core inside a hollow circle."""
    clamped = max(0.0, min(1.0, float(fill_strength)))
    intensity = int(round(paper_bg * (1.0 - clamped)))
    # Shade slightly larger than inner_radius_ratio (0.58) up to 0.85R so it looks like pencil fill
    fill_rx = max(2.0, rx * 0.84)
    fill_ry = max(2.0, ry * 0.84)
    draw.ellipse(
        (cx - fill_rx, cy - fill_ry, cx + fill_rx, cy + fill_ry),
        fill=intensity,
    )


def _draw_hollow_bubble(
    draw: ImageDraw.ImageDraw,
    cx: float,
    cy: float,
    rx: float,
    ry: float,
    outline_gray: int = 75,
) -> None:
    """Draw the printed hollow circle outline for an OMR bubble."""
    draw.ellipse(
        (cx - rx, cy - ry, cx + rx, cy + ry),
        outline=outline_gray,
        width=2,
    )


def _map_part3_string_to_cols(
    value: str,
    valid_cols_by_row: Mapping[str, Sequence[int]],
    num_cols: int,
) -> List[Tuple[int, str]]:
    """Map a Part III short-answer string (e.g. '-1,5', '0,25', '17') to (col_idx, char) pairs."""
    cleaned = value.strip().replace(".", ",")
    if not cleaned:
        return []
    if len(cleaned) > num_cols:
        raise ValueError(f"Part III answer '{value}' exceeds {num_cols} columns")

    placements: List[Tuple[int, str]] = []
    for col_idx, ch in enumerate(cleaned):
        valid_cols = valid_cols_by_row.get(ch)
        if valid_cols is None:
            raise ValueError(f"Unsupported Part III character {ch!r} in '{value}'")
        if col_idx not in valid_cols:
            raise ValueError(
                f"Character {ch!r} in '{value}' cannot be placed in column {col_idx} "
                f"(valid cols: {list(valid_cols)})"
            )
        placements.append((col_idx, ch))
    return placements


def apply_shadow_gradient(
    image: Image.Image,
    start_factor: float = 0.55,
    end_factor: float = 1.0,
    angle_deg: float = 35.0,
) -> Image.Image:
    """Apply a smooth directional illumination/shadow gradient across a grayscale image."""
    arr = np.asarray(image.convert("L"), dtype=np.float32)
    h, w = arr.shape
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    xn = xx / max(w - 1, 1)
    yn = yy / max(h - 1, 1)

    rad = math.radians(angle_deg)
    proj = (xn - 0.5) * math.cos(rad) + (yn - 0.5) * math.sin(rad)
    p_min = float(np.min(proj))
    p_max = float(np.max(proj))
    t = (proj - p_min) / max(p_max - p_min, 1e-6)
    mult = start_factor + t * (end_factor - start_factor)
    shaded = np.clip(arr * mult, 0.0, 255.0).astype(np.uint8)
    return Image.fromarray(shaded, mode="L")


def apply_perspective_trapezoid(
    image: Image.Image,
    trapezoid: float = 0.06,
    vertical_tilt: float = 0.02,
    border_fill: int = DEFAULT_DESK_BG,
) -> Image.Image:
    """Warp an image with a projective trapezoid transform simulating angled camera capture.

    Positive `trapezoid` pinches the top edge inward and widens the bottom edge;
    negative `trapezoid` pinches the bottom edge inward.
    """
    w, h = image.size
    margin_x = int(round(w * 0.08))
    margin_y = int(round(h * 0.06))
    out_w = w + 2 * margin_x
    out_h = h + 2 * margin_y

    src_quad = [(0.0, 0.0), (float(w), 0.0), (float(w), float(h)), (0.0, float(h))]
    dx_top = max(0.0, trapezoid) * w
    dx_bot = max(0.0, -trapezoid) * w
    dy_tilt = vertical_tilt * h

    dst_quad = [
        (margin_x + dx_top, margin_y + max(0.0, dy_tilt)),
        (margin_x + w - dx_top, margin_y + max(0.0, -dy_tilt)),
        (margin_x + w - dx_bot, margin_y + h - max(0.0, dy_tilt)),
        (margin_x + dx_bot, margin_y + h - max(0.0, -dy_tilt)),
    ]

    # Pillow PERSPECTIVE expects mapping from output (dst) -> input (src)
    H_dst_to_src = solve_homography_matrix(dst_quad, src_quad)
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
    return image.transform(
        (out_w, out_h),
        Image.Transform.PERSPECTIVE,
        coeffs,
        resample=Image.Resampling.BICUBIC,
        fillcolor=border_fill,
    )


def generate_synthetic_sheet(
    template: Optional[TemplateSpec] = None,
    *,
    exam_code: Optional[str] = "1201",
    part1: Optional[Mapping[int, Optional[str]]] = None,
    part2: Optional[Mapping[int, Mapping[str, Optional[bool]]]] = None,
    part3: Optional[Mapping[int, Optional[str]]] = None,
    exam_code_marks: Optional[Mapping[int, Sequence[Tuple[str, float]]]] = None,
    part1_marks: Optional[Mapping[int, Sequence[Tuple[str, float]]]] = None,
    part2_marks: Optional[Mapping[Tuple[int, str], Sequence[Tuple[bool, float]]]] = None,
    part3_marks: Optional[Mapping[Tuple[int, int], Sequence[Tuple[str, float]]]] = None,
    fill_strength: float = DEFAULT_DARK_FILL,
    exam_code_fill_strength: Optional[float] = None,
    paper_bg: int = DEFAULT_PAPER_BG,
    desk_bg: int = DEFAULT_DESK_BG,
    draw_secondary_anchors: bool = True,
    draw_section_boxes: bool = True,
    rotation_deg: float = 0.0,
    perspective_trapezoid: float = 0.0,
    perspective_vertical_tilt: float = 0.0,
    shadow_gradient: Optional[Tuple[float, float]] = None,
    shadow_angle_deg: float = 35.0,
    noise_std: float = 0.0,
    blur_radius: float = 0.0,
    scale: float = 1.0,
    seed: int = 42,
) -> Image.Image:
    """Render a synthetic GDPT 2025 OMR answer sheet image from `template_config.json`.

    Args:
        template: `TemplateSpec` to render (defaults to `TemplateSpec.default()`).
        exam_code: 4-digit string (or None for blank) to shade in section 8.
        part1: `{q_num: 'A'|'B'|'C'|'D'|None}` for Part I (1..40).
        part2: `{q_num: {'a': True/False/None, ...}}` for Part II (1..8).
        part3: `{q_num: '-1,5'|'0,25'|...|None}` for Part III (1..6).
        exam_code_marks: Custom per-column marks `{col_idx: [(digit_str, fill_strength), ...]}`
            overriding `exam_code` for that column (supports MULTIPLE / AMBIGUOUS / BLANK).
        part1_marks: Custom per-question marks `{q_num: [(opt, fill_strength), ...]}`
            overriding `part1` for that question.
        part2_marks: Custom per-(q_num, sub_item) marks `{(q_num, 'a'): [(bool_choice, fill_strength), ...]}`.
        part3_marks: Custom per-(q_num, col_idx) marks `{(q_num, col_idx): [(row_char, fill_strength), ...]}`.
        fill_strength: Default shading darkness in [0, 1] for marked bubbles.
        exam_code_fill_strength: Optional separate shading darkness for Exam Code bubbles.
        paper_bg: Grayscale luminance of the paper background.
        desk_bg: Grayscale luminance of the outer border/desk during warps.
        draw_secondary_anchors: Whether to draw all 26 secondary black square fiducials.
        draw_section_boxes: Whether to draw clean non-overlapping section frames.
        rotation_deg: Counter-clockwise rotation angle in degrees (e.g. +7.0, -6.0).
        perspective_trapezoid: Trapezoid distortion factor (0.0 disables perspective warp).
        perspective_vertical_tilt: Vertical keystone tilt during perspective warp.
        shadow_gradient: Optional `(min_mult, max_mult)` directional brightness multiplier.
        shadow_angle_deg: Direction angle of the shadow gradient in degrees.
        noise_std: Standard deviation of additive Gaussian noise (0.0 disables).
        blur_radius: Gaussian blur radius simulating camera defocus (0.0 disables).
        scale: Final image resize factor (e.g. 0.75).
        seed: RNG seed for deterministic Gaussian noise.

    Returns:
        A PIL grayscale (`"L"`) image ready for `OMRParser.parse_image()`.
    """
    tpl = template or TemplateSpec.default()
    ec_fill = fill_strength if exam_code_fill_strength is None else exam_code_fill_strength

    # Add generous white paper margin around the canonical [0, 1] anchor frame
    canvas_w = tpl.canonical_width + 2 * tpl.pad_x
    canvas_h = tpl.canonical_height + 2 * tpl.pad_y
    img = Image.new("L", (canvas_w, canvas_h), color=paper_bg)
    draw = ImageDraw.Draw(img)

    # 1. Draw the 4 large outer corner black square anchors
    for anc in tpl.outer_corners.values():
        cx, cy = tpl.uv_to_canvas(anc.u, anc.v)
        hw = 0.5 * anc.size_u * tpl.canonical_width
        hh = 0.5 * anc.size_v * tpl.canonical_height
        draw.rectangle((cx - hw, cy - hh, cx + hw, cy + hh), fill=14)

    # 2. Optionally draw the 26 secondary black square anchors
    if draw_secondary_anchors:
        for anc in tpl.secondary_anchors:
            cx, cy = tpl.uv_to_canvas(anc.u, anc.v)
            hw = 0.5 * anc.size_u * tpl.canonical_width
            hh = 0.5 * anc.size_v * tpl.canonical_height
            draw.rectangle((cx - hw, cy - hh, cx + hw, cy + hh), fill=16)

    # 3. Optional decorative header rectangle (mimics Điểm bài thi / Số phách box far from bubbles)
    if draw_section_boxes:
        hx0, hy0 = tpl.uv_to_canvas(0.05, 0.08)
        hx1, hy1 = tpl.uv_to_canvas(0.62, 0.27)
        draw.rectangle((hx0, hy0, hx1, hy1), outline=90, width=2)

    # 4. Draw Exam Code bubbles (section 8. Mã đề thi)
    ec_layout = tpl.exam_code
    ec_rx = ec_layout.radius.ru * tpl.canonical_width
    ec_ry = ec_layout.radius.rv * tpl.canonical_height
    ec_marks_map: Dict[int, List[Tuple[str, float]]] = {}
    if exam_code is not None:
        code_str = str(exam_code).strip()
        for col_idx, ch in enumerate(code_str[: ec_layout.num_digits]):
            if ch in ec_layout.rows:
                ec_marks_map[col_idx] = [(ch, ec_fill)]
    if exam_code_marks:
        for col_idx, entries in exam_code_marks.items():
            ec_marks_map[int(col_idx)] = [(str(ch), float(strength)) for ch, strength in entries]

    for col_idx, col_u in enumerate(ec_layout.cols_u):
        marks_for_col = dict(ec_marks_map.get(col_idx, []))
        for row_label, row_v in zip(ec_layout.rows, ec_layout.rows_v):
            cx, cy = tpl.uv_to_canvas(col_u, row_v)
            if row_label in marks_for_col:
                _draw_filled_bubble(draw, cx, cy, ec_rx, ec_ry, marks_for_col[row_label], paper_bg)
            _draw_hollow_bubble(draw, cx, cy, ec_rx, ec_ry)

    # 5. Draw Part I bubbles (40 questions x A/B/C/D)
    p1_layout = tpl.part1
    p1_rx = p1_layout.radius.ru * tpl.canonical_width
    p1_ry = p1_layout.radius.rv * tpl.canonical_height
    p1_marks_map: Dict[int, List[Tuple[str, float]]] = {}
    if part1:
        for q_num, opt in part1.items():
            if opt is not None and str(opt).strip():
                p1_marks_map[int(q_num)] = [(str(opt).strip().upper(), fill_strength)]
    if part1_marks:
        for q_num, entries in part1_marks.items():
            p1_marks_map[int(q_num)] = [(str(o).strip().upper(), float(st)) for o, st in entries]

    for block in p1_layout.blocks:
        for row_idx, row_v in enumerate(block.rows_v):
            q_num = block.start_question + row_idx
            if q_num > block.end_question:
                break
            marks_for_q = dict(p1_marks_map.get(q_num, []))
            for opt, col_u in zip(p1_layout.options, block.cols_u):
                cx, cy = tpl.uv_to_canvas(col_u, row_v)
                if opt in marks_for_q:
                    _draw_filled_bubble(draw, cx, cy, p1_rx, p1_ry, marks_for_q[opt], paper_bg)
                _draw_hollow_bubble(draw, cx, cy, p1_rx, p1_ry)

    # 6. Draw Part II bubbles (8 questions x a..d x Đúng/Sai)
    p2_layout = tpl.part2
    p2_rx = p2_layout.radius.ru * tpl.canonical_width
    p2_ry = p2_layout.radius.rv * tpl.canonical_height
    p2_marks_map: Dict[Tuple[int, str], List[Tuple[bool, float]]] = {}
    if part2:
        for q_num, submap in part2.items():
            for sub_label, choice in submap.items():
                if choice is not None:
                    p2_marks_map[(int(q_num), str(sub_label).strip().lower())] = [
                        (bool(choice), fill_strength)
                    ]
    if part2_marks:
        for (q_num, sub_label), entries in part2_marks.items():
            p2_marks_map[(int(q_num), str(sub_label).strip().lower())] = [
                (bool(ch), float(st)) for ch, st in entries
            ]

    for q_layout in p2_layout.questions:
        q_num = q_layout.question_number
        for sub_label, row_v in zip(p2_layout.sub_items, q_layout.rows_v):
            marks_for_item = dict(p2_marks_map.get((q_num, sub_label), []))
            cx_t, cy_t = tpl.uv_to_canvas(q_layout.true_u, row_v)
            cx_f, cy_f = tpl.uv_to_canvas(q_layout.false_u, row_v)
            if True in marks_for_item:
                _draw_filled_bubble(draw, cx_t, cy_t, p2_rx, p2_ry, marks_for_item[True], paper_bg)
            if False in marks_for_item:
                _draw_filled_bubble(draw, cx_f, cy_f, p2_rx, p2_ry, marks_for_item[False], paper_bg)
            _draw_hollow_bubble(draw, cx_t, cy_t, p2_rx, p2_ry)
            _draw_hollow_bubble(draw, cx_f, cy_f, p2_rx, p2_ry)

    # 7. Draw Part III bubbles (6 questions x 4 cols x valid rows)
    p3_layout = tpl.part3
    p3_rx = p3_layout.radius.ru * tpl.canonical_width
    p3_ry = p3_layout.radius.rv * tpl.canonical_height
    p3_marks_map: Dict[Tuple[int, int], List[Tuple[str, float]]] = {}
    if part3:
        for q_num, ans_str in part3.items():
            if ans_str is not None and str(ans_str).strip():
                placements = _map_part3_string_to_cols(
                    str(ans_str), p3_layout.valid_cols_by_row, p3_layout.num_cols
                )
                for col_idx, ch in placements:
                    p3_marks_map[(int(q_num), col_idx)] = [(ch, fill_strength)]
    if part3_marks:
        for (q_num, col_idx), entries in part3_marks.items():
            p3_marks_map[(int(q_num), int(col_idx))] = [(str(ch), float(st)) for ch, st in entries]

    for q_layout in p3_layout.questions:
        q_num = q_layout.question_number
        for col_idx, col_u in enumerate(q_layout.cols_u):
            marks_for_col = dict(p3_marks_map.get((q_num, col_idx), []))
            for row_label, row_v in zip(p3_layout.rows, q_layout.rows_v):
                if col_idx not in p3_layout.valid_cols_by_row.get(row_label, []):
                    continue
                cx, cy = tpl.uv_to_canvas(col_u, row_v)
                if row_label in marks_for_col:
                    _draw_filled_bubble(draw, cx, cy, p3_rx, p3_ry, marks_for_col[row_label], paper_bg)
                _draw_hollow_bubble(draw, cx, cy, p3_rx, p3_ry)

    # 8. Optional geometric & photometric transforms
    if abs(perspective_trapezoid) > 1e-6 or abs(perspective_vertical_tilt) > 1e-6:
        img = apply_perspective_trapezoid(
            img,
            trapezoid=perspective_trapezoid,
            vertical_tilt=perspective_vertical_tilt,
            border_fill=desk_bg,
        )

    if abs(rotation_deg) > 1e-6:
        img = img.rotate(
            rotation_deg,
            resample=Image.Resampling.BICUBIC,
            expand=True,
            fillcolor=desk_bg,
        )

    if shadow_gradient is not None:
        img = apply_shadow_gradient(
            img,
            start_factor=shadow_gradient[0],
            end_factor=shadow_gradient[1],
            angle_deg=shadow_angle_deg,
        )

    if blur_radius > 0.0:
        img = img.filter(ImageFilter.GaussianBlur(radius=blur_radius))

    if noise_std > 0.0:
        rng = np.random.default_rng(seed)
        arr = np.asarray(img, dtype=np.float32)
        noisy = np.clip(arr + rng.normal(0.0, noise_std, size=arr.shape), 0.0, 255.0).astype(np.uint8)
        img = Image.fromarray(noisy, mode="L")

    if abs(scale - 1.0) > 1e-6:
        new_w = max(250, int(round(img.size[0] * scale)))
        new_h = max(250, int(round(img.size[1] * scale)))
        img = img.resize((new_w, new_h), Image.Resampling.BICUBIC)

    return img


__all__ = [
    "DEFAULT_DARK_FILL",
    "DEFAULT_DESK_BG",
    "DEFAULT_EXAM_CODE_FAINT_FILL",
    "DEFAULT_FAINT_FILL",
    "DEFAULT_PAPER_BG",
    "apply_perspective_trapezoid",
    "apply_shadow_gradient",
    "generate_synthetic_sheet",
]
