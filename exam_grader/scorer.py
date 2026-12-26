"""Pure grading/scoring engine for Vietnamese GDPT 2025 answer sheets.

Strictly decoupled from OMR/image processing (`omr_parser.py`): operates solely on
`StudentSheet`, `AnswerKey`, and `GradingConfig` using exact `Decimal` arithmetic
and configurable `ROUND_HALF_UP` rounding.
"""

from __future__ import annotations

from decimal import Decimal, InvalidOperation
from typing import Any, Dict, List, Mapping, Optional, Tuple

from .schema import (
    AnswerKey,
    BubbleStatus,
    GradingConfig,
    GradingReport,
    QuestionOutcome,
    QuestionResult,
    SectionSummary,
    StudentSheet,
    VALID_PART2_SUB_ITEMS,
)

TEMPLATE_MAX_PART1 = 40
TEMPLATE_MAX_PART2 = 8
TEMPLATE_MAX_PART3 = 6


# ---------------------------------------------------------------------------
# Part III numeric normalization & comparison
# ---------------------------------------------------------------------------


def parse_part3_decimal(raw_value: Optional[str]) -> Optional[Decimal]:
    """Parse a Part III short-answer string (accepting ',' or '.') into a Decimal.

    Returns None if the value is blank or syntactically invalid as a decimal number.
    """
    if raw_value is None:
        return None
    cleaned = str(raw_value).strip().replace(" ", "")
    if not cleaned:
        return None
    # Reject multiple decimal separators (e.g. "1,,2" or "1,2.3")
    normalized = cleaned.replace(",", ".")
    if normalized.count(".") > 1:
        return None
    # Reject standalone sign or separator
    if normalized in ("-", "+", ".", "-.", "+."):
        return None
    try:
        dec = Decimal(normalized)
    except InvalidOperation:
        return None
    if not dec.is_finite():
        return None
    # Normalize -0 to 0
    if dec == 0:
        return Decimal("0")
    return dec


def normalize_part3_answer(raw_value: Optional[str]) -> Optional[str]:
    """Return canonical decimal string representation (e.g. '2,50' -> '2.5', '-0' -> '0')."""
    dec = parse_part3_decimal(raw_value)
    if dec is None:
        return None
    normalized = dec.normalize()
    text = format(normalized, "f")
    if "." in text:
        text = text.rstrip("0").rstrip(".")
    return "0" if text in ("-0", "") else text


def part3_answers_match(
    student_answer: Optional[str],
    correct_answer: Optional[str],
    tolerance: Decimal = Decimal("0"),
) -> Tuple[bool, Optional[str]]:
    """Compare student and official Part III answers numerically with optional tolerance.

    Returns `(is_match, warning_message)`.
    """
    key_dec = parse_part3_decimal(correct_answer)
    if key_dec is None:
        return False, f"Answer key Part III value {correct_answer!r} is not a valid number"
    stu_dec = parse_part3_decimal(student_answer)
    if stu_dec is None:
        return False, f"Student Part III value {student_answer!r} is not a valid number"
    return abs(stu_dec - key_dec) <= tolerance, None


# ---------------------------------------------------------------------------
# Question range resolution & answer-key consistency checks
# ---------------------------------------------------------------------------


