"""End-to-end OMR image parsing, distortion stress tests, real photo verification, batch & CLI tests."""

from __future__ import annotations

import csv
from decimal import Decimal
import json
import math
from pathlib import Path
import tempfile
import unittest

from PIL import Image

from exam_grader.batch import (
    export_batch_csv,
    export_batch_json,
    grade_batch_images,
    grade_batch_sheets,
)
from exam_grader import cli
from exam_grader.omr_parser import (
    OMRParseError,
    OMRParser,
    apply_homography,
    classify_bubble_group,
    load_student_sheets_from_csv,
    load_student_sheets_from_json,
    parse_sheet_image,
    parse_student_sheet_from_dict,
    solve_homography_matrix,
)
from exam_grader.schema import (
    AnswerKey,
    BubbleStatus,
    GradingConfig,
    QuestionOutcome,
    TemplateSpec,
)
from exam_grader.scorer import grade_sheet
from exam_grader.tests.synthetic_sheet import (
    DEFAULT_DARK_FILL,
    DEFAULT_EXAM_CODE_FAINT_FILL,
    DEFAULT_FAINT_FILL,
    generate_synthetic_sheet,
)


REAL_PHOTO_PATH = Path(
    "/Users/manh/.gemini/antigravity/brain/"
    "02d65945-c00f-4d49-96f0-2c229549e5b5/.user_uploaded/"
    "media_1798280406788_ff89cf01.jpg"
)

# Verified ground truth for the attached real GDPT 2025 photo (`media_1798280406788_ff89cf01.jpg`)
REAL_PHOTO_EXPECTED_EXAM_CODE = "1201"
REAL_PHOTO_EXPECTED_PART1 = {
    1: "D",
    2: "C",
    3: "D",
    4: "D",
    5: "C",
    6: "C",
    7: "D",
    8: "C",
    9: "A",
    10: "A",
    11: "D",
    12: "B",
}
REAL_PHOTO_EXPECTED_PART2 = {
    1: {"a": False, "b": True, "c": True, "d": False},
    2: {"a": True, "b": False, "c": True, "d": True},
    3: {"a": True, "b": False, "c": False, "d": True},
    4: {"a": True, "b": True, "c": False, "d": False},
}
REAL_PHOTO_EXPECTED_PART3 = {
    1: "2",
    2: "17",
    3: None,
    4: "3",
    5: None,
    6: None,
}


def _full_sample_answers() -> tuple[dict[int, str], dict[int, dict[str, bool]], dict[int, str]]:
    """Deterministic full-sheet answers (40 Part I + 8 Part II + 6 Part III)."""
    opts = ("A", "B", "C", "D")
    p1 = {q: opts[(q * 3 + 1) % 4] for q in range(1, 41)}
    p2 = {
        q: {
            "a": (q % 2 == 1),
            "b": (q % 3 == 0),
            "c": (q % 2 == 0),
            "d": (q in (1, 4, 5, 8)),
        }
        for q in range(1, 9)
    }
    p3 = {
        1: "-1,5",
        2: "0,25",
        3: "2,50",
        4: "-0",
        5: "17",
        6: "9999",
    }
    return p1, p2, p3


