"""Unit tests for `exam_grader.scorer`: happy paths, edge cases, and Decimal accuracy."""

from __future__ import annotations

from decimal import Decimal
import json
import unittest

from exam_grader.schema import (
    AnswerKey,
    BubbleRead,
    BubbleStatus,
    ExamCodeRead,
    GradingConfig,
    Part2ItemRead,
    Part2QuestionRead,
    Part3QuestionRead,
    QuestionOutcome,
    StudentSheet,
)
from exam_grader.scorer import (
    ExamScorer,
    grade_sheet,
    grade_sheet_with_keys,
    normalize_part3_answer,
    parse_part3_decimal,
    part3_answers_match,
)


def _build_full_answer_key(exam_code: str = "1201") -> AnswerKey:
    """Build a full-sheet 40 Part I + 8 Part II (32 sub-items) + 6 Part III answer key."""
    opts = ("A", "B", "C", "D")
    p1 = {q: opts[(q - 1) % 4] for q in range(1, 41)}
    p2 = {
        q: {
            "a": (q % 2 == 1),
            "b": (q % 3 != 0),
            "c": (q % 2 == 0),
            "d": (q % 4 in (1, 2)),
        }
        for q in range(1, 9)
    }
    p3 = {
        1: "-1,5",
        2: "0,25",
        3: "2,50",
        4: "17",
        5: "0",
        6: "9999",
    }
    return AnswerKey(exam_code=exam_code, part1=p1, part2=p2, part3=p3)


def _sheet_matching_key(key: AnswerKey) -> StudentSheet:
    """Construct a StudentSheet whose answers match `key` 100%."""
    return StudentSheet(
        source_file="synthetic_perfect.jpg",
        student_id="S001",
        sequence_number="01",
        exam_code=key.exam_code,
        exam_code_detail=ExamCodeRead(value=key.exam_code, status=BubbleStatus.SELECTED, confidence=0.99),
        part1=dict(key.part1),
        part2={q: dict(sub) for q, sub in key.part2.items()},
        part3=dict(key.part3),
    )


