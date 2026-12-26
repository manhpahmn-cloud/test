"""Parallel batch grading, class-level statistics, and JSON/CSV export."""

from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor, as_completed
import csv
from dataclasses import dataclass, field
from decimal import Decimal
import json
import math
from pathlib import Path
import time
from typing import Any, Dict, List, Mapping, Optional, Sequence, Union

from PIL import Image

from .omr_parser import OMRParser
from .schema import AnswerKey, GradingConfig, GradingReport, StudentSheet, TemplateSpec
from .scorer import grade_sheet, grade_sheet_with_keys


@dataclass
class BatchItemResult:
    """Outcome for one sheet inside a batch grading run."""

    index: int
    source: Optional[str]
    sheet: Optional[StudentSheet] = None
    report: Optional[GradingReport] = None
    error: Optional[str] = None
    elapsed_ms: float = 0.0

    def to_dict(self) -> Dict[str, Any]:
        return {
            "index": self.index,
            "source": self.source,
            "error": self.error,
            "elapsed_ms": round(self.elapsed_ms, 2),
            "report": None if self.report is None else self.report.to_dict(),
        }


@dataclass
class BatchStatistics:
    """Aggregated class-level statistics across a batch grading run."""

    total_sheets: int = 0
    graded_count: int = 0
    failed_count: int = 0
    exam_code_mismatch_count: int = 0
    warning_sheet_count: int = 0
    mean_score: float = 0.0
    median_score: float = 0.0
    min_score: float = 0.0
    max_score: float = 0.0
    std_dev: float = 0.0
    section_averages: Dict[str, float] = field(default_factory=dict)
    score_distribution: Dict[str, int] = field(default_factory=dict)
    total_elapsed_ms: float = 0.0

    def to_dict(self) -> Dict[str, Any]:
        return {
            "total_sheets": self.total_sheets,
            "graded_count": self.graded_count,
            "failed_count": self.failed_count,
            "exam_code_mismatch_count": self.exam_code_mismatch_count,
            "warning_sheet_count": self.warning_sheet_count,
            "mean_score": round(self.mean_score, 4),
            "median_score": round(self.median_score, 4),
            "min_score": round(self.min_score, 4),
            "max_score": round(self.max_score, 4),
            "std_dev": round(self.std_dev, 4),
            "section_averages": {k: round(v, 4) for k, v in self.section_averages.items()},
            "score_distribution": dict(self.score_distribution),
            "total_elapsed_ms": round(self.total_elapsed_ms, 2),
        }


@dataclass
class BatchGradingResult:
    """Complete result of a batch grading operation in original input order."""

    items: List[BatchItemResult]
    statistics: BatchStatistics

    @property
    def reports(self) -> List[GradingReport]:
        return [item.report for item in self.items if item.report is not None]

    def to_dict(self) -> Dict[str, Any]:
        return {
            "statistics": self.statistics.to_dict(),
            "items": [item.to_dict() for item in self.items],
        }

    def to_json(self, indent: int = 2) -> str:
        return json.dumps(self.to_dict(), indent=indent, ensure_ascii=False)

    def write_json(self, path: Union[str, Path], indent: int = 2) -> Path:
        return export_batch_json(self, path, indent=indent)

    def write_csv(self, path: Union[str, Path]) -> Path:
        return export_batch_csv(self, path)


def _normalize_answer_keys(
    answer_keys: Union[AnswerKey, Mapping[str, AnswerKey]],
) -> Dict[str, AnswerKey]:
    if isinstance(answer_keys, AnswerKey):
        return {answer_keys.exam_code.strip(): answer_keys}
    return {str(k).strip(): v for k, v in answer_keys.items()}


