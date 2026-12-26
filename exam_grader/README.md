# Hệ thống Chấm thi Trắc nghiệm Tự động OMR (GDPT 2025)

Hệ thống nhận dạng phiếu trả lời trắc nghiệm (**OMR**) và chấm điểm tự động cho mẫu phiếu thi **Chương trình GDPT 2025 (mẫu rọc phách)**, hỗ trợ đầy đủ **Mã đề thi (4 chữ số)**, **Phần I (40 câu A/B/C/D)**, **Phần II (8 câu Đúng/Sai × 4 ý a–d)** và **Phần III (6 câu trả lời ngắn gồm `-`, `,`, `0–9`)**.

- **Thuần Python + Pillow + NumPy** (không cần OpenCV/SciPy).
- **Tách biệt kiến trúc**: tầng đọc ảnh/dữ liệu (`omr_parser.py`) hoàn toàn độc lập với tầng tính điểm (`scorer.py`, thuần thư viện chuẩn + `Decimal`).
- **Độ chính xác & an toàn**: tự căn chỉnh phối cảnh bằng 4 mốc góc + 26 mốc neo phụ, chịu xoay nghiêng/bóng đổ, phát hiện tô đè (`MULTIPLE`) và tô mờ (`AMBIGUOUS`), làm tròn chính xác `Decimal` (`ROUND_HALF_UP`).

---

## 1. Cấu trúc thư mục

```text
exam_grader/
├── __init__.py                  # Export các model dữ liệu cốt lõi
├── schema.py                    # Dataclasses/Enums (TemplateSpec, AnswerKey, StudentSheet, GradingConfig, GradingReport)
├── template_config.json         # Tọa độ chuẩn hóa (u, v) của 30 mốc neo và 522 ô tô (vn_gdpt2025_roc_phach_v1)
├── template_schema.json         # JSON Schema (Draft 2020-12) kiểm định template_config.json
├── omr_parser.py                # Engine OMR (Pillow + NumPy) & bộ nạp JSON/CSV -> StudentSheet
├── scorer.py                    # Engine chấm điểm thuần stdlib (Decimal, ROUND_HALF_UP, lũy tiến Phần II)
├── batch.py                     # Chấm hàng loạt song song, thống kê lớp & xuất JSON/CSV
├── cli.py                       # Giao diện dòng lệnh: parse | grade | validate-key
├── requirements.txt             # Thư viện phụ thuộc (pillow, numpy, pytest)
├── README.md                    # Tài liệu hướng dẫn sử dụng
├── samples/
│   └── sample_answer_key.json   # File đáp án chuẩn mẫu cho Mã đề 1201 (cấu trúc Toán 2025)
└── tests/
    ├── synthetic_sheet.py       # Bộ sinh ảnh phiếu giả lập (xoay, méo phối cảnh, bóng đổ, tô đè/mờ)
    ├── test_schema.py           # Kiểm thử schema, tọa độ template & bộ nạp đáp án
    ├── test_scorer.py           # Kiểm thử logic chấm điểm, thang lũy tiến & trường hợp biên
    └── test_omr_and_e2e.py      # Kiểm thử OMR end-to-end, ảnh chụp thật, batch & CLI
```

---

## 2. Cài đặt

Yêu cầu **Python 3.9+**. Từ thư mục gốc dự án (`/Users/manh/test`), cài đặt các gói cần thiết:

```bash
pip install -r exam_grader/requirements.txt
```

Các gói phụ thuộc trong `requirements.txt`:
- `pillow` & `numpy`: xử lý ảnh OMR (`omr_parser.py`, `batch.py`).
- `pytest`: chạy bộ kiểm thử (tùy chọn; có thể dùng `unittest` có sẵn trong Python).

---

## 3. Chuẩn bị & nạp file đáp án chuẩn

Xem mẫu tại [`samples/sample_answer_key.json`](samples/sample_answer_key.json) (Mã đề `1201`: 12 câu Phần I × `0.25` + 4 câu Phần II × `1.00` + 6 câu Phần III × `0.50` = `10.00` điểm).

### Hỗ trợ 3 định dạng JSON đáp án

1. **Một mã đề đơn lẻ** (như `samples/sample_answer_key.json`):
   ```json
   {
     "exam_code": "1201",
     "part1": { "1": "D", "2": "C" },
     "part2": { "1": { "a": false, "b": true, "c": true, "d": false } },
     "part3": { "1": "2", "2": "17", "3": "-1,5" }
   }
   ```
2. **Danh sách nhiều mã đề**:
   ```json
   [
     { "exam_code": "1201", "part1": { ... }, "part2": { ... }, "part3": { ... } },
     { "exam_code": "1202", "part1": { ... }, "part2": { ... }, "part3": { ... } }
   ]
   ```
3. **Từ điển theo mã đề (`exam_codes`)**:
   ```json
   {
     "exam_codes": {
       "1201": { "part1": { ... }, "part2": { ... }, "part3": { ... } },
       "1202": { "part1": { ... }, "part2": { ... }, "part3": { ... } }
     }
   }
   ```

> **Lưu ý quy tắc đáp án**:
> - **Phần II**: chấp nhận `true`/`false` hoặc chuỗi `"Đúng"`/`"Sai"`, `"Đ"`/`"S"`, `1`/`0`. Mặc định chấm lũy tiến theo quy định Bộ GD&ĐT 2025: đúng `1 ý = 10%`, `2 ý = 25%`, `3 ý = 50%`, `4 ý = 100%` điểm tối đa câu.
> - **Phần III**: chuẩn hóa tương đương số học giữa dấu `,` và `.` (ví dụ `2,5` == `2.50`, `-1,5` == `-1.5`, `-0` == `0`), tối đa 4 ký tự khớp 4 cột tô trên phiếu.

