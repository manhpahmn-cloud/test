"""Unit tests for `exam_grader.schema`, `template_config.json`, and `template_schema.json`."""

from __future__ import annotations

from decimal import Decimal, ROUND_HALF_UP
import json
from pathlib import Path
import tempfile
import unittest

from exam_grader.schema import (
    AnswerKey,
    BubbleRead,
    BubbleStatus,
    DEFAULT_TEMPLATE_CONFIG_PATH,
    DEFAULT_TEMPLATE_SCHEMA_PATH,
    ExamCodeRead,
    GradingConfig,
    Part2ItemRead,
    Part2QuestionRead,
    Part3QuestionRead,
    StudentSheet,
    TemplateSpec,
    load_answer_keys,
)


class TestTemplateSpecAndConfig(unittest.TestCase):
    """Validate `template_config.json`, `template_schema.json`, and `TemplateSpec`."""

    def setUp(self) -> None:
        self.template = TemplateSpec.default()

    def test_default_template_loads_and_round_trips(self) -> None:
        self.assertEqual(self.template.template_id, "vn_gdpt2025_roc_phach_v1")
        self.assertEqual(self.template.canonical_width, 1600)
        self.assertEqual(self.template.canonical_height, 2320)
        self.assertEqual(self.template.pad_x, 80)
        self.assertEqual(self.template.pad_y, 80)

        reloaded = TemplateSpec.from_dict(self.template.to_dict())
        self.assertEqual(reloaded, self.template)

    def test_uv_canvas_coordinate_round_trip(self) -> None:
        for u, v in ((0.0, 0.0), (1.0, 0.0), (1.0, 1.0), (0.0, 1.0), (0.375, 0.618)):
            x, y = self.template.uv_to_canvas(u, v)
            u2, v2 = self.template.canvas_to_uv(x, y)
            self.assertAlmostEqual(u2, u, places=9)
            self.assertAlmostEqual(v2, v, places=9)

    def test_exact_bubble_counts_and_anchor_references(self) -> None:
        tpl = self.template
        # Outer + secondary anchors
        self.assertEqual(set(tpl.outer_corners.keys()), {"TL", "TR", "BR", "BL"})
        self.assertEqual(len(tpl.secondary_anchors), 26)
        all_anchors = tpl.all_anchors_by_id
        self.assertEqual(len(all_anchors), 30)

        # Exam code: 4 columns x 10 rows = 40 bubbles
        self.assertEqual(tpl.exam_code.num_digits, 4)
        self.assertEqual(len(tpl.exam_code.cols_u), 4)
        self.assertEqual(len(tpl.exam_code.rows_v), 10)
        self.assertEqual(tpl.exam_code.rows, [str(i) for i in range(10)])
        ec_bubbles = len(tpl.exam_code.cols_u) * len(tpl.exam_code.rows_v)
        for aid in tpl.exam_code.anchor_ids:
            self.assertIn(aid, all_anchors)

        # Part I: 4 blocks x 10 rows x 4 options = 160 bubbles, Q1..40 exact
        self.assertEqual(tpl.part1.total_questions, 40)
        self.assertEqual(tpl.part1.options, ["A", "B", "C", "D"])
        seen_p1: list[int] = []
        p1_bubbles = 0
        for blk in tpl.part1.blocks:
            q_range = list(range(blk.start_question, blk.end_question + 1))
            self.assertEqual(len(blk.rows_v), len(q_range))
            self.assertEqual(len(blk.cols_u), 4)
            seen_p1.extend(q_range)
            p1_bubbles += len(blk.rows_v) * len(blk.cols_u)
            for aid in blk.anchor_ids:
                self.assertIn(aid, all_anchors)
        self.assertEqual(sorted(seen_p1), list(range(1, 41)))

        # Part II: 8 questions x 4 sub-items x 2 choices = 64 bubbles
        self.assertEqual(tpl.part2.total_questions, 8)
        self.assertEqual(tpl.part2.sub_items, ["a", "b", "c", "d"])
        self.assertEqual(len(tpl.part2.questions), 8)
        p2_bubbles = 0
        for idx, q in enumerate(tpl.part2.questions, start=1):
            self.assertEqual(q.question_number, idx)
            self.assertEqual(len(q.rows_v), 4)
            self.assertLess(q.true_u, q.false_u)
            p2_bubbles += len(q.rows_v) * 2
            for aid in q.anchor_ids:
                self.assertIn(aid, all_anchors)

        # Part III: 6 questions x (1 + 2 + 10*4) = 258 valid bubbles
        self.assertEqual(tpl.part3.total_questions, 6)
        self.assertEqual(tpl.part3.num_cols, 4)
        self.assertEqual(len(tpl.part3.questions), 6)
        self.assertEqual(tpl.part3.valid_cols_by_row["-"], [0])
        self.assertEqual(tpl.part3.valid_cols_by_row[","], [1, 2])
        p3_bubbles = 0
        for idx, q in enumerate(tpl.part3.questions, start=1):
            self.assertEqual(q.question_number, idx)
            self.assertEqual(len(q.cols_u), 4)
            self.assertEqual(len(q.rows_v), 12)
            for row_label in tpl.part3.rows:
                p3_bubbles += len(tpl.part3.valid_cols_by_row[row_label])
            for aid in q.anchor_ids:
                self.assertIn(aid, all_anchors)

        self.assertEqual(ec_bubbles, 40)
        self.assertEqual(p1_bubbles, 160)
        self.assertEqual(p2_bubbles, 64)
        self.assertEqual(p3_bubbles, 258)
        self.assertEqual(ec_bubbles + p1_bubbles + p2_bubbles + p3_bubbles, 522)

    def test_template_config_conforms_to_template_schema(self) -> None:
        schema_doc = json.loads(DEFAULT_TEMPLATE_SCHEMA_PATH.read_text(encoding="utf-8"))
        config_doc = json.loads(DEFAULT_TEMPLATE_CONFIG_PATH.read_text(encoding="utf-8"))

        required_top = set(schema_doc["required"])
        allowed_top = set(schema_doc["properties"].keys())
        actual_top = set(config_doc.keys())

        self.assertTrue(required_top.issubset(actual_top))
        self.assertTrue(actual_top.issubset(allowed_top))

        thr = self.template.omr_thresholds
        self.assertTrue(0.0 < thr.inner_radius_ratio < 1.0 < thr.bg_inner_ratio < thr.bg_outer_ratio)
        self.assertTrue(0.0 < thr.ambiguous_low < thr.fill_threshold < 1.0)
        self.assertTrue(0.0 < thr.exam_code_ambiguous_low < thr.exam_code_fill_threshold < 1.0)
        self.assertTrue(0.0 < thr.multiple_ratio < 1.0)

    def test_template_missing_outer_corner_raises(self) -> None:
        raw = self.template.to_dict()
        del raw["outer_corners"]["BR"]
        with self.assertRaises(ValueError):
            TemplateSpec.from_dict(raw)


