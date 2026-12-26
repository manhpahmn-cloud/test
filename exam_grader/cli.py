"""Command-line interface for the Vietnamese GDPT 2025 OMR Exam Grader."""

from __future__ import annotations

import argparse
import json
from pathlib import Path
import sys
from typing import List, Optional, Sequence

from .batch import export_batch_csv, export_batch_json, grade_batch_images, grade_batch_sheets
from .omr_parser import (
    OMRParser,
    load_student_sheets_from_csv,
    load_student_sheets_from_json,
)
from .schema import GradingConfig, TemplateSpec, load_answer_keys

IMAGE_EXTENSIONS = {".jpg", ".jpeg", ".png", ".bmp", ".tif", ".tiff", ".webp"}


def _collect_inputs(paths: Sequence[str]) -> List[Path]:
    collected: List[Path] = []
    for raw in paths:
        p = Path(raw)
        if p.is_dir():
            for child in sorted(p.iterdir()):
                if child.is_file() and child.suffix.lower() in IMAGE_EXTENSIONS:
                    collected.append(child)
        elif p.is_file():
            collected.append(p)
        else:
            raise FileNotFoundError(f"Input path does not exist: {p}")
    return collected


def _load_template(path: Optional[str]) -> TemplateSpec:
    return TemplateSpec.from_json_file(path) if path else TemplateSpec.default()


def _load_grading_config(path: Optional[str], non_strict_code: bool = False) -> GradingConfig:
    if path:
        raw = json.loads(Path(path).read_text(encoding="utf-8"))
        cfg = GradingConfig.from_dict(raw)
    else:
        cfg = GradingConfig()
    if non_strict_code:
        cfg.strict_exam_code_match = False
    return cfg


def _cmd_parse(args: argparse.Namespace) -> int:
    template = _load_template(args.template)
    parser = OMRParser(template=template, enable_micro_alignment=not args.no_micro_align)
    files = _collect_inputs(args.inputs)
    if not files:
        print("Error: No image files found.", file=sys.stderr)
        return 1

    sheets = [parser.parse_image(f).to_dict() for f in files]
    payload = sheets[0] if len(sheets) == 1 else {"sheets": sheets}
    rendered = json.dumps(payload, indent=2, ensure_ascii=False)
    if args.output:
        out_path = Path(args.output)
        out_path.parent.mkdir(parents=True, exist_ok=True)
        out_path.write_text(rendered, encoding="utf-8")
        print(f"Saved parsed OMR output ({len(sheets)} sheet(s)) to {out_path}")
    else:
        print(rendered)
    return 0


def _cmd_grade(args: argparse.Namespace) -> int:
    answer_keys = load_answer_keys(args.keys)
    if not answer_keys:
        print(f"Error: No answer keys loaded from {args.keys}", file=sys.stderr)
        return 1

    cfg = _load_grading_config(args.config, non_strict_code=args.non_strict_code)
    files = _collect_inputs(args.inputs)
    if not files:
        print("Error: No input files found.", file=sys.stderr)
        return 1

    # Detect whether inputs are pre-extracted JSON/CSV or sheet images
    if len(files) == 1 and files[0].suffix.lower() == ".json":
        sheets = load_student_sheets_from_json(files[0])
        batch_result = grade_batch_sheets(sheets, answer_keys, config=cfg, max_workers=args.workers)
    elif len(files) == 1 and files[0].suffix.lower() == ".csv":
        sheets = load_student_sheets_from_csv(files[0])
        batch_result = grade_batch_sheets(sheets, answer_keys, config=cfg, max_workers=args.workers)
    else:
        template = _load_template(args.template)
        batch_result = grade_batch_images(
            files,
            answer_keys,
            template=template,
            config=cfg,
            max_workers=args.workers,
            enable_micro_alignment=not args.no_micro_align,
        )

    if args.output_json:
        export_batch_json(batch_result, args.output_json)
    if args.output_csv:
        export_batch_csv(batch_result, args.output_csv)

    if args.json_stdout:
        print(batch_result.to_json(indent=2))
    else:
        st = batch_result.statistics
        print(
            f"Graded {st.graded_count}/{st.total_sheets} sheet(s) in {st.total_elapsed_ms:.1f} ms "
            f"(failed={st.failed_count}, code_mismatch={st.exam_code_mismatch_count}, "
            f"warnings={st.warning_sheet_count})"
        )
        if st.graded_count > 0:
            print(
                f"Scores -> mean={st.mean_score:.2f}, median={st.median_score:.2f}, "
                f"min={st.min_score:.2f}, max={st.max_score:.2f}, std={st.std_dev:.2f}"
            )
        for item in batch_result.items:
            if item.error:
                print(f"  [{item.index}] {item.source}: ERROR {item.error}")
            elif item.report is not None:
                r = item.report
                print(
                    f"  [{item.index}] {Path(r.source_file).name if r.source_file else item.source} "
                    f"| code={r.student_exam_code or 'NONE'} ({r.exam_code_status}) "
                    f"| score={r.total_score}/{r.max_score} "
                    f"(P1={r.part1_score}, P2={r.part2_score}, P3={r.part3_score}) "
                    f"| ok={r.correct_count}, partial={r.partial_count}, wrong={r.incorrect_count}, "
                    f"blank={r.blank_count}, multi={r.multiple_count}, ambig={r.ambiguous_count}"
                )
                for w in r.warnings[:5]:
                    print(f"      WARN: {w}")
                if len(r.warnings) > 5:
                    print(f"      ... (+{len(r.warnings) - 5} more warnings)")
    return 0 if batch_result.statistics.failed_count == 0 else 2


