"""Data models and template specifications for the Vietnamese GDPT 2025 OMR exam grader.

Uses only the Python standard library (`dataclasses`, `decimal`, `enum`, `json`,
`pathlib`, `typing`) so downstream modules (`omr_parser`, `scorer`, `batch`, `cli`)
can depend on a lightweight, strictly typed schema layer.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from decimal import Decimal, InvalidOperation, ROUND_HALF_UP
from enum import Enum
import json
from pathlib import Path
from typing import Any, Dict, List, Mapping, Optional, Sequence, Tuple, Union


DEFAULT_TEMPLATE_CONFIG_PATH: Path = Path(__file__).resolve().parent / "template_config.json"
DEFAULT_TEMPLATE_SCHEMA_PATH: Path = Path(__file__).resolve().parent / "template_schema.json"

VALID_PART1_OPTIONS: Tuple[str, ...] = ("A", "B", "C", "D")
VALID_PART2_SUB_ITEMS: Tuple[str, ...] = ("a", "b", "c", "d")
VALID_PART3_CHARS: Tuple[str, ...] = ("-", ",", ".", "0", "1", "2", "3", "4", "5", "6", "7", "8", "9")


def _to_decimal(value: Union[Decimal, int, float, str]) -> Decimal:
    """Safely convert numeric or string input to Decimal without float binary drift."""
    if isinstance(value, Decimal):
        return value
    return Decimal(str(value))


def _parse_bool_choice(value: Any) -> Optional[bool]:
    """Parse True/False from bool or Vietnamese/English choice labels."""
    if value is None:
        return None
    if isinstance(value, bool):
        return value
    if isinstance(value, (int, float)) and value in (0, 1):
        return bool(value)
    if isinstance(value, str):
        norm = value.strip().lower()
        if norm in ("", "-", "none", "null", "blank"):
            return None
        if norm in ("true", "t", "1", "đ", "d", "đúng", "dung", "yes", "y"):
            return True
        if norm in ("false", "f", "0", "s", "sai", "no", "n"):
            return False
    raise ValueError(f"Invalid True/False choice value: {value!r}")


def _serialize_decimal(value: Decimal) -> float:
    """Convert Decimal to a clean float for JSON serialization."""
    return float(value)


class BubbleStatus(str, Enum):
    """Classification of an OMR bubble group (question or single digit column)."""

    SELECTED = "SELECTED"
    BLANK = "BLANK"
    MULTIPLE = "MULTIPLE"
    AMBIGUOUS = "AMBIGUOUS"


class QuestionOutcome(str, Enum):
    """Grading outcome for an individual question."""

    CORRECT = "CORRECT"
    PARTIAL = "PARTIAL"
    INCORRECT = "INCORRECT"
    BLANK = "BLANK"
    MULTIPLE = "MULTIPLE"
    AMBIGUOUS = "AMBIGUOUS"


# ---------------------------------------------------------------------------
# Template specification dataclasses (loaded from template_config.json)
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class AnchorPoint:
    """Normalized position and size of a printed black square fiducial marker."""

    id: str
    u: float
    v: float
    kind: str  # "corner" | "secondary"
    size_u: float
    size_v: float
    group: str

    @classmethod
    def from_dict(cls, data: Mapping[str, Any]) -> AnchorPoint:
        return cls(
            id=str(data["id"]),
            u=float(data["u"]),
            v=float(data["v"]),
            kind=str(data["kind"]),
            size_u=float(data["size_u"]),
            size_v=float(data["size_v"]),
            group=str(data["group"]),
        )

    def to_dict(self) -> Dict[str, Any]:
        return {
            "id": self.id,
            "u": self.u,
            "v": self.v,
            "kind": self.kind,
            "size_u": self.size_u,
            "size_v": self.size_v,
            "group": self.group,
        }


@dataclass(frozen=True)
class BubbleRadius:
    """Normalized horizontal and vertical bubble radius in (u, v) space."""

    ru: float
    rv: float

    @classmethod
    def from_dict(cls, data: Mapping[str, Any]) -> BubbleRadius:
        return cls(ru=float(data["ru"]), rv=float(data["rv"]))

    def to_dict(self) -> Dict[str, float]:
        return {"ru": self.ru, "rv": self.rv}


@dataclass(frozen=True)
class ExamCodeLayout:
    """Normalized geometry for section '8. Mã đề thi' (4 digits x rows 0..9)."""

    num_digits: int
    rows: List[str]
    cols_u: List[float]
    rows_v: List[float]
    radius: BubbleRadius
    anchor_ids: List[str]

    @classmethod
    def from_dict(cls, data: Mapping[str, Any]) -> ExamCodeLayout:
        return cls(
            num_digits=int(data["num_digits"]),
            rows=[str(r) for r in data["rows"]],
            cols_u=[float(u) for u in data["cols_u"]],
            rows_v=[float(v) for v in data["rows_v"]],
            radius=BubbleRadius.from_dict(data["radius"]),
            anchor_ids=[str(a) for a in data["anchor_ids"]],
        )

    def to_dict(self) -> Dict[str, Any]:
        return {
            "num_digits": self.num_digits,
            "rows": list(self.rows),
            "cols_u": list(self.cols_u),
            "rows_v": list(self.rows_v),
            "radius": self.radius.to_dict(),
            "anchor_ids": list(self.anchor_ids),
        }


@dataclass(frozen=True)
class Part1Block:
    """One 10-question block of Part I (e.g. Q1-10, Q11-20, Q21-30, Q31-40)."""

    block_index: int
    start_question: int
    end_question: int
    cols_u: List[float]
    rows_v: List[float]
    anchor_ids: List[str]

    @classmethod
    def from_dict(cls, data: Mapping[str, Any]) -> Part1Block:
        return cls(
            block_index=int(data["block_index"]),
            start_question=int(data["start_question"]),
            end_question=int(data["end_question"]),
            cols_u=[float(u) for u in data["cols_u"]],
            rows_v=[float(v) for v in data["rows_v"]],
            anchor_ids=[str(a) for a in data["anchor_ids"]],
        )

    def to_dict(self) -> Dict[str, Any]:
        return {
            "block_index": self.block_index,
            "start_question": self.start_question,
            "end_question": self.end_question,
            "cols_u": list(self.cols_u),
            "rows_v": list(self.rows_v),
            "anchor_ids": list(self.anchor_ids),
        }


@dataclass(frozen=True)
class Part1Layout:
    """Normalized geometry for PHẦN I (40 multiple-choice A/B/C/D questions)."""

    total_questions: int
    options: List[str]
    radius: BubbleRadius
    blocks: List[Part1Block]

    @classmethod
    def from_dict(cls, data: Mapping[str, Any]) -> Part1Layout:
        return cls(
            total_questions=int(data["total_questions"]),
            options=[str(o) for o in data["options"]],
            radius=BubbleRadius.from_dict(data["radius"]),
            blocks=[Part1Block.from_dict(b) for b in data["blocks"]],
        )

    def to_dict(self) -> Dict[str, Any]:
        return {
            "total_questions": self.total_questions,
            "options": list(self.options),
            "radius": self.radius.to_dict(),
            "blocks": [b.to_dict() for b in self.blocks],
        }


@dataclass(frozen=True)
class Part2QuestionLayout:
    """Normalized geometry for one True/False question (4 sub-items a..d x Đúng/Sai)."""

    question_number: int
    block_index: int
    true_u: float
    false_u: float
    rows_v: List[float]
    anchor_ids: List[str]

    @classmethod
    def from_dict(cls, data: Mapping[str, Any]) -> Part2QuestionLayout:
        return cls(
            question_number=int(data["question_number"]),
            block_index=int(data["block_index"]),
            true_u=float(data["true_u"]),
            false_u=float(data["false_u"]),
            rows_v=[float(v) for v in data["rows_v"]],
            anchor_ids=[str(a) for a in data["anchor_ids"]],
        )

    def to_dict(self) -> Dict[str, Any]:
        return {
            "question_number": self.question_number,
            "block_index": self.block_index,
            "true_u": self.true_u,
            "false_u": self.false_u,
            "rows_v": list(self.rows_v),
            "anchor_ids": list(self.anchor_ids),
        }


@dataclass(frozen=True)
class Part2Layout:
    """Normalized geometry for PHẦN II (8 True/False questions x 4 items a..d)."""

    total_questions: int
    sub_items: List[str]
    choices: List[str]
    radius: BubbleRadius
    questions: List[Part2QuestionLayout]

    @classmethod
    def from_dict(cls, data: Mapping[str, Any]) -> Part2Layout:
        return cls(
            total_questions=int(data["total_questions"]),
            sub_items=[str(s) for s in data["sub_items"]],
            choices=[str(c) for c in data["choices"]],
            radius=BubbleRadius.from_dict(data["radius"]),
            questions=[Part2QuestionLayout.from_dict(q) for q in data["questions"]],
        )

    def to_dict(self) -> Dict[str, Any]:
        return {
            "total_questions": self.total_questions,
            "sub_items": list(self.sub_items),
            "choices": list(self.choices),
            "radius": self.radius.to_dict(),
            "questions": [q.to_dict() for q in self.questions],
        }


@dataclass(frozen=True)
class Part3QuestionLayout:
    """Normalized geometry for one short-answer question (4 columns x 12 rows)."""

    question_number: int
    cols_u: List[float]
    rows_v: List[float]
    anchor_ids: List[str]

    @classmethod
    def from_dict(cls, data: Mapping[str, Any]) -> Part3QuestionLayout:
        return cls(
            question_number=int(data["question_number"]),
            cols_u=[float(u) for u in data["cols_u"]],
            rows_v=[float(v) for v in data["rows_v"]],
            anchor_ids=[str(a) for a in data["anchor_ids"]],
        )

    def to_dict(self) -> Dict[str, Any]:
        return {
            "question_number": self.question_number,
            "cols_u": list(self.cols_u),
            "rows_v": list(self.rows_v),
            "anchor_ids": list(self.anchor_ids),
        }


@dataclass(frozen=True)
class Part3Layout:
    """Normalized geometry for PHẦN III (6 short-answer questions, 4 cols x 12 rows)."""

    total_questions: int
    num_cols: int
    rows: List[str]
    valid_cols_by_row: Dict[str, List[int]]
    radius: BubbleRadius
    questions: List[Part3QuestionLayout]

    @classmethod
    def from_dict(cls, data: Mapping[str, Any]) -> Part3Layout:
        return cls(
            total_questions=int(data["total_questions"]),
            num_cols=int(data["num_cols"]),
            rows=[str(r) for r in data["rows"]],
            valid_cols_by_row={str(k): [int(c) for c in v] for k, v in data["valid_cols_by_row"].items()},
            radius=BubbleRadius.from_dict(data["radius"]),
            questions=[Part3QuestionLayout.from_dict(q) for q in data["questions"]],
        )

    def to_dict(self) -> Dict[str, Any]:
        return {
            "total_questions": self.total_questions,
            "num_cols": self.num_cols,
            "rows": list(self.rows),
            "valid_cols_by_row": {k: list(v) for k, v in self.valid_cols_by_row.items()},
            "radius": self.radius.to_dict(),
            "questions": [q.to_dict() for q in self.questions],
        }


@dataclass(frozen=True)
class OMRThresholds:
    """Recommended bubble sampling geometry and fill classification thresholds."""

    inner_radius_ratio: float
    bg_inner_ratio: float
    bg_outer_ratio: float
    fill_threshold: float
    ambiguous_low: float
    exam_code_fill_threshold: float
    exam_code_ambiguous_low: float
    min_margin: float
    exam_code_min_margin: float
    multiple_ratio: float

    @classmethod
    def from_dict(cls, data: Mapping[str, Any]) -> OMRThresholds:
        return cls(
            inner_radius_ratio=float(data["inner_radius_ratio"]),
            bg_inner_ratio=float(data["bg_inner_ratio"]),
            bg_outer_ratio=float(data["bg_outer_ratio"]),
            fill_threshold=float(data["fill_threshold"]),
            ambiguous_low=float(data["ambiguous_low"]),
            exam_code_fill_threshold=float(data["exam_code_fill_threshold"]),
            exam_code_ambiguous_low=float(data["exam_code_ambiguous_low"]),
            min_margin=float(data["min_margin"]),
            exam_code_min_margin=float(data["exam_code_min_margin"]),
            multiple_ratio=float(data["multiple_ratio"]),
        )

    def to_dict(self) -> Dict[str, float]:
        return {
            "inner_radius_ratio": self.inner_radius_ratio,
            "bg_inner_ratio": self.bg_inner_ratio,
            "bg_outer_ratio": self.bg_outer_ratio,
            "fill_threshold": self.fill_threshold,
            "ambiguous_low": self.ambiguous_low,
            "exam_code_fill_threshold": self.exam_code_fill_threshold,
            "exam_code_ambiguous_low": self.exam_code_ambiguous_low,
            "min_margin": self.min_margin,
            "exam_code_min_margin": self.exam_code_min_margin,
            "multiple_ratio": self.multiple_ratio,
        }


@dataclass(frozen=True)
class TemplateSpec:
    """Complete OMR sheet template specification in homography-normalized (u, v) coordinates."""

    template_id: str
    version: str
    name: str
    description: str
    canonical_width: int
    canonical_height: int
    pad_x: int
    pad_y: int
    aspect_ratio_hw: float
    outer_corners: Dict[str, AnchorPoint]
    secondary_anchors: List[AnchorPoint]
    exam_code: ExamCodeLayout
    part1: Part1Layout
    part2: Part2Layout
    part3: Part3Layout
    omr_thresholds: OMRThresholds

    @property
    def all_anchors_by_id(self) -> Dict[str, AnchorPoint]:
        anchors: Dict[str, AnchorPoint] = dict(self.outer_corners)
        for anchor in self.secondary_anchors:
            anchors[anchor.id] = anchor
        return anchors

    def uv_to_canvas(self, u: float, v: float) -> Tuple[float, float]:
        """Convert normalized (u, v) in [0, 1]^2 to padded canonical canvas pixel coords."""
        return (self.pad_x + u * self.canonical_width, self.pad_y + v * self.canonical_height)

    def canvas_to_uv(self, x: float, y: float) -> Tuple[float, float]:
        """Convert padded canonical canvas pixel coords back to normalized (u, v)."""
        return ((x - self.pad_x) / self.canonical_width, (y - self.pad_y) / self.canonical_height)

    @classmethod
    def from_dict(cls, data: Mapping[str, Any]) -> TemplateSpec:
        corners = {k: AnchorPoint.from_dict(v) for k, v in data["outer_corners"].items()}
        for required_corner in ("TL", "TR", "BR", "BL"):
            if required_corner not in corners:
                raise ValueError(f"TemplateSpec missing required outer corner: {required_corner}")
        return cls(
            template_id=str(data["template_id"]),
            version=str(data["version"]),
            name=str(data["name"]),
            description=str(data["description"]),
            canonical_width=int(data["canonical_width"]),
            canonical_height=int(data["canonical_height"]),
            pad_x=int(data["pad_x"]),
            pad_y=int(data["pad_y"]),
            aspect_ratio_hw=float(data["aspect_ratio_hw"]),
            outer_corners=corners,
            secondary_anchors=[AnchorPoint.from_dict(a) for a in data["secondary_anchors"]],
            exam_code=ExamCodeLayout.from_dict(data["exam_code"]),
            part1=Part1Layout.from_dict(data["part1"]),
            part2=Part2Layout.from_dict(data["part2"]),
            part3=Part3Layout.from_dict(data["part3"]),
            omr_thresholds=OMRThresholds.from_dict(data["omr_thresholds"]),
        )

    @classmethod
    def from_json_file(cls, path: Union[str, Path]) -> TemplateSpec:
        raw = json.loads(Path(path).read_text(encoding="utf-8"))
        return cls.from_dict(raw)

    @classmethod
    def default(cls) -> TemplateSpec:
        return cls.from_json_file(DEFAULT_TEMPLATE_CONFIG_PATH)

    def to_dict(self) -> Dict[str, Any]:
        return {
            "template_id": self.template_id,
            "version": self.version,
            "name": self.name,
            "description": self.description,
            "canonical_width": self.canonical_width,
            "canonical_height": self.canonical_height,
            "pad_x": self.pad_x,
            "pad_y": self.pad_y,
            "aspect_ratio_hw": self.aspect_ratio_hw,
            "outer_corners": {k: v.to_dict() for k, v in self.outer_corners.items()},
            "secondary_anchors": [a.to_dict() for a in self.secondary_anchors],
            "exam_code": self.exam_code.to_dict(),
            "part1": self.part1.to_dict(),
            "part2": self.part2.to_dict(),
            "part3": self.part3.to_dict(),
            "omr_thresholds": self.omr_thresholds.to_dict(),
        }


# ---------------------------------------------------------------------------
# Answer key dataclasses
# ---------------------------------------------------------------------------


@dataclass
class AnswerKey:
    """Official answer key for a specific exam code (Mã đề thi)."""

    exam_code: str
    part1: Dict[int, str] = field(default_factory=dict)
    part2: Dict[int, Dict[str, bool]] = field(default_factory=dict)
    part3: Dict[int, str] = field(default_factory=dict)
    metadata: Dict[str, Any] = field(default_factory=dict)

    def __post_init__(self) -> None:
        self.exam_code = str(self.exam_code).strip()
        self.part1 = {int(k): str(v).strip().upper() for k, v in self.part1.items()}
        normalized_p2: Dict[int, Dict[str, bool]] = {}
        for q, submap in self.part2.items():
            q_int = int(q)
            normalized_p2[q_int] = {}
            for sub_k, sub_v in submap.items():
                parsed = _parse_bool_choice(sub_v)
                if parsed is None:
                    raise ValueError(f"AnswerKey part2 Q{q_int}.{sub_k} cannot be blank/None")
                normalized_p2[q_int][str(sub_k).strip().lower()] = parsed
        self.part2 = normalized_p2
        self.part3 = {int(k): str(v).strip() for k, v in self.part3.items()}

    def validate(
        self,
        expected_part1: Optional[int] = None,
        expected_part2: Optional[int] = None,
        expected_part3: Optional[int] = None,
        max_part1: int = 40,
        max_part2: int = 8,
        max_part3: int = 6,
    ) -> List[str]:
        """Validate completeness and syntax of the answer key.

        Returns a list of validation issue strings (empty list means valid).
        """
        issues: List[str] = []
        if not self.exam_code:
            issues.append("exam_code is empty")
        elif not self.exam_code.isdigit() or len(self.exam_code) != 4:
            issues.append(f"exam_code '{self.exam_code}' should be a 4-digit string")

        # Validate Part I
        for q, ans in sorted(self.part1.items()):
            if not (1 <= q <= max_part1):
                issues.append(f"part1 question {q} out of template range [1..{max_part1}]")
            if ans not in VALID_PART1_OPTIONS:
                issues.append(f"part1 question {q} has invalid option '{ans}' (expected one of {VALID_PART1_OPTIONS})")
        if expected_part1 is not None:
            expected_set = set(range(1, expected_part1 + 1))
            actual_set = set(self.part1.keys())
            missing = sorted(expected_set - actual_set)
            extra = sorted(actual_set - expected_set)
            if missing:
                issues.append(f"part1 missing questions: {missing}")
            if extra:
                issues.append(f"part1 extra questions beyond expected {expected_part1}: {extra}")

        # Validate Part II
        for q, submap in sorted(self.part2.items()):
            if not (1 <= q <= max_part2):
                issues.append(f"part2 question {q} out of template range [1..{max_part2}]")
            missing_items = [s for s in VALID_PART2_SUB_ITEMS if s not in submap]
            extra_items = [s for s in submap if s not in VALID_PART2_SUB_ITEMS]
            if missing_items:
                issues.append(f"part2 question {q} missing sub-items: {missing_items}")
            if extra_items:
                issues.append(f"part2 question {q} has unexpected sub-items: {extra_items}")
        if expected_part2 is not None:
            expected_set = set(range(1, expected_part2 + 1))
            actual_set = set(self.part2.keys())
            missing = sorted(expected_set - actual_set)
            extra = sorted(actual_set - expected_set)
            if missing:
                issues.append(f"part2 missing questions: {missing}")
            if extra:
                issues.append(f"part2 extra questions beyond expected {expected_part2}: {extra}")

        # Validate Part III
        for q, ans in sorted(self.part3.items()):
            if not (1 <= q <= max_part3):
                issues.append(f"part3 question {q} out of template range [1..{max_part3}]")
            if not ans:
                issues.append(f"part3 question {q} answer is empty")
            else:
                if len(ans) > 4:
                    issues.append(f"part3 question {q} answer '{ans}' exceeds 4 bubble columns")
                if any(ch not in VALID_PART3_CHARS for ch in ans):
                    issues.append(f"part3 question {q} answer '{ans}' contains invalid characters")
                else:
                    try:
                        Decimal(ans.replace(",", "."))
                    except InvalidOperation:
                        issues.append(f"part3 question {q} answer '{ans}' is not a valid number")
        if expected_part3 is not None:
            expected_set = set(range(1, expected_part3 + 1))
            actual_set = set(self.part3.keys())
            missing = sorted(expected_set - actual_set)
            extra = sorted(actual_set - expected_set)
            if missing:
                issues.append(f"part3 missing questions: {missing}")
            if extra:
                issues.append(f"part3 extra questions beyond expected {expected_part3}: {extra}")

        return issues

    def is_valid(
        self,
        expected_part1: Optional[int] = None,
        expected_part2: Optional[int] = None,
        expected_part3: Optional[int] = None,
    ) -> bool:
        return len(self.validate(expected_part1, expected_part2, expected_part3)) == 0

    def raise_if_invalid(
        self,
        expected_part1: Optional[int] = None,
        expected_part2: Optional[int] = None,
        expected_part3: Optional[int] = None,
    ) -> None:
        issues = self.validate(expected_part1, expected_part2, expected_part3)
        if issues:
            raise ValueError("Invalid AnswerKey: " + "; ".join(issues))

    @classmethod
    def from_dict(cls, data: Mapping[str, Any]) -> AnswerKey:
        part1_raw = data.get("part1", {})
        part2_raw = data.get("part2", {})
        part3_raw = data.get("part3", {})
        return cls(
            exam_code=str(data["exam_code"]),
            part1={int(k): str(v) for k, v in part1_raw.items()},
            part2={int(k): dict(v) for k, v in part2_raw.items()},
            part3={int(k): str(v) for k, v in part3_raw.items()},
            metadata=dict(data.get("metadata", {})),
        )

    @classmethod
    def from_json_file(cls, path: Union[str, Path]) -> AnswerKey:
        raw = json.loads(Path(path).read_text(encoding="utf-8"))
        return cls.from_dict(raw)

    def to_dict(self) -> Dict[str, Any]:
        return {
            "exam_code": self.exam_code,
            "part1": {str(k): v for k, v in sorted(self.part1.items())},
            "part2": {
                str(k): {sk: sv for sk, sv in sorted(v.items())}
                for k, v in sorted(self.part2.items())
            },
            "part3": {str(k): v for k, v in sorted(self.part3.items())},
            "metadata": dict(self.metadata),
        }


def load_answer_keys(path: Union[str, Path]) -> Dict[str, AnswerKey]:
    """Load one or multiple answer keys from a JSON file keyed by exam_code.

    Supports three common JSON layouts:
    1. Single AnswerKey object with `"exam_code"` at root.
    2. List of AnswerKey objects (`[{"exam_code": "1201", ...}, ...]`).
    3. Mapping `{"1201": {"part1": ..., "part2": ..., "part3": ...}, ...}` or
       `{"exam_codes": {...}}`.
    """
    raw = json.loads(Path(path).read_text(encoding="utf-8"))
    keys: Dict[str, AnswerKey] = {}
    if isinstance(raw, list):
        for item in raw:
            ak = AnswerKey.from_dict(item)
            keys[ak.exam_code] = ak
        return keys
    if isinstance(raw, dict):
        if "exam_code" in raw and ("part1" in raw or "part2" in raw or "part3" in raw):
            ak = AnswerKey.from_dict(raw)
            keys[ak.exam_code] = ak
            return keys
        container = raw.get("exam_codes", raw)
        if isinstance(container, dict):
            for code, payload in container.items():
                if not isinstance(payload, Mapping):
                    continue
                merged = dict(payload)
                merged.setdefault("exam_code", str(code))
                ak = AnswerKey.from_dict(merged)
                keys[ak.exam_code] = ak
            return keys
    raise ValueError(f"Unsupported answer key JSON structure in {path}")


# ---------------------------------------------------------------------------
# Student sheet (OMR / parsed input) dataclasses
# ---------------------------------------------------------------------------


@dataclass
class BubbleRead:
    """Detailed reading of a single bubble row or column."""

    value: Optional[str]
    status: BubbleStatus
    confidence: float = 1.0
    selected_options: List[str] = field(default_factory=list)
    fill_scores: Dict[str, float] = field(default_factory=dict)
    warning: Optional[str] = None

    @classmethod
    def from_dict(cls, data: Mapping[str, Any]) -> BubbleRead:
        return cls(
            value=None if data.get("value") is None else str(data["value"]),
            status=BubbleStatus(data["status"]),
            confidence=float(data.get("confidence", 1.0)),
            selected_options=[str(x) for x in data.get("selected_options", [])],
            fill_scores={str(k): float(v) for k, v in data.get("fill_scores", {}).items()},
            warning=data.get("warning"),
        )

    def to_dict(self) -> Dict[str, Any]:
        return {
            "value": self.value,
            "status": self.status.value,
            "confidence": round(self.confidence, 4),
            "selected_options": list(self.selected_options),
            "fill_scores": {k: round(v, 4) for k, v in self.fill_scores.items()},
            "warning": self.warning,
        }


@dataclass
class ExamCodeRead:
    """Detailed reading of the 4-digit exam code bubble matrix."""

    value: Optional[str]
    digits: List[BubbleRead] = field(default_factory=list)
    status: BubbleStatus = BubbleStatus.BLANK
    confidence: float = 0.0
    warnings: List[str] = field(default_factory=list)

    @classmethod
    def from_dict(cls, data: Mapping[str, Any]) -> ExamCodeRead:
        return cls(
            value=None if data.get("value") is None else str(data["value"]),
            digits=[BubbleRead.from_dict(d) for d in data.get("digits", [])],
            status=BubbleStatus(data.get("status", BubbleStatus.BLANK.value)),
            confidence=float(data.get("confidence", 0.0)),
            warnings=[str(w) for w in data.get("warnings", [])],
        )

    def to_dict(self) -> Dict[str, Any]:
        return {
            "value": self.value,
            "digits": [d.to_dict() for d in self.digits],
            "status": self.status.value,
            "confidence": round(self.confidence, 4),
            "warnings": list(self.warnings),
        }


@dataclass
class Part2ItemRead:
    """Detailed reading of one True/False sub-item (a, b, c, or d)."""

    value: Optional[bool]
    status: BubbleStatus
    confidence: float = 1.0
    fill_scores: Dict[str, float] = field(default_factory=dict)
    warning: Optional[str] = None

    @classmethod
    def from_dict(cls, data: Mapping[str, Any]) -> Part2ItemRead:
        return cls(
            value=_parse_bool_choice(data.get("value")),
            status=BubbleStatus(data["status"]),
            confidence=float(data.get("confidence", 1.0)),
            fill_scores={str(k): float(v) for k, v in data.get("fill_scores", {}).items()},
            warning=data.get("warning"),
        )

    def to_dict(self) -> Dict[str, Any]:
        return {
            "value": self.value,
            "status": self.status.value,
            "confidence": round(self.confidence, 4),
            "fill_scores": {k: round(v, 4) for k, v in self.fill_scores.items()},
            "warning": self.warning,
        }


@dataclass
class Part2QuestionRead:
    """Detailed reading of one Part II question across sub-items a..d."""

    items: Dict[str, Part2ItemRead] = field(default_factory=dict)
    status: BubbleStatus = BubbleStatus.BLANK
    confidence: float = 0.0
    warnings: List[str] = field(default_factory=list)

    @classmethod
    def from_dict(cls, data: Mapping[str, Any]) -> Part2QuestionRead:
        return cls(
            items={str(k): Part2ItemRead.from_dict(v) for k, v in data.get("items", {}).items()},
            status=BubbleStatus(data.get("status", BubbleStatus.BLANK.value)),
            confidence=float(data.get("confidence", 0.0)),
            warnings=[str(w) for w in data.get("warnings", [])],
        )

    def to_dict(self) -> Dict[str, Any]:
        return {
            "items": {k: v.to_dict() for k, v in sorted(self.items.items())},
            "status": self.status.value,
            "confidence": round(self.confidence, 4),
            "warnings": list(self.warnings),
        }


@dataclass
class Part3QuestionRead:
    """Detailed reading of one Part III short-answer question across 4 columns."""

    value: Optional[str]
    columns: List[BubbleRead] = field(default_factory=list)
    status: BubbleStatus = BubbleStatus.BLANK
    confidence: float = 0.0
    warnings: List[str] = field(default_factory=list)

    @classmethod
    def from_dict(cls, data: Mapping[str, Any]) -> Part3QuestionRead:
        return cls(
            value=None if data.get("value") is None else str(data["value"]),
            columns=[BubbleRead.from_dict(c) for c in data.get("columns", [])],
            status=BubbleStatus(data.get("status", BubbleStatus.BLANK.value)),
            confidence=float(data.get("confidence", 0.0)),
            warnings=[str(w) for w in data.get("warnings", [])],
        )

    def to_dict(self) -> Dict[str, Any]:
        return {
            "value": self.value,
            "columns": [c.to_dict() for c in self.columns],
            "status": self.status.value,
            "confidence": round(self.confidence, 4),
            "warnings": list(self.warnings),
        }


@dataclass
class StudentSheet:
    """Extracted answers and OMR diagnostics for a single student answer sheet."""

    source_file: Optional[str] = None
    student_id: Optional[str] = None
    sequence_number: Optional[str] = None
    exam_code: Optional[str] = None
    exam_code_detail: Optional[ExamCodeRead] = None
    part1: Dict[int, Optional[str]] = field(default_factory=dict)
    part1_details: Dict[int, BubbleRead] = field(default_factory=dict)
    part2: Dict[int, Dict[str, Optional[bool]]] = field(default_factory=dict)
    part2_details: Dict[int, Part2QuestionRead] = field(default_factory=dict)
    part3: Dict[int, Optional[str]] = field(default_factory=dict)
    part3_details: Dict[int, Part3QuestionRead] = field(default_factory=dict)
    warnings: List[str] = field(default_factory=list)
    metadata: Dict[str, Any] = field(default_factory=dict)

    @classmethod
    def from_dict(cls, data: Mapping[str, Any]) -> StudentSheet:
        p1: Dict[int, Optional[str]] = {}
        for k, v in data.get("part1", {}).items():
            p1[int(k)] = None if v is None or str(v).strip() == "" else str(v).strip().upper()

        p2: Dict[int, Dict[str, Optional[bool]]] = {}
        for k, submap in data.get("part2", {}).items():
            p2[int(k)] = {str(sk).strip().lower(): _parse_bool_choice(sv) for sk, sv in submap.items()}

        p3: Dict[int, Optional[str]] = {}
        for k, v in data.get("part3", {}).items():
            p3[int(k)] = None if v is None or str(v).strip() == "" else str(v).strip()

        ec_detail = (
            ExamCodeRead.from_dict(data["exam_code_detail"])
            if data.get("exam_code_detail") is not None
            else None
        )
        p1_details = {
            int(k): BubbleRead.from_dict(v) for k, v in data.get("part1_details", {}).items()
        }
        p2_details = {
            int(k): Part2QuestionRead.from_dict(v) for k, v in data.get("part2_details", {}).items()
        }
        p3_details = {
            int(k): Part3QuestionRead.from_dict(v) for k, v in data.get("part3_details", {}).items()
        }

        ec_raw = data.get("exam_code")
        return cls(
            source_file=data.get("source_file"),
            student_id=data.get("student_id"),
            sequence_number=data.get("sequence_number"),
            exam_code=None if ec_raw is None or str(ec_raw).strip() == "" else str(ec_raw).strip(),
            exam_code_detail=ec_detail,
            part1=p1,
            part1_details=p1_details,
            part2=p2,
            part2_details=p2_details,
            part3=p3,
            part3_details=p3_details,
            warnings=[str(w) for w in data.get("warnings", [])],
            metadata=dict(data.get("metadata", {})),
        )

    def to_dict(self) -> Dict[str, Any]:
        return {
            "source_file": self.source_file,
            "student_id": self.student_id,
            "sequence_number": self.sequence_number,
            "exam_code": self.exam_code,
            "exam_code_detail": None if self.exam_code_detail is None else self.exam_code_detail.to_dict(),
            "part1": {str(k): v for k, v in sorted(self.part1.items())},
            "part1_details": {str(k): v.to_dict() for k, v in sorted(self.part1_details.items())},
            "part2": {
                str(k): {sk: sv for sk, sv in sorted(v.items())}
                for k, v in sorted(self.part2.items())
            },
            "part2_details": {str(k): v.to_dict() for k, v in sorted(self.part2_details.items())},
            "part3": {str(k): v for k, v in sorted(self.part3.items())},
            "part3_details": {str(k): v.to_dict() for k, v in sorted(self.part3_details.items())},
            "warnings": list(self.warnings),
            "metadata": dict(self.metadata),
        }


# ---------------------------------------------------------------------------
# Grading configuration & report dataclasses
# ---------------------------------------------------------------------------


def default_part2_progressive_ratios() -> Dict[int, Decimal]:
    """Official Vietnamese MOET 2025 progressive scoring scale for Part II (4 sub-items)."""
    return {
        0: Decimal("0.0"),
        1: Decimal("0.1"),
        2: Decimal("0.25"),
        3: Decimal("0.5"),
        4: Decimal("1.0"),
    }


@dataclass
class GradingConfig:
    """Configurable scoring rules for Parts I, II, and III."""

    part1_points_per_question: Decimal = Decimal("0.25")
    part2_max_points_per_question: Decimal = Decimal("1.0")
    part2_scoring_mode: str = "progressive"  # "progressive" | "linear"
    part2_progressive_ratios: Dict[int, Decimal] = field(default_factory=default_part2_progressive_ratios)
    part3_points_per_question: Decimal = Decimal("0.5")
    part1_question_count: Optional[int] = None
    part2_question_count: Optional[int] = None
    part3_question_count: Optional[int] = None
    rounding_digits: int = 2
    rounding_mode: str = ROUND_HALF_UP
    part3_numeric_tolerance: Decimal = Decimal("0")
    strict_exam_code_match: bool = True

    def __post_init__(self) -> None:
        self.part1_points_per_question = _to_decimal(self.part1_points_per_question)
        self.part2_max_points_per_question = _to_decimal(self.part2_max_points_per_question)
        self.part3_points_per_question = _to_decimal(self.part3_points_per_question)
        self.part3_numeric_tolerance = _to_decimal(self.part3_numeric_tolerance)
        self.part2_progressive_ratios = {
            int(k): _to_decimal(v) for k, v in self.part2_progressive_ratios.items()
        }
        if self.part2_scoring_mode not in ("progressive", "linear"):
            raise ValueError(
                f"part2_scoring_mode must be 'progressive' or 'linear', got {self.part2_scoring_mode!r}"
            )
        if self.rounding_digits < 0:
            raise ValueError(f"rounding_digits must be >= 0, got {self.rounding_digits}")

    def round_score(self, value: Union[Decimal, int, float, str]) -> Decimal:
        """Round a score using Decimal ROUND_HALF_UP (or configured rounding_mode)."""
        dec = _to_decimal(value)
        quant = Decimal("1") if self.rounding_digits == 0 else Decimal("1").scaleb(-self.rounding_digits)
        return dec.quantize(quant, rounding=self.rounding_mode)

    def part2_score_for_correct_count(self, correct_items: int, total_items: int = 4) -> Decimal:
        """Compute points earned for a Part II question given the count of correct sub-items."""
        if correct_items <= 0 or total_items <= 0:
            return Decimal("0")
        clamped = min(correct_items, total_items)
        if self.part2_scoring_mode == "linear":
            return (self.part2_max_points_per_question * Decimal(clamped)) / Decimal(total_items)
        ratio = self.part2_progressive_ratios.get(clamped)
        if ratio is None:
            raise ValueError(
                f"part2_progressive_ratios missing entry for {clamped} correct sub-items"
            )
        return self.part2_max_points_per_question * ratio

    @classmethod
    def from_dict(cls, data: Mapping[str, Any]) -> GradingConfig:
        kwargs: Dict[str, Any] = {}
        for fld in (
            "part1_points_per_question",
            "part2_max_points_per_question",
            "part2_scoring_mode",
            "part2_progressive_ratios",
            "part3_points_per_question",
            "part1_question_count",
            "part2_question_count",
            "part3_question_count",
            "rounding_digits",
            "rounding_mode",
            "part3_numeric_tolerance",
            "strict_exam_code_match",
        ):
            if fld in data:
                kwargs[fld] = data[fld]
        return cls(**kwargs)

    def to_dict(self) -> Dict[str, Any]:
        return {
            "part1_points_per_question": _serialize_decimal(self.part1_points_per_question),
            "part2_max_points_per_question": _serialize_decimal(self.part2_max_points_per_question),
            "part2_scoring_mode": self.part2_scoring_mode,
            "part2_progressive_ratios": {
                str(k): _serialize_decimal(v) for k, v in sorted(self.part2_progressive_ratios.items())
            },
            "part3_points_per_question": _serialize_decimal(self.part3_points_per_question),
            "part1_question_count": self.part1_question_count,
            "part2_question_count": self.part2_question_count,
            "part3_question_count": self.part3_question_count,
            "rounding_digits": self.rounding_digits,
            "rounding_mode": self.rounding_mode,
            "part3_numeric_tolerance": _serialize_decimal(self.part3_numeric_tolerance),
            "strict_exam_code_match": self.strict_exam_code_match,
        }


@dataclass
class QuestionResult:
    """Detailed grading result for a single question across Parts I, II, or III."""

    section: str  # "part1" | "part2" | "part3"
    question_number: int
    student_answer: Any
    correct_answer: Any
    outcome: QuestionOutcome
    bubble_status: BubbleStatus
    points_earned: Decimal
    max_points: Decimal
    confidence: float = 1.0
    sub_results: Optional[Dict[str, Dict[str, Any]]] = None
    warnings: List[str] = field(default_factory=list)

    def __post_init__(self) -> None:
        self.points_earned = _to_decimal(self.points_earned)
        self.max_points = _to_decimal(self.max_points)

    def to_dict(self) -> Dict[str, Any]:
        return {
            "section": self.section,
            "question_number": self.question_number,
            "student_answer": self.student_answer,
            "correct_answer": self.correct_answer,
            "outcome": self.outcome.value,
            "bubble_status": self.bubble_status.value,
            "points_earned": _serialize_decimal(self.points_earned),
            "max_points": _serialize_decimal(self.max_points),
            "confidence": round(self.confidence, 4),
            "sub_results": self.sub_results,
            "warnings": list(self.warnings),
        }


@dataclass
class SectionSummary:
    """Aggregated scoring and bubble-quality statistics for one exam section."""

    section: str
    total_questions: int = 0
    points_earned: Decimal = Decimal("0")
    max_points: Decimal = Decimal("0")
    correct_count: int = 0
    partial_count: int = 0
    incorrect_count: int = 0
    blank_count: int = 0
    multiple_count: int = 0
    ambiguous_count: int = 0

    def __post_init__(self) -> None:
        self.points_earned = _to_decimal(self.points_earned)
        self.max_points = _to_decimal(self.max_points)

    def to_dict(self) -> Dict[str, Any]:
        return {
            "section": self.section,
            "total_questions": self.total_questions,
            "points_earned": _serialize_decimal(self.points_earned),
            "max_points": _serialize_decimal(self.max_points),
            "correct_count": self.correct_count,
            "partial_count": self.partial_count,
            "incorrect_count": self.incorrect_count,
            "blank_count": self.blank_count,
            "multiple_count": self.multiple_count,
            "ambiguous_count": self.ambiguous_count,
        }


@dataclass
class GradingReport:
    """Complete grading report for one student exam sheet."""

    source_file: Optional[str]
    student_id: Optional[str]
    sequence_number: Optional[str]
    student_exam_code: Optional[str]
    answer_key_exam_code: Optional[str]
    exam_code_matched: bool
    exam_code_status: str  # "MATCHED" | "MISMATCH" | "MISSING_STUDENT_CODE" | "MISSING_ANSWER_KEY"
    total_score: Decimal
    max_score: Decimal
    part1_score: Decimal
    part2_score: Decimal
    part3_score: Decimal
    sections: Dict[str, SectionSummary] = field(default_factory=dict)
    total_questions: int = 0
    correct_count: int = 0
    partial_count: int = 0
    incorrect_count: int = 0
    blank_count: int = 0
    multiple_count: int = 0
    ambiguous_count: int = 0
    question_results: List[QuestionResult] = field(default_factory=list)
    warnings: List[str] = field(default_factory=list)
    metadata: Dict[str, Any] = field(default_factory=dict)

    def __post_init__(self) -> None:
        self.total_score = _to_decimal(self.total_score)
        self.max_score = _to_decimal(self.max_score)
        self.part1_score = _to_decimal(self.part1_score)
        self.part2_score = _to_decimal(self.part2_score)
        self.part3_score = _to_decimal(self.part3_score)

    def to_dict(self) -> Dict[str, Any]:
        return {
            "source_file": self.source_file,
            "student_id": self.student_id,
            "sequence_number": self.sequence_number,
            "student_exam_code": self.student_exam_code,
            "answer_key_exam_code": self.answer_key_exam_code,
            "exam_code_matched": self.exam_code_matched,
            "exam_code_status": self.exam_code_status,
            "total_score": _serialize_decimal(self.total_score),
            "max_score": _serialize_decimal(self.max_score),
            "part1_score": _serialize_decimal(self.part1_score),
            "part2_score": _serialize_decimal(self.part2_score),
            "part3_score": _serialize_decimal(self.part3_score),
            "sections": {k: v.to_dict() for k, v in self.sections.items()},
            "total_questions": self.total_questions,
            "correct_count": self.correct_count,
            "partial_count": self.partial_count,
            "incorrect_count": self.incorrect_count,
            "blank_count": self.blank_count,
            "multiple_count": self.multiple_count,
            "ambiguous_count": self.ambiguous_count,
            "question_results": [q.to_dict() for q in self.question_results],
            "warnings": list(self.warnings),
            "metadata": dict(self.metadata),
        }

    def to_json(self, indent: int = 2) -> str:
        return json.dumps(self.to_dict(), indent=indent, ensure_ascii=False)


__all__ = [
    "AnchorPoint",
    "AnswerKey",
    "BubbleRadius",
    "BubbleRead",
    "BubbleStatus",
    "DEFAULT_TEMPLATE_CONFIG_PATH",
    "DEFAULT_TEMPLATE_SCHEMA_PATH",
    "ExamCodeLayout",
    "ExamCodeRead",
    "GradingConfig",
    "GradingReport",
    "OMRThresholds",
    "Part1Block",
    "Part1Layout",
    "Part2ItemRead",
    "Part2Layout",
    "Part2QuestionLayout",
    "Part2QuestionRead",
    "Part3Layout",
    "Part3QuestionLayout",
    "Part3QuestionRead",
    "QuestionOutcome",
    "QuestionResult",
    "SectionSummary",
    "StudentSheet",
    "TemplateSpec",
    "VALID_PART1_OPTIONS",
    "VALID_PART2_SUB_ITEMS",
    "VALID_PART3_CHARS",
    "default_part2_progressive_ratios",
    "load_answer_keys",
]