class TestAnswerKeyAndLoaders(unittest.TestCase):
    """Validate `AnswerKey` normalization, validation rules, and JSON loader formats."""

    def test_valid_answer_key_normalization_and_round_trip(self) -> None:
        ak = AnswerKey(
            exam_code=" 1201 ",
            part1={1: "a", 2: " B "},
            part2={1: {"a": "Đúng", "b": "Sai", "c": "đ", "d": 0}},
            part3={1: " -1,5 ", 2: "0,25", 3: "2,50"},
        )
        self.assertEqual(ak.exam_code, "1201")
        self.assertEqual(ak.part1, {1: "A", 2: "B"})
        self.assertEqual(ak.part2[1], {"a": True, "b": False, "c": True, "d": False})
        self.assertEqual(ak.part3, {1: "-1,5", 2: "0,25", 3: "2,50"})
        self.assertTrue(ak.is_valid(expected_part1=2, expected_part2=1, expected_part3=3))
        ak.raise_if_invalid(expected_part1=2, expected_part2=1, expected_part3=3)

        reloaded = AnswerKey.from_dict(ak.to_dict())
        self.assertEqual(reloaded, ak)

    def test_invalid_answer_key_catches_all_error_classes(self) -> None:
        ak = AnswerKey(
            exam_code="12A",
            part1={0: "A", 1: "E", 41: "B"},
            part2={1: {"a": True, "b": False, "e": True}, 9: {"a": True, "b": True, "c": True, "d": True}},
            part3={1: "", 2: "-12,5", 3: "12a", 4: "--1", 7: "5"},
        )
        issues = ak.validate(expected_part1=2, expected_part2=2, expected_part3=4)
        joined = "\n".join(issues)
        self.assertIn("4-digit", joined)
        self.assertIn("part1 question 0 out of template range", joined)
        self.assertIn("part1 question 41 out of template range", joined)
        self.assertIn("invalid option 'E'", joined)
        self.assertIn("part1 missing questions: [2]", joined)
        self.assertIn("part2 question 1 missing sub-items: ['c', 'd']", joined)
        self.assertIn("part2 question 1 has unexpected sub-items: ['e']", joined)
        self.assertIn("part2 question 9 out of template range", joined)
        self.assertIn("part3 question 1 answer is empty", joined)
        self.assertIn("exceeds 4 bubble columns", joined)
        self.assertIn("contains invalid characters", joined)
        self.assertIn("not a valid number", joined)
        self.assertIn("part3 question 7 out of template range", joined)
        self.assertFalse(ak.is_valid())
        with self.assertRaises(ValueError):
            ak.raise_if_invalid()

    def test_answer_key_part2_none_raises_value_error(self) -> None:
        with self.assertRaises(ValueError):
            AnswerKey(exam_code="1201", part2={1: {"a": None}})  # type: ignore[dict-item]

    def test_load_answer_keys_supports_all_three_layouts(self) -> None:
        sample_single = {
            "exam_code": "1201",
            "part1": {"1": "A"},
            "part2": {"1": {"a": True, "b": False, "c": True, "d": False}},
            "part3": {"1": "2,5"},
        }
        sample_list = [
            sample_single,
            {"exam_code": "1202", "part1": {"1": "B"}, "part2": {}, "part3": {"1": "-1,5"}},
        ]
        sample_mapping = {
            "exam_codes": {
                "1201": {"part1": {"1": "A"}, "part2": {}, "part3": {}},
                "1203": {"part1": {"1": "C"}, "part2": {}, "part3": {}},
            }
        }
        with tempfile.TemporaryDirectory() as tmp:
            p1 = Path(tmp) / "single.json"
            p2 = Path(tmp) / "list.json"
            p3 = Path(tmp) / "mapping.json"
            p4 = Path(tmp) / "bad.json"
            p1.write_text(json.dumps(sample_single), encoding="utf-8")
            p2.write_text(json.dumps(sample_list), encoding="utf-8")
            p3.write_text(json.dumps(sample_mapping), encoding="utf-8")
            p4.write_text(json.dumps("invalid_root"), encoding="utf-8")

            k1 = load_answer_keys(p1)
            self.assertEqual(set(k1.keys()), {"1201"})
            k2 = load_answer_keys(p2)
            self.assertEqual(set(k2.keys()), {"1201", "1202"})
            k3 = load_answer_keys(p3)
            self.assertEqual(set(k3.keys()), {"1201", "1203"})
            with self.assertRaises(ValueError):
                load_answer_keys(p4)