def _cmd_validate_key(args: argparse.Namespace) -> int:
    keys = load_answer_keys(args.keys)
    if not keys:
        print(f"Error: No answer keys loaded from {args.keys}", file=sys.stderr)
        return 1
    has_issues = False
    for code, ak in sorted(keys.items()):
        issues = ak.validate(
            expected_part1=args.p1,
            expected_part2=args.p2,
            expected_part3=args.p3,
        )
        if issues:
            has_issues = True
            print(f"[INVALID] Exam code {code}:")
            for iss in issues:
                print(f"  - {iss}")
        else:
            print(
                f"[OK] Exam code {code}: "
                f"Part I={len(ak.part1)}, Part II={len(ak.part2)}, Part III={len(ak.part3)}"
            )
    return 1 if has_issues else 0


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="exam_grader",
        description="Automated OMR reader and grading CLI for Vietnamese GDPT 2025 answer sheets.",
    )
    sub = parser.add_subparsers(dest="command", required=True)

    p_parse = sub.add_parser("parse", help="Run OMR extraction on one or more answer sheet images.")
    p_parse.add_argument("inputs", nargs="+", help="Image file(s) or directory of sheet images.")
    p_parse.add_argument("--template", help="Optional path to custom template_config.json.")
    p_parse.add_argument("--output", "-o", help="Write parsed StudentSheet JSON to file.")
    p_parse.add_argument("--no-micro-align", action="store_true", help="Disable secondary-anchor micro-alignment.")
    p_parse.set_defaults(func=_cmd_parse)

    p_grade = sub.add_parser("grade", help="Grade answer sheet image(s) or JSON/CSV sheets.")
    p_grade.add_argument("inputs", nargs="+", help="Image file(s), directory, or a JSON/CSV sheets file.")
    p_grade.add_argument("--keys", "-k", required=True, help="Path to answer key JSON file.")
    p_grade.add_argument("--template", help="Optional path to custom template_config.json.")
    p_grade.add_argument("--config", help="Optional path to GradingConfig JSON file.")
    p_grade.add_argument("--output-json", help="Path to export detailed JSON report.")
    p_grade.add_argument("--output-csv", help="Path to export summary CSV report.")
    p_grade.add_argument("--workers", type=int, default=4, help="Parallel worker threads for batch grading.")
    p_grade.add_argument("--non-strict-code", action="store_true", help="Allow grading even if exam code mismatches.")
    p_grade.add_argument("--no-micro-align", action="store_true", help="Disable secondary-anchor micro-alignment.")
    p_grade.add_argument("--json-stdout", action="store_true", help="Print full JSON result to stdout.")
    p_grade.set_defaults(func=_cmd_grade)

    p_val = sub.add_parser("validate-key", help="Validate an answer key JSON file.")
    p_val.add_argument("keys", help="Path to answer key JSON file.")
    p_val.add_argument("--p1", type=int, default=None, help="Expected number of Part I questions.")
    p_val.add_argument("--p2", type=int, default=None, help="Expected number of Part II questions.")
    p_val.add_argument("--p3", type=int, default=None, help="Expected number of Part III questions.")
    p_val.set_defaults(func=_cmd_validate_key)

    return parser


def main(argv: Optional[Sequence[str]] = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    try:
        return int(args.func(args))
    except Exception as exc:
        print(f"Error: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