### Kiểm tra tính hợp lệ file đáp án

```bash
python3 -m exam_grader.cli validate-key exam_grader/samples/sample_answer_key.json --p1 12 --p2 4 --p3 6
```

Kết quả mẫu:
```text
[OK] Exam code 1201: Part I=12, Part II=4, Part III=6
```

---

## 4. Sử dụng CLI

Tất cả lệnh chạy từ thư mục gốc chứa gói `exam_grader/`.

### 4.1. Chấm một phiếu ảnh đơn lẻ

```bash
python3 -m exam_grader.cli grade /duong/dan/phieu_thi.jpg \
  --keys exam_grader/samples/sample_answer_key.json
```

Kết quả chạy thực tế trên ảnh chụp phiếu GDPT 2025 (Mã đề `1201`):
```text
Graded 1/1 sheet(s) in 159.1 ms (failed=0, code_mismatch=0, warnings=0)
Scores -> mean=8.50, median=8.50, min=8.50, max=8.50, std=0.00
  [0] media_1798280406788_ff89cf01.jpg | code=1201 (MATCHED) | score=8.50/10.00 (P1=3.00, P2=4.00, P3=1.50) | ok=19, partial=0, wrong=0, blank=3, multi=0, ambig=0
```

### 4.2. Chấm hàng loạt thư mục ảnh và xuất báo cáo JSON / CSV

```bash
python3 -m exam_grader.cli grade ./thu_muc_phieu_thi/ \
  --keys exam_grader/samples/sample_answer_key.json \
  --workers 4 \
  --output-json ./ket_qua/bao_cao.json \
  --output-csv ./ket_qua/bang_diem.csv
```

- File CSV xuất với encoding `utf-8-sig` để mở trực tiếp bằng Excel không lỗi tiếng Việt.
- Khi có phiếu bị hỏng ảnh hoặc lệch mã đề, hệ thống cô lập lỗi từng phiếu và vẫn chấm trọn vẹn các phiếu còn lại theo đúng thứ tự đầu vào.

### 4.3. Chỉ chạy OMR đọc đáp án (chưa chấm điểm)

```bash
python3 -m exam_grader.cli parse /duong/dan/phieu_thi.jpg -o ./ket_qua/omr_sheet.json
```

### 4.4. Chấm trực tiếp từ dữ liệu có cấu trúc (JSON hoặc CSV)

```bash
python3 -m exam_grader.cli grade ./ket_qua/omr_sheet.json \
  --keys exam_grader/samples/sample_answer_key.json \
  --output-csv ./ket_qua/bang_diem.csv
```

### 4.5. Tùy biến thang điểm bằng file `GradingConfig` JSON

Tạo file cấu hình (ví dụ `grading_config.json`):
```json
{
  "part1_points_per_question": 0.25,
  "part2_max_points_per_question": 1.0,
  "part2_scoring_mode": "progressive",
  "part3_points_per_question": 0.5,
  "rounding_digits": 2,
  "part3_numeric_tolerance": 0,
  "strict_exam_code_match": true
}
```

Truyền vào CLI:
```bash
python3 -m exam_grader.cli grade ./thu_muc_phieu_thi/ \
  --keys exam_grader/samples/sample_answer_key.json \
  --config grading_config.json
```

Các cờ CLI hữu ích khác của `grade`:
- `--non-strict-code`: cho phép chấm dù mã đề lệch/thiếu (với file đáp án 1 mã đề sẽ tự dùng mã đề đó và vẫn gắn cảnh báo `MISMATCH`/`MISSING_STUDENT_CODE`).
- `--no-micro-align`: tắt bước vi căn chỉnh 26 mốc phụ (chỉ dùng 4 góc ngoài).
- `--json-stdout`: in toàn bộ báo cáo JSON chi tiết ra `stdout`.

---

## 5. Sử dụng nhanh bằng Python API

```python
from exam_grader.batch import grade_batch_images
from exam_grader.omr_parser import parse_sheet_image
from exam_grader.schema import GradingConfig, load_answer_keys
from exam_grader.scorer import grade_sheet_with_keys

keys = load_answer_keys("exam_grader/samples/sample_answer_key.json")

# Chấm 1 ảnh
sheet = parse_sheet_image("/duong/dan/phieu_thi.jpg", student_id="X07")
report = grade_sheet_with_keys(sheet, keys, config=GradingConfig())
print(report.student_exam_code, report.total_score, report.max_score)

# Chấm hàng loạt song song
batch = grade_batch_images(["phieu_1.jpg", "phieu_2.jpg"], keys, max_workers=4)
batch.write_json("ket_qua.json")
batch.write_csv("bang_diem.csv")
```

---

## 6. Chạy bộ Unit Test

### Bằng `unittest` (có sẵn trong Python, không cần cài thêm)

```bash
python3 -m unittest discover -s exam_grader/tests -v
```

### Bằng `pytest` (sau khi cài `requirements.txt`)

```bash
pytest exam_grader/tests -v
```

Bộ kiểm thử gồm **45 test cases** bao phủ:
- Kiểm định `TemplateSpec` (522 ô tô, 30 mốc neo) & `template_schema.json`.
- Chấm điểm `Decimal` + `ROUND_HALF_UP`, đủ 5 bậc lũy tiến Phần II, tương đương số học Phần III, tô đè (`MULTIPLE`), tô mờ (`AMBIGUOUS`), bỏ trống, lệch/thiếu mã đề.
- Stress test OMR với xoay nghiêng (`±8°`), méo phối cảnh trapezoid, đổ bóng gradient, nhiễu/mờ, đối chiếu chéo ảnh chụp thật (độ chính xác 100%), xử lý hàng loạt song song và CLI.