def _resolve_section_questions(
    section_name: str,
    key_questions: Mapping[int, Any],
    configured_count: Optional[int],
    template_max: int,
) -> Tuple[List[int], List[str]]:
    """Determine which question numbers to grade and collect missing/extra key warnings."""
    warnings: List[str] = []
    present = sorted(key_questions.keys())

    out_of_bounds = [q for q in present if q < 1 or q > template_max]
    if out_of_bounds:
        warnings.append(
            f"AnswerKey {section_name} contains out-of-range question numbers "
            f"(valid 1..{template_max}): {out_of_bounds}"
        )

    if configured_count is not None:
        if configured_count < 0 or configured_count > template_max:
            warnings.append(
                f"GradingConfig {section_name}_question_count={configured_count} "
                f"exceeds template range [0..{template_max}]"
            )
        target_upper = max(0, min(configured_count, template_max))
        expected = list(range(1, target_upper + 1))
        expected_set = set(expected)
        present_set = set(present)

        missing = sorted(expected_set - present_set)
        extra = sorted(present_set - expected_set)
        if missing:
            warnings.append(
                f"AnswerKey {section_name} missing {len(missing)} question(s) "
                f"for configured count {target_upper}: {missing}"
            )
        if extra:
            warnings.append(
                f"AnswerKey {section_name} has extra question(s) beyond configured count "
                f"{target_upper} (ignored): {extra}"
            )
        return expected, warnings

    # No explicit configured_count: grade all in-bounds questions present in the answer key,
    # and warn if numbering has gaps (e.g. Q1, Q2, Q4 missing Q3).
    valid_present = [q for q in present if 1 <= q <= template_max]
    if valid_present:
        full_span = set(range(1, max(valid_present) + 1))
        gaps = sorted(full_span - set(valid_present))
        if gaps:
            warnings.append(
                f"AnswerKey {section_name} is missing question(s) within 1..{max(valid_present)}: {gaps}"
            )
    return valid_present, warnings


# ---------------------------------------------------------------------------
# Core grading logic
# ---------------------------------------------------------------------------


def _evaluate_exam_code(
    sheet: StudentSheet,
    answer_key: Optional[AnswerKey],
) -> Tuple[bool, str, List[str]]:
    """Validate student exam code against the provided answer key."""
    warnings: List[str] = []
    student_code = None if sheet.exam_code is None else sheet.exam_code.strip() or None
    ec_detail = sheet.exam_code_detail

    if student_code is None:
        reason = "Student exam_code is missing/unreadable"
        if ec_detail is not None and ec_detail.status in (BubbleStatus.MULTIPLE, BubbleStatus.AMBIGUOUS):
            reason = f"Student exam_code is invalid ({ec_detail.status.value})"
        warnings.append(reason)
        return False, "MISSING_STUDENT_CODE", warnings

    if ec_detail is not None and ec_detail.status != BubbleStatus.SELECTED:
        warnings.append(
            f"Student exam_code '{student_code}' has non-SELECTED OMR status ({ec_detail.status.value})"
        )
        return False, "MISSING_STUDENT_CODE", warnings

    if answer_key is None:
        warnings.append(f"No answer key found for student exam_code '{student_code}'")
        return False, "MISSING_ANSWER_KEY", warnings

    key_code = answer_key.exam_code.strip()
    if student_code != key_code:
        warnings.append(
            f"Exam code mismatch: student sheet has '{student_code}' "
            f"but answer key is for '{key_code}'"
        )
        return False, "MISMATCH", warnings

    return True, "MATCHED", warnings


def _empty_section_summary(section: str) -> SectionSummary:
    return SectionSummary(
        section=section,
        total_questions=0,
        points_earned=Decimal("0"),
        max_points=Decimal("0"),
    )