class TestOMRPrimitivesAndErrorHandling(unittest.TestCase):
    """Direct unit tests for homography, bubble classification, and invalid image rejection."""

    def test_classify_bubble_group_all_states(self) -> None:
        # BLANK
        b_blank = classify_bubble_group({"A": 0.04, "B": 0.05, "C": 0.03, "D": 0.02}, 0.22, 0.14, 0.08, 0.72)
        self.assertEqual(b_blank.status, BubbleStatus.BLANK)
        self.assertIsNone(b_blank.value)

        # SELECTED
        b_sel = classify_bubble_group({"A": 0.05, "B": 0.52, "C": 0.06, "D": 0.04}, 0.22, 0.14, 0.08, 0.72)
        self.assertEqual(b_sel.status, BubbleStatus.SELECTED)
        self.assertEqual(b_sel.value, "B")
        self.assertIsNone(b_sel.warning)

        # MULTIPLE (>= 2 above fill_threshold)
        b_mult = classify_bubble_group(
            {"A": 0.55, "B": 0.04, "C": 0.48, "D": 0.03}, 0.22, 0.14, 0.08, 0.72, label_context="Part1 Q1"
        )
        self.assertEqual(b_mult.status, BubbleStatus.MULTIPLE)
        self.assertIsNone(b_mult.value)
        self.assertEqual(b_mult.selected_options, ["A", "C"])
        self.assertIn("Multiple", b_mult.warning or "")

        # AMBIGUOUS: faint mark in [ambiguous_low, fill_threshold)
        b_faint = classify_bubble_group(
            {"A": 0.18, "B": 0.04, "C": 0.03, "D": 0.05}, 0.22, 0.14, 0.08, 0.72, label_context="Part1 Q2"
        )
        self.assertEqual(b_faint.status, BubbleStatus.AMBIGUOUS)
        self.assertIsNone(b_faint.value)
        self.assertIn("Faint/ambiguous", b_faint.warning or "")

        # AMBIGUOUS: top above fill_threshold but margin < min_margin (poor erasure)
        b_close = classify_bubble_group(
            {"A": 0.25, "B": 0.20, "C": 0.04, "D": 0.03}, 0.22, 0.14, 0.08, 0.72, label_context="Part1 Q3"
        )
        self.assertEqual(b_close.status, BubbleStatus.AMBIGUOUS)
        self.assertIsNone(b_close.value)

        # Empty scores dict
        b_empty = classify_bubble_group({}, 0.22, 0.14, 0.08, 0.72)
        self.assertEqual(b_empty.status, BubbleStatus.BLANK)

    def test_homography_exactness_and_error_cases(self) -> None:
        import numpy as np

        src = [(0.0, 0.0), (100.0, 0.0), (100.0, 200.0), (0.0, 200.0)]
        dst = [(10.0, 20.0), (130.0, 15.0), (125.0, 230.0), (15.0, 225.0)]
        H = solve_homography_matrix(src, dst)
        mapped = apply_homography(H, np.array(src))
        for got, exp in zip(mapped, dst):
            self.assertAlmostEqual(float(got[0]), exp[0], places=6)
            self.assertAlmostEqual(float(got[1]), exp[1], places=6)

        with self.assertRaises(ValueError):
            solve_homography_matrix(src[:3], dst[:3])

        # Collinear points -> degenerate homography
        with self.assertRaises(OMRParseError):
            solve_homography_matrix([(0, 0), (1, 1), (2, 2), (3, 3)], dst)

    def test_invalid_images_raise_omr_parse_error(self) -> None:
        parser = OMRParser()
        # Non-existent file
        with self.assertRaises(OMRParseError):
            parser.parse_image("/Users/manh/test/exam_grader/does_not_exist_12345.jpg")
        # Tiny image
        with self.assertRaises(OMRParseError):
            parser.parse_image(Image.new("L", (100, 100), color=255))
        # Blank white image without anchors
        with self.assertRaises(OMRParseError):
            parser.parse_image(Image.new("L", (1000, 1400), color=255))
        # Corrupted file
        with tempfile.TemporaryDirectory() as tmp:
            bad = Path(tmp) / "corrupt.jpg"
            bad.write_bytes(b"not-a-valid-jpeg-file")
            with self.assertRaises(OMRParseError):
                parser.parse_image(bad)