class TestScorerHappyPaths(unittest.TestCase):
    """Happy-path scoring tests: 100% correct, partial credit, 100% wrong, custom scales."""

    def test_full_sheet_100_percent_correct_equals_10_00(self) -> None:
        """Part I (40 Q) + Part II (8 Q = 32 sub-items) + Part III (6 Q) -> exact 10.00."""
        key = _build_full_answer_key("1201")
        sheet = _sheet_matching_key(key)
        # 40 * 0.1 = 4.00; 8 * 0.375 = 3.00; 6 * 0.5 = 3.00 -> total 10.00
        cfg = GradingConfig(
            part1_points_per_question=Decimal("0.1"),
            part2_max_points_per_question=Decimal("0.375"),
            part3_points_per_question=Decimal("0.5"),
            part1_question_count=40,
            part2_question_count=8,
            part3_question_count=6,
        )
        report = grade_sheet(sheet, key, config=cfg)

        self.assertTrue(report.exam_code_matched)
        self.assertEqual(report.exam_code_status, "MATCHED")
        self.assertEqual(report.part1_score, Decimal("4.00"))
        self.assertEqual(report.part2_score, Decimal("3.00"))
        self.assertEqual(report.part3_score, Decimal("3.00"))
        self.assertEqual(report.total_score, Decimal("10.00"))
        self.assertEqual(report.max_score, Decimal("10.00"))
        self.assertEqual(report.total_questions, 54)
        self.assertEqual(report.correct_count, 54)
        self.assertEqual(report.partial_count, 0)
        self.assertEqual(report.incorrect_count, 0)
        self.assertEqual(report.blank_count, 0)
        self.assertEqual(report.multiple_count, 0)
        self.assertEqual(report.ambiguous_count, 0)
        self.assertEqual(report.warnings, [])
        self.assertTrue(report.metadata["graded"])

    def test_moet_2025_math_default_config_10_00(self) -> None:
        """Standard MOET 2025 Math layout (12 P1 * 0.25 + 4 P2 * 1.0 + 6 P3 * 0.5 = 10.00)."""
        full = _build_full_answer_key("1201")
        key = AnswerKey(
            exam_code="1201",
            part1={q: full.part1[q] for q in range(1, 13)},
            part2={q: full.part2[q] for q in range(1, 5)},
            part3=dict(full.part3),
        )
        sheet = _sheet_matching_key(key)
        report = grade_sheet(sheet, key)

        self.assertEqual(report.part1_score, Decimal("3.00"))
        self.assertEqual(report.part2_score, Decimal("4.00"))
        self.assertEqual(report.part3_score, Decimal("3.00"))
        self.assertEqual(report.total_score, Decimal("10.00"))
        self.assertEqual(report.max_score, Decimal("10.00"))
        self.assertEqual(report.correct_count, 22)

    def test_partial_credit_part2_all_five_tiers_and_part3_numeric_equivalence(self) -> None:
        """Verify 0/1/2/3/4 correct sub-items in Part II -> 0/0.1/0.25/0.5/1.0 and Part III formats."""
        key = AnswerKey(
            exam_code="2025",
            part1={1: "A", 2: "B", 3: "C", 4: "D"},
            part2={
                1: {"a": True, "b": True, "c": False, "d": False},   # student gets 0/4 -> 0.00
                2: {"a": True, "b": True, "c": False, "d": False},   # student gets 1/4 -> 0.10
                3: {"a": True, "b": True, "c": False, "d": False},   # student gets 2/4 -> 0.25
                4: {"a": True, "b": True, "c": False, "d": False},   # student gets 3/4 -> 0.50
                5: {"a": True, "b": True, "c": False, "d": False},   # student gets 4/4 -> 1.00
            },
            part3={
                1: "-1,5",   # student writes "-1.5" -> match
                2: "0,25",   # student writes "0,25" -> match
                3: "2,5",    # student writes "2,50" -> match
                4: "0",      # student writes "-0" -> match
                5: "3,5",    # student writes "-3,5" -> wrong
                6: "12",     # student writes "1,,2" -> invalid -> wrong + warning
            },
        )
        sheet = StudentSheet(
            exam_code="2025",
            part1={1: "A", 2: "A", 3: "C", 4: None},  # 2 correct (0.50), 1 wrong, 1 blank
            part2={
                1: {"a": False, "b": False, "c": True, "d": True},   # 0/4
                2: {"a": True, "b": False, "c": True, "d": True},    # 1/4
                3: {"a": True, "b": True, "c": True, "d": True},     # 2/4
                4: {"a": True, "b": True, "c": False, "d": True},    # 3/4
                5: {"a": True, "b": True, "c": False, "d": False},   # 4/4
            },
            part3={
                1: "-1.5",
                2: "0,25",
                3: "2,50",
                4: "-0",
                5: "-3,5",
                6: "1,,2",
            },
        )
        report = grade_sheet(sheet, key)

        # Part I: 2 * 0.25 = 0.50
        self.assertEqual(report.part1_score, Decimal("0.50"))
        # Part II: 0 + 0.1 + 0.25 + 0.5 + 1.0 = 1.85
        self.assertEqual(report.part2_score, Decimal("1.85"))
        # Part III: 4 * 0.5 = 2.00
        self.assertEqual(report.part3_score, Decimal("2.00"))
        self.assertEqual(report.total_score, Decimal("4.35"))

        p2_by_q = {r.question_number: r for r in report.question_results if r.section == "part2"}
        self.assertEqual(p2_by_q[1].points_earned, Decimal("0"))
        self.assertEqual(p2_by_q[1].outcome, QuestionOutcome.INCORRECT)
        self.assertEqual(p2_by_q[2].points_earned, Decimal("0.1"))
        self.assertEqual(p2_by_q[2].outcome, QuestionOutcome.PARTIAL)
        self.assertEqual(p2_by_q[3].points_earned, Decimal("0.25"))
        self.assertEqual(p2_by_q[3].outcome, QuestionOutcome.PARTIAL)
        self.assertEqual(p2_by_q[4].points_earned, Decimal("0.5"))
        self.assertEqual(p2_by_q[4].outcome, QuestionOutcome.PARTIAL)
        self.assertEqual(p2_by_q[5].points_earned, Decimal("1.0"))
        self.assertEqual(p2_by_q[5].outcome, QuestionOutcome.CORRECT)

        p3_by_q = {r.question_number: r for r in report.question_results if r.section == "part3"}
        for q in (1, 2, 3, 4):
            self.assertEqual(p3_by_q[q].outcome, QuestionOutcome.CORRECT)
            self.assertEqual(p3_by_q[q].points_earned, Decimal("0.5"))
        self.assertEqual(p3_by_q[5].outcome, QuestionOutcome.INCORRECT)
        self.assertEqual(p3_by_q[6].outcome, QuestionOutcome.INCORRECT)
        self.assertTrue(any("not a valid number" in w for w in report.warnings))

    def test_100_percent_wrong_equals_0_00(self) -> None:
        key = _build_full_answer_key("1201")
        wrong_opt = {"A": "B", "B": "C", "C": "D", "D": "A"}
        sheet = StudentSheet(
            exam_code="1201",
            part1={q: wrong_opt[ans] for q, ans in key.part1.items()},
            part2={q: {sk: not sv for sk, sv in sub.items()} for q, sub in key.part2.items()},
            part3={q: "8888" for q in key.part3},
        )
        report = grade_sheet(sheet, key)
        self.assertEqual(report.total_score, Decimal("0.00"))
        self.assertEqual(report.part1_score, Decimal("0.00"))
        self.assertEqual(report.part2_score, Decimal("0.00"))
        self.assertEqual(report.part3_score, Decimal("0.00"))
        self.assertEqual(report.correct_count, 0)
        self.assertEqual(report.incorrect_count, 54)

    def test_custom_scale_decimal_precision_and_round_half_up(self) -> None:
        """Eliminate float drift (0.1 + 0.2 == 0.30) and verify exact ROUND_HALF_UP ties."""
        key = AnswerKey(
            exam_code="1201",
            part1={1: "A", 2: "B", 3: "C"},
            part2={
                1: {"a": True, "b": False, "c": True, "d": False},
                2: {"a": True, "b": False, "c": True, "d": False},
                3: {"a": True, "b": False, "c": True, "d": False},
            },
            part3={1: "2,50"},
        )
        # 3 Part I right * 0.1 = 0.30; 3 Part II each 1/4 right * 0.1 = 0.30;
        # 1 Part III right * 0.125 = 0.125 -> raw total = 0.725 -> ROUND_HALF_UP(2) = 0.73!
        # (Python float round(0.725, 2) or ROUND_HALF_EVEN would yield 0.72.)
        sheet = StudentSheet(
            exam_code="1201",
            part1={1: "A", 2: "B", 3: "C"},
            part2={
                1: {"a": True, "b": True, "c": False, "d": True},
                2: {"a": True, "b": True, "c": False, "d": True},
                3: {"a": True, "b": True, "c": False, "d": True},
            },
            part3={1: "2,5"},
        )
        cfg = GradingConfig(
            part1_points_per_question=Decimal("0.1"),
            part2_max_points_per_question=Decimal("1.0"),
            part3_points_per_question=Decimal("0.125"),
            rounding_digits=2,
        )
        report = grade_sheet(sheet, key, config=cfg)
        self.assertEqual(report.part1_score, Decimal("0.30"))
        self.assertEqual(report.part2_score, Decimal("0.30"))
        self.assertEqual(report.part3_score, Decimal("0.13"))
        self.assertEqual(report.metadata["raw_total_score"], "0.725")
        self.assertEqual(report.total_score, Decimal("0.73"))

        # Test rounding_digits=1 and 0 as well
        cfg_1 = GradingConfig(
            part1_points_per_question=Decimal("0.1"),
            part2_max_points_per_question=Decimal("1.0"),
            part3_points_per_question=Decimal("0.15"),
            rounding_digits=1,
        )
        # raw = 0.3 + 0.3 + 0.15 = 0.75 -> ROUND_HALF_UP(1) = 0.8
        report_1 = grade_sheet(sheet, key, config=cfg_1)
        self.assertEqual(report_1.total_score, Decimal("0.8"))

        # Part III numeric tolerance
        cfg_tol = GradingConfig(part3_numeric_tolerance=Decimal("0.01"))
        sheet_tol = StudentSheet(exam_code="1201", part3={1: "2,51"})
        key_p3 = AnswerKey(exam_code="1201", part3={1: "2,50"})
        self.assertEqual(grade_sheet(sheet_tol, key_p3, config=cfg_tol).part3_score, Decimal("0.50"))
        sheet_tol_far = StudentSheet(exam_code="1201", part3={1: "2,52"})
        self.assertEqual(grade_sheet(sheet_tol_far, key_p3, config=cfg_tol).part3_score, Decimal("0.00"))

    def test_part3_helpers_directly(self) -> None:
        self.assertEqual(parse_part3_decimal("-1,5"), Decimal("-1.5"))
        self.assertEqual(parse_part3_decimal(" 2,50 "), Decimal("2.50"))
        self.assertEqual(parse_part3_decimal("-0"), Decimal("0"))
        self.assertIsNone(parse_part3_decimal(""))
        self.assertIsNone(parse_part3_decimal("-"))
        self.assertIsNone(parse_part3_decimal("1,,2"))
        self.assertIsNone(parse_part3_decimal("1,2.3"))
        self.assertEqual(normalize_part3_answer("2,50"), "2.5")
        self.assertEqual(normalize_part3_answer("-0,0"), "0")
        self.assertTrue(part3_answers_match("2,50", "2,5")[0])
        self.assertTrue(part3_answers_match("-1,5", "-1.5")[0])
        self.assertFalse(part3_answers_match("-1,5", "1,5")[0])