def grade_sheet(
    sheet: StudentSheet,
    answer_key: Optional[AnswerKey],
    config: Optional[GradingConfig] = None,
) -> GradingReport:
    """Grade a single `StudentSheet` against an `AnswerKey` using `GradingConfig`."""
    cfg = config or GradingConfig()
    warnings: List[str] = list(sheet.warnings)

    ec_matched, ec_status, ec_warnings = _evaluate_exam_code(sheet, answer_key)
    for w in ec_warnings:
        if w not in warnings:
            warnings.append(w)

    zero = cfg.round_score(Decimal("0"))

    # Abort scoring without false grades if answer key is absent or strict code check failed
    if answer_key is None or (cfg.strict_exam_code_match and not ec_matched):
        max_possible = Decimal("0")
        if answer_key is not None:
            p1_n = (
                max(0, min(cfg.part1_question_count, TEMPLATE_MAX_PART1))
                if cfg.part1_question_count is not None
                else sum(1 for q in answer_key.part1 if 1 <= q <= TEMPLATE_MAX_PART1)
            )
            p2_n = (
                max(0, min(cfg.part2_question_count, TEMPLATE_MAX_PART2))
                if cfg.part2_question_count is not None
                else sum(1 for q in answer_key.part2 if 1 <= q <= TEMPLATE_MAX_PART2)
            )
            p3_n = (
                max(0, min(cfg.part3_question_count, TEMPLATE_MAX_PART3))
                if cfg.part3_question_count is not None
                else sum(1 for q in answer_key.part3 if 1 <= q <= TEMPLATE_MAX_PART3)
            )
            max_possible = (
                Decimal(p1_n) * cfg.part1_points_per_question
                + Decimal(p2_n) * cfg.part2_max_points_per_question
                + Decimal(p3_n) * cfg.part3_points_per_question
            )
        return GradingReport(
            source_file=sheet.source_file,
            student_id=sheet.student_id,
            sequence_number=sheet.sequence_number,
            student_exam_code=sheet.exam_code,
            answer_key_exam_code=None if answer_key is None else answer_key.exam_code,
            exam_code_matched=ec_matched,
            exam_code_status=ec_status,
            total_score=zero,
            max_score=cfg.round_score(max_possible),
            part1_score=zero,
            part2_score=zero,
            part3_score=zero,
            sections={
                "part1": _empty_section_summary("part1"),
                "part2": _empty_section_summary("part2"),
                "part3": _empty_section_summary("part3"),
            },
            question_results=[],
            warnings=warnings,
            metadata={"graded": False, "grading_config": cfg.to_dict()},
        )

    # Validate answer key integrity and warn on missing/extra questions
    for issue in answer_key.validate():
        msg = f"AnswerKey validation: {issue}"
        if msg not in warnings:
            warnings.append(msg)

    p1_qs, p1_warns = _resolve_section_questions(
        "part1", answer_key.part1, cfg.part1_question_count, TEMPLATE_MAX_PART1
    )
    p2_qs, p2_warns = _resolve_section_questions(
        "part2", answer_key.part2, cfg.part2_question_count, TEMPLATE_MAX_PART2
    )
    p3_qs, p3_warns = _resolve_section_questions(
        "part3", answer_key.part3, cfg.part3_question_count, TEMPLATE_MAX_PART3
    )
    for w in p1_warns + p2_warns + p3_warns:
        if w not in warnings:
            warnings.append(w)

    question_results: List[QuestionResult] = []
    sec_p1 = _empty_section_summary("part1")
    sec_p2 = _empty_section_summary("part2")
    sec_p3 = _empty_section_summary("part3")

    # ---------------- PART I ----------------
    raw_p1_points = Decimal("0")
    raw_p1_max = Decimal("0")
    for q in p1_qs:
        max_pts = cfg.part1_points_per_question
        raw_p1_max += max_pts
        sec_p1.total_questions += 1

        correct_ans = answer_key.part1.get(q)
        detail = sheet.part1_details.get(q)
        stu_ans = sheet.part1.get(q)
        q_warns: List[str] = []

        if detail is not None:
            b_status = detail.status
            conf = detail.confidence
            if detail.warning:
                q_warns.append(detail.warning)
        else:
            b_status = BubbleStatus.SELECTED if stu_ans is not None else BubbleStatus.BLANK
            conf = 1.0

        pts = Decimal("0")
        if correct_ans is None:
            q_warns.append(f"Part1 Q{q}: Missing official answer in AnswerKey")
            outcome = QuestionOutcome.INCORRECT
        elif b_status == BubbleStatus.MULTIPLE:
            outcome = QuestionOutcome.MULTIPLE
        elif b_status == BubbleStatus.AMBIGUOUS:
            outcome = QuestionOutcome.AMBIGUOUS
        elif b_status == BubbleStatus.BLANK or stu_ans is None:
            outcome = QuestionOutcome.BLANK
        elif str(stu_ans).strip().upper() == str(correct_ans).strip().upper():
            outcome = QuestionOutcome.CORRECT
            pts = max_pts
        else:
            outcome = QuestionOutcome.INCORRECT

        raw_p1_points += pts
        _tally_section_counts(sec_p1, outcome, b_status)
        question_results.append(
            QuestionResult(
                section="part1",
                question_number=q,
                student_answer=stu_ans,
                correct_answer=correct_ans,
                outcome=outcome,
                bubble_status=b_status,
                points_earned=pts,
                max_points=max_pts,
                confidence=conf,
                warnings=q_warns,
            )
        )
    sec_p1.points_earned = cfg.round_score(raw_p1_points)
    sec_p1.max_points = cfg.round_score(raw_p1_max)

    # ---------------- PART II ----------------
    raw_p2_points = Decimal("0")
    raw_p2_max = Decimal("0")
    for q in p2_qs:
        max_pts = cfg.part2_max_points_per_question
        raw_p2_max += max_pts
        sec_p2.total_questions += 1

        correct_submap = answer_key.part2.get(q)
        stu_submap = sheet.part2.get(q, {})
        q_detail = sheet.part2_details.get(q)
        q_warns = list(q_detail.warnings) if q_detail is not None else []

        if not correct_submap:
            q_warns.append(f"Part2 Q{q}: Missing official sub-item answers in AnswerKey")
            b_status = q_detail.status if q_detail is not None else BubbleStatus.BLANK
            outcome = QuestionOutcome.INCORRECT
            _tally_section_counts(sec_p2, outcome, b_status)
            question_results.append(
                QuestionResult(
                    section="part2",
                    question_number=q,
                    student_answer=dict(stu_submap),
                    correct_answer=None,
                    outcome=outcome,
                    bubble_status=b_status,
                    points_earned=Decimal("0"),
                    max_points=max_pts,
                    confidence=q_detail.confidence if q_detail is not None else 1.0,
                    sub_results={},
                    warnings=q_warns,
                )
            )
            continue

        sub_items = [s for s in VALID_PART2_SUB_ITEMS if s in correct_submap]
        sub_results: Dict[str, Dict[str, Any]] = {}
        correct_items = 0
        item_statuses: List[BubbleStatus] = []
        min_conf = 1.0

        for sub in sub_items:
            correct_bool = correct_submap[sub]
            item_read = q_detail.items.get(sub) if q_detail is not None else None
            stu_bool = stu_submap.get(sub)
            if item_read is not None:
                i_status = item_read.status
                i_conf = item_read.confidence
                i_warn = item_read.warning
                if item_read.value is not None or i_status != BubbleStatus.SELECTED:
                    stu_bool = item_read.value
            else:
                i_status = BubbleStatus.SELECTED if stu_bool is not None else BubbleStatus.BLANK
                i_conf = 1.0
                i_warn = None

            is_right = (
                i_status == BubbleStatus.SELECTED
                and stu_bool is not None
                and stu_bool == correct_bool
            )
            if is_right:
                correct_items += 1
            item_statuses.append(i_status)
            min_conf = min(min_conf, i_conf)
            sub_results[sub] = {
                "student_answer": stu_bool,
                "correct_answer": correct_bool,
                "bubble_status": i_status.value,
                "correct": is_right,
                "confidence": round(i_conf, 4),
                "warning": i_warn,
            }

        pts = cfg.part2_score_for_correct_count(correct_items, total_items=len(sub_items))
        raw_p2_points += pts

        any_multiple = any(st == BubbleStatus.MULTIPLE for st in item_statuses)
        any_ambiguous = any(st == BubbleStatus.AMBIGUOUS for st in item_statuses)
        all_blank = all(st == BubbleStatus.BLANK for st in item_statuses)

        if any_multiple:
            b_status = BubbleStatus.MULTIPLE
        elif any_ambiguous:
            b_status = BubbleStatus.AMBIGUOUS
        elif all_blank:
            b_status = BubbleStatus.BLANK
        else:
            b_status = BubbleStatus.SELECTED

        if correct_items == len(sub_items) and len(sub_items) > 0:
            outcome = QuestionOutcome.CORRECT
        elif correct_items > 0:
            outcome = QuestionOutcome.PARTIAL
        elif any_multiple:
            outcome = QuestionOutcome.MULTIPLE
        elif any_ambiguous:
            outcome = QuestionOutcome.AMBIGUOUS
        elif all_blank:
            outcome = QuestionOutcome.BLANK
        else:
            outcome = QuestionOutcome.INCORRECT

        _tally_section_counts(sec_p2, outcome, b_status)
        question_results.append(
            QuestionResult(
                section="part2",
                question_number=q,
                student_answer={s: sub_results[s]["student_answer"] for s in sub_items},
                correct_answer={s: correct_submap[s] for s in sub_items},
                outcome=outcome,
                bubble_status=b_status,
                points_earned=pts,
                max_points=max_pts,
                confidence=min_conf,
                sub_results=sub_results,
                warnings=q_warns,
            )
        )
    sec_p2.points_earned = cfg.round_score(raw_p2_points)
    sec_p2.max_points = cfg.round_score(raw_p2_max)

    # ---------------- PART III ----------------
    raw_p3_points = Decimal("0")
    raw_p3_max = Decimal("0")
    for q in p3_qs:
        max_pts = cfg.part3_points_per_question
        raw_p3_max += max_pts
        sec_p3.total_questions += 1

        correct_ans = answer_key.part3.get(q)
        p3_detail = sheet.part3_details.get(q)
        stu_ans = sheet.part3.get(q)
        q_warns = list(p3_detail.warnings) if p3_detail is not None else []

        if p3_detail is not None:
            b_status = p3_detail.status
            conf = p3_detail.confidence
        else:
            b_status = BubbleStatus.SELECTED if (stu_ans is not None and str(stu_ans).strip() != "") else BubbleStatus.BLANK
            conf = 1.0

        pts = Decimal("0")
        if correct_ans is None:
            q_warns.append(f"Part3 Q{q}: Missing official answer in AnswerKey")
            outcome = QuestionOutcome.INCORRECT
        elif b_status == BubbleStatus.MULTIPLE:
            outcome = QuestionOutcome.MULTIPLE
        elif b_status == BubbleStatus.AMBIGUOUS:
            outcome = QuestionOutcome.AMBIGUOUS
        elif b_status == BubbleStatus.BLANK or stu_ans is None or str(stu_ans).strip() == "":
            outcome = QuestionOutcome.BLANK
        else:
            matched, cmp_warn = part3_answers_match(stu_ans, correct_ans, cfg.part3_numeric_tolerance)
            if cmp_warn:
                q_warns.append(f"Part3 Q{q}: {cmp_warn}")
                if f"Part3 Q{q}: {cmp_warn}" not in warnings:
                    warnings.append(f"Part3 Q{q}: {cmp_warn}")
            if matched:
                outcome = QuestionOutcome.CORRECT
                pts = max_pts
            else:
                outcome = QuestionOutcome.INCORRECT

        raw_p3_points += pts
        _tally_section_counts(sec_p3, outcome, b_status)
        question_results.append(
            QuestionResult(
                section="part3",
                question_number=q,
                student_answer=stu_ans,
                correct_answer=correct_ans,
                outcome=outcome,
                bubble_status=b_status,
                points_earned=pts,
                max_points=max_pts,
                confidence=conf,
                warnings=q_warns,
            )
        )
    sec_p3.points_earned = cfg.round_score(raw_p3_points)
    sec_p3.max_points = cfg.round_score(raw_p3_max)

    # ---------------- TOTALS ----------------
    raw_total = raw_p1_points + raw_p2_points + raw_p3_points
    raw_max = raw_p1_max + raw_p2_max + raw_p3_max
    sections = {"part1": sec_p1, "part2": sec_p2, "part3": sec_p3}

    return GradingReport(
        source_file=sheet.source_file,
        student_id=sheet.student_id,
        sequence_number=sheet.sequence_number,
        student_exam_code=sheet.exam_code,
        answer_key_exam_code=answer_key.exam_code,
        exam_code_matched=ec_matched,
        exam_code_status=ec_status,
        total_score=cfg.round_score(raw_total),
        max_score=cfg.round_score(raw_max),
        part1_score=cfg.round_score(raw_p1_points),
        part2_score=cfg.round_score(raw_p2_points),
        part3_score=cfg.round_score(raw_p3_points),
        sections=sections,
        total_questions=sum(s.total_questions for s in sections.values()),
        correct_count=sum(s.correct_count for s in sections.values()),
        partial_count=sum(s.partial_count for s in sections.values()),
        incorrect_count=sum(s.incorrect_count for s in sections.values()),
        blank_count=sum(s.blank_count for s in sections.values()),
        multiple_count=sum(s.multiple_count for s in sections.values()),
        ambiguous_count=sum(s.ambiguous_count for s in sections.values()),
        question_results=question_results,
        warnings=warnings,
        metadata={
            "graded": True,
            "raw_total_score": str(raw_total),
            "grading_config": cfg.to_dict(),
        },
    )