class TestSyntheticOMRAndEndToEnd(unittest.TestCase):
    """End-to-end OMR + Scorer tests on synthetic sheets (clean, edge cases, distortions)."""

    def setUp(self) -> None:
        self.template = TemplateSpec.default()
        self.parser = OMRParser(template=self.template)
        self.p1, self.p2, self.p3 = _full_sample_answers()
        self.full_key = AnswerKey(exam_code="2025", part1=self.p1, part2=self.p2, part3=self.p3)
        # 40*0.1 + 8*0.375 + 6*0.5 = 10.00
        self.full_10pt_cfg = GradingConfig(
            part1_points_per_question=Decimal("0.1"),
            part2_max_points_per_question=Decimal("0.375"),
            part3_points_per_question=Decimal("0.5"),
            part1_question_count=40,
            part2_question_count=8,
            part3_question_count=6,
        )

    def _assert_matches_full_answers(self, img: Image.Image, expected_code: str = "2025") -> None:
        sheet = self.parser.parse_image(img)
        self.assertEqual(sheet.exam_code, expected_code)
        self.assertIsNotNone(sheet.exam_code_detail)
        self.assertEqual(sheet.exam_code_detail.status, BubbleStatus.SELECTED)  # type: ignore[union-attr]
        self.assertEqual(sheet.part1, self.p1)
        self.assertEqual(sheet.part2, self.p2)
        self.assertEqual(sheet.part3, self.p3)
        self.assertEqual(sheet.warnings, [])

        report = grade_sheet(sheet, self.full_key, config=self.full_10pt_cfg)
        self.assertEqual(report.total_score, Decimal("10.00"))
        self.assertEqual(report.correct_count, 54)

    def test_synthetic_clean_full_sheet_100_percent_correct(self) -> None:
        img = generate_synthetic_sheet(
            self.template,
            exam_code="2025",
            part1=self.p1,
            part2=self.p2,
            part3=self.p3,
        )
        self._assert_matches_full_answers(img)

    def test_synthetic_100_percent_wrong_e2e(self) -> None:
        wrong_opt = {"A": "B", "B": "C", "C": "D", "D": "A"}
        wrong_p1 = {q: wrong_opt[ans] for q, ans in self.p1.items()}
        wrong_p2 = {q: {sk: not sv for sk, sv in sub.items()} for q, sub in self.p2.items()}
        wrong_p3 = {q: "8888" for q in self.p3}
        img = generate_synthetic_sheet(
            self.template,
            exam_code="2025",
            part1=wrong_p1,
            part2=wrong_p2,
            part3=wrong_p3,
        )
        sheet = self.parser.parse_image(img)
        self.assertEqual(sheet.exam_code, "2025")
        self.assertEqual(sheet.part1, wrong_p1)
        self.assertEqual(sheet.part2, wrong_p2)
        self.assertEqual(sheet.part3, wrong_p3)
        self.assertEqual(sheet.warnings, [])

        report = grade_sheet(sheet, self.full_key, config=self.full_10pt_cfg)
        self.assertEqual(report.total_score, Decimal("0.00"))
        self.assertEqual(report.correct_count, 0)
        self.assertEqual(report.incorrect_count, 54)

    def test_synthetic_partial_part2_tiers_and_part3_malformed_marks_e2e(self) -> None:
        """E2E image->OMR->Scorer test for Part II 0/1/2/3/4 tiers & Part III edge warnings."""
        key = AnswerKey(
            exam_code="2025",
            part1={1: "A", 2: "B"},
            part2={
                q: {"a": True, "b": True, "c": False, "d": False} for q in range(1, 6)
            },
            part3={1: "-1,5", 2: "2,5", 3: "12"},
        )
        img = generate_synthetic_sheet(
            self.template,
            exam_code="2025",
            part1={1: "A", 2: "C"},
            part2={
                1: {"a": False, "b": False, "c": True, "d": True},   # 0/4 -> 0.0
                2: {"a": True, "b": False, "c": True, "d": True},    # 1/4 -> 0.1
                3: {"a": True, "b": True, "c": True, "d": True},     # 2/4 -> 0.25
                4: {"a": True, "b": True, "c": False, "d": True},    # 3/4 -> 0.5
                5: {"a": True, "b": True, "c": False, "d": False},   # 4/4 -> 1.0
            },
            part3={1: "-1,5", 2: "2,50"},
            # Q3: both comma cols marked -> "1,,2" triggers multiple-comma & invalid-number warnings
            part3_marks={
                (3, 0): [("1", DEFAULT_DARK_FILL)],
                (3, 1): [(",", DEFAULT_DARK_FILL)],
                (3, 2): [(",", DEFAULT_DARK_FILL)],
                (3, 3): [("2", DEFAULT_DARK_FILL)],
            },
        )
        sheet = self.parser.parse_image(img)
        self.assertEqual(sheet.part3[1], "-1,5")
        self.assertEqual(sheet.part3[2], "2,50")
        self.assertEqual(sheet.part3[3], "1,,2")
        self.assertTrue(any("multiple decimal commas" in w for w in sheet.warnings))

        report = grade_sheet(sheet, key)
        self.assertEqual(report.part1_score, Decimal("0.25"))
        self.assertEqual(report.part2_score, Decimal("1.85"))
        self.assertEqual(report.part3_score, Decimal("1.00"))
        self.assertEqual(report.total_score, Decimal("3.10"))

    def test_synthetic_all_blank_sheet_zero_false_positives(self) -> None:
        img = generate_synthetic_sheet(self.template, exam_code="2025")
        sheet = self.parser.parse_image(img)
        self.assertEqual(sheet.exam_code, "2025")
        self.assertTrue(all(v is None for v in sheet.part1.values()))
        self.assertTrue(all(d.status == BubbleStatus.BLANK for d in sheet.part1_details.values()))
        self.assertTrue(
            all(sub_val is None for qmap in sheet.part2.values() for sub_val in qmap.values())
        )
        self.assertTrue(all(v is None for v in sheet.part3.values()))
        self.assertEqual(sheet.warnings, [])

        report = grade_sheet(sheet, self.full_key, config=self.full_10pt_cfg)
        self.assertEqual(report.total_score, Decimal("0.00"))
        self.assertEqual(report.blank_count, 54)
        self.assertEqual(report.correct_count, 0)

    def test_synthetic_double_marked_multiple_bubbles_in_all_sections(self) -> None:
        # Test Part I, II, III double-marks with valid Exam Code
        img = generate_synthetic_sheet(
            self.template,
            exam_code="2025",
            part1={1: self.p1[1], 2: self.p1[2]},
            part1_marks={
                # Q1 has both the right option and another option heavily shaded
                1: [(self.p1[1], DEFAULT_DARK_FILL), ("B" if self.p1[1] != "B" else "A", DEFAULT_DARK_FILL)],
            },
            part2={1: dict(self.p2[1])},
            part2_marks={
                # Q1.a has BOTH Đúng and Sai heavily shaded
                (1, "a"): [(True, DEFAULT_DARK_FILL), (False, DEFAULT_DARK_FILL)],
            },
            part3={1: "-1,5", 2: "0,25"},
            part3_marks={
                # Q1 col 0 has both '-' and '5' heavily shaded
                (1, 0): [("-", DEFAULT_DARK_FILL), ("5", DEFAULT_DARK_FILL)],
            },
        )
        sheet = self.parser.parse_image(img)
        self.assertEqual(sheet.part1_details[1].status, BubbleStatus.MULTIPLE)
        self.assertIsNone(sheet.part1[1])
        self.assertEqual(sheet.part1[2], self.p1[2])

        self.assertEqual(sheet.part2_details[1].items["a"].status, BubbleStatus.MULTIPLE)
        self.assertIsNone(sheet.part2[1]["a"])
        # Remaining 3 sub-items b, c, d are still read cleanly!
        for sub in ("b", "c", "d"):
            self.assertEqual(sheet.part2[1][sub], self.p2[1][sub])

        self.assertEqual(sheet.part3_details[1].status, BubbleStatus.MULTIPLE)
        self.assertIsNone(sheet.part3[1])
        self.assertEqual(sheet.part3[2], "0,25")

        report = grade_sheet(sheet, self.full_key)
        p1_q1 = next(r for r in report.question_results if r.section == "part1" and r.question_number == 1)
        p2_q1 = next(r for r in report.question_results if r.section == "part2" and r.question_number == 1)
        p3_q1 = next(r for r in report.question_results if r.section == "part3" and r.question_number == 1)
        self.assertEqual(p1_q1.outcome, QuestionOutcome.MULTIPLE)
        self.assertEqual(p1_q1.points_earned, Decimal("0"))
        # 3 of 4 sub-items correct -> 0.50 (sub 'a' MULTIPLE got 0 credit)
        self.assertEqual(p2_q1.points_earned, Decimal("0.5"))
        self.assertEqual(p2_q1.bubble_status, BubbleStatus.MULTIPLE)
        self.assertEqual(p3_q1.outcome, QuestionOutcome.MULTIPLE)
        self.assertEqual(p3_q1.points_earned, Decimal("0"))

        # Test Exam Code double-mark
        img_bad_ec = generate_synthetic_sheet(
            self.template,
            exam_code="2025",
            exam_code_marks={1: [("0", DEFAULT_DARK_FILL), ("9", DEFAULT_DARK_FILL)]},
            part1=self.p1,
        )
        sheet_bad_ec = self.parser.parse_image(img_bad_ec)
        self.assertIsNone(sheet_bad_ec.exam_code)
        self.assertEqual(sheet_bad_ec.exam_code_detail.status, BubbleStatus.MULTIPLE)  # type: ignore[union-attr]
        rep_bad_ec = grade_sheet(sheet_bad_ec, self.full_key)
        self.assertFalse(rep_bad_ec.exam_code_matched)
        self.assertEqual(rep_bad_ec.total_score, Decimal("0.00"))
        self.assertFalse(rep_bad_ec.metadata["graded"])

    def test_synthetic_faint_ambiguous_marks_emit_warnings_and_zero_credit(self) -> None:
        img = generate_synthetic_sheet(
            self.template,
            exam_code="2025",
            part1_marks={5: [(self.p1[5], DEFAULT_FAINT_FILL)]},
            part2_marks={(2, "c"): [(self.p2[2]["c"], DEFAULT_FAINT_FILL)]},
            part3_marks={(3, 0): [("2", DEFAULT_FAINT_FILL)]},
        )
        sheet = self.parser.parse_image(img)
        self.assertEqual(sheet.part1_details[5].status, BubbleStatus.AMBIGUOUS)
        self.assertIsNone(sheet.part1[5])
        self.assertEqual(sheet.part2_details[2].items["c"].status, BubbleStatus.AMBIGUOUS)
        self.assertIsNone(sheet.part2[2]["c"])
        self.assertEqual(sheet.part3_details[3].status, BubbleStatus.AMBIGUOUS)
        self.assertIsNone(sheet.part3[3])
        self.assertGreaterEqual(len(sheet.warnings), 3)

        report = grade_sheet(sheet, self.full_key)
        self.assertEqual(report.total_score, Decimal("0.00"))
        self.assertEqual(report.ambiguous_count, 3)

        # Faint Exam Code column
        img_ec_faint = generate_synthetic_sheet(
            self.template,
            exam_code="2025",
            exam_code_marks={3: [("5", DEFAULT_EXAM_CODE_FAINT_FILL)]},
        )
        sheet_ec_faint = self.parser.parse_image(img_ec_faint)
        self.assertIsNone(sheet_ec_faint.exam_code)
        self.assertEqual(sheet_ec_faint.exam_code_detail.status, BubbleStatus.AMBIGUOUS)  # type: ignore[union-attr]

    def test_synthetic_missing_and_mismatched_exam_code(self) -> None:
        # Blank exam code
        img_blank_ec = generate_synthetic_sheet(self.template, exam_code=None, part1=self.p1)
        sheet_blank = self.parser.parse_image(img_blank_ec)
        self.assertIsNone(sheet_blank.exam_code)
        self.assertEqual(sheet_blank.exam_code_detail.status, BubbleStatus.BLANK)  # type: ignore[union-attr]
        rep_blank = grade_sheet(sheet_blank, self.full_key)
        self.assertEqual(rep_blank.exam_code_status, "MISSING_STUDENT_CODE")
        self.assertEqual(rep_blank.total_score, Decimal("0.00"))

        # Mismatched exam code ("9876" vs key "2025")
        img_wrong_ec = generate_synthetic_sheet(self.template, exam_code="9876", part1=self.p1)
        sheet_wrong = self.parser.parse_image(img_wrong_ec)
        self.assertEqual(sheet_wrong.exam_code, "9876")
        rep_wrong = grade_sheet(sheet_wrong, self.full_key)
        self.assertEqual(rep_wrong.exam_code_status, "MISMATCH")
        self.assertFalse(rep_wrong.exam_code_matched)
        self.assertEqual(rep_wrong.total_score, Decimal("0.00"))

    def test_synthetic_rotation_plus_7_deg(self) -> None:
        img = generate_synthetic_sheet(
            self.template,
            exam_code="2025",
            part1=self.p1,
            part2=self.p2,
            part3=self.p3,
            rotation_deg=7.0,
        )
        self._assert_matches_full_answers(img)

    def test_synthetic_rotation_minus_6_deg(self) -> None:
        img = generate_synthetic_sheet(
            self.template,
            exam_code="2025",
            part1=self.p1,
            part2=self.p2,
            part3=self.p3,
            rotation_deg=-6.0,
        )
        self._assert_matches_full_answers(img)

    def test_synthetic_rotation_minus_8_deg(self) -> None:
        img = generate_synthetic_sheet(
            self.template,
            exam_code="2025",
            part1=self.p1,
            part2=self.p2,
            part3=self.p3,
            rotation_deg=-8.0,
        )
        self._assert_matches_full_answers(img)

    def test_synthetic_perspective_trapezoid_distortion(self) -> None:
        for trap, tilt in ((0.065, 0.018), (-0.055, -0.015)):
            with self.subTest(trapezoid=trap, tilt=tilt):
                img = generate_synthetic_sheet(
                    self.template,
                    exam_code="2025",
                    part1=self.p1,
                    part2=self.p2,
                    part3=self.p3,
                    perspective_trapezoid=trap,
                    perspective_vertical_tilt=tilt,
                )
                self._assert_matches_full_answers(img)

    def test_synthetic_uneven_shadow_gradient(self) -> None:
        img = generate_synthetic_sheet(
            self.template,
            exam_code="2025",
            part1=self.p1,
            part2=self.p2,
            part3=self.p3,
            shadow_gradient=(0.45, 1.0),
            shadow_angle_deg=40.0,
        )
        self._assert_matches_full_answers(img)

    def test_synthetic_combined_stress_distortion_without_secondary_anchors(self) -> None:
        """Simultaneous rotation +6.5°, perspective warp, heavy shadow, noise, and no secondary anchors."""
        img = generate_synthetic_sheet(
            self.template,
            exam_code="2025",
            part1=self.p1,
            part2=self.p2,
            part3=self.p3,
            draw_secondary_anchors=False,
            rotation_deg=6.5,
            perspective_trapezoid=0.05,
            perspective_vertical_tilt=0.015,
            shadow_gradient=(0.55, 1.0),
            noise_std=6.0,
            blur_radius=0.5,
            scale=0.85,
            seed=2025,
        )
        self._assert_matches_full_answers(img)