class TestScorerEdgeCases(unittest.TestCase):
    """Edge-case scoring tests: MULTIPLE, AMBIGUOUS, BLANK, Exam Code errors, Key mismatches."""

    def test_multiple_bubbles_scored_zero_across_all_sections(self) -> None:
        """Double-marked bubbles in Part I, II, III, and Exam Code never award false points."""
        key = AnswerKey(
            exam_code="1201",
            part1={1: "A", 2: "B"},
            part2={
                1: {"a": True, "b": False, "c": True, "d": False},
                2: {"a": True, "b": False, "c": True, "d": False},
            },
            part3={1: "17", 2: "3"},
        )
        sheet = StudentSheet(
            exam_code="1201",
            exam_code_detail=ExamCodeRead(value="1201", status=BubbleStatus.SELECTED, confidence=0.95),
            # Even if part1[1] somehow held "A", BubbleStatus.MULTIPLE MUST override and score 0!
            part1={1: "A", 2: "B"},
            part1_details={
                1: BubbleRead(
                    value=None,
                    status=BubbleStatus.MULTIPLE,
                    selected_options=["A", "C"],
                    warning="Part1 Q1: Multiple bubbles marked (A, C)",
                ),
                2: BubbleRead(value="B", status=BubbleStatus.SELECTED, selected_options=["B"]),
            },
            part2={
                # Q1: sub 'a' MULTIPLE (0 credit), 'b','c' correct, 'd' wrong -> 2/4 = 0.25, PARTIAL + MULTIPLE
                1: {"a": True, "b": False, "c": True, "d": True},
                # Q2: sub 'a' MULTIPLE, rest blank -> 0/4 = 0.00, outcome MULTIPLE
                2: {"a": None, "b": None, "c": None, "d": None},
            },
            part2_details={
                1: Part2QuestionRead(
                    items={
                        "a": Part2ItemRead(value=None, status=BubbleStatus.MULTIPLE, warning="Part2 Q1.a: Multiple"),
                        "b": Part2ItemRead(value=False, status=BubbleStatus.SELECTED),
                        "c": Part2ItemRead(value=True, status=BubbleStatus.SELECTED),
                        "d": Part2ItemRead(value=True, status=BubbleStatus.SELECTED),
                    },
                    status=BubbleStatus.MULTIPLE,
                    warnings=["Part2 Q1.a: Multiple"],
                ),
                2: Part2QuestionRead(
                    items={
                        "a": Part2ItemRead(value=None, status=BubbleStatus.MULTIPLE, warning="Part2 Q2.a: Multiple"),
                        "b": Part2ItemRead(value=None, status=BubbleStatus.BLANK),
                        "c": Part2ItemRead(value=None, status=BubbleStatus.BLANK),
                        "d": Part2ItemRead(value=None, status=BubbleStatus.BLANK),
                    },
                    status=BubbleStatus.MULTIPLE,
                    warnings=["Part2 Q2.a: Multiple"],
                ),
            },
            part3={1: "17", 2: "3"},
            part3_details={
                1: Part3QuestionRead(value=None, status=BubbleStatus.MULTIPLE, warnings=["Part3 Q1: Multiple"]),
                2: Part3QuestionRead(value="3", status=BubbleStatus.SELECTED),
            },
        )
        report = grade_sheet(sheet, key)
        self.assertEqual(report.part1_score, Decimal("0.25"))  # Only Q2
        self.assertEqual(report.part2_score, Decimal("0.25"))  # Q1 gets 2/4 = 0.25, Q2 gets 0
        self.assertEqual(report.part3_score, Decimal("0.50"))  # Only Q2
        self.assertEqual(report.total_score, Decimal("1.00"))

        p1_q1 = next(r for r in report.question_results if r.section == "part1" and r.question_number == 1)
        self.assertEqual(p1_q1.outcome, QuestionOutcome.MULTIPLE)
        self.assertEqual(p1_q1.points_earned, Decimal("0"))

        p2_q1 = next(r for r in report.question_results if r.section == "part2" and r.question_number == 1)
        self.assertEqual(p2_q1.outcome, QuestionOutcome.PARTIAL)
        self.assertEqual(p2_q1.bubble_status, BubbleStatus.MULTIPLE)
        self.assertFalse(p2_q1.sub_results["a"]["correct"])  # type: ignore[index]

        p2_q2 = next(r for r in report.question_results if r.section == "part2" and r.question_number == 2)
        self.assertEqual(p2_q2.outcome, QuestionOutcome.MULTIPLE)
        self.assertEqual(p2_q2.points_earned, Decimal("0"))

        p3_q1 = next(r for r in report.question_results if r.section == "part3" and r.question_number == 1)
        self.assertEqual(p3_q1.outcome, QuestionOutcome.MULTIPLE)
        self.assertEqual(p3_q1.points_earned, Decimal("0"))

        # Exam code MULTIPLE -> refuses grading
        bad_ec_sheet = StudentSheet(
            exam_code=None,
            exam_code_detail=ExamCodeRead(
                value=None,
                status=BubbleStatus.MULTIPLE,
                warnings=["ExamCode col 1: Multiple bubbles marked (1, 7)"],
            ),
            part1={1: "A", 2: "B"},
            warnings=["ExamCode col 1: Multiple bubbles marked (1, 7)"],
        )
        bad_ec_report = grade_sheet(bad_ec_sheet, key)
        self.assertFalse(bad_ec_report.exam_code_matched)
        self.assertEqual(bad_ec_report.exam_code_status, "MISSING_STUDENT_CODE")
        self.assertEqual(bad_ec_report.total_score, Decimal("0.00"))
        self.assertFalse(bad_ec_report.metadata["graded"])
        self.assertTrue(any("MULTIPLE" in w for w in bad_ec_report.warnings))

    def test_ambiguous_bubbles_warn_and_score_zero(self) -> None:
        key = AnswerKey(
            exam_code="1201",
            part1={1: "A"},
            part2={1: {"a": True, "b": False, "c": True, "d": False}},
            part3={1: "2"},
        )
        sheet = StudentSheet(
            exam_code="1201",
            part1={1: None},
            part1_details={
                1: BubbleRead(
                    value=None,
                    status=BubbleStatus.AMBIGUOUS,
                    confidence=0.25,
                    selected_options=["A"],
                    warning="Part1 Q1: Faint/ambiguous mark on A",
                )
            },
            part2={1: {"a": None, "b": None, "c": None, "d": None}},
            part2_details={
                1: Part2QuestionRead(
                    items={
                        "a": Part2ItemRead(
                            value=None,
                            status=BubbleStatus.AMBIGUOUS,
                            confidence=0.2,
                            warning="Part2 Q1.a: Faint/ambiguous mark",
                        ),
                        "b": Part2ItemRead(value=None, status=BubbleStatus.BLANK),
                        "c": Part2ItemRead(value=None, status=BubbleStatus.BLANK),
                        "d": Part2ItemRead(value=None, status=BubbleStatus.BLANK),
                    },
                    status=BubbleStatus.AMBIGUOUS,
                    warnings=["Part2 Q1.a: Faint/ambiguous mark"],
                )
            },
            part3={1: None},
            part3_details={
                1: Part3QuestionRead(
                    value=None,
                    status=BubbleStatus.AMBIGUOUS,
                    confidence=0.2,
                    warnings=["Part3 Q1 col 1: Faint/ambiguous mark"],
                )
            },
            warnings=[
                "Part1 Q1: Faint/ambiguous mark on A",
                "Part2 Q1.a: Faint/ambiguous mark",
                "Part3 Q1 col 1: Faint/ambiguous mark",
            ],
        )
        report = grade_sheet(sheet, key)
        self.assertEqual(report.total_score, Decimal("0.00"))
        self.assertEqual(report.ambiguous_count, 3)
        for qr in report.question_results:
            self.assertEqual(qr.outcome, QuestionOutcome.AMBIGUOUS)
            self.assertEqual(qr.bubble_status, BubbleStatus.AMBIGUOUS)
            self.assertTrue(len(qr.warnings) >= 1)

    def test_completely_blank_sheet_scores_zero_without_false_positives(self) -> None:
        key = _build_full_answer_key("1201")
        sheet = StudentSheet(exam_code="1201")
        report = grade_sheet(sheet, key)
        self.assertTrue(report.exam_code_matched)
        self.assertEqual(report.total_score, Decimal("0.00"))
        self.assertEqual(report.correct_count, 0)
        self.assertEqual(report.incorrect_count, 0)
        self.assertEqual(report.blank_count, 54)

    def test_wrong_or_missing_exam_code_refuses_false_grading(self) -> None:
        key_1201 = _build_full_answer_key("1201")
        key_1202 = _build_full_answer_key("1202")
        sheet_1202 = _sheet_matching_key(key_1202)

        # Direct mismatch against key_1201
        rep_mismatch = grade_sheet(sheet_1202, key_1201)
        self.assertFalse(rep_mismatch.exam_code_matched)
        self.assertEqual(rep_mismatch.exam_code_status, "MISMATCH")
        self.assertEqual(rep_mismatch.total_score, Decimal("0.00"))
        self.assertEqual(rep_mismatch.question_results, [])
        self.assertFalse(rep_mismatch.metadata["graded"])

        # Lookup in keys map lacking student's exam code
        sheet_9999 = _sheet_matching_key(_build_full_answer_key("9999"))
        rep_missing_key = grade_sheet_with_keys(sheet_9999, {"1201": key_1201, "1202": key_1202})
        self.assertFalse(rep_missing_key.exam_code_matched)
        self.assertEqual(rep_missing_key.exam_code_status, "MISSING_ANSWER_KEY")
        self.assertEqual(rep_missing_key.total_score, Decimal("0.00"))
        self.assertFalse(rep_missing_key.metadata["graded"])

        # Student exam code is missing
        sheet_no_code = _sheet_matching_key(key_1201)
        sheet_no_code.exam_code = None
        sheet_no_code.exam_code_detail = ExamCodeRead(value=None, status=BubbleStatus.BLANK)
        rep_no_code = grade_sheet(sheet_no_code, key_1201)
        self.assertFalse(rep_no_code.exam_code_matched)
        self.assertEqual(rep_no_code.exam_code_status, "MISSING_STUDENT_CODE")
        self.assertEqual(rep_no_code.total_score, Decimal("0.00"))
        self.assertFalse(rep_no_code.metadata["graded"])

        # Non-strict mode explicitly allows grading while keeping mismatch flag + warning
        non_strict = GradingConfig(strict_exam_code_match=False)
        rep_non_strict = grade_sheet(sheet_1202, key_1201, config=non_strict)
        self.assertFalse(rep_non_strict.exam_code_matched)
        self.assertEqual(rep_non_strict.exam_code_status, "MISMATCH")
        self.assertTrue(rep_non_strict.metadata["graded"])
        self.assertGreater(rep_non_strict.total_score, Decimal("0"))

    def test_answer_key_missing_extra_and_out_of_range_questions(self) -> None:
        # Case 1: configured_count=5, key has Q1..3 (missing 4,5) and Q6, Q41 (extra + out of range)
        key = AnswerKey(
            exam_code="1201",
            part1={1: "A", 2: "B", 3: "C", 6: "D", 41: "A"},
            part2={
                1: {"a": True, "b": False, "c": True, "d": False},
                9: {"a": True, "b": True, "c": True, "d": True},
            },
            part3={1: "2", 7: "5"},
        )
        sheet = StudentSheet(
            exam_code="1201",
            part1={1: "A", 2: "B", 3: "C", 4: "D", 5: "A", 6: "D"},
            part2={1: {"a": True, "b": False, "c": True, "d": False}},
            part3={1: "2", 2: "5"},
        )
        cfg = GradingConfig(
            part1_question_count=5,
            part2_question_count=2,
            part3_question_count=2,
        )
        report = grade_sheet(sheet, key, config=cfg)
        joined = "\n".join(report.warnings)

        # Out-of-range warnings
        self.assertIn("out-of-range", joined)
        # Missing questions warned
        self.assertIn("missing 2 question(s) for configured count 5: [4, 5]", joined)
        self.assertIn("missing 1 question(s) for configured count 2: [2]", joined)
        # Extra questions beyond configured count ignored and warned
        self.assertIn("extra question(s) beyond configured count 5 (ignored): [6, 41]", joined)

        # Graded exactly 5 Part I + 2 Part II + 2 Part III = 9 questions
        self.assertEqual(report.sections["part1"].total_questions, 5)
        self.assertEqual(report.sections["part2"].total_questions, 2)
        self.assertEqual(report.sections["part3"].total_questions, 2)
        # Q1..3 correct (0.75), Q4..5 missing key -> 0; P2 Q1 correct (1.00), Q2 missing -> 0; P3 Q1 correct (0.50)
        self.assertEqual(report.part1_score, Decimal("0.75"))
        self.assertEqual(report.part2_score, Decimal("1.00"))
        self.assertEqual(report.part3_score, Decimal("0.50"))
        self.assertEqual(report.total_score, Decimal("2.25"))

        # Case 2: No configured_count, internal gap (Q1, Q2, Q4 missing Q3)
        gap_key = AnswerKey(exam_code="1201", part1={1: "A", 2: "B", 4: "D"})
        gap_report = grade_sheet(StudentSheet(exam_code="1201", part1={1: "A", 2: "B", 4: "D"}), gap_key)
        self.assertTrue(any("missing question(s) within 1..4: [3]" in w for w in gap_report.warnings))
        self.assertEqual(gap_report.part1_score, Decimal("0.75"))

    def test_exam_scorer_wrapper_and_report_json_serialization(self) -> None:
        key = _build_full_answer_key("1201")
        sheet = _sheet_matching_key(key)
        scorer = ExamScorer(GradingConfig())
        r1 = scorer.grade(sheet, key)
        r2 = scorer.grade_with_keys(sheet, {"1201": key})
        self.assertEqual(r1.total_score, r2.total_score)

        parsed = json.loads(r1.to_json())
        self.assertEqual(parsed["student_exam_code"], "1201")
        self.assertEqual(parsed["exam_code_matched"], True)
        self.assertEqual(len(parsed["question_results"]), 54)

    def test_grade_sheet_with_keys_non_strict_fallback_and_clamped_abort_max_score(self) -> None:
        """Regression for #80/#81: non-strict single-key fallback and early-abort count clamping."""
        key_1201 = AnswerKey(
            exam_code="1201",
            part1={1: "A", 2: "B"},
            part2={1: {"a": True, "b": False, "c": True, "d": False}},
            part3={1: "2"},
        )
        key_1202 = AnswerKey(
            exam_code="1202",
            part1={1: "C", 2: "D"},
            part2={1: {"a": False, "b": True, "c": False, "d": True}},
            part3={1: "5"},
        )
        non_strict = GradingConfig(strict_exam_code_match=False)

        # Single key + mismatched student code -> falls back to the sole key with MISMATCH warning
        sheet_wrong = StudentSheet(
            exam_code="9999",
            part1={1: "A", 2: "B"},
            part2={1: {"a": True, "b": False, "c": True, "d": False}},
            part3={1: "2"},
        )
        rep_fb = grade_sheet_with_keys(sheet_wrong, {"1201": key_1201}, config=non_strict)
        self.assertTrue(rep_fb.metadata["graded"])
        self.assertFalse(rep_fb.exam_code_matched)
        self.assertEqual(rep_fb.exam_code_status, "MISMATCH")
        self.assertEqual(rep_fb.answer_key_exam_code, "1201")
        self.assertEqual(rep_fb.total_score, Decimal("2.00"))
        self.assertTrue(any("mismatch" in w.lower() for w in rep_fb.warnings))

        # Single key + missing student code -> falls back to sole key with MISSING_STUDENT_CODE
        sheet_missing = StudentSheet(
            exam_code=None,
            part1={1: "A", 2: "B"},
            part2={1: {"a": True, "b": False, "c": True, "d": False}},
            part3={1: "2"},
        )
        rep_fb_missing = grade_sheet_with_keys(sheet_missing, {"1201": key_1201}, config=non_strict)
        self.assertTrue(rep_fb_missing.metadata["graded"])
        self.assertFalse(rep_fb_missing.exam_code_matched)
        self.assertEqual(rep_fb_missing.exam_code_status, "MISSING_STUDENT_CODE")
        self.assertEqual(rep_fb_missing.total_score, Decimal("2.00"))

        # Multiple keys + unknown student code -> MUST NOT guess even when non-strict
        rep_multi_ambig = grade_sheet_with_keys(
            sheet_wrong, {"1201": key_1201, "1202": key_1202}, config=non_strict
        )
        self.assertFalse(rep_multi_ambig.metadata["graded"])
        self.assertEqual(rep_multi_ambig.exam_code_status, "MISSING_ANSWER_KEY")
        self.assertEqual(rep_multi_ambig.total_score, Decimal("0.00"))

        # Early-abort branch clamps invalid negative/over-limit configured counts to [0, TEMPLATE_MAX]
        bad_counts_cfg = GradingConfig(
            strict_exam_code_match=True,
            part1_question_count=-5,
            part2_question_count=99,
            part3_question_count=-1,
        )
        rep_clamped = grade_sheet(sheet_wrong, key_1201, config=bad_counts_cfg)
        self.assertFalse(rep_clamped.metadata["graded"])
        self.assertEqual(rep_clamped.total_score, Decimal("0.00"))
        # Clamped: 0*0.25 + 8*1.0 + 0*0.5 = 8.00 (never negative or > template max)
        self.assertEqual(rep_clamped.max_score, Decimal("8.00"))


if __name__ == "__main__":
    unittest.main()