class TestStudentSheetAndGradingConfig(unittest.TestCase):
    """Validate `StudentSheet` serialization and `GradingConfig` Decimal math."""

    def test_student_sheet_round_trip(self) -> None:
        sheet = StudentSheet(
            source_file="sheet_01.jpg",
            student_id="X07",
            sequence_number="01",
            exam_code="1201",
            exam_code_detail=ExamCodeRead(
                value="1201",
                digits=[BubbleRead(value="1", status=BubbleStatus.SELECTED, confidence=0.95)],
                status=BubbleStatus.SELECTED,
                confidence=0.95,
            ),
            part1={1: "D", 2: None},
            part1_details={
                1: BubbleRead(value="D", status=BubbleStatus.SELECTED, confidence=0.98, selected_options=["D"]),
                2: BubbleRead(value=None, status=BubbleStatus.BLANK, confidence=0.99),
            },
            part2={1: {"a": False, "b": True, "c": True, "d": False}},
            part2_details={
                1: Part2QuestionRead(
                    items={"a": Part2ItemRead(value=False, status=BubbleStatus.SELECTED, confidence=0.92)},
                    status=BubbleStatus.SELECTED,
                    confidence=0.92,
                )
            },
            part3={1: "-1,5"},
            part3_details={
                1: Part3QuestionRead(
                    value="-1,5",
                    columns=[BubbleRead(value="-", status=BubbleStatus.SELECTED, confidence=0.95)],
                    status=BubbleStatus.SELECTED,
                    confidence=0.95,
                )
            },
            warnings=["sample warning"],
            metadata={"template_id": "vn_gdpt2025_roc_phach_v1"},
        )
        reloaded = StudentSheet.from_dict(sheet.to_dict())
        self.assertEqual(reloaded.exam_code, "1201")
        self.assertEqual(reloaded.part1, {1: "D", 2: None})
        self.assertEqual(reloaded.part2[1], {"a": False, "b": True, "c": True, "d": False})
        self.assertEqual(reloaded.part3, {1: "-1,5"})
        self.assertEqual(reloaded.warnings, ["sample warning"])

    def test_grading_config_rounding_and_part2_modes(self) -> None:
        cfg = GradingConfig()
        self.assertEqual(cfg.rounding_mode, ROUND_HALF_UP)
        # Exact ROUND_HALF_UP (unlike Python float round() half-to-even)
        self.assertEqual(cfg.round_score(Decimal("0.005")), Decimal("0.01"))
        self.assertEqual(cfg.round_score(Decimal("0.125")), Decimal("0.13"))
        self.assertEqual(cfg.round_score(Decimal("2.345")), Decimal("2.35"))
        self.assertEqual(cfg.round_score(Decimal("2.344")), Decimal("2.34"))
        # No floating-point 0.1 + 0.2 drift
        self.assertEqual(cfg.round_score(Decimal("0.1") + Decimal("0.2")), Decimal("0.30"))

        # Progressive MOET 2025 scale
        self.assertEqual(cfg.part2_score_for_correct_count(0), Decimal("0"))
        self.assertEqual(cfg.part2_score_for_correct_count(1), Decimal("0.1"))
        self.assertEqual(cfg.part2_score_for_correct_count(2), Decimal("0.25"))
        self.assertEqual(cfg.part2_score_for_correct_count(3), Decimal("0.5"))
        self.assertEqual(cfg.part2_score_for_correct_count(4), Decimal("1.0"))

        # Linear mode
        linear_cfg = GradingConfig(part2_scoring_mode="linear", part2_max_points_per_question=Decimal("1.0"))
        self.assertEqual(linear_cfg.part2_score_for_correct_count(1), Decimal("0.25"))
        self.assertEqual(linear_cfg.part2_score_for_correct_count(2), Decimal("0.5"))
        self.assertEqual(linear_cfg.part2_score_for_correct_count(3), Decimal("0.75"))
        self.assertEqual(linear_cfg.part2_score_for_correct_count(4), Decimal("1.0"))

        # Round-trip
        self.assertEqual(GradingConfig.from_dict(linear_cfg.to_dict()), linear_cfg)

        # Invalid configuration validation
        with self.assertRaises(ValueError):
            GradingConfig(part2_scoring_mode="exponential")
        with self.assertRaises(ValueError):
            GradingConfig(rounding_digits=-1)


if __name__ == "__main__":
    unittest.main()