def _compute_batch_statistics(
    items: Sequence[BatchItemResult],
    total_elapsed_ms: float,
) -> BatchStatistics:
    total_sheets = len(items)
    failed_count = sum(1 for it in items if it.error is not None or it.report is None)
    reports = [it.report for it in items if it.report is not None]

    graded_reports = [r for r in reports if r.metadata.get("graded", True)]
    mismatch_count = sum(1 for r in reports if not r.exam_code_matched)
    warning_count = sum(1 for r in reports if len(r.warnings) > 0)

    scores = [float(r.total_score) for r in graded_reports]
    if scores:
        sorted_scores = sorted(scores)
        n = len(sorted_scores)
        mean_score = sum(sorted_scores) / n
        mid = n // 2
        if n % 2 == 1:
            median_score = sorted_scores[mid]
        else:
            median_score = 0.5 * (sorted_scores[mid - 1] + sorted_scores[mid])
        min_score = sorted_scores[0]
        max_score = sorted_scores[-1]
        variance = sum((s - mean_score) ** 2 for s in sorted_scores) / n
        std_dev = math.sqrt(variance)

        section_averages = {
            "part1": sum(float(r.part1_score) for r in graded_reports) / n,
            "part2": sum(float(r.part2_score) for r in graded_reports) / n,
            "part3": sum(float(r.part3_score) for r in graded_reports) / n,
        }
    else:
        mean_score = median_score = min_score = max_score = std_dev = 0.0
        section_averages = {"part1": 0.0, "part2": 0.0, "part3": 0.0}

    buckets = {
        "[0, 2)": 0,
        "[2, 4)": 0,
        "[4, 5)": 0,
        "[5, 6.5)": 0,
        "[6.5, 8)": 0,
        "[8, 9)": 0,
        "[9, 10+]": 0,
    }
    for sc in scores:
        if sc < 2.0:
            buckets["[0, 2)"] += 1
        elif sc < 4.0:
            buckets["[2, 4)"] += 1
        elif sc < 5.0:
            buckets["[4, 5)"] += 1
        elif sc < 6.5:
            buckets["[5, 6.5)"] += 1
        elif sc < 8.0:
            buckets["[6.5, 8)"] += 1
        elif sc < 9.0:
            buckets["[8, 9)"] += 1
        else:
            buckets["[9, 10+]"] += 1

    return BatchStatistics(
        total_sheets=total_sheets,
        graded_count=len(graded_reports),
        failed_count=failed_count,
        exam_code_mismatch_count=mismatch_count,
        warning_sheet_count=warning_count,
        mean_score=mean_score,
        median_score=median_score,
        min_score=min_score,
        max_score=max_score,
        std_dev=std_dev,
        section_averages=section_averages,
        score_distribution=buckets,
        total_elapsed_ms=total_elapsed_ms,
    )


def grade_batch_images(
    image_inputs: Sequence[Union[str, Path, Image.Image]],
    answer_keys: Union[AnswerKey, Mapping[str, AnswerKey]],
    template: Optional[TemplateSpec] = None,
    config: Optional[GradingConfig] = None,
    max_workers: Optional[int] = None,
    enable_micro_alignment: bool = True,
) -> BatchGradingResult:
    """Parse and grade multiple answer sheet images in parallel while preserving input order."""
    t_batch_start = time.perf_counter()
    key_map = _normalize_answer_keys(answer_keys)
    single_key = answer_keys if isinstance(answer_keys, AnswerKey) else None
    tpl = template or TemplateSpec.default()
    cfg = config or GradingConfig()

    def _process_one(idx: int, item: Union[str, Path, Image.Image]) -> BatchItemResult:
        t0 = time.perf_counter()
        source = str(item) if isinstance(item, (str, Path)) else (getattr(item, "filename", None) or f"image_{idx}")
        try:
            parser = OMRParser(template=tpl, enable_micro_alignment=enable_micro_alignment)
            sheet = parser.parse_image(item)
            if single_key is not None:
                report = grade_sheet(sheet, single_key, config=cfg)
            else:
                report = grade_sheet_with_keys(sheet, key_map, config=cfg)
            return BatchItemResult(
                index=idx,
                source=source,
                sheet=sheet,
                report=report,
                error=None,
                elapsed_ms=(time.perf_counter() - t0) * 1000.0,
            )
        except Exception as exc:
            return BatchItemResult(
                index=idx,
                source=source,
                sheet=None,
                report=None,
                error=f"{type(exc).__name__}: {exc}",
                elapsed_ms=(time.perf_counter() - t0) * 1000.0,
            )

    n = len(image_inputs)
    if n == 0:
        return BatchGradingResult(items=[], statistics=_compute_batch_statistics([], 0.0))

    workers = max(1, min(max_workers or 4, n))
    ordered: List[Optional[BatchItemResult]] = [None] * n
    if workers == 1:
        for idx, item in enumerate(image_inputs):
            ordered[idx] = _process_one(idx, item)
    else:
        with ThreadPoolExecutor(max_workers=workers) as pool:
            futures = {
                pool.submit(_process_one, idx, item): idx for idx, item in enumerate(image_inputs)
            }
            for fut in as_completed(futures):
                res = fut.result()
                ordered[res.index] = res

    final_items = [it for it in ordered if it is not None]
    total_ms = (time.perf_counter() - t_batch_start) * 1000.0
    return BatchGradingResult(
        items=final_items,
        statistics=_compute_batch_statistics(final_items, total_ms),
    )