class TestRealPhotoCrossCheck(unittest.TestCase):
    """Direct cross-check against the attached real Vietnamese GDPT 2025 answer sheet photo."""

    def test_real_photo_100_percent_omr_accuracy_and_grading(self) -> None:
        sheet = parse_sheet_image(REAL_PHOTO_PATH, student_id="X07", sequence_number="01")

        # 1. Exam code == "1201"
        self.assertEqual(sheet.exam_code, REAL_PHOTO_EXPECTED_EXAM_CODE)
        self.assertIsNotNone(sheet.exam_code_detail)
        self.assertEqual(sheet.exam_code_detail.status, BubbleStatus.SELECTED)  # type: ignore[union-attr]

        # 2. Part I: Q1..12 exact, Q13..40 all BLANK
        self.assertEqual(len(sheet.part1), 40)
        for q in range(1, 13):
            self.assertEqual(
                sheet.part1[q],
                REAL_PHOTO_EXPECTED_PART1[q],
                f"Real photo Part I Q{q} mismatch",
            )
            self.assertEqual(sheet.part1_details[q].status, BubbleStatus.SELECTED)
        for q in range(13, 41):
            self.assertIsNone(sheet.part1[q], f"Real photo Part I Q{q} expected BLANK")
            self.assertEqual(sheet.part1_details[q].status, BubbleStatus.BLANK)

        # 3. Part II: Q1..4 exact 16 sub-items, Q5..8 all BLANK
        self.assertEqual(len(sheet.part2), 8)
        for q in range(1, 5):
            self.assertEqual(
                sheet.part2[q],
                REAL_PHOTO_EXPECTED_PART2[q],
                f"Real photo Part II Q{q} mismatch",
            )
            self.assertEqual(sheet.part2_details[q].status, BubbleStatus.SELECTED)
        for q in range(5, 9):
            self.assertEqual(sheet.part2[q], {"a": None, "b": None, "c": None, "d": None})
            self.assertEqual(sheet.part2_details[q].status, BubbleStatus.BLANK)

        # 4. Part III: Q1="2", Q2="17", Q3=None, Q4="3", Q5=None, Q6=None
        self.assertEqual(sheet.part3, REAL_PHOTO_EXPECTED_PART3)
        for q in (1, 2, 4):
            self.assertEqual(sheet.part3_details[q].status, BubbleStatus.SELECTED)
        for q in (3, 5, 6):
            self.assertEqual(sheet.part3_details[q].status, BubbleStatus.BLANK)

        # 5. Registration diagnostics & zero false warnings
        self.assertEqual(sheet.warnings, [])
        self.assertGreaterEqual(sheet.metadata["secondary_anchors_matched"], 20)
        self.assertGreaterEqual(sheet.metadata["registration_confidence"], 0.95)

        # 6. End-to-end grading with a sample MOET 2025 Math AnswerKey (12 P1 + 4 P2 + 6 P3 = 10.00 max)
        sample_key_all_answered_right = AnswerKey(
            exam_code="1201",
            part1=dict(REAL_PHOTO_EXPECTED_PART1),
            part2={q: dict(sub) for q, sub in REAL_PHOTO_EXPECTED_PART2.items()},
            part3={1: "2", 2: "17", 3: "-1,5", 4: "3", 5: "0,25", 6: "2,50"},
        )
        rep_full = grade_sheet(sheet, sample_key_all_answered_right)
        self.assertTrue(rep_full.exam_code_matched)
        # 12*0.25 = 3.00; 4*1.00 = 4.00; 3*0.50 = 1.50 -> 8.50 / 10.00
        self.assertEqual(rep_full.part1_score, Decimal("3.00"))
        self.assertEqual(rep_full.part2_score, Decimal("4.00"))
        self.assertEqual(rep_full.part3_score, Decimal("1.50"))
        self.assertEqual(rep_full.total_score, Decimal("8.50"))
        self.assertEqual(rep_full.max_score, Decimal("10.00"))
        self.assertEqual(rep_full.blank_count, 3)

        # 7. Partial sample key (differs on P1 Q1/Q2, P2 Q1 has 2/4 right & Q2 has 3/4 right, P3 Q2 wrong)
        partial_key = AnswerKey(
            exam_code="1201",
            part1={**REAL_PHOTO_EXPECTED_PART1, 1: "A", 2: "A"},  # 10/12 right = 2.50
            part2={
                1: {"a": False, "b": True, "c": False, "d": True},   # 2/4 right = 0.25
                2: {"a": True, "b": False, "c": True, "d": False},   # 3/4 right = 0.50
                3: dict(REAL_PHOTO_EXPECTED_PART2[3]),               # 4/4 right = 1.00
                4: {"a": False, "b": False, "c": True, "d": True},   # 0/4 right = 0.00
            },
            part3={1: "2,0", 2: "18", 3: "0", 4: "3,00", 5: "1", 6: "2"},  # Q1 & Q4 right = 1.00
        )
        rep_partial = grade_sheet(sheet, partial_key)
        self.assertEqual(rep_partial.part1_score, Decimal("2.50"))
        self.assertEqual(rep_partial.part2_score, Decimal("1.75"))
        self.assertEqual(rep_partial.part3_score, Decimal("1.00"))
        self.assertEqual(rep_partial.total_score, Decimal("5.25"))

        # 8. Mismatched exam code key must NOT grade the real photo
        wrong_key = AnswerKey(
            exam_code="1202",
            part1=dict(REAL_PHOTO_EXPECTED_PART1),
            part2={q: dict(sub) for q, sub in REAL_PHOTO_EXPECTED_PART2.items()},
            part3={1: "2", 2: "17", 3: "0", 4: "3", 5: "1", 6: "2"},
        )
        rep_wrong = grade_sheet(sheet, wrong_key)
        self.assertFalse(rep_wrong.exam_code_matched)
        self.assertEqual(rep_wrong.exam_code_status, "MISMATCH")
        self.assertEqual(rep_wrong.total_score, Decimal("0.00"))