def _tally_section_counts(
    summary: SectionSummary,
    outcome: QuestionOutcome,
    bubble_status: BubbleStatus,
) -> None:
    if outcome == QuestionOutcome.CORRECT:
        summary.correct_count += 1
    elif outcome == QuestionOutcome.PARTIAL:
        summary.partial_count += 1
    elif outcome == QuestionOutcome.INCORRECT:
        summary.incorrect_count += 1
    elif outcome == QuestionOutcome.BLANK:
        summary.blank_count += 1

    if bubble_status == BubbleStatus.MULTIPLE:
        summary.multiple_count += 1
    elif bubble_status == BubbleStatus.AMBIGUOUS:
        summary.ambiguous_count += 1


def grade_sheet_with_keys(
    sheet: StudentSheet,
    answer_keys: Mapping[str, AnswerKey],
    config: Optional[GradingConfig] = None,
) -> GradingReport:
    """Resolve the matching `AnswerKey` by `sheet.exam_code` and grade the sheet.

    When `config.strict_exam_code_match` is False and `answer_keys` contains exactly
    one key, falls back to that sole key even on missing/mismatched exam codes while
    still recording `exam_code_matched=False` and all corresponding warnings.
    """
    code = None if sheet.exam_code is None else sheet.exam_code.strip()
    key = answer_keys.get(code) if code else None
    if key is None and config is not None and not config.strict_exam_code_match and len(answer_keys) == 1:
        key = next(iter(answer_keys.values()))
    return grade_sheet(sheet=sheet, answer_key=key, config=config)


class ExamScorer:
    """Stateful wrapper holding a `GradingConfig` for repeated grading calls."""

    def __init__(self, config: Optional[GradingConfig] = None) -> None:
        self.config = config or GradingConfig()

    def grade(self, sheet: StudentSheet, answer_key: Optional[AnswerKey]) -> GradingReport:
        return grade_sheet(sheet=sheet, answer_key=answer_key, config=self.config)

    def grade_with_keys(
        self,
        sheet: StudentSheet,
        answer_keys: Mapping[str, AnswerKey],
    ) -> GradingReport:
        return grade_sheet_with_keys(sheet=sheet, answer_keys=answer_keys, config=self.config)


__all__ = [
    "ExamScorer",
    "TEMPLATE_MAX_PART1",
    "TEMPLATE_MAX_PART2",
    "TEMPLATE_MAX_PART3",
    "grade_sheet",
    "grade_sheet_with_keys",
    "normalize_part3_answer",
    "parse_part3_decimal",
    "part3_answers_match",
]