def grade_batch_sheets(
    sheets: Sequence[StudentSheet],
    answer_keys: Union[AnswerKey, Mapping[str, AnswerKey]],
    config: Optional[GradingConfig] = None,
    max_workers: Optional[int] = None,
) -> BatchGradingResult:
    """Grade multiple pre-extracted `StudentSheet` instances in parallel in input order."""
    t_batch_start = time.perf_counter()
    key_map = _normalize_answer_keys(answer_keys)
    single_key = answer_keys if isinstance(answer_keys, AnswerKey) else None
    cfg = config or GradingConfig()

    def _grade_one(idx: int, sheet: StudentSheet) -> BatchItemResult:
        t0 = time.perf_counter()
        source = sheet.source_file or sheet.student_id or f"sheet_{idx}"
        try:
            if single_key is not None:
                report = grade_sheet(sheet, single_key, config=cfg)
            else:
                report = grade_sheet_with_keys(sheet, key_map, config=cfg)
            return BatchItemResult(
                index=idx,
                source=source,
                sheet=sheet,
                report=report,
                error=None,
                elapsed_ms=(time.perf_counter() - t0) * 1000.0,
            )
        except Exception as exc:
            return BatchItemResult(
                index=idx,
                source=source,
                sheet=sheet,
                report=None,
                error=f"{type(exc).__name__}: {exc}",
                elapsed_ms=(time.perf_counter() - t0) * 1000.0,
            )

    n = len(sheets)
    if n == 0:
        return BatchGradingResult(items=[], statistics=_compute_batch_statistics([], 0.0))

    workers = max(1, min(max_workers or 4, n))
    ordered: List[Optional[BatchItemResult]] = [None] * n
    if workers == 1 or n <= 4:
        for idx, sh in enumerate(sheets):
            ordered[idx] = _grade_one(idx, sh)
    else:
        with ThreadPoolExecutor(max_workers=workers) as pool:
            futures = {pool.submit(_grade_one, idx, sh): idx for idx, sh in enumerate(sheets)}
            for fut in as_completed(futures):
                res = fut.result()
                ordered[res.index] = res

    final_items = [it for it in ordered if it is not None]
    total_ms = (time.perf_counter() - t_batch_start) * 1000.0
    return BatchGradingResult(
        items=final_items,
        statistics=_compute_batch_statistics(final_items, total_ms),
    )


def export_batch_json(
    result: BatchGradingResult,
    path: Union[str, Path],
    indent: int = 2,
) -> Path:
    """Write full batch grading results and statistics to a UTF-8 JSON file."""
    out = Path(path)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(result.to_json(indent=indent), encoding="utf-8")
    return out


CSV_COLUMNS = [
    "index",
    "source_file",
    "student_id",
    "sequence_number",
    "student_exam_code",
    "answer_key_exam_code",
    "exam_code_matched",
    "exam_code_status",
    "total_score",
    "max_score",
    "part1_score",
    "part2_score",
    "part3_score",
    "total_questions",
    "correct_count",
    "partial_count",
    "incorrect_count",
    "blank_count",
    "multiple_count",
    "ambiguous_count",
    "warning_count",
    "warnings",
    "error",
]


def export_batch_csv(
    result: BatchGradingResult,
    path: Union[str, Path],
) -> Path:
    """Export one summary row per sheet to a UTF-8 CSV file."""
    out = Path(path)
    out.parent.mkdir(parents=True, exist_ok=True)
    with out.open("w", encoding="utf-8-sig", newline="") as fh:
        writer = csv.DictWriter(fh, fieldnames=CSV_COLUMNS)
        writer.writeheader()
        for item in result.items:
            r = item.report
            if r is None:
                writer.writerow(
                    {
                        "index": item.index,
                        "source_file": item.source or "",
                        "error": item.error or "Unknown error",
                    }
                )
            else:
                writer.writerow(
                    {
                        "index": item.index,
                        "source_file": r.source_file or item.source or "",
                        "student_id": r.student_id or "",
                        "sequence_number": r.sequence_number or "",
                        "student_exam_code": r.student_exam_code or "",
                        "answer_key_exam_code": r.answer_key_exam_code or "",
                        "exam_code_matched": r.exam_code_matched,
                        "exam_code_status": r.exam_code_status,
                        "total_score": format(r.total_score, "f"),
                        "max_score": format(r.max_score, "f"),
                        "part1_score": format(r.part1_score, "f"),
                        "part2_score": format(r.part2_score, "f"),
                        "part3_score": format(r.part3_score, "f"),
                        "total_questions": r.total_questions,
                        "correct_count": r.correct_count,
                        "partial_count": r.partial_count,
                        "incorrect_count": r.incorrect_count,
                        "blank_count": r.blank_count,
                        "multiple_count": r.multiple_count,
                        "ambiguous_count": r.ambiguous_count,
                        "warning_count": len(r.warnings),
                        "warnings": " | ".join(r.warnings),
                        "error": item.error or "",
                    }
                )
    return out


__all__ = [
    "BatchGradingResult",
    "BatchItemResult",
    "BatchStatistics",
    "CSV_COLUMNS",
    "export_batch_csv",
    "export_batch_json",
    "grade_batch_images",
    "grade_batch_sheets",
]