class TestBatchProcessingAndCLI(unittest.TestCase):
    """Verify parallel batch ordering, statistics, isolation, JSON/CSV loaders, and CLI."""

    def test_batch_images_ordering_isolation_statistics_and_exports(self) -> None:
        tpl = TemplateSpec.default()
        key_1201 = AnswerKey(
            exam_code="1201",
            part1={1: "A", 2: "B", 3: "C", 4: "D"},
            part2={1: {"a": True, "b": False, "c": True, "d": False}},
            part3={1: "-1,5", 2: "2,50"},
        )
        key_1202 = AnswerKey(
            exam_code="1202",
            part1={1: "D", 2: "C", 3: "B", 4: "A"},
            part2={1: {"a": False, "b": True, "c": False, "d": True}},
            part3={1: "0,25", 2: "17"},
        )
        # Max score per exam = 4*0.25 + 1*1.0 + 2*0.5 = 3.00
        keys = {"1201": key_1201, "1202": key_1202}

        with tempfile.TemporaryDirectory() as tmpdir:
            tmp = Path(tmpdir)
            # Sheet 0: code 1201, 100% correct -> 3.00
            p0 = tmp / "00_perfect_1201.png"
            generate_synthetic_sheet(
                tpl, exam_code="1201", part1=key_1201.part1, part2=key_1201.part2, part3=key_1201.part3
            ).save(p0)

            # Sheet 1: code 1202, 100% correct -> 3.00 (rotated -5 deg)
            p1 = tmp / "01_perfect_1202.png"
            generate_synthetic_sheet(
                tpl,
                exam_code="1202",
                part1=key_1202.part1,
                part2=key_1202.part2,
                part3=key_1202.part3,
                rotation_deg=-5.0,
            ).save(p1)

            # Sheet 2: code 1201, partial -> P1 2 right (0.50), P2 2/4 right (0.25), P3 1 right (0.50) = 1.25
            p2 = tmp / "02_partial_1201.png"
            generate_synthetic_sheet(
                tpl,
                exam_code="1201",
                part1={1: "A", 2: "B", 3: "A", 4: "A"},
                part2={1: {"a": True, "b": False, "c": False, "d": True}},
                part3={1: "-1,5", 2: "9"},
            ).save(p2)

            # Sheet 3: code 1201, all blank -> 0.00
            p3 = tmp / "03_blank_1201.png"
            generate_synthetic_sheet(tpl, exam_code="1201").save(p3)

            # Sheet 4: unknown exam code 9999 -> NOT graded, exam_code_mismatch_count += 1
            p4 = tmp / "04_unknown_code.png"
            generate_synthetic_sheet(tpl, exam_code="9999", part1=key_1201.part1).save(p4)

            # Sheet 5: corrupted file -> failed_count == 1, isolated without crashing batch
            p5 = tmp / "05_corrupt.png"
            p5.write_bytes(b"corrupted-image-payload")

            inputs = [p0, p1, p2, p3, p4, p5]
            batch = grade_batch_images(inputs, keys, template=tpl, max_workers=4)

            # Strict order preservation & no cross-contamination
            self.assertEqual([it.index for it in batch.items], [0, 1, 2, 3, 4, 5])
            self.assertEqual([Path(it.source or "").name for it in batch.items], [p.name for p in inputs])

            self.assertEqual(batch.items[0].report.student_exam_code, "1201")  # type: ignore[union-attr]
            self.assertEqual(batch.items[0].report.total_score, Decimal("3.00"))  # type: ignore[union-attr]
            self.assertEqual(batch.items[1].report.student_exam_code, "1202")  # type: ignore[union-attr]
            self.assertEqual(batch.items[1].report.total_score, Decimal("3.00"))  # type: ignore[union-attr]
            self.assertEqual(batch.items[2].report.student_exam_code, "1201")  # type: ignore[union-attr]
            self.assertEqual(batch.items[2].report.total_score, Decimal("1.25"))  # type: ignore[union-attr]
            self.assertEqual(batch.items[3].report.total_score, Decimal("0.00"))  # type: ignore[union-attr]
            self.assertFalse(batch.items[4].report.exam_code_matched)  # type: ignore[union-attr]
            self.assertEqual(batch.items[4].report.exam_code_status, "MISSING_ANSWER_KEY")  # type: ignore[union-attr]
            self.assertIsNone(batch.items[5].report)
            self.assertIsNotNone(batch.items[5].error)

            # Verify exact statistics across the 4 graded sheets: [0.0, 1.25, 3.0, 3.0]
            st = batch.statistics
            self.assertEqual(st.total_sheets, 6)
            self.assertEqual(st.graded_count, 4)
            self.assertEqual(st.failed_count, 1)
            self.assertEqual(st.exam_code_mismatch_count, 1)
            self.assertAlmostEqual(st.mean_score, (0.0 + 1.25 + 3.0 + 3.0) / 4.0, places=4)
            self.assertAlmostEqual(st.median_score, (1.25 + 3.0) / 2.0, places=4)
            self.assertAlmostEqual(st.min_score, 0.0, places=4)
            self.assertAlmostEqual(st.max_score, 3.0, places=4)
            expected_var = sum((s - 1.8125) ** 2 for s in (0.0, 1.25, 3.0, 3.0)) / 4.0
            self.assertAlmostEqual(st.std_dev, math.sqrt(expected_var), places=4)
            self.assertEqual(st.score_distribution["[0, 2)"], 2)
            self.assertEqual(st.score_distribution["[2, 4)"], 2)

            # Export JSON & CSV and verify round-trip integrity
            out_json = export_batch_json(batch, tmp / "out" / "results.json")
            out_csv = export_batch_csv(batch, tmp / "out" / "results.csv")
            loaded_json = json.loads(out_json.read_text(encoding="utf-8"))
            self.assertEqual(len(loaded_json["items"]), 6)
            self.assertEqual(loaded_json["statistics"]["graded_count"], 4)

            with out_csv.open("r", encoding="utf-8-sig", newline="") as fh:
                rows = list(csv.DictReader(fh))
            self.assertEqual(len(rows), 6)
            self.assertEqual(rows[0]["total_score"], "3.00")
            self.assertEqual(rows[2]["total_score"], "1.25")
            self.assertTrue(bool(rows[5]["error"]))

    def test_empty_batch_is_safe(self) -> None:
        key = AnswerKey(exam_code="1201", part1={1: "A"})
        res_img = grade_batch_images([], key)
        res_sh = grade_batch_sheets([], key)
        for res in (res_img, res_sh):
            self.assertEqual(res.statistics.total_sheets, 0)
            self.assertEqual(res.statistics.graded_count, 0)
            self.assertEqual(res.statistics.mean_score, 0.0)
            self.assertEqual(res.statistics.std_dev, 0.0)

    def test_structured_json_csv_loaders_and_cli(self) -> None:
        key = AnswerKey(
            exam_code="1201",
            part1={1: "A", 2: "B"},
            part2={1: {"a": True, "b": False, "c": True, "d": False}},
            part3={1: "-1,5"},
        )
        with tempfile.TemporaryDirectory() as tmpdir:
            tmp = Path(tmpdir)
            keys_path = tmp / "keys.json"
            keys_path.write_text(json.dumps(key.to_dict()), encoding="utf-8")

            # Structured JSON sheets
            sheets_json = tmp / "sheets.json"
            sheets_json.write_text(
                json.dumps(
                    {
                        "sheets": [
                            {
                                "student_id": "S1",
                                "exam_code": "1201",
                                "part1": {"1": "A", "2": ["A", "B"]},
                                "part2": {"1": {"a": "Đúng", "b": "Sai", "c": "MULTIPLE", "d": False}},
                                "part3": {"1": "-1.5"},
                            }
                        ]
                    }
                ),
                encoding="utf-8",
            )
            loaded_json_sheets = load_student_sheets_from_json(sheets_json)
            self.assertEqual(len(loaded_json_sheets), 1)
            self.assertEqual(loaded_json_sheets[0].part1_details[2].status, BubbleStatus.MULTIPLE)
            self.assertEqual(loaded_json_sheets[0].part2_details[1].items["c"].status, BubbleStatus.MULTIPLE)

            # Structured CSV sheets
            sheets_csv = tmp / "sheets.csv"
            sheets_csv.write_text(
                "student_id,exam_code,p1_1,p1_2,p2_1a,p2_1b,p2_1c,p2_1d,p3_1\n"
                "S1,1201,A,B,True,False,True,False,-1.5\n"
                "S2,1201,AMBIGUOUS,,Đ,S,AMBIGUOUS,S,MULTIPLE\n",
                encoding="utf-8",
            )
            loaded_csv_sheets = load_student_sheets_from_csv(sheets_csv)
            self.assertEqual(len(loaded_csv_sheets), 2)
            self.assertEqual(loaded_csv_sheets[1].part1_details[1].status, BubbleStatus.AMBIGUOUS)
            self.assertEqual(loaded_csv_sheets[1].part3_details[1].status, BubbleStatus.MULTIPLE)

            # Direct dict parser
            direct = parse_student_sheet_from_dict(
                {"exam_code": "1201", "part1": {"1": "A"}, "part2": {}, "part3": {"1": "-1,5"}}
            )
            self.assertEqual(direct.exam_code, "1201")

            # CLI validate-key (valid & invalid)
            self.assertEqual(cli.main(["validate-key", str(keys_path), "--p1", "2", "--p2", "1", "--p3", "1"]), 0)
            self.assertEqual(cli.main(["validate-key", str(keys_path), "--p1", "10"]), 1)

            # CLI parse & grade on a synthetic image
            img_path = tmp / "sheet.png"
            generate_synthetic_sheet(
                exam_code="1201",
                part1=key.part1,
                part2=key.part2,
                part3=key.part3,
            ).save(img_path)

            parsed_out = tmp / "parsed.json"
            self.assertEqual(cli.main(["parse", str(img_path), "-o", str(parsed_out)]), 0)
            self.assertEqual(json.loads(parsed_out.read_text(encoding="utf-8"))["exam_code"], "1201")

            grade_json = tmp / "grade.json"
            grade_csv = tmp / "grade.csv"
            rc = cli.main(
                [
                    "grade",
                    str(img_path),
                    "--keys",
                    str(keys_path),
                    "--output-json",
                    str(grade_json),
                    "--output-csv",
                    str(grade_csv),
                ]
            )
            self.assertEqual(rc, 0)
            graded_payload = json.loads(grade_json.read_text(encoding="utf-8"))
            self.assertEqual(graded_payload["items"][0]["report"]["total_score"], 2.0)
            self.assertTrue(grade_csv.is_file())

    def test_cli_validate_key_rejects_empty_and_non_strict_code_grades_single_key(self) -> None:
        """Regression for #80/#81: empty/malformed validate-key returns 1; --non-strict-code works via CLI."""
        key = AnswerKey(
            exam_code="1201",
            part1={1: "A", 2: "B"},
            part2={1: {"a": True, "b": False, "c": True, "d": False}},
            part3={1: "-1,5"},
        )
        with tempfile.TemporaryDirectory() as tmpdir:
            tmp = Path(tmpdir)
            for name, content in (
                ("empty_obj.json", "{}"),
                ("empty_list.json", "[]"),
                ("bad_dict.json", '{"foo": "bar"}'),
            ):
                p = tmp / name
                p.write_text(content, encoding="utf-8")
                self.assertEqual(cli.main(["validate-key", str(p)]), 1, f"Expected exit 1 for {name}")

            keys_path = tmp / "single_key.json"
            keys_path.write_text(json.dumps(key.to_dict()), encoding="utf-8")

            # Sheet with mismatched exam code "9876" graded via CLI with --non-strict-code
            img_path = tmp / "wrong_code_sheet.png"
            generate_synthetic_sheet(
                exam_code="9876",
                part1=key.part1,
                part2=key.part2,
                part3=key.part3,
            ).save(img_path)

            out_json = tmp / "non_strict_grade.json"
            rc = cli.main(
                [
                    "grade",
                    str(img_path),
                    "--keys",
                    str(keys_path),
                    "--non-strict-code",
                    "--output-json",
                    str(out_json),
                ]
            )
            self.assertEqual(rc, 0)
            payload = json.loads(out_json.read_text(encoding="utf-8"))
            rep = payload["items"][0]["report"]
            self.assertTrue(rep["metadata"]["graded"])
            self.assertFalse(rep["exam_code_matched"])
            self.assertEqual(rep["exam_code_status"], "MISMATCH")
            self.assertEqual(rep["total_score"], 2.0)


if __name__ == "__main__":
    unittest.main()
