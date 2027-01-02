import test from 'node:test';
import assert from 'node:assert/strict';
import {
  EXAM_CODE_COLS_U,
  EXAM_CODE_RADIUS_U,
  EXAM_CODE_ROWS_V,
  FIDUCIAL_MARKERS,
  PART1_BLOCK_COLS_U,
  PART1_RADIUS_U,
  PART1_ROWS_V,
  PART2_QUESTION_COLS_U,
  PART2_RADIUS_U,
  PART2_ROWS_V,
  PART3_QUESTION_COLS_U,
  PART3_RADIUS_U,
  PART3_ROW_SYMBOLS,
  PART3_ROWS_V,
  SBD_COLS_U,
  SBD_RADIUS_U,
  SBD_ROWS_V,
  WARP_HEIGHT,
  WARP_WIDTH,
  getAllTemplateBubbles,
} from './template';
import { applyHomography, computeRectToQuadHomography } from './homography';
import {
  buildGradesCsv,
  computeExamStats,
  getPart2ProgressiveRatio,
  gradeSheet,
  isPart3Equal,
  parsePart1QuickInput,
  splitPart3ToColumns,
} from './scoring';
import { detectFiducialCorners, warpAndScanSheetRgba } from './detector';
import { mergeBatchIntoPapers } from './batch';
import {
  buildExamWorkbook,
  lookupRosterName,
  normalizeSbd,
  sanitizeSpreadsheetCell,
} from '../utils/excelExport';
import {
  auditExamPapers,
  buildUpdatedPaperWithRegrade,
  computeRosterProgress,
  countAnswerDiffs,
  parseRosterText,
} from '../utils/rosterUtils';
import { createEmptyAnswerKey } from '../data/presets';
import { parseAnswerKeysFromPdfPages } from './pdfAnswerParser';
import { mergeExamsLocalAndCloud } from '../utils/cloudMerge';
import { detectAndScanSheetAsync } from './omrWorkerClient';
import {
  BUILT_IN_CV1239_TEMPLATE_ID,
  type AnswerKey,
  type Exam,
  type ExamConfig,
  type GradedPaper,
  type Part1Choice,
  type Part2Choice,
} from '../types/exam';

test('CV 1239 template defines all 602 official bubbles within normalized bounds', () => {
  const bubbles = getAllTemplateBubbles();
  assert.equal(bubbles.length, 602);
  assert.equal(bubbles.filter((b) => b.section === 'SBD').length, 80);
  assert.equal(bubbles.filter((b) => b.section === 'CODE').length, 40);
  assert.equal(bubbles.filter((b) => b.section === 'P1').length, 160);
  assert.equal(bubbles.filter((b) => b.section === 'P2').length, 64);
  assert.equal(bubbles.filter((b) => b.section === 'P3').length, 258);

  for (const b of bubbles) {
    assert.ok(b.u > 0 && b.u < 1, `u out of bounds for ${b.key}: ${b.u}`);
    assert.ok(b.v > 0 && b.v < 1, `v out of bounds for ${b.key}: ${b.v}`);
  }
});

test('Projective homography maps rectangle corners to perspective-skewed quad exactly', () => {
  const quad = {
    tl: { x: 112.5, y: 84.2 },
    tr: { x: 938.1, y: 109.7 },
    br: { x: 965.4, y: 1388.3 },
    bl: { x: 79.8, y: 1352.6 },
  };
  const H = computeRectToQuadHomography(WARP_WIDTH, WARP_HEIGHT, quad);

  const check = (dx: number, dy: number, expected: { x: number; y: number }) => {
    const p = applyHomography(H, dx, dy);
    assert.ok(Math.abs(p.x - expected.x) < 1e-4, `x mismatch: ${p.x} vs ${expected.x}`);
    assert.ok(Math.abs(p.y - expected.y) < 1e-4, `y mismatch: ${p.y} vs ${expected.y}`);
  };

  check(0, 0, quad.tl);
  check(WARP_WIDTH, 0, quad.tr);
  check(WARP_WIDTH, WARP_HEIGHT, quad.br);
  check(0, WARP_HEIGHT, quad.bl);
});

test('Official Bộ GD 2025 scoring rules for Phần I, II (progressive), III (numeric), IV', () => {
  assert.equal(getPart2ProgressiveRatio(0), 0);
  assert.equal(getPart2ProgressiveRatio(1), 0.1);
  assert.equal(getPart2ProgressiveRatio(2), 0.25);
  assert.equal(getPart2ProgressiveRatio(3), 0.5);
  assert.equal(getPart2ProgressiveRatio(4), 1.0);

  assert.equal(isPart3Equal('2,5', '2,50'), true);
  assert.equal(isPart3Equal('-1,5', '-1.5'), true);
  assert.equal(isPart3Equal('0,25', '.25'), false);
  assert.equal(isPart3Equal('125', '125'), true);
  assert.equal(isPart3Equal('', '125'), false);

  const config: ExamConfig = {
    part1Count: 4,
    part1PointsPerQ: 0.25,
    part2Count: 4,
    part2MaxPointsPerQ: 1.0,
    part3Count: 2,
    part3PointsPerQ: 0.5,
    includePart4Essay: true,
    part4MaxPoints: 2.0,
  };

  const key: AnswerKey = {
    code: '0101',
    part1: { 1: 'A', 2: 'B', 3: 'C', 4: 'D' },
    part2: {
      1: { a: 'D', b: 'S', c: 'D', d: 'S' },
      2: { a: 'D', b: 'D', c: 'S', d: 'S' },
      3: { a: 'S', b: 'S', c: 'D', d: 'D' },
      4: { a: 'D', b: 'S', c: 'S', d: 'D' },
    },
    part3: { 1: '-2,5', 2: '108' },
  };

  const breakdown = gradeSheet(
    {
      sbd: '24010589',
      sbdDigits: ['2', '4', '0', '1', '0', '5', '8', '9'],
      examCode: '0101',
      examCodeDigits: ['0', '1', '0', '1'],
      part1: { 1: 'A', 2: 'B', 3: 'MULTI', 4: null }, // 2/4 -> 0.5
      part2: {
        1: { a: 'D', b: 'S', c: 'D', d: 'S' }, // 4/4 -> 1.00
        2: { a: 'D', b: 'D', c: 'S', d: 'D' }, // 3/4 -> 0.50
        3: { a: 'S', b: 'S', c: 'S', d: 'S' }, // 2/4 -> 0.25
        4: { a: 'D', b: 'D', c: 'D', d: 'S' }, // 1/4 -> 0.10
      },
      part3: { 1: '-2,5', 2: '109' }, // 1/2 -> 0.50
      part3Columns: {},
      warnings: [],
      averageConfidence: 0.96,
    },
    key,
    config,
    1.75
  );

  assert.equal(breakdown.part1Score, 0.5);
  assert.equal(breakdown.part2Score, 1.85);
  assert.equal(breakdown.part3Score, 0.5);
  assert.equal(breakdown.part4Score, 1.75);
  assert.equal(breakdown.totalScore, 4.6);
  assert.equal(breakdown.totalMax, 8.0);
});

test('End-to-end RGBA fiducial detection + homography warp + 602-bubble OMR scanner', () => {
  // Render a clean synthetic CV 1239 sheet directly into an RGBA buffer in Node
  const imgW = 900;
  const imgH = 1300;
  const padX = 75;
  const padY = 65;
  const fidW = imgW - padX * 2;
  const fidH = Math.round(fidW * (WARP_HEIGHT / WARP_WIDTH));

  const buf = new Uint8ClampedArray(imgW * imgH * 4);
  // Fill warm white paper background with slight vertical lighting gradient
  for (let y = 0; y < imgH; y++) {
    const shade = Math.round(248 - (y / imgH) * 18);
    for (let x = 0; x < imgW; x++) {
      const idx = (y * imgW + x) * 4;
      buf[idx] = shade;
      buf[idx + 1] = shade;
      buf[idx + 2] = shade - 2;
      buf[idx + 3] = 255;
    }
  }

  const fillRect = (cx: number, cy: number, halfW: number, halfH: number, val: number) => {
    const x0 = Math.max(0, Math.floor(cx - halfW));
    const x1 = Math.min(imgW - 1, Math.ceil(cx + halfW));
    const y0 = Math.max(0, Math.floor(cy - halfH));
    const y1 = Math.min(imgH - 1, Math.ceil(cy + halfH));
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const p = (y * imgW + x) * 4;
        buf[p] = val;
        buf[p + 1] = val;
        buf[p + 2] = val;
      }
    }
  };

  const fillCircle = (cx: number, cy: number, r: number, val: number) => {
    const x0 = Math.max(0, Math.floor(cx - r));
    const x1 = Math.min(imgW - 1, Math.ceil(cx + r));
    const y0 = Math.max(0, Math.floor(cy - r));
    const y1 = Math.min(imgH - 1, Math.ceil(cy + r));
    const r2 = r * r;
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const dx = x - cx;
        const dy = y - cy;
        if (dx * dx + dy * dy <= r2) {
          const p = (y * imgW + x) * 4;
          buf[p] = val;
          buf[p + 1] = val;
          buf[p + 2] = val;
        }
      }
    }
  };

  const px = (u: number) => padX + u * fidW;
  const py = (v: number) => padY + v * fidH;

  // Draw all 10 black fiducial squares
  const fidHalf = (fidW * (107.4 / 5550.3)) / 2;
  for (const m of FIDUCIAL_MARKERS) {
    fillRect(px(m.u), py(m.v), fidHalf, fidHalf, 16);
  }

  // Fill SBD: 24010589
  const targetSbd = '24010589';
  for (let c = 0; c < 8; c++) {
    const d = Number(targetSbd[c]);
    fillCircle(px(SBD_COLS_U[c]), py(SBD_ROWS_V[d]), SBD_RADIUS_U * fidW, 38);
  }

  // Fill Mã đề: 0102
  const targetCode = '0102';
  for (let c = 0; c < 4; c++) {
    const d = Number(targetCode[c]);
    fillCircle(px(EXAM_CODE_COLS_U[c]), py(EXAM_CODE_ROWS_V[d]), EXAM_CODE_RADIUS_U * fidW, 38);
  }

  // Fill Phần I (12 questions)
  const targetP1: Part1Choice[] = ['A', 'C', 'B', 'D', 'A', 'B', 'C', 'D', 'D', 'A', 'B', 'C'];
  const opts: Part1Choice[] = ['A', 'B', 'C', 'D'];
  for (let q = 1; q <= 12; q++) {
    const block = Math.floor((q - 1) / 10);
    const row = (q - 1) % 10;
    const oi = opts.indexOf(targetP1[q - 1]);
    fillCircle(px(PART1_BLOCK_COLS_U[block][oi]), py(PART1_ROWS_V[row]), PART1_RADIUS_U * fidW, 38);
  }

  // Fill Phần II (4 questions)
  const targetP2: Record<number, Record<'a' | 'b' | 'c' | 'd', Part2Choice>> = {
    1: { a: 'D', b: 'S', c: 'D', d: 'S' },
    2: { a: 'S', b: 'D', c: 'D', d: 'S' },
    3: { a: 'D', b: 'D', c: 'S', d: 'D' },
    4: { a: 'S', b: 'S', c: 'D', d: 'D' },
  };
  const subs = ['a', 'b', 'c', 'd'] as const;
  for (let q = 1; q <= 4; q++) {
    const cols = PART2_QUESTION_COLS_U[q - 1];
    subs.forEach((sk, si) => {
      const colIdx = targetP2[q][sk] === 'D' ? 0 : 1;
      fillCircle(px(cols[colIdx]), py(PART2_ROWS_V[si]), PART2_RADIUS_U * fidW, 38);
    });
  }

  // Fill Phần III (6 questions)
  const targetP3: Record<number, string> = {
    1: '-1,5',
    2: '24,5',
    3: '108',
    4: '0,25',
    5: '-7',
    6: '3,14',
  };
  for (let q = 1; q <= 6; q++) {
    const cols = PART3_QUESTION_COLS_U[q - 1];
    const chars = splitPart3ToColumns(targetP3[q]);
    chars.forEach((ch, ci) => {
      if (!ch) return;
      const rIdx = PART3_ROW_SYMBOLS.indexOf(ch as (typeof PART3_ROW_SYMBOLS)[number]);
      fillCircle(px(cols[ci]), py(PART3_ROWS_V[rIdx]), PART3_RADIUS_U * fidW, 38);
    });
  }

  // Step 1: Auto-detect 4 corner fiducials
  const cornerRes = detectFiducialCorners(buf, imgW, imgH);
  assert.equal(cornerRes.autoDetected, true);
  assert.equal(cornerRes.foundCount, 4);
  assert.ok(Math.abs(cornerRes.quad.tl.x - px(0)) < 5, `TL x off: ${cornerRes.quad.tl.x} vs ${px(0)}`);
  assert.ok(Math.abs(cornerRes.quad.br.y - py(1)) < 5, `BR y off: ${cornerRes.quad.br.y} vs ${py(1)}`);

  // Step 2: Warp + Scan
  const config: ExamConfig = {
    part1Count: 12,
    part1PointsPerQ: 0.25,
    part2Count: 4,
    part2MaxPointsPerQ: 1.0,
    part3Count: 6,
    part3PointsPerQ: 0.5,
    includePart4Essay: false,
    part4MaxPoints: 0,
  };
  const { detected } = warpAndScanSheetRgba(buf, imgW, imgH, cornerRes.quad, config);

  assert.equal(detected.sbd, targetSbd);
  assert.equal(detected.examCode, targetCode);
  for (let q = 1; q <= 12; q++) {
    assert.equal(detected.part1[q], targetP1[q - 1], `P1 Q${q} mismatch`);
  }
  for (let q = 1; q <= 4; q++) {
    for (const sk of subs) {
      assert.equal(detected.part2[q][sk], targetP2[q][sk], `P2 Q${q}${sk} mismatch`);
    }
  }
  for (let q = 1; q <= 6; q++) {
    assert.equal(detected.part3[q], targetP3[q], `P3 Q${q} mismatch`);
  }
});

test('Quick-paste parser and CSV export handle Vietnamese data cleanly', () => {
  const parsedSeq = parsePart1QuickInput('A B C D D C B A', 8);
  assert.equal(parsedSeq[1], 'A');
  assert.equal(parsedSeq[4], 'D');
  assert.equal(parsedSeq[8], 'A');

  const parsedNum = parsePart1QuickInput('1.C 2.A 10.D 12.B', 12);
  assert.equal(parsedNum[1], 'C');
  assert.equal(parsedNum[10], 'D');
  assert.equal(parsedNum[12], 'B');

  const dummyExam: Exam = {
    id: 'ex-1',
    name: 'Toán 12',
    subject: 'Toán học',
    date: '2026-05-15',
    presetId: 'toan-2025',
    config: {
      part1Count: 12,
      part1PointsPerQ: 0.25,
      part2Count: 4,
      part2MaxPointsPerQ: 1,
      part3Count: 6,
      part3PointsPerQ: 0.5,
      includePart4Essay: false,
      part4MaxPoints: 0,
    },
    answerKeys: [],
    papers: [],
  };

  const statsEmpty = computeExamStats([]);
  assert.equal(statsEmpty.count, 0);
  const csv = buildGradesCsv(dummyExam);
  assert.ok(csv.startsWith('\uFEFFSTT,Số báo danh'));
});

test('Frame-free detector handles off-center, zoomed-out, 11-deg tilted & heavily shadowed CV 1239 photo', () => {
  // Create a 1100x1500 desk image where the CV 1239 sheet is shifted right-down, scaled to 68%,
  // tilted 11 degrees, with a strong shadow darkening the top-left corner by 75 luma levels!
  const imgW = 1100;
  const imgH = 1500;
  const buf = new Uint8ClampedArray(imgW * imgH * 4);

  // Darkish gray desk background
  for (let i = 0; i < imgW * imgH; i++) {
    const p = i * 4;
    buf[p] = 172;
    buf[p + 1] = 178;
    buf[p + 2] = 186;
    buf[p + 3] = 255;
  }

  // Sheet placement: shifted off-center + tilted + perspective keystone
  const sheetW = 600;
  const sheetH = Math.round(sheetW * (WARP_HEIGHT / WARP_WIDTH)); // 866
  const cx = 610; // noticeably shifted right!
  const cy = 805; // noticeably shifted down!
  const angle = (11 * Math.PI) / 180;
  const ca = Math.cos(angle);
  const sa = Math.sin(angle);

  const mapSheetPt = (u: number, v: number) => {
    // Add slight perspective keystone (top narrower by 6%)
    const keystone = 1 - 0.06 * (1 - v);
    const lx = (u - 0.5) * sheetW * keystone;
    const ly = (v - 0.5) * sheetH;
    return {
      x: cx + lx * ca - ly * sa,
      y: cy + lx * sa + ly * ca,
    };
  };

  // Paint white paper rectangle (expanded slightly beyond fiducials) with strong shadow gradient
  const paperTL = mapSheetPt(-0.04, -0.03);
  const paperTR = mapSheetPt(1.04, -0.03);
  const paperBR = mapSheetPt(1.04, 1.03);
  const paperBL = mapSheetPt(-0.04, 1.03);
  const invH = computeRectToQuadHomography(1, 1, {
    tl: paperTL,
    tr: paperTR,
    br: paperBR,
    bl: paperBL,
  });
  // Sample paper pixels by splatting a dense grid
  for (let py = 0; py < imgH; py++) {
    for (let px = 0; px < imgW; px++) {
      // Quick point-in-rotated-paper test using inverse rotation
      const dx = px - cx;
      const dy = py - cy;
      const lx = dx * ca + dy * sa;
      const ly = -dx * sa + dy * ca;
      if (Math.abs(lx) <= sheetW * 0.54 && Math.abs(ly) <= sheetH * 0.53) {
        // Uneven shadow: dark at top-left (170), bright at bottom-right (248)
        const shadow = Math.round(170 + ((px / imgW + py / imgH) * 0.5) * 78);
        const p = (py * imgW + px) * 4;
        buf[p] = shadow;
        buf[p + 1] = shadow;
        buf[p + 2] = shadow;
      }
    }
  }
  void invH;

  const paintDarkDisk = (x: number, y: number, r: number, darkVal = 24) => {
    const x0 = Math.max(0, Math.floor(x - r));
    const x1 = Math.min(imgW - 1, Math.ceil(x + r));
    const y0 = Math.max(0, Math.floor(y - r));
    const y1 = Math.min(imgH - 1, Math.ceil(y + r));
    for (let yy = y0; yy <= y1; yy++) {
      for (let xx = x0; xx <= x1; xx++) {
        if ((xx - x) ** 2 + (yy - y) ** 2 <= r * r) {
          const p = (yy * imgW + xx) * 4;
          buf[p] = darkVal;
          buf[p + 1] = darkVal;
          buf[p + 2] = darkVal;
        }
      }
    }
  };

  const paintRotatedSquare = (u: number, v: number, halfSide: number) => {
    const center = mapSheetPt(u, v);
    const pad = Math.ceil(halfSide * 1.5);
    for (let yy = Math.floor(center.y - pad); yy <= Math.ceil(center.y + pad); yy++) {
      if (yy < 0 || yy >= imgH) continue;
      for (let xx = Math.floor(center.x - pad); xx <= Math.ceil(center.x + pad); xx++) {
        if (xx < 0 || xx >= imgW) continue;
        const dx = xx - center.x;
        const dy = yy - center.y;
        const rx = Math.abs(dx * ca + dy * sa);
        const ry = Math.abs(-dx * sa + dy * ca);
        if (rx <= halfSide && ry <= halfSide) {
          const p = (yy * imgW + xx) * 4;
          buf[p] = 18;
          buf[p + 1] = 18;
          buf[p + 2] = 18;
        }
      }
    }
  };

  // Paint all 10 fiducial black squares
  const fidHalf = (sheetW * (107.4 / 5550.3)) * 0.5;
  for (const m of FIDUCIAL_MARKERS) {
    paintRotatedSquare(m.u, m.v, fidHalf);
  }

  // Fill SBD: 25089143, Mã đề: 0101, Phần I Q1..4 = A, C, B, D
  const targetSbd = '25089143';
  for (let c = 0; c < 8; c++) {
    const pt = mapSheetPt(SBD_COLS_U[c], SBD_ROWS_V[Number(targetSbd[c])]);
    paintDarkDisk(pt.x, pt.y, SBD_RADIUS_U * sheetW, 32);
  }
  const targetCode = '0101';
  for (let c = 0; c < 4; c++) {
    const pt = mapSheetPt(EXAM_CODE_COLS_U[c], EXAM_CODE_ROWS_V[Number(targetCode[c])]);
    paintDarkDisk(pt.x, pt.y, EXAM_CODE_RADIUS_U * sheetW, 32);
  }
  const opts: Part1Choice[] = ['A', 'B', 'C', 'D'];
  const p1Ans: Part1Choice[] = ['A', 'C', 'B', 'D'];
  for (let q = 1; q <= 4; q++) {
    const pt = mapSheetPt(PART1_BLOCK_COLS_U[0][opts.indexOf(p1Ans[q - 1])], PART1_ROWS_V[q - 1]);
    paintDarkDisk(pt.x, pt.y, PART1_RADIUS_U * sheetW, 32);
  }

  // Run upgraded frame-free detector!
  const cornerRes = detectFiducialCorners(buf, imgW, imgH);
  assert.equal(cornerRes.autoDetected, true, 'Should auto-detect shifted/tilted/shadowed sheet');
  assert.ok(cornerRes.verifiedInnerMarkers >= 4, `Expected >=4 verified inner markers, got ${cornerRes.verifiedInnerMarkers}`);
  assert.equal(cornerRes.wasRotated180, false);

  const config: ExamConfig = {
    part1Count: 4,
    part1PointsPerQ: 0.25,
    part2Count: 0,
    part2MaxPointsPerQ: 1,
    part3Count: 0,
    part3PointsPerQ: 0,
    includePart4Essay: false,
    part4MaxPoints: 0,
  };
  const { detected } = warpAndScanSheetRgba(buf, imgW, imgH, cornerRes.quad, config);
  assert.equal(detected.sbd, targetSbd);
  assert.equal(detected.examCode, targetCode);
  assert.equal(detected.part1[1], 'A');
  assert.equal(detected.part1[2], 'C');
  assert.equal(detected.part1[3], 'B');
  assert.equal(detected.part1[4], 'D');
});

test('Auto-detects 180-degree upside-down sheet and flips homography orientation automatically', () => {
  const imgW = 900;
  const imgH = 1300;
  const padX = 75;
  const padY = 65;
  const fidW = imgW - padX * 2;
  const fidH = Math.round(fidW * (WARP_HEIGHT / WARP_WIDTH));
  const buf = new Uint8ClampedArray(imgW * imgH * 4);
  buf.fill(245);

  const pxUpsideDown = (u: number) => padX + (1 - u) * fidW;
  const pyUpsideDown = (v: number) => padY + (1 - v) * fidH;

  const paintRect = (cx: number, cy: number, hw: number, hh: number) => {
    for (let y = Math.max(0, Math.floor(cy - hh)); y <= Math.min(imgH - 1, Math.ceil(cy + hh)); y++) {
      for (let x = Math.max(0, Math.floor(cx - hw)); x <= Math.min(imgW - 1, Math.ceil(cx + hw)); x++) {
        const p = (y * imgW + x) * 4;
        buf[p] = 16;
        buf[p + 1] = 16;
        buf[p + 2] = 16;
      }
    }
  };

  const paintDisk = (cx: number, cy: number, r: number) => {
    for (let y = Math.max(0, Math.floor(cy - r)); y <= Math.min(imgH - 1, Math.ceil(cy + r)); y++) {
      for (let x = Math.max(0, Math.floor(cx - r)); x <= Math.min(imgW - 1, Math.ceil(cx + r)); x++) {
        if ((x - cx) ** 2 + (y - cy) ** 2 <= r * r) {
          const p = (y * imgW + x) * 4;
          buf[p] = 28;
          buf[p + 1] = 28;
          buf[p + 2] = 28;
        }
      }
    }
  };

  const fidHalf = (fidW * (107.4 / 5550.3)) * 0.5;
  for (const m of FIDUCIAL_MARKERS) {
    paintRect(pxUpsideDown(m.u), pyUpsideDown(m.v), fidHalf, fidHalf);
  }
  // Draw upside-down timing bars (now on bottom-left!)
  for (let i = 0; i < 10; i++) {
    paintRect(pxUpsideDown(0.995), pyUpsideDown(0.06 + i * 0.024), 7, 3);
  }

  const sbd = '25019876';
  for (let c = 0; c < 8; c++) {
    paintDisk(pxUpsideDown(SBD_COLS_U[c]), pyUpsideDown(SBD_ROWS_V[Number(sbd[c])]), SBD_RADIUS_U * fidW);
  }
  const code = '0204';
  for (let c = 0; c < 4; c++) {
    paintDisk(pxUpsideDown(EXAM_CODE_COLS_U[c]), pyUpsideDown(EXAM_CODE_ROWS_V[Number(code[c])]), EXAM_CODE_RADIUS_U * fidW);
  }

  const res = detectFiducialCorners(buf, imgW, imgH);
  assert.equal(res.autoDetected, true);
  assert.equal(res.wasRotated180, true, 'Should detect sheet is upside down (180 degrees)');

  const { detected } = warpAndScanSheetRgba(buf, imgW, imgH, res.quad, {
    part1Count: 4,
    part1PointsPerQ: 0.25,
    part2Count: 0,
    part2MaxPointsPerQ: 1,
    part3Count: 0,
    part3PointsPerQ: 0,
    includePart4Essay: false,
    part4MaxPoints: 0,
  });
  assert.equal(detected.sbd, sbd);
  assert.equal(detected.examCode, code);
});

test('Excel utilities sanitize formula injection, match Vietnamese roster SBDs, and build 3-sheet workbook', async () => {
  assert.equal(normalizeSbd(' 0240-10301 '), '024010301');
  assert.equal(sanitizeSpreadsheetCell('=CMD|"/C calc"!A0'), "'=CMD|\"/C calc\"!A0");
  assert.equal(sanitizeSpreadsheetCell('+SUM(A1:A5)'), "'+SUM(A1:A5)");
  assert.equal(sanitizeSpreadsheetCell('Nguyễn Gia Bảo'), 'Nguyễn Gia Bảo');

  const roster: Record<string, string> = {
    '24010301': 'Nguyễn Gia Bảo',
    '001234': 'Trần Ngọc Diệp',
  };
  assert.equal(lookupRosterName(roster, '24010301'), 'Nguyễn Gia Bảo');
  assert.equal(lookupRosterName(roster, '00001234'), 'Trần Ngọc Diệp');
  assert.equal(lookupRosterName(roster, '99999999'), null);

  const config: ExamConfig = {
    part1Count: 2,
    part1PointsPerQ: 0.5,
    part2Count: 1,
    part2MaxPointsPerQ: 1.0,
    part3Count: 1,
    part3PointsPerQ: 1.0,
    includePart4Essay: false,
    part4MaxPoints: 0,
  };
  const key: AnswerKey = {
    code: '0101',
    part1: { 1: 'A', 2: 'B' },
    part2: { 1: { a: 'D', b: 'S', c: 'D', d: 'S' } },
    part3: { 1: '2,5' },
  };
  const detected = {
    sbd: '24010301',
    sbdDigits: ['2', '4', '0', '1', '0', '3', '0', '1'],
    examCode: '0101',
    examCodeDigits: ['0', '1', '0', '1'],
    part1: { 1: 'A' as const, 2: 'C' as const },
    part2: { 1: { a: 'D' as const, b: 'S' as const, c: 'D' as const, d: 'S' as const } },
    part3: { 1: '2,5' },
    part3Columns: { 1: ['2', ',', '5', null] },
    warnings: [],
    averageConfidence: 0.98,
  };
  const paper1: GradedPaper = {
    id: 'p1',
    examId: 'ex-wb',
    sbd: '24010301',
    studentName: '=Nguyễn Gia Bảo',
    studentNameSource: 'roster',
    examCode: '0101',
    scannedAt: '2026-05-15T08:00:00.000Z',
    detected,
    part4Score: 0,
    breakdown: gradeSheet(detected, key, config, 0),
  };
  const paper1Updated: GradedPaper = {
    ...paper1,
    id: 'p1-new',
    studentName: 'Nguyễn Gia Bảo',
  };

  // Batch merge overwrite vs keepBoth
  const overwritten = mergeBatchIntoPapers([paper1], [paper1Updated], 'overwrite');
  assert.equal(overwritten.length, 1);
  assert.equal(overwritten[0].id, 'p1-new');

  const keptBoth = mergeBatchIntoPapers([paper1], [paper1Updated], 'keepBoth');
  assert.equal(keptBoth.length, 2);

  const exam: Exam = {
    id: 'ex-wb',
    name: 'Thi thử Toán 12',
    subject: 'Toán học',
    date: '2026-05-15',
    presetId: 'toan-2025',
    config,
    answerKeys: [key],
    papers: [paper1],
  };

  const wb = await buildExamWorkbook(exam);
  assert.deepEqual(wb.SheetNames, ['Bảng điểm', 'Chi tiết câu', 'Thống kê']);
  // Verify formula-like name was neutralized in Sheet 1
  const sheet1 = wb.Sheets['Bảng điểm'];
  const sheet1Values = Object.values(sheet1).map((cell) =>
    cell && typeof cell === 'object' && 'v' in cell ? cell.v : null
  );
  assert.ok(sheet1Values.includes("'=Nguyễn Gia Bảo"));
});

test('Full-resolution sub-pixel corner lock achieves < 1.0px precision on 1400x2000 photo', () => {
  const imgW = 1400;
  const imgH = 2000;
  const buf = new Uint8ClampedArray(imgW * imgH * 4);
  buf.fill(244);

  const sheetW = 940;
  const sheetH = Math.round(sheetW * (WARP_HEIGHT / WARP_WIDTH));
  const originX = 213.4; // deliberately non-integer sub-pixel offset
  const originY = 278.6;
  const px = (u: number) => originX + u * sheetW;
  const py = (v: number) => originY + v * sheetH;

  const paintSquare = (cx: number, cy: number, half: number, val = 16) => {
    for (let y = Math.floor(cy - half); y <= Math.ceil(cy + half); y++) {
      if (y < 0 || y >= imgH) continue;
      for (let x = Math.floor(cx - half); x <= Math.ceil(cx + half); x++) {
        if (x < 0 || x >= imgW) continue;
        const p = (y * imgW + x) * 4;
        buf[p] = val;
        buf[p + 1] = val;
        buf[p + 2] = val;
      }
    }
  };

  const fidHalf = (sheetW * (107.4 / 5550.3)) * 0.5;
  for (const m of FIDUCIAL_MARKERS) {
    paintSquare(px(m.u), py(m.v), fidHalf);
  }

  const res = detectFiducialCorners(buf, imgW, imgH);
  assert.equal(res.autoDetected, true);
  assert.equal(res.refinedCornersCount, 4, 'All 4 outer black squares should lock at full resolution');
  assert.equal(res.verifiedInnerMarkers, 6);

  const errTL = Math.hypot(res.quad.tl.x - px(0), res.quad.tl.y - py(0));
  const errTR = Math.hypot(res.quad.tr.x - px(1), res.quad.tr.y - py(0));
  const errBR = Math.hypot(res.quad.br.x - px(1), res.quad.br.y - py(1));
  const errBL = Math.hypot(res.quad.bl.x - px(0), res.quad.bl.y - py(1));

  assert.ok(errTL < 1.0, `TL sub-pixel error too large: ${errTL.toFixed(2)}px`);
  assert.ok(errTR < 1.0, `TR sub-pixel error too large: ${errTR.toFixed(2)}px`);
  assert.ok(errBR < 1.0, `BR sub-pixel error too large: ${errBR.toFixed(2)}px`);
  assert.ok(errBL < 1.0, `BL sub-pixel error too large: ${errBL.toFixed(2)}px`);
});

test('4-corner detector ignores 16 dark desk clutter squares outside the white sheet and still grades 100%', () => {
  const imgW = 1200;
  const imgH = 1600;
  const buf = new Uint8ClampedArray(imgW * imgH * 4);

  // Medium-dark wooden desk background
  for (let i = 0; i < imgW * imgH; i++) {
    const p = i * 4;
    buf[p] = 132;
    buf[p + 1] = 126;
    buf[p + 2] = 118;
    buf[p + 3] = 255;
  }

  // Place CV 1239 sheet tilted 7 degrees inside the middle of the desk
  const sheetW = 640;
  const sheetH = Math.round(sheetW * (WARP_HEIGHT / WARP_WIDTH));
  const cx = 605;
  const cy = 815;
  const angle = (7 * Math.PI) / 180;
  const ca = Math.cos(angle);
  const sa = Math.sin(angle);

  const mapPt = (u: number, v: number) => {
    const lx = (u - 0.5) * sheetW;
    const ly = (v - 0.5) * sheetH;
    return { x: cx + lx * ca - ly * sa, y: cy + lx * sa + ly * ca };
  };

  // Paint white paper
  for (let y = 0; y < imgH; y++) {
    for (let x = 0; x < imgW; x++) {
      const dx = x - cx;
      const dy = y - cy;
      const lx = dx * ca + dy * sa;
      const ly = -dx * sa + dy * ca;
      if (Math.abs(lx) <= sheetW * 0.55 && Math.abs(ly) <= sheetH * 0.54) {
        const p = (y * imgW + x) * 4;
        buf[p] = 242;
        buf[p + 1] = 242;
        buf[p + 2] = 240;
      }
    }
  }

  const paintSquareAt = (sx: number, sy: number, half: number, val = 18) => {
    for (let y = Math.max(0, Math.floor(sy - half)); y <= Math.min(imgH - 1, Math.ceil(sy + half)); y++) {
      for (let x = Math.max(0, Math.floor(sx - half)); x <= Math.min(imgW - 1, Math.ceil(sx + half)); x++) {
        const p = (y * imgW + x) * 4;
        buf[p] = val;
        buf[p + 1] = val;
        buf[p + 2] = val;
      }
    }
  };

  const paintDisk = (sx: number, sy: number, r: number, val = 28) => {
    for (let y = Math.max(0, Math.floor(sy - r)); y <= Math.min(imgH - 1, Math.ceil(sy + r)); y++) {
      for (let x = Math.max(0, Math.floor(sx - r)); x <= Math.min(imgW - 1, Math.ceil(sx + r)); x++) {
        if ((x - sx) ** 2 + (y - sy) ** 2 <= r * r) {
          const p = (y * imgW + x) * 4;
          buf[p] = val;
          buf[p + 1] = val;
          buf[p + 2] = val;
        }
      }
    }
  };

  // Paint 16 distracting black squares around all 4 outer borders of the desk!
  const clutterPoints: Array<[number, number]> = [
    [60, 70], [120, 90], [180, 55], [105, 160],
    [1120, 75], [1050, 95], [1140, 175], [990, 60],
    [70, 1510], [135, 1480], [90, 1390], [200, 1530],
    [1130, 1515], [1065, 1470], [1110, 1380], [980, 1520],
  ];
  for (const [dx, dy] of clutterPoints) {
    paintSquareAt(dx, dy, 12, 14);
  }

  // Paint the 10 true black fiducial squares on the white sheet
  const fidHalf = (sheetW * (107.4 / 5550.3)) * 0.5;
  for (const m of FIDUCIAL_MARKERS) {
    const pt = mapPt(m.u, m.v);
    paintSquareAt(pt.x, pt.y, fidHalf, 16);
  }

  const targetSbd = '25040912';
  for (let c = 0; c < 8; c++) {
    const pt = mapPt(SBD_COLS_U[c], SBD_ROWS_V[Number(targetSbd[c])]);
    paintDisk(pt.x, pt.y, SBD_RADIUS_U * sheetW);
  }
  const targetCode = '0305';
  for (let c = 0; c < 4; c++) {
    const pt = mapPt(EXAM_CODE_COLS_U[c], EXAM_CODE_ROWS_V[Number(targetCode[c])]);
    paintDisk(pt.x, pt.y, EXAM_CODE_RADIUS_U * sheetW);
  }

  const res = detectFiducialCorners(buf, imgW, imgH);
  assert.equal(res.autoDetected, true, 'Should lock onto the 4 sheet corners despite 16 dark desk distractors');
  assert.equal(res.refinedCornersCount, 4);
  assert.ok(res.verifiedInnerMarkers >= 5);

  const trueTL = mapPt(0, 0);
  const trueBR = mapPt(1, 1);
  assert.ok(Math.hypot(res.quad.tl.x - trueTL.x, res.quad.tl.y - trueTL.y) < 1.5);
  assert.ok(Math.hypot(res.quad.br.x - trueBR.x, res.quad.br.y - trueBR.y) < 1.5);

  const { detected } = warpAndScanSheetRgba(buf, imgW, imgH, res.quad, {
    part1Count: 4,
    part1PointsPerQ: 0.25,
    part2Count: 0,
    part2MaxPointsPerQ: 1,
    part3Count: 0,
    part3PointsPerQ: 0,
    includePart4Essay: false,
    part4MaxPoints: 0,
  });
  assert.equal(detected.sbd, targetSbd);
  assert.equal(detected.examCode, targetCode);
});

test('3-corner recovery automatically reconstructs an occluded/glared corner square and grades accurately', () => {
  const imgW = 960;
  const imgH = 1380;
  const padX = 85;
  const padY = 70;
  const fidW = imgW - padX * 2;
  const fidH = Math.round(fidW * (WARP_HEIGHT / WARP_WIDTH));
  const buf = new Uint8ClampedArray(imgW * imgH * 4);
  buf.fill(246);

  const px = (u: number) => padX + u * fidW;
  const py = (v: number) => padY + v * fidH;

  const paintRect = (cx: number, cy: number, half: number, val = 16) => {
    for (let y = Math.floor(cy - half); y <= Math.ceil(cy + half); y++) {
      for (let x = Math.floor(cx - half); x <= Math.ceil(cx + half); x++) {
        if (x < 0 || y < 0 || x >= imgW || y >= imgH) continue;
        const p = (y * imgW + x) * 4;
        buf[p] = val;
        buf[p + 1] = val;
        buf[p + 2] = val;
      }
    }
  };
  const paintDisk = (cx: number, cy: number, r: number, val = 28) => {
    for (let y = Math.floor(cy - r); y <= Math.ceil(cy + r); y++) {
      for (let x = Math.floor(cx - r); x <= Math.ceil(cx + r); x++) {
        if ((x - cx) ** 2 + (y - cy) ** 2 <= r * r) {
          const p = (y * imgW + x) * 4;
          buf[p] = val;
          buf[p + 1] = val;
          buf[p + 2] = val;
        }
      }
    }
  };

  // Paint 9 of the 10 black squares — deliberately OMIT bottom-right (index 9, BR) to simulate glare/finger!
  const fidHalf = (fidW * (107.4 / 5550.3)) * 0.5;
  for (let i = 0; i < FIDUCIAL_MARKERS.length; i++) {
    if (i === 9) continue; // BR corner completely covered/washed out by glare!
    const m = FIDUCIAL_MARKERS[i];
    paintRect(px(m.u), py(m.v), fidHalf);
  }

  const targetSbd = '25077889';
  for (let c = 0; c < 8; c++) {
    paintDisk(px(SBD_COLS_U[c]), py(SBD_ROWS_V[Number(targetSbd[c])]), SBD_RADIUS_U * fidW);
  }
  const targetCode = '0408';
  for (let c = 0; c < 4; c++) {
    paintDisk(px(EXAM_CODE_COLS_U[c]), py(EXAM_CODE_ROWS_V[Number(targetCode[c])]), EXAM_CODE_RADIUS_U * fidW);
  }
  const opts: Part1Choice[] = ['A', 'B', 'C', 'D'];
  const p1Ans: Part1Choice[] = ['B', 'D', 'A', 'C'];
  for (let q = 1; q <= 4; q++) {
    paintDisk(
      px(PART1_BLOCK_COLS_U[0][opts.indexOf(p1Ans[q - 1])]),
      py(PART1_ROWS_V[q - 1]),
      PART1_RADIUS_U * fidW
    );
  }

  const res = detectFiducialCorners(buf, imgW, imgH);
  assert.equal(res.autoDetected, true, 'Should recover occluded BR corner using 3 corners + 6 inner markers');
  assert.equal(res.inferredCorner, true);
  assert.equal(res.refinedCornersCount, 3);
  assert.ok(Math.hypot(res.quad.br.x - px(1), res.quad.br.y - py(1)) < 3.5);

  const { detected } = warpAndScanSheetRgba(buf, imgW, imgH, res.quad, {
    part1Count: 4,
    part1PointsPerQ: 0.25,
    part2Count: 0,
    part2MaxPointsPerQ: 1,
    part3Count: 0,
    part3PointsPerQ: 0,
    includePart4Essay: false,
    part4MaxPoints: 0,
  });
  assert.equal(detected.sbd, targetSbd);
  assert.equal(detected.examCode, targetCode);
  assert.equal(detected.part1[1], 'B');
  assert.equal(detected.part1[2], 'D');
  assert.equal(detected.part1[3], 'A');
  assert.equal(detected.part1[4], 'C');
});

test('PDF answer parser extracts Mã đề 0307 and all Phần I/II/III answers from real user-uploaded PDF', async () => {
  const fs = await import('node:fs');
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const { buildLinesFromTextItems, parseAnswerKeysFromPdfPages } = await import(
    './pdfAnswerParser'
  );

  const rawBytes = new Uint8Array(
    fs.readFileSync('public/assets/aistudio/_e___kie__m_tra_12A5-2_97f85576.pdf')
  );
  const loadingTask = pdfjs.getDocument({ data: rawBytes });
  const doc = await loadingTask.promise;
  const pages = [];
  for (let p = 1; p <= doc.numPages; p++) {
    const page = await doc.getPage(p);
    const tc = await page.getTextContent();
    const items = [];
    for (const it of tc.items) {
      if ('str' in it && it.str.trim().length > 0) {
        items.push({ str: it.str, x: it.transform[4], y: it.transform[5] });
      }
    }
    const lines = buildLinesFromTextItems(items);
    pages.push({ pageNumber: p, lines, fullText: lines.map((l) => l.text).join('\n') });
  }
  await loadingTask.destroy();

  const parsed = parseAnswerKeysFromPdfPages(pages, 'De_kiem_tra_12A5-2.pdf');
  assert.equal(parsed.length, 1);
  const res = parsed[0];
  assert.equal(res.rawCode, '307');
  assert.equal(res.code, '0307');
  assert.equal(res.counts.part1, 6);
  assert.equal(res.counts.part2Questions, 2);
  assert.equal(res.counts.part2Subs, 8);
  assert.equal(res.counts.part3, 3);

  assert.equal(res.key.part1[1], 'C');
  assert.equal(res.key.part1[2], 'A');
  assert.equal(res.key.part1[3], 'B');
  assert.equal(res.key.part1[4], 'D');
  assert.equal(res.key.part1[5], 'C');
  assert.equal(res.key.part1[6], 'A');

  assert.deepEqual(res.key.part2[1], { a: 'D', b: 'D', c: 'D', d: 'S' });
  assert.deepEqual(res.key.part2[2], { a: 'D', b: 'D', c: 'D', d: 'S' });

  assert.equal(res.key.part3[1], '100');
  assert.equal(res.key.part3[2], '15');
  assert.equal(res.key.part3[3], '25');
});

test('PDF answer parser splits multi-code PDFs and handles negative/decimal Phần III & detailed fallback', async () => {
  const { buildLinesFromTextItems, parseAnswerKeysFromPdfPages } = await import(
    './pdfAnswerParser'
  );

  const makePage = (pageNumber: number, rows: Array<Array<{ x: number; text: string }>>) => {
    const items = rows.flatMap((cols, rIdx) =>
      cols.map((c) => ({ str: c.text, x: c.x, y: 780 - rIdx * 20 }))
    );
    const lines = buildLinesFromTextItems(items);
    return { pageNumber, lines, fullText: lines.map((l) => l.text).join('\n') };
  };

  // Page 1: Mã đề 308 (Quick Table with negative/decimal Part III)
  const page1 = makePage(1, [
    [{ x: 100, text: 'ĐÁP ÁN ĐỀ KIỂM TRA (MÃ ĐỀ: 308)' }],
    [{ x: 80, text: 'I. BẢNG ĐÁP ÁN NHANH' }],
    [{ x: 80, text: '1. PHẦN I. TRẮC NGHIỆM NHIỀU PHƯƠNG ÁN LỰA CHỌN' }],
    [
      { x: 100, text: 'Câu 1' },
      { x: 160, text: 'Câu 2' },
      { x: 220, text: 'Câu 3' },
      { x: 280, text: 'Câu 4' },
    ],
    [
      { x: 110, text: 'B' },
      { x: 170, text: 'D' },
      { x: 230, text: 'A' },
      { x: 290, text: 'C' },
    ],
    [{ x: 80, text: '2. PHẦN II. TRẮC NGHIỆM ĐÚNG / SAI' }],
    [
      { x: 100, text: 'Câu 1' },
      { x: 170, text: 'SAI' },
      { x: 230, text: 'ĐÚNG' },
      { x: 290, text: 'SAI' },
      { x: 350, text: 'ĐÚNG' },
    ],
    [{ x: 80, text: '3. PHẦN III. CÂU HỎI TRẢ LỜI NGẮN' }],
    [
      { x: 100, text: 'Câu 1' },
      { x: 180, text: 'Câu 2' },
      { x: 260, text: 'Câu 3' },
    ],
    [
      { x: 100, text: '−1,5' },
      { x: 180, text: '0.25' },
      { x: 260, text: '42,0' },
    ],
  ]);

  // Page 2: Mã đề 309 (Detailed solutions ONLY — tests fallback parser!)
  const page2 = makePage(2, [
    [{ x: 100, text: 'HƯỚNG DẪN GIẢI CHI TIẾT - MÃ ĐỀ: 309' }],
    [{ x: 80, text: '1. PHẦN I. TRẮC NGHIỆM NHIỀU PHƯƠNG ÁN LỰA CHỌN' }],
    [{ x: 80, text: '• Câu 1 (Chọn D): Vì ...' }],
    [{ x: 80, text: '• Câu 2 (Chọn B): Vì ...' }],
    [{ x: 80, text: '2. PHẦN II. TRẮC NGHIỆM ĐÚNG / SAI' }],
    [{ x: 80, text: '• Câu 1:' }],
    [{ x: 90, text: 'a) Đúng vì ...' }],
    [{ x: 90, text: 'b) Sai vì ...' }],
    [{ x: 90, text: 'c) Sai vì ...' }],
    [{ x: 90, text: 'd) Đúng vì ...' }],
    [{ x: 80, text: '3. PHẦN III. CÂU HỎI TRẢ LỜI NGẮN' }],
    [{ x: 80, text: '• Câu 1 (Đáp số -7,5): ...' }],
  ]);

  const parsed = parseAnswerKeysFromPdfPages([page1, page2], 'Bo_De_308_309.pdf');
  assert.equal(parsed.length, 2);

  assert.equal(parsed[0].code, '0308');
  assert.equal(parsed[0].key.part1[1], 'B');
  assert.equal(parsed[0].key.part1[4], 'C');
  assert.deepEqual(parsed[0].key.part2[1], { a: 'S', b: 'D', c: 'S', d: 'D' });
  assert.equal(parsed[0].key.part3[1], '-1,5');
  assert.equal(parsed[0].key.part3[2], '0,25');
  assert.equal(parsed[0].key.part3[3], '42');

  assert.equal(parsed[1].code, '0309');
  assert.equal(parsed[1].key.part1[1], 'D');
  assert.equal(parsed[1].key.part1[2], 'B');
  assert.deepEqual(parsed[1].key.part2[1], { a: 'D', b: 'S', c: 'S', d: 'D' });
  assert.equal(parsed[1].key.part3[1], '-7,5');
});

test('Answer-key anomaly detector flags suspected wrong key and 1-click fix re-grades all affected papers', async () => {
  const { applyAnswerKeyAnomalyFix, detectAnswerKeyAnomalies } = await import('./scoring');

  const config: ExamConfig = {
    part1Count: 4,
    part1PointsPerQ: 2.5,
    part2Count: 0,
    part2MaxPointsPerQ: 1,
    part3Count: 0,
    part3PointsPerQ: 0,
    includePart4Essay: false,
    part4MaxPoints: 0,
  };
  const key: AnswerKey = {
    code: '0101',
    part1: { 1: 'A', 2: 'B', 3: 'A', 4: 'D' },
    part2: {},
    part3: {},
  };

  const makePaper = (idx: number, q3Choice: Part1Choice): GradedPaper => {
    const det = {
      sbd: `2401000${idx}`,
      sbdDigits: ['2', '4', '0', '1', '0', '0', '0', String(idx)],
      examCode: '0101',
      examCodeDigits: ['0', '1', '0', '1'],
      part1: { 1: 'A' as const, 2: 'B' as const, 3: q3Choice, 4: 'D' as const },
      part2: {},
      part3: {},
      part3Columns: {},
      warnings: [],
      averageConfidence: 0.96,
    };
    return {
      id: `p-${idx}`,
      examId: 'ex-anom',
      sbd: det.sbd,
      examCode: '0101',
      scannedAt: '2026-05-15T09:00:00.000Z',
      detected: det,
      part4Score: 0,
      breakdown: gradeSheet(det, key, config, 0),
    };
  };

  const exam: Exam = {
    id: 'ex-anom',
    name: 'Kiểm tra Toán',
    subject: 'Toán học',
    date: '2026-05-15',
    presetId: 'toan-2025',
    config,
    answerKeys: [key],
    papers: [makePaper(1, 'B'), makePaper(2, 'B'), makePaper(3, 'B'), makePaper(4, 'B')],
  };

  const anomalies = detectAnswerKeyAnomalies(exam, 3);
  assert.equal(anomalies.length, 1);
  assert.equal(anomalies[0].examCode, '0101');
  assert.equal(anomalies[0].question, 3);
  assert.equal(anomalies[0].currentAnswer, 'A');
  assert.equal(anomalies[0].suggestedAnswer, 'B');
  assert.equal(anomalies[0].accuracyPercent, 0);
  assert.equal(anomalies[0].suggestedPercent, 100);

  const fixedKey = applyAnswerKeyAnomalyFix(exam, anomalies[0]);
  assert.ok(fixedKey, 'Should return patched AnswerKey');
  assert.equal(fixedKey!.part1[3], 'B');
  const fixedExam: Exam = {
    ...exam,
    answerKeys: [fixedKey!],
    papers: exam.papers.map((p) => ({
      ...p,
      breakdown: gradeSheet(p.detected, fixedKey, config, 0),
    })),
  };
  assert.equal(fixedExam.papers[0].breakdown.totalScore, 10);
  assert.equal(detectAnswerKeyAnomalies(fixedExam, 3).length, 0);
});

test('Workspace backup payload validator accepts valid JSON backups and rejects malformed payloads', async () => {
  const { buildWorkspaceBackupPayload, validateWorkspaceBackupPayload } = await import(
    '../utils/backupRestore'
  );
  const { createClassic50Template } = await import('./customTemplates');

  const sampleExam: Exam = {
    id: 'ex-bkp-1',
    name: 'Kỳ thi thử 2025',
    subject: 'Vật lý',
    date: '2026-05-20',
    presetId: 'ly-2025',
    config: {
      part1Count: 18,
      part1PointsPerQ: 0.25,
      part2Count: 4,
      part2MaxPointsPerQ: 1,
      part3Count: 6,
      part3PointsPerQ: 0.25,
      includePart4Essay: false,
      part4MaxPoints: 0,
    },
    answerKeys: [],
    papers: [],
  };

  const payload = buildWorkspaceBackupPayload([sampleExam], [createClassic50Template()]);
  const validResult = validateWorkspaceBackupPayload(payload);
  assert.equal(validResult.ok, true);
  if (validResult.ok) {
    assert.equal(validResult.exams.length, 1);
    assert.equal(validResult.customTemplates.length, 1);
  }

  const badResult1 = validateWorkspaceBackupPayload({ app: 'other-app', exams: [] });
  assert.equal(badResult1.ok, false);

  const badResult2 = validateWorkspaceBackupPayload(null);
  assert.equal(badResult2.ok, false);
});

test('Auto-template detector distinguishes custom 50-question sheet from CV 1239 and reads all 50 answers accurately', async () => {
  const {
    CV1239_BUILT_IN_TEMPLATE,
    createClassic50Template,
    renderCustomTemplateSampleRgba,
    warpAndScanWithTemplateAutoDetect,
  } = await import('./customTemplates');

  const classic50 = createClassic50Template();
  const allTemplates = [CV1239_BUILT_IN_TEMPLATE, classic50];

  const answers: Record<number, Part1Choice> = {};
  const letters: Part1Choice[] = ['A', 'B', 'C', 'D'];
  for (let q = 1; q <= 50; q++) {
    answers[q] = letters[(q * 3 + 1) % 4];
  }

  const rendered = renderCustomTemplateSampleRgba(classic50, {
    width: 1000,
    sbd: '105892',
    examCode: '104',
    part1Answers: answers,
  });

  const config50: ExamConfig = {
    part1Count: 50,
    part1PointsPerQ: 0.2,
    part2Count: 0,
    part2MaxPointsPerQ: 1,
    part3Count: 0,
    part3PointsPerQ: 0,
    includePart4Essay: false,
    part4MaxPoints: 0,
  };

  const result = warpAndScanWithTemplateAutoDetect(
    rendered.data,
    rendered.width,
    rendered.height,
    rendered.quad,
    config50,
    0.24,
    allTemplates,
    'auto',
    0
  );

  assert.equal(result.templateUsed.id, classic50.id, 'Should auto-select Classic 50 template over CV 1239');
  assert.equal(result.detected.sbd, '105892');
  assert.equal(result.detected.examCode, '0104');
  for (let q = 1; q <= 50; q++) {
    assert.equal(result.detected.part1[q], answers[q], `Custom 50Q Q${q} mismatch`);
  }
});

test('4-corner custom sheet on tilted desk locks 4/4 black squares without 180-deg auto-flip and grades 50/50', async () => {
  const {
    CV1239_BUILT_IN_TEMPLATE,
    createClassic50Template,
    renderCustomTemplateSampleRgba,
    warpAndScanWithTemplateAutoDetect,
  } = await import('./customTemplates');

  const classic50 = createClassic50Template();
  const answers: Record<number, Part1Choice> = {};
  const letters: Part1Choice[] = ['A', 'B', 'C', 'D'];
  for (let q = 1; q <= 50; q++) {
    answers[q] = letters[(q * 5 + 2) % 4];
  }

  const sheet = renderCustomTemplateSampleRgba(classic50, {
    width: 900,
    sbd: '314159',
    examCode: '207',
    part1Answers: answers,
  });

  // Transform synthetic custom sheet onto a medium-gray desk canvas (7-deg tilt, 0.88x scale)
  const deskW = 1120;
  const deskH = 1560;
  const desk = new Uint8ClampedArray(deskW * deskH * 4);
  for (let i = 0; i < deskW * deskH; i++) {
    const p = i * 4;
    desk[p] = 178;
    desk[p + 1] = 184;
    desk[p + 2] = 192;
    desk[p + 3] = 255;
  }

  const angle = (7 * Math.PI) / 180;
  const ca = Math.cos(angle);
  const sa = Math.sin(angle);
  const scale = 0.88;
  const cx = deskW * 0.52;
  const cy = deskH * 0.51;

  const mapToDesk = (sx: number, sy: number) => {
    const lx = (sx - sheet.width * 0.5) * scale;
    const ly = (sy - sheet.height * 0.5) * scale;
    return {
      x: cx + lx * ca - ly * sa,
      y: cy + lx * sa + ly * ca,
    };
  };

  for (let dy = 0; dy < deskH; dy++) {
    for (let dx = 0; dx < deskW; dx++) {
      const rx = dx - cx;
      const ry = dy - cy;
      const sx = (rx * ca + ry * sa) / scale + sheet.width * 0.5;
      const sy = (-rx * sa + ry * ca) / scale + sheet.height * 0.5;
      const ix = Math.round(sx);
      const iy = Math.round(sy);
      if (ix >= 0 && ix < sheet.width && iy >= 0 && iy < sheet.height) {
        const sp = (iy * sheet.width + ix) * 4;
        const dp = (dy * deskW + dx) * 4;
        desk[dp] = sheet.data[sp];
        desk[dp + 1] = sheet.data[sp + 1];
        desk[dp + 2] = sheet.data[sp + 2];
        desk[dp + 3] = 255;
      }
    }
  }

  // Test both dedicated four_corners_black mode and generic auto mode -> NEVER auto-flips 180°!
  const resCustom = detectFiducialCorners(desk, deskW, deskH, {
    mode: 'four_corners_black',
    allow180Flip: false,
    expectedAspectRatio: classic50.aspectRatio,
  });
  assert.equal(resCustom.autoDetected, true);
  assert.equal(resCustom.foundCount, 4);
  assert.equal(resCustom.refinedCornersCount, 4);
  assert.equal(resCustom.wasRotated180, false);

  const trueTL = mapToDesk(sheet.quad.tl.x, sheet.quad.tl.y);
  const trueBR = mapToDesk(sheet.quad.br.x, sheet.quad.br.y);
  assert.ok(Math.hypot(resCustom.quad.tl.x - trueTL.x, resCustom.quad.tl.y - trueTL.y) < 2.5);
  assert.ok(Math.hypot(resCustom.quad.br.x - trueBR.x, resCustom.quad.br.y - trueBR.y) < 2.5);

  const resAuto = detectFiducialCorners(desk, deskW, deskH, { mode: 'auto', allow180Flip: true });
  assert.equal(resAuto.autoDetected, true);
  assert.equal(resAuto.wasRotated180, false, 'Auto mode must NOT flip non-CV1239 4-corner sheet upside down');
  assert.equal(resAuto.verifiedInnerMarkers, 0, '4-corner sheet must not report bogus CV1239 inner markers');
  assert.ok(Math.hypot(resAuto.quad.tl.x - trueTL.x, resAuto.quad.tl.y - trueTL.y) < 2.5);
  assert.ok(Math.hypot(resAuto.quad.br.x - trueBR.x, resAuto.quad.br.y - trueBR.y) < 2.5);

  const config50: ExamConfig = {
    part1Count: 50,
    part1PointsPerQ: 0.2,
    part2Count: 0,
    part2MaxPointsPerQ: 1,
    part3Count: 0,
    part3PointsPerQ: 0,
    includePart4Essay: false,
    part4MaxPoints: 0,
  };
  const scanRes = warpAndScanWithTemplateAutoDetect(
    desk,
    deskW,
    deskH,
    resAuto.quad,
    config50,
    0.24,
    [CV1239_BUILT_IN_TEMPLATE, classic50],
    'auto',
    resAuto.verifiedInnerMarkers
  );
  assert.equal(scanRes.templateUsed.id, classic50.id);
  assert.equal(scanRes.detected.sbd, '314159');
  assert.equal(scanRes.detected.examCode, '0207');
  for (let q = 1; q <= 50; q++) {
    assert.equal(scanRes.detected.part1[q], answers[q], `Tilted custom 50Q Q${q} mismatch`);
  }

  // Also ensure auto-detection selects classic50 even when current exam config has part1Count=12
  const scanRes12 = warpAndScanWithTemplateAutoDetect(
    desk,
    deskW,
    deskH,
    resAuto.quad,
    { ...config50, part1Count: 12, part2Count: 4, part3Count: 6 },
    0.24,
    [CV1239_BUILT_IN_TEMPLATE, classic50],
    'auto',
    resAuto.verifiedInnerMarkers
  );
  assert.equal(scanRes12.templateUsed.id, classic50.id);
});

test('CV ring refinement snaps misaligned custom template grid onto hollow circular bubble centers', async () => {
  const { rgbaToGrayscale } = await import('./detector');
  const { warpRgbaPerspective } = await import('./homography');
  const {
    createClassic50Template,
    refineCustomTemplateGeometryFromWarpedGray,
    renderCustomTemplateSampleRgba,
  } = await import('./customTemplates');

  const truth = createClassic50Template();
  const sample = renderCustomTemplateSampleRgba(truth, { width: 900 });
  const normW = 900;
  const normH = Math.round(normW * truth.aspectRatio);
  const warped = warpRgbaPerspective(
    sample.data,
    sample.width,
    sample.height,
    sample.quad,
    normW,
    normH,
    0,
    0
  );
  const gray = rgbaToGrayscale(warped.data, warped.width, warped.height);

  // Simulate slightly shifted/stretched AI bounding box estimates
  const misalignedGeom = {
    ...truth.geometry,
    part1Blocks: truth.geometry.part1Blocks.map((b, idx) =>
      idx === 0
        ? {
            ...b,
            u0: b.u0 - 0.012,
            v0: b.v0 - 0.01,
            u1: b.u1 + 0.008,
            v1: b.v1 + 0.009,
          }
        : b
    ),
  };

  const refined = refineCustomTemplateGeometryFromWarpedGray(
    gray,
    warped.width,
    warped.height,
    0,
    0,
    warped.width,
    warped.height,
    misalignedGeom
  );

  assert.ok(refined.snappedBlocksCount >= 1);
  const b0 = refined.geometry.part1Blocks[0];
  const t0 = truth.geometry.part1Blocks[0];
  assert.ok(Math.abs(b0.u0 - t0.u0) <= 0.005, `u0 drift too big: ${b0.u0} vs ${t0.u0}`);
  assert.ok(Math.abs(b0.v0 - t0.v0) <= 0.005, `v0 drift too big: ${b0.v0} vs ${t0.v0}`);
  assert.ok(Math.abs(b0.u1 - t0.u1) <= 0.005, `u1 drift too big: ${b0.u1} vs ${t0.u1}`);
  assert.ok(Math.abs(b0.v1 - t0.v1) <= 0.005, `v1 drift too big: ${b0.v1} vs ${t0.v1}`);
});

test('Cloud merge preserves dirty local edits and IndexedDB thumbnails across normalized IDs', async () => {
  const { mergeExamsLocalAndCloud, mergeTemplatesLocalAndCloud, sanitizeId } = await import(
    '../utils/cloudMerge'
  );
  const { createClassic50Template } = await import('./customTemplates');

  assert.equal(sanitizeId('exam 1/toán@2025'), 'exam_1_to_n_2025');

  const config: ExamConfig = {
    part1Count: 4,
    part1PointsPerQ: 2.5,
    part2Count: 0,
    part2MaxPointsPerQ: 1,
    part3Count: 0,
    part3PointsPerQ: 0,
    includePart4Essay: false,
    part4MaxPoints: 0,
  };
  const keyLocal: AnswerKey = { code: '0101', part1: { 1: 'A', 2: 'B', 3: 'C', 4: 'D' }, part2: {}, part3: {} };
  const keyCloud: AnswerKey = { code: '0101', part1: { 1: 'B', 2: 'B', 3: 'C', 4: 'D' }, part2: {}, part3: {} };

  const localExam: Exam = {
    id: 'ex dirty/1',
    name: 'Đề mới sửa cục bộ',
    subject: 'Toán',
    date: '2026-06-01',
    presetId: 'toan-2025',
    config,
    answerKeys: [keyLocal],
    papers: [],
  };
  const staleCloudExam: Exam = {
    ...localExam,
    name: 'Tên cũ trên cloud',
    answerKeys: [keyCloud],
  };
  const cleanCloudExam: Exam = {
    id: 'ex-clean-2',
    name: 'Đề mới từ máy khác',
    subject: 'Lý',
    date: '2026-06-02',
    presetId: 'ly-2025',
    config,
    answerKeys: [keyCloud],
    papers: [
      {
        id: 'paper 9/a',
        examId: 'ex-clean-2',
        sbd: '25001122',
        examCode: '0101',
        scannedAt: '2026-06-02T09:00:00.000Z',
        detected: {
          sbd: '25001122',
          sbdDigits: [],
          examCode: '0101',
          examCodeDigits: [],
          part1: {},
          part2: {},
          part3: {},
          part3Columns: {},
          warnings: [],
          averageConfidence: 0.95,
        },
        part4Score: 0,
        breakdown: gradeSheet(
          {
            sbd: '25001122',
            sbdDigits: [],
            examCode: '0101',
            examCodeDigits: [],
            part1: {},
            part2: {},
            part3: {},
            part3Columns: {},
            warnings: [],
            averageConfidence: 0.95,
          },
          keyCloud,
          config,
          0
        ),
      },
    ],
  };

  const dirtySet = new Set([sanitizeId(localExam.id)]);
  const vaultThumbs = { [sanitizeId('paper 9/a')]: 'data:image/jpeg;base64,VAULT_THUMB' };

  const merged = mergeExamsLocalAndCloud(
    [localExam],
    [staleCloudExam, cleanCloudExam],
    vaultThumbs,
    dirtySet
  );
  assert.equal(merged.length, 2);
  const keptLocal = merged.find((e) => e.id === localExam.id)!;
  assert.equal(keptLocal.name, 'Đề mới sửa cục bộ');
  assert.equal(keptLocal.answerKeys[0].part1[1], 'A');

  const pulledClean = merged.find((e) => e.id === 'ex-clean-2')!;
  assert.equal(pulledClean.papers[0].thumbnailDataUrl, 'data:image/jpeg;base64,VAULT_THUMB');

  const tplLocal = createClassic50Template('tpl custom 1');
  tplLocal.name = 'Mẫu vừa chỉnh';
  const tplStaleCloud = createClassic50Template('tpl custom 1');
  tplStaleCloud.name = 'Mẫu cũ trên cloud';
  const mergedTpls = mergeTemplatesLocalAndCloud(
    [tplLocal],
    [tplStaleCloud],
    new Set([sanitizeId(tplLocal.id)])
  );
  assert.equal(mergedTpls.length, 1);
  assert.equal(mergedTpls[0].name, 'Mẫu vừa chỉnh');
});

test('iOS camera helper builds landscape-native constraint ladder and prioritizes iPhone Back Wide lens', async () => {
  const { buildIosSafeConstraintLadder, sortCameraDevicesForIos } = await import(
    '../utils/cameraStream'
  );

  const defaultLadder = buildIosSafeConstraintLadder();
  assert.ok(defaultLadder.length >= 4);
  for (const step of defaultLadder) {
    assert.equal(step.constraints.audio, false);
    const v = step.constraints.video;
    if (v && typeof v === 'object') {
      const w = typeof v.width === 'object' && v.width && 'ideal' in v.width ? Number(v.width.ideal) : 0;
      const h = typeof v.height === 'object' && v.height && 'ideal' in v.height ? Number(v.height.ideal) : 0;
      if (w > 0 && h > 0) {
        assert.ok(w >= h, `iOS constraint ${step.label} must be landscape-native (got ${w}x${h})`);
      }
    }
  }
  assert.equal(defaultLadder[defaultLadder.length - 1].constraints.video, true);

  const preferredLadder = buildIosSafeConstraintLadder('dev-back-wide');
  assert.equal(preferredLadder[0].label, 'device-1080p');
  assert.equal(preferredLadder[1].label, 'device-basic');

  const fakeDevices = [
    { deviceId: 'front-1', kind: 'videoinput', label: 'Front Camera', groupId: 'g1' },
    { deviceId: 'back-ultra', kind: 'videoinput', label: 'Back Ultra Wide Camera', groupId: 'g2' },
    { deviceId: 'back-tele', kind: 'videoinput', label: 'Back Telephoto Camera', groupId: 'g3' },
    { deviceId: 'back-wide', kind: 'videoinput', label: 'Back Dual Wide Camera', groupId: 'g4' },
    { deviceId: 'mic-1', kind: 'audioinput', label: 'iPhone Microphone', groupId: 'g5' },
  ] as unknown as MediaDeviceInfo[];

  const sorted = sortCameraDevicesForIos(fakeDevices);
  assert.equal(sorted.length, 4);
  assert.equal(sorted[0].deviceId, 'back-wide');
  assert.equal(sorted[0].isBack, true);
  assert.equal(sorted[sorted.length - 1].deviceId, 'front-1');
  assert.equal(sorted[sorted.length - 1].isBack, false);
});

test('Grouped-5 per-row snapping aligns non-uniform 2x25 blocks and reads all 50 answers accurately', async () => {
  const {
    createClassic50Template,
    refineCustomTemplateGeometryFromWarpedGray,
    renderCustomTemplateSampleRgba,
    warpAndScanWithTemplateAutoDetect,
  } = await import('./customTemplates');
  const { warpRgbaPerspective } = await import('./homography');
  const { rgbaToGrayscale } = await import('./detector');

  // Build a grouped-5 2x25 sheet (extra vertical gap after every 5 rows, like Form_50_VI_NOLABEL)
  const groupedRowV: number[] = [];
  let curV = 0.34;
  for (let r = 0; r < 25; r++) {
    groupedRowV.push(curV);
    curV += r % 5 === 4 ? 0.026 : 0.021;
  }

  const baseTpl = createClassic50Template('tpl-grouped-50');
  const radiusU = 0.0095;
  const radiusV = 0.0068;
  const groupedTpl = {
    ...baseTpl,
    geometry: {
      ...baseTpl.geometry,
      part1Blocks: [
        {
          startQuestion: 1,
          questionCount: 25,
          optionsCount: 4,
          u0: 0.14,
          u1: 0.35,
          v0: groupedRowV[0],
          v1: groupedRowV[24],
          radiusU,
          radiusV,
          rowCoordsV: groupedRowV,
        },
        {
          startQuestion: 26,
          questionCount: 25,
          optionsCount: 4,
          u0: 0.56,
          u1: 0.77,
          v0: groupedRowV[0],
          v1: groupedRowV[24],
          radiusU,
          radiusV,
          rowCoordsV: groupedRowV,
        },
      ],
    },
  };

  // Render a blank template sheet to test per-row snapping from a slightly shifted uniform guess
  const blankSheet = renderCustomTemplateSampleRgba(groupedTpl, { width: 960 });
  const wW = 960;
  const wH = Math.round(wW * groupedTpl.aspectRatio);
  const warpedBlank = warpRgbaPerspective(
    blankSheet.data,
    blankSheet.width,
    blankSheet.height,
    blankSheet.quad,
    wW,
    wH,
    0,
    0
  );
  const blankGray = rgbaToGrayscale(warpedBlank.data, warpedBlank.width, warpedBlank.height);

  // Give the refiner a slightly offset uniform block (no rowCoordsV yet)
  const roughGeom = {
    ...groupedTpl.geometry,
    part1Blocks: groupedTpl.geometry.part1Blocks.map((b) => ({
      ...b,
      u0: b.u0 + 0.01,
      u1: b.u1 + 0.01,
      v0: b.v0 - 0.008,
      v1: b.v1 - 0.008,
      rowCoordsV: undefined,
    })),
  };
  const refined = refineCustomTemplateGeometryFromWarpedGray(
    blankGray,
    warpedBlank.width,
    warpedBlank.height,
    0,
    0,
    warpedBlank.width,
    warpedBlank.height,
    roughGeom
  );
  const snappedTpl = { ...groupedTpl, geometry: refined.geometry };
  assert.ok(
    snappedTpl.geometry.part1Blocks[0].rowCoordsV &&
      snappedTpl.geometry.part1Blocks[0].rowCoordsV.length === 25
  );

  // Fill all 50 answers on the true grouped-5 sheet and grade using the snapped template!
  const answers: Record<number, Part1Choice> = {};
  const choices: Part1Choice[] = ['A', 'B', 'C', 'D'];
  for (let q = 1; q <= 50; q++) {
    answers[q] = choices[(q * 7 + 2) % 4];
  }
  const filledSheet = renderCustomTemplateSampleRgba(groupedTpl, {
    width: 1000,
    sbd: '240158',
    examCode: '309',
    part1Answers: answers,
  });
  const scanRes = warpAndScanWithTemplateAutoDetect(
    filledSheet.data,
    filledSheet.width,
    filledSheet.height,
    filledSheet.quad,
    {
      part1Count: 50,
      part1PointsPerQ: 0.2,
      part2Count: 0,
      part2MaxPointsPerQ: 1,
      part3Count: 0,
      part3PointsPerQ: 0,
      includePart4Essay: false,
      part4MaxPoints: 0,
    },
    0.24,
    [snappedTpl],
    snappedTpl.id,
    0
  );

  assert.equal(scanRes.detected.sbd, '240158');
  assert.equal(scanRes.detected.examCode, '0309');
  let exact = 0;
  for (let q = 1; q <= 50; q++) {
    if (scanRes.detected.part1[q] === answers[q]) exact++;
  }
  assert.equal(exact, 50, `Expected 50/50 exact answers on grouped-5 snapped template, got ${exact}`);
});

test('Class roster parser handles Excel tabs, STT columns, dashes, commas, and header lines', () => {
  const raw = [
    'STT\tSBD\tHọ và tên',
    '1\t24010001\tNguyễn An Bình',
    '2\t000245\tTrần Minh Châu',
    '24010003 - Lê Quốc Dũng',
    '24010004, Phạm Thu Hà',
    '24010005 Võ Hoàng Nam',
  ].join('\n');

  const parsed = parseRosterText(raw);
  assert.equal(Object.keys(parsed).length, 5);
  assert.equal(parsed['24010001'], 'Nguyễn An Bình');
  assert.equal(parsed['000245'], 'Trần Minh Châu');
  assert.equal(parsed['24010003'], 'Lê Quốc Dũng');
  assert.equal(parsed['24010004'], 'Phạm Thu Hà');
  assert.equal(parsed['24010005'], 'Võ Hoàng Nam');
});

test('Roster progress tracks missing students (leading-zero tolerant) and quick-edit re-grades accurately', () => {
  const config: ExamConfig = {
    part1Count: 4,
    part1PointsPerQ: 0.5,
    part2Count: 0,
    part2MaxPointsPerQ: 1,
    part3Count: 0,
    part3PointsPerQ: 0,
    includePart4Essay: true,
    part4MaxPoints: 8,
  };
  const key0101: AnswerKey = {
    code: '0101',
    part1: { 1: 'A', 2: 'B', 3: 'C', 4: 'D' },
    part2: {},
    part3: {},
  };
  const key0102: AnswerKey = {
    code: '0102',
    part1: { 1: 'B', 2: 'B', 3: 'A', 4: 'A' },
    part2: {},
    part3: {},
  };
  const roster: Record<string, string> = {
    '000101': 'Nguyễn Văn A',
    '000102': 'Trần Thị B',
    '000103': 'Lê Văn C',
  };
  const detected = {
    sbd: '00000101',
    sbdDigits: ['0', '0', '0', '0', '0', '1', '0', '1'],
    examCode: '0101',
    examCodeDigits: ['0', '1', '0', '1'],
    part1: { 1: 'A' as const, 2: 'B' as const, 3: 'C' as const, 4: 'D' as const },
    part2: {},
    part3: {},
    part3Columns: {},
    warnings: [],
    averageConfidence: 0.99,
  };
  const paper: GradedPaper = {
    id: 'paper-1',
    examId: 'exam-1',
    sbd: '00000101',
    studentName: 'Nguyễn Văn A',
    studentNameSource: 'roster',
    examCode: '0101',
    scannedAt: '2026-05-15T08:00:00.000Z',
    detected,
    part4Score: 5,
    breakdown: gradeSheet(detected, key0101, config, 5),
  };
  const unlistedPaper: GradedPaper = {
    ...paper,
    id: 'paper-unlisted',
    sbd: '99999999',
    studentName: undefined,
  };
  const exam: Exam = {
    id: 'exam-1',
    name: 'Kiểm tra 12A1',
    subject: 'Toán học',
    date: '2026-05-15',
    presetId: 'toan-2025',
    config,
    roster,
    answerKeys: [key0101, key0102],
    papers: [paper, unlistedPaper],
  };

  // Progress matching ignores leading zeros: 00000101 matches roster 000101
  const progress = computeRosterProgress(roster, exam.papers);
  assert.equal(progress.totalStudents, 3);
  assert.equal(progress.gradedFromRosterCount, 1);
  assert.deepEqual(
    progress.missingStudents.map((s) => s.sbd),
    ['000102', '000103']
  );
  assert.equal(progress.unlistedPapers.length, 1);
  assert.equal(progress.unlistedPapers[0].sbd, '99999999');

  // Initial score with key 0101: 4/4 * 0.5 = 2.0 + 5.0 essay = 7.0
  assert.equal(paper.breakdown.totalScore, 7);

  // Quick-edit: change examCode to 0102 (only Q2 matches -> 0.5 pts), change SBD to 000102, essay to 6.5
  const updated = buildUpdatedPaperWithRegrade(paper, exam, {
    sbd: '000102',
    examCode: '0102',
    part4Score: 6.5,
  });
  assert.equal(updated.sbd, '000102');
  assert.equal(updated.studentName, 'Trần Thị B');
  assert.equal(updated.studentNameSource, 'roster');
  assert.equal(updated.examCode, '0102');
  assert.equal(updated.breakdown.part1CorrectCount, 1);
  assert.equal(updated.breakdown.part1Score, 0.5);
  assert.equal(updated.breakdown.part4Score, 6.5);
  assert.equal(updated.breakdown.totalScore, 7);
});

test('Review audit engine flags duplicate SBDs (leading-zero tolerant), missing exam codes, unlisted SBDs, and scan warnings', () => {
  const config: ExamConfig = {
    part1Count: 2,
    part1PointsPerQ: 0.5,
    part2Count: 0,
    part2MaxPointsPerQ: 1,
    part3Count: 0,
    part3PointsPerQ: 0,
    includePart4Essay: false,
    part4MaxPoints: 0,
  };
  const key0101: AnswerKey = {
    code: '0101',
    part1: { 1: 'A', 2: 'B' },
    part2: {},
    part3: {},
  };
  const baseDetected = {
    sbd: '000101',
    sbdDigits: ['0', '0', '0', '1', '0', '1'],
    examCode: '0101',
    examCodeDigits: ['0', '1', '0', '1'],
    part1: { 1: 'A' as const, 2: 'B' as const },
    part2: {},
    part3: {},
    part3Columns: {},
    warnings: [],
    averageConfidence: 0.99,
  };
  const makePaper = (
    id: string,
    sbd: string,
    examCode: string,
    warnings: string[] = []
  ): GradedPaper => {
    const det = { ...baseDetected, sbd, examCode, warnings };
    const matchedKey = examCode === '0101' ? key0101 : null;
    return {
      id,
      examId: 'ex-audit',
      sbd,
      examCode,
      scannedAt: '2026-05-15T08:00:00.000Z',
      detected: det,
      part4Score: 0,
      breakdown: gradeSheet(det, matchedKey, config, 0),
    };
  };

  const exam: Exam = {
    id: 'ex-audit',
    name: 'Kiểm tra audit',
    subject: 'Toán học',
    date: '2026-05-15',
    presetId: 'toan-2025',
    config,
    roster: {
      '000101': 'Nguyễn Văn A',
      '000102': 'Trần Thị B',
    },
    answerKeys: [key0101],
    papers: [
      makePaper('p-dup-1', '000101', '0101'),
      makePaper('p-dup-2', '00000101', '0101'), // Same canonical SBD as p-dup-1!
      makePaper('p-bad-key', '000102', '0999'), // Missing answer key 0999
      makePaper('p-unclear-1', '2401??', '0101'), // Unclear SBD (must NOT be grouped as duplicate!)
      makePaper('p-unclear-2', '2401??', '0101'),
      makePaper('p-unlisted-warn', '888888', '0101', ['Câu 2 tô mờ']),
    ],
  };

  const summary = auditExamPapers(exam);
  assert.equal(summary.totalFlagged, 6);
  assert.equal(summary.countsByType.duplicate_sbd, 2);
  assert.equal(summary.countsByType.missing_key, 1);
  assert.equal(summary.countsByType.invalid_sbd, 2);
  assert.equal(summary.countsByType.unlisted_sbd, 1);
  assert.equal(summary.countsByType.scan_warning, 1);

  // Duplicate pairs sorted first and adjacent
  assert.equal(summary.flaggedRecords[0].duplicateGroupSize, 2);
  assert.equal(summary.flaggedRecords[1].duplicateGroupSize, 2);
  assert.equal(
    summary.flaggedRecords[0].canonicalSbd,
    summary.flaggedRecords[1].canonicalSbd
  );
});

test('Per-question post-grading overrides re-grade Part I, Part II (progressive), Part III, and clear warnings', () => {
  const config: ExamConfig = {
    part1Count: 2,
    part1PointsPerQ: 0.5,
    part2Count: 1,
    part2MaxPointsPerQ: 1.0,
    part3Count: 1,
    part3PointsPerQ: 1.0,
    includePart4Essay: false,
    part4MaxPoints: 0,
  };
  const key: AnswerKey = {
    code: '0101',
    part1: { 1: 'A', 2: 'C' },
    part2: { 1: { a: 'D', b: 'S', c: 'D', d: 'S' } },
    part3: { 1: '-2,5' },
  };
  const detected = {
    sbd: '24010001',
    sbdDigits: ['2', '4', '0', '1', '0', '0', '0', '1'],
    examCode: '0101',
    examCodeDigits: ['0', '1', '0', '1'],
    part1: { 1: 'A' as const, 2: null }, // Q2 was faint / unread
    part2: { 1: { a: 'D' as const, b: 'D' as const, c: 'D' as const, d: 'S' as const } }, // 3/4 correct = 0.5đ
    part3: { 1: '2,5' }, // Missing minus sign -> 0đ
    part3Columns: { 1: ['2', ',', '5', null] },
    warnings: ['Câu 2 Phần I tô mờ'],
    averageConfidence: 0.91,
  };
  const paper: GradedPaper = {
    id: 'p-regrade',
    examId: 'ex-regrade',
    sbd: '24010001',
    examCode: '0101',
    scannedAt: '2026-05-15T08:00:00.000Z',
    detected,
    part4Score: 0,
    breakdown: gradeSheet(detected, key, config, 0),
  };
  const exam: Exam = {
    id: 'ex-regrade',
    name: 'Phúc khảo',
    subject: 'Toán học',
    date: '2026-05-15',
    presetId: 'toan-2025',
    config,
    answerKeys: [key],
    papers: [paper],
  };

  // Before override: P1=0.5, P2=0.5 (3/4), P3=0 -> total 1.0
  assert.equal(paper.breakdown.totalScore, 1.0);

  // Override Q2->C (+0.5), P2 Q1.b->S (now 4/4 -> +0.5), P3 Q1->'-2,5' (+1.0), clear warnings
  const updated = buildUpdatedPaperWithRegrade(paper, exam, {
    part1Overrides: { 2: 'C' },
    part2Overrides: { 1: { b: 'S' } },
    part3Overrides: { 1: '-2,5' },
    clearScanWarnings: true,
  });

  assert.equal(countAnswerDiffs(paper.detected, updated.detected, config), 3);
  assert.equal(updated.breakdown.part1Score, 1.0);
  assert.equal(updated.breakdown.part2Score, 1.0);
  assert.equal(updated.breakdown.part3Score, 1.0);
  assert.equal(updated.breakdown.totalScore, 3.0);
  assert.deepEqual(updated.detected.part3Columns[1], ['-', '2', ',', '5']);
  assert.equal(updated.detected.warnings.length, 0);
});

test('Offline CV discovers two-band 40-question layout with watermarked digits and auto-recovers 180-deg flip', async () => {
  const {
    CV1239_BUILT_IN_TEMPLATE,
    createClassic50Template,
    inferTemplateGeometryFromWarpedGray,
    warpAndScanWithTemplateAutoDetect,
  } = await import('./customTemplates');
  const { rgbaToGrayscale } = await import('./detector');
  const { warpRgbaPerspective } = await import('./homography');

  const aspect = 1.4776;
  const imgW = 900;
  const imgH = Math.round(imgW * aspect);

  const marginX = imgW * 0.05;
  const marginY = imgH * 0.04;
  const innerW = imgW - marginX * 2;
  const innerH = imgH - marginY * 2;
  const quad = {
    tl: { x: marginX, y: marginY },
    tr: { x: imgW - marginX, y: marginY },
    br: { x: imgW - marginX, y: imgH - marginY },
    bl: { x: marginX, y: imgH - marginY },
  };
  const toX = (u: number) => marginX + u * innerW;
  const toY = (v: number) => marginY + v * innerH;

  const upperRowsV = Array.from({ length: 10 }, (_, r) => 0.295 + r * 0.032);
  const lowerRowsV = Array.from({ length: 10 }, (_, r) => 0.647 + r * 0.032);
  const sbdCols = [0.135, 0.175, 0.215, 0.255, 0.295, 0.335];
  const codeCols = [0.425, 0.465, 0.505];
  const targetSbd = '305812';
  const targetCode = '429';
  const targetAns: Record<number, Part1Choice> = {};
  const choices: Part1Choice[] = ['A', 'B', 'C', 'D'];
  for (let q = 1; q <= 40; q++) {
    targetAns[q] = choices[(q * 3 + 1) % 4];
  }

  const p1ColsSet = [
    [0.72, 0.76, 0.8, 0.84],
    [0.14, 0.18, 0.22, 0.26],
    [0.42, 0.46, 0.5, 0.54],
    [0.72, 0.76, 0.8, 0.84],
  ];
  const p1RowsSet = [upperRowsV, lowerRowsV, lowerRowsV, lowerRowsV];

  const renderForm40Sheet = (isFilled: boolean) => {
    const buf = new Uint8ClampedArray(imgW * imgH * 4).fill(255);
    const setBufPx = (x: number, y: number, g: number) => {
      const ix = Math.round(x);
      const iy = Math.round(y);
      if (ix < 0 || ix >= imgW || iy < 0 || iy >= imgH) return;
      const p = (iy * imgW + ix) * 4;
      buf[p] = buf[p + 1] = buf[p + 2] = g;
      buf[p + 3] = 255;
    };
    const drawSq = (cx: number, cy: number, half: number, g = 14) => {
      for (let y = Math.floor(cy - half); y <= Math.ceil(cy + half); y++) {
        for (let x = Math.floor(cx - half); x <= Math.ceil(cx + half); x++) {
          setBufPx(x, y, g);
        }
      }
    };
    const drawBub = (cx: number, cy: number, rx: number, ry: number, filled: boolean, wm: boolean) => {
      for (let y = Math.floor(cy - ry - 2); y <= Math.ceil(cy + ry + 2); y++) {
        for (let x = Math.floor(cx - rx - 2); x <= Math.ceil(cx + rx + 2); x++) {
          const dx = (x - cx) / rx;
          const dy = (y - cy) / ry;
          const d2 = dx * dx + dy * dy;
          if (filled && d2 <= 0.88) {
            setBufPx(x, y, 24);
          } else if (d2 >= 0.76 && d2 <= 1.18) {
            setBufPx(x, y, 75);
          } else if (wm && d2 <= 0.3 && Math.abs(dx) < 0.25) {
            setBufPx(x, y, 185);
          }
        }
      }
    };

    const sq = 11;
    drawSq(quad.tl.x, quad.tl.y, sq);
    drawSq(quad.tr.x, quad.tr.y, sq);
    drawSq(quad.br.x, quad.br.y, sq);
    drawSq(quad.bl.x, quad.bl.y, sq);
    drawSq(quad.tl.x, toY(0.5), sq);
    drawSq(quad.tr.x, toY(0.5), sq);

    const ru = 0.01;
    const rv = 0.007;
    for (let c = 0; c < sbdCols.length; c++) {
      for (let r = 0; r < 10; r++) {
        drawBub(
          toX(sbdCols[c]),
          toY(upperRowsV[r]),
          ru * innerW,
          rv * innerH,
          isFilled && targetSbd[c] === String(r),
          true
        );
      }
    }
    for (let c = 0; c < codeCols.length; c++) {
      for (let r = 0; r < 10; r++) {
        drawBub(
          toX(codeCols[c]),
          toY(upperRowsV[r]),
          ru * innerW,
          rv * innerH,
          isFilled && targetCode[c] === String(r),
          true
        );
      }
    }
    for (let b = 0; b < 4; b++) {
      for (let qi = 0; qi < 10; qi++) {
        const qNum = b * 10 + qi + 1;
        for (let ci = 0; ci < 4; ci++) {
          drawBub(
            toX(p1ColsSet[b][ci]),
            toY(p1RowsSet[b][qi]),
            ru * innerW,
            rv * innerH,
            isFilled && targetAns[qNum] === choices[ci],
            false
          );
        }
      }
    }
    return buf;
  };

  // Run CV inference on blank watermarked sheet
  const blankRgba = renderForm40Sheet(false);
  const warped = warpRgbaPerspective(blankRgba, imgW, imgH, quad, 900, Math.round(900 * aspect), 0, 0);
  const gray = rgbaToGrayscale(warped.data, warped.width, warped.height);
  const inferred = inferTemplateGeometryFromWarpedGray(gray, warped.width, warped.height);
  assert.ok(inferred, 'Expected Form40-style layout to be inferred');
  assert.equal(inferred.sbdRegion?.columns, 6);
  assert.equal(inferred.examCodeRegion?.columns, 3);
  assert.equal(inferred.part1Blocks.length, 4);
  assert.deepEqual(
    inferred.part1Blocks.map((b) => [b.startQuestion, b.questionCount]),
    [
      [1, 10],
      [11, 10],
      [21, 10],
      [31, 10],
    ]
  );

  const filledRgba = renderForm40Sheet(true);

  const form40Tpl = {
    id: 'tpl-form40-reg',
    name: 'Phiếu 40 câu 2 tầng',
    description: 'Regression 40Q',
    isBuiltIn: false,
    aspectRatio: aspect,
    fiducialStyle: 'four_corners_black' as const,
    geometry: inferred,
  };
  const classic50 = createClassic50Template('tpl-classic50-reg');
  const mismatchedCfg: ExamConfig = {
    part1Count: 50,
    part1PointsPerQ: 0.25,
    part2Count: 0,
    part2MaxPointsPerQ: 0,
    part3Count: 0,
    part3PointsPerQ: 0,
    includePart4Essay: false,
    part4MaxPoints: 0,
  };

  // Auto-select correct Form40 template even with mismatched part1Count=50 AND upside-down quad!
  const upsideDownQuad = { tl: quad.br, tr: quad.bl, br: quad.tl, bl: quad.tr };
  const autoScan = warpAndScanWithTemplateAutoDetect(
    filledRgba,
    imgW,
    imgH,
    upsideDownQuad,
    mismatchedCfg,
    0.24,
    [CV1239_BUILT_IN_TEMPLATE, classic50, form40Tpl],
    'auto',
    0
  );
  assert.equal(autoScan.templateUsed.id, form40Tpl.id);
  assert.equal(autoScan.wasFlipped180, true);
  assert.equal(autoScan.detected.sbd, targetSbd);
  assert.equal(autoScan.detected.examCode, `0${targetCode}`);
  for (let q = 1; q <= 40; q++) {
    assert.equal(autoScan.detected.part1[q], targetAns[q], `Mismatch at Q${q}`);
  }
});

test('CV excludes table write-in boxes, label strips, and header circles, resists snap-hop, and reconciles AI layout', async () => {
  const {
    inferTemplateGeometryFromWarpedGray,
    reconcileAiAndCvTemplateGeometry,
    refineCustomTemplateGeometryFromWarpedGray,
  } = await import('./customTemplates');
  const { rgbaToGrayscale } = await import('./detector');

  const w = 900;
  const h = 1330;
  const rgba = new Uint8ClampedArray(w * h * 4).fill(255);

  const setPx = (x: number, y: number, g: number) => {
    const ix = Math.round(x);
    const iy = Math.round(y);
    if (ix < 0 || ix >= w || iy < 0 || iy >= h) return;
    const p = (iy * w + ix) * 4;
    rgba[p] = rgba[p + 1] = rgba[p + 2] = g;
    rgba[p + 3] = 255;
  };
  const drawHollowCircle = (u: number, v: number, solidCenter = false) => {
    const cx = u * w;
    const cy = v * h;
    const rx = 0.0085 * w;
    const ry = 0.0058 * h;
    for (let y = Math.floor(cy - ry - 2); y <= Math.ceil(cy + ry + 2); y++) {
      for (let x = Math.floor(cx - rx - 2); x <= Math.ceil(cx + rx + 2); x++) {
        const dx = (x - cx) / rx;
        const dy = (y - cy) / ry;
        const d2 = dx * dx + dy * dy;
        if (solidCenter && d2 <= 0.55) setPx(x, y, 30);
        else if (d2 >= 0.74 && d2 <= 1.18) setPx(x, y, 50);
      }
    }
  };
  const drawSquareBox = (u: number, v: number) => {
    const cx = Math.round(u * w);
    const cy = Math.round(v * h);
    const hw = Math.round(0.008 * w);
    const hh = Math.round(0.008 * h);
    for (let x = cx - hw; x <= cx + hw; x++) {
      setPx(x, cy - hh, 40);
      setPx(x, cy + hh, 40);
    }
    for (let y = cy - hh; y <= cy + hh; y++) {
      setPx(cx - hw, y, 40);
      setPx(cx + hw, y, 40);
    }
  };

  // SBD 6x10 + left (0)..(9) label strip + top square write-in boxes + vertical table grid lines
  const sbdCols = [0.767, 0.788, 0.809, 0.83, 0.851, 0.872];
  const digitRows = Array.from({ length: 10 }, (_, r) => 0.076 + r * 0.0215);
  for (const cu of sbdCols) {
    drawSquareBox(cu, 0.032);
    drawSquareBox(cu, 0.053);
    for (const rv of digitRows) {
      drawHollowCircle(cu, rv, false);
    }
  }
  // Left (0)..(9) dark label glyphs next to SBD
  for (const rv of digitRows) {
    drawHollowCircle(0.743, rv, true);
  }
  // Mã đề 3x10 + write-in boxes
  const codeCols = [0.928, 0.95, 0.972];
  for (const cu of codeCols) {
    drawSquareBox(cu, 0.032);
    drawSquareBox(cu, 0.053);
    for (const rv of digitRows) {
      drawHollowCircle(cu, rv, false);
    }
  }

  // 2x25 Part I blocks with bold dark (A)(B)(C)(D) header circles directly above Q1 and Q26
  const p1Left = [0.16, 0.21, 0.26, 0.31];
  const p1Right = [0.58, 0.63, 0.68, 0.73];
  const p1Rows = Array.from({ length: 25 }, (_, r) => 0.382 + r * 0.0235 + Math.floor(r / 5) * 0.004);
  for (const cols of [p1Left, p1Right]) {
    for (const cu of cols) {
      drawHollowCircle(cu, 0.357, true); // Bold printed header circle (must be excluded!)
      for (const rv of p1Rows) {
        drawHollowCircle(cu, rv, false);
      }
    }
  }

  const gray = rgbaToGrayscale(rgba, w, h);
  const cvGeom = inferTemplateGeometryFromWarpedGray(gray, w, h);
  assert.ok(cvGeom, 'Expected 50Q form geometry to be inferred');
  assert.equal(cvGeom.sbdRegion?.columns, 6);
  assert.ok(cvGeom.sbdRegion!.v0 > 0.068 && cvGeom.sbdRegion!.v0 < 0.085, `SBD v0 hopped onto box row: ${cvGeom.sbdRegion!.v0}`);
  assert.ok(cvGeom.sbdRegion!.u0 > 0.758 && cvGeom.sbdRegion!.u0 < 0.775, `SBD u0 hopped onto label strip: ${cvGeom.sbdRegion!.u0}`);
  assert.equal(cvGeom.examCodeRegion?.columns, 3);
  assert.equal(cvGeom.part1Blocks.length, 2);
  assert.equal(cvGeom.part1Blocks[0].questionCount, 25);
  assert.equal(cvGeom.part1Blocks[1].questionCount, 25);
  assert.ok(cvGeom.part1Blocks[0].v0 > 0.372, `Part I v0 hopped onto header row: ${cvGeom.part1Blocks[0].v0}`);

  // Perturb true bounds (simulate AI slightly stretched/shifted box): refiner must NOT hop onto label col or header!
  const perturbed = {
    ...cvGeom,
    sbdRegion: {
      ...cvGeom.sbdRegion!,
      u0: cvGeom.sbdRegion!.u0 - 0.008,
      u1: cvGeom.sbdRegion!.u1 + 0.006,
      v0: cvGeom.sbdRegion!.v0 - 0.006,
      v1: cvGeom.sbdRegion!.v1 + 0.006,
      colCoordsU: undefined,
      rowCoordsV: undefined,
    },
  };
  const snapped = refineCustomTemplateGeometryFromWarpedGray(gray, w, h, 0, 0, w, h, perturbed).geometry;
  assert.ok(Math.abs(snapped.sbdRegion!.u0 - 0.767) < 0.004, `Refiner u0 drifted: ${snapped.sbdRegion!.u0}`);
  assert.ok(Math.abs(snapped.sbdRegion!.v0 - 0.076) < 0.004, `Refiner v0 drifted: ${snapped.sbdRegion!.v0}`);

  // AI+CV reconciliation repairs bad AI guesses (7 SBD cols, v0 on [ ] box, 26-row header-included Part I)
  const flawedAi = {
    sbdRegion: { u0: 0.742, u1: 0.873, v0: 0.032, v1: 0.27, columns: 7, rows: 10, radiusU: 0.0085, radiusV: 0.006 },
    examCodeRegion: { u0: 0.925, u1: 0.975, v0: 0.05, v1: 0.27, columns: 3, rows: 10, radiusU: 0.0085, radiusV: 0.006 },
    part1Blocks: [
      { u0: 0.16, u1: 0.31, v0: 0.357, v1: 0.96, startQuestion: 1, questionCount: 26, optionsCount: 4, radiusU: 0.009, radiusV: 0.0065 },
      { u0: 0.58, u1: 0.73, v0: 0.357, v1: 0.96, startQuestion: 27, questionCount: 26, optionsCount: 4, radiusU: 0.009, radiusV: 0.0065 },
    ],
    part2Blocks: [],
    part3Blocks: [],
    nameStripRegion: { u0: 0.12, u1: 0.55, v0: 0.12, v1: 0.22 },
  };
  const reconciled = reconcileAiAndCvTemplateGeometry(flawedAi, cvGeom);
  assert.equal(reconciled.sbdRegion?.columns, 6);
  assert.ok(reconciled.sbdRegion!.v0 > 0.07);
  assert.equal(reconciled.part1Blocks[0].questionCount, 25);
  assert.equal(reconciled.part1Blocks[1].startQuestion, 26);
  assert.deepEqual(reconciled.nameStripRegion, flawedAi.nameStripRegion);
});

test('Four-corner fiducial lock stays sub-2.5px accurate on light beige desk with dark clutter', () => {
  const deskW = 1000;
  const deskH = 1400;
  const rgba = new Uint8ClampedArray(deskW * deskH * 4);
  // Light beige desk background RGB(168, 160, 148)
  for (let i = 0; i < deskW * deskH; i++) {
    rgba[i * 4] = 168;
    rgba[i * 4 + 1] = 160;
    rgba[i * 4 + 2] = 148;
    rgba[i * 4 + 3] = 255;
  }

  const trueQuad = {
    tl: { x: 118, y: 94 },
    tr: { x: 874, y: 112 },
    br: { x: 896, y: 1304 },
    bl: { x: 96, y: 1288 },
  };
  const H = computeRectToQuadHomography(1000, 1480, trueQuad);

  // Fill perspective-warped white paper interior with soft top-to-bottom illumination gradient
  const poly = [trueQuad.tl, trueQuad.tr, trueQuad.br, trueQuad.bl];
  const pointInPoly = (x: number, y: number) => {
    let inside = false;
    for (let i = 0, j = 3; i < 4; j = i++) {
      const xi = poly[i].x, yi = poly[i].y;
      const xj = poly[j].x, yj = poly[j].y;
      if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) {
        inside = !inside;
      }
    }
    return inside;
  };
  for (let y = 70; y < 1330; y++) {
    for (let x = 70; x < 920; x++) {
      if (pointInPoly(x, y)) {
        const shade = Math.round(248 - (y / deskH) * 28);
        const p = (y * deskW + x) * 4;
        rgba[p] = rgba[p + 1] = rgba[p + 2] = shade;
      }
    }
  }

  // Draw 4 outer fiducial black squares inside true paper margin + 2 inner timing squares + desk clutter
  const drawQuadRect = (cx: number, cy: number, half: number) => {
    for (let y = Math.floor(cy - half); y <= Math.ceil(cy + half); y++) {
      if (y < 0 || y >= deskH) continue;
      for (let x = Math.floor(cx - half); x <= Math.ceil(cx + half); x++) {
        if (x < 0 || x >= deskW) continue;
        const p = (y * deskW + x) * 4;
        rgba[p] = rgba[p + 1] = rgba[p + 2] = 16;
      }
    }
  };
  const margin = 12;
  const fTL = applyHomography(H, margin, margin);
  const fTR = applyHomography(H, 1000 - margin, margin);
  const fBR = applyHomography(H, 1000 - margin, 1480 - margin);
  const fBL = applyHomography(H, margin, 1480 - margin);
  for (const pt of [fTL, fTR, fBR, fBL]) {
    drawQuadRect(pt.x, pt.y, 11);
  }
  // Extra internal squares along middle edges (like Form_40)
  drawQuadRect(applyHomography(H, 30, 740).x, applyHomography(H, 30, 740).y, 10);
  drawQuadRect(applyHomography(H, 970, 740).x, applyHomography(H, 970, 740).y, 10);

  // Add dark desk clutter squares outside the sheet on all 4 margins
  for (const c of [
    { x: 35, y: 38 },
    { x: 960, y: 42 },
    { x: 38, y: 1360 },
    { x: 958, y: 1358 },
  ]) {
    drawQuadRect(c.x, c.y, 14);
  }

  const res = detectFiducialCorners(rgba, deskW, deskH, { mode: 'auto', allow180Flip: false });
  assert.equal(res.autoDetected, true);
  assert.equal(res.foundCount, 4);
  assert.ok(Math.hypot(res.quad.tl.x - fTL.x, res.quad.tl.y - fTL.y) < 2.5);
  assert.ok(Math.hypot(res.quad.tr.x - fTR.x, res.quad.tr.y - fTR.y) < 2.5);
  assert.ok(Math.hypot(res.quad.br.x - fBR.x, res.quad.br.y - fBR.y) < 2.5);
  assert.ok(Math.hypot(res.quad.bl.x - fBL.x, res.quad.bl.y - fBL.y) < 2.5);
});

test('Wave 2: batch skip policy preserves existing SBD and avoids duplicates', () => {
  const baseConfig: ExamConfig = {
    part1Count: 2,
    part1PointsPerQ: 0.5,
    part2Count: 0,
    part2MaxPointsPerQ: 1,
    part3Count: 0,
    part3PointsPerQ: 0,
    includePart4Essay: false,
    part4MaxPoints: 0,
  };
  const key: AnswerKey = { code: '0101', part1: { 1: 'A', 2: 'B' }, part2: {}, part3: {} };
  const makePaper = (id: string, sbd: string): GradedPaper => {
    const detected = {
      sbd,
      sbdDigits: sbd.split(''),
      examCode: '0101',
      examCodeDigits: ['0', '1', '0', '1'],
      part1: { 1: 'A' as const, 2: 'B' as const },
      part2: {},
      part3: {},
      part3Columns: {},
      warnings: [],
      averageConfidence: 0.99,
    };
    return {
      id,
      examId: 'ex-skip',
      sbd,
      examCode: '0101',
      scannedAt: '2026-05-15T08:00:00.000Z',
      detected,
      part4Score: 0,
      breakdown: gradeSheet(detected, key, baseConfig, 0),
    };
  };

  const existing = [makePaper('p-existing', '24010001')];
  const incoming = [
    makePaper('p-dup-existing', '24010001'),
    makePaper('p-new-1', '24010002'),
    makePaper('p-dup-batch', '24010002'),
  ];

  const skipped = mergeBatchIntoPapers(existing, incoming, 'skip');
  assert.equal(skipped.length, 2);
  assert.equal(skipped.find((p) => p.sbd === '24010001')?.id, 'p-existing');
  assert.equal(skipped.find((p) => p.sbd === '24010002')?.id, 'p-new-1');
});

test('Wave 2: 120-question createEmptyAnswerKey and PDF answer parser support >40 questions', () => {
  const key120 = createEmptyAnswerKey('0307', { part1Count: 120, part2Count: 4, part3Count: 2 });
  assert.equal(Object.keys(key120.part1).length, 120);
  assert.equal(key120.part1[120], null);
  assert.equal(Object.keys(key120.part2).length, 4);
  assert.equal(Object.keys(key120.part3).length, 2);

  const parsed = parseAnswerKeysFromPdfPages(
    [
      {
        pageNumber: 1,
        fullText: 'MÃ ĐỀ: 307\nPHẦN I\nCâu 1: A  Câu 45: B  Câu 100: C  Câu 120: D',
        lines: [
          { y: 700, cells: [{ x: 10, text: 'MÃ ĐỀ: 307' }], text: 'MÃ ĐỀ: 307' },
          { y: 680, cells: [{ x: 10, text: 'PHẦN I' }], text: 'PHẦN I' },
          {
            y: 660,
            cells: [{ x: 10, text: 'Câu 1: A  Câu 45: B  Câu 100: C  Câu 120: D' }],
            text: 'Câu 1: A  Câu 45: B  Câu 100: C  Câu 120: D',
          },
        ],
      },
    ],
    'de_120_cau.pdf'
  );
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].code, '0307');
  assert.equal(parsed[0].key.part1[1], 'A');
  assert.equal(parsed[0].key.part1[45], 'B');
  assert.equal(parsed[0].key.part1[100], 'C');
  assert.equal(parsed[0].key.part1[120], 'D');
});

test('Wave 2: offline deletion tombstones prevent resurrected exams/papers during cloud merge', () => {
  const cfg: ExamConfig = {
    part1Count: 1,
    part1PointsPerQ: 1,
    part2Count: 0,
    part2MaxPointsPerQ: 1,
    part3Count: 0,
    part3PointsPerQ: 0,
    includePart4Essay: false,
    part4MaxPoints: 0,
  };
  const key: AnswerKey = { code: '0101', part1: { 1: 'A' }, part2: {}, part3: {} };
  const makePaper = (id: string, examId: string, sbd: string): GradedPaper => {
    const detected = {
      sbd,
      sbdDigits: sbd.split(''),
      examCode: '0101',
      examCodeDigits: ['0', '1', '0', '1'],
      part1: { 1: 'A' as const },
      part2: {},
      part3: {},
      part3Columns: {},
      warnings: [],
      averageConfidence: 1,
    };
    return {
      id,
      examId,
      sbd,
      examCode: '0101',
      scannedAt: '2026-05-15T08:00:00.000Z',
      detected,
      part4Score: 0,
      breakdown: gradeSheet(detected, key, cfg, 0),
    };
  };

  const cloudExamKept: Exam = {
    id: 'ex-keep',
    name: 'Kept Exam',
    subject: 'Toán',
    date: '2026-05-15',
    presetId: 'custom',
    config: cfg,
    answerKeys: [key],
    papers: [makePaper('p-keep', 'ex-keep', '24010001'), makePaper('p-deleted', 'ex-keep', '24010002')],
  };
  const cloudExamDeleted: Exam = {
    id: 'ex-deleted',
    name: 'Deleted Offline Exam',
    subject: 'Lý',
    date: '2026-05-15',
    presetId: 'custom',
    config: cfg,
    answerKeys: [key],
    papers: [],
  };

  const merged = mergeExamsLocalAndCloud(
    [{ ...cloudExamKept, papers: [makePaper('p-keep', 'ex-keep', '24010001')] }],
    [cloudExamKept, cloudExamDeleted],
    {},
    new Set(),
    new Set(['ex-deleted']),
    new Set(['p-deleted'])
  );

  assert.equal(merged.length, 1);
  assert.equal(merged[0].id, 'ex-keep');
  assert.equal(merged[0].papers.length, 1);
  assert.equal(merged[0].papers[0].id, 'p-keep');
});

test('Wave 2: omrWorkerClient falls back cleanly in Node environment', async () => {
  const w = 100;
  const h = 140;
  const rgba = new Uint8ClampedArray(w * h * 4);
  rgba.fill(245);
  const res = await detectAndScanSheetAsync({
    rgba,
    width: w,
    height: h,
    config: {
      part1Count: 4,
      part1PointsPerQ: 0.25,
      part2Count: 0,
      part2MaxPointsPerQ: 1,
      part3Count: 0,
      part3PointsPerQ: 0,
      includePart4Essay: false,
      part4MaxPoints: 0,
    },
    sensitivity: 0.24,
    templates: [],
    answerKeys: [],
  });
  assert.equal(res.detected.templateIdUsed, BUILT_IN_CV1239_TEMPLATE_ID);
  assert.ok(res.breakdown !== null);
});

test('Frame quality analyzer detects blur, glare, low-light, and sharp frames accurately', async () => {
  const { assessFrameQuality } = await import('./calibration');
  const w = 160;
  const h = 120;

  // 1. Sharp high-contrast checkerboard frame -> no issue
  const sharp = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const p = (y * w + x) * 4;
      const v = ((Math.floor(x / 3) + Math.floor(y / 3)) % 2 === 0) ? 210 : 70;
      sharp[p] = v;
      sharp[p + 1] = v;
      sharp[p + 2] = v;
      sharp[p + 3] = 255;
    }
  }
  const sharpRes = assessFrameQuality(sharp, w, h);
  assert.equal(sharpRes.issue, null);
  assert.equal(sharpRes.isBlurry, false);
  assert.equal(sharpRes.isGlare, false);
  assert.equal(sharpRes.isLowLight, false);

  // 2. Smooth uniform gray frame -> blurry
  const blurry = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    const p = i * 4;
    blurry[p] = 155;
    blurry[p + 1] = 155;
    blurry[p + 2] = 155;
    blurry[p + 3] = 255;
  }
  const blurRes = assessFrameQuality(blurry, w, h);
  assert.equal(blurRes.isBlurry, true);
  assert.equal(blurRes.issue, 'blur');
  assert.ok(blurRes.hint && blurRes.hint.length > 0);

  // 3. Over-exposed specular glare frame -> glare
  const glared = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const p = (y * w + x) * 4;
      const v = x < w * 0.7 ? 252 : 90;
      glared[p] = v;
      glared[p + 1] = v;
      glared[p + 2] = v;
      glared[p + 3] = 255;
    }
  }
  const glareRes = assessFrameQuality(glared, w, h);
  assert.equal(glareRes.isGlare, true);
  assert.equal(glareRes.issue, 'glare');

  // 4. Dark low-light frame -> low_light
  const dark = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const p = (y * w + x) * 4;
      const v = ((x + y) % 2 === 0) ? 48 : 30;
      dark[p] = v;
      dark[p + 1] = v;
      dark[p + 2] = v;
      dark[p + 3] = 255;
    }
  }
  const darkRes = assessFrameQuality(dark, w, h);
  assert.equal(darkRes.isLowLight, true);
  assert.equal(darkRes.issue, 'low_light');
});

test('Auto-threshold calibration recovers faint 2B pencil CV 1239 sheets while staying safe on blank sheets', async () => {
  const { calibrateSheetSensitivity } = await import('./calibration');
  const { analyzeWarpedSheetRgba } = await import('./detector');

  // Unit check: faint 2B pencil cluster around 0.17–0.20 vs empty 0.02–0.05
  const faintGroups = Array.from({ length: 16 }, () => [0.03, 0.18, 0.04, 0.02]);
  const calFaint = calibrateSheetSensitivity(faintGroups, 0.24);
  assert.equal(calFaint.adjusted, true);
  assert.ok(
    calFaint.effectiveSensitivity < 0.18,
    `Expected calibrated threshold < 0.18, got ${calFaint.effectiveSensitivity}`
  );
  assert.ok(calFaint.effectiveSensitivity >= 0.12);

  // Unit check: completely blank sheet stays conservative at base sensitivity
  const blankGroups = Array.from({ length: 16 }, () => [0.02, 0.03, 0.04, 0.02]);
  const calBlank = calibrateSheetSensitivity(blankGroups, 0.24);
  assert.equal(calBlank.adjusted, false);
  assert.equal(calBlank.effectiveSensitivity, 0.24);

  // Synthetic warped CV 1239 sheet with faint 2B pencil marks (luma 198 on 245 white paper -> ~0.18 darkness)
  const buf = new Uint8ClampedArray(WARP_WIDTH * WARP_HEIGHT * 4);
  for (let i = 0; i < WARP_WIDTH * WARP_HEIGHT; i++) {
    const p = i * 4;
    buf[p] = 245;
    buf[p + 1] = 245;
    buf[p + 2] = 245;
    buf[p + 3] = 255;
  }

  const fillCircle = (u: number, v: number, ru: number, luma: number) => {
    const cx = u * WARP_WIDTH;
    const cy = v * WARP_HEIGHT;
    const r = ru * WARP_WIDTH;
    const r2 = r * r;
    const x0 = Math.max(0, Math.floor(cx - r));
    const x1 = Math.min(WARP_WIDTH - 1, Math.ceil(cx + r));
    const y0 = Math.max(0, Math.floor(cy - r));
    const y1 = Math.min(WARP_HEIGHT - 1, Math.ceil(cy + r));
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const dx = x - cx;
        const dy = y - cy;
        if (dx * dx + dy * dy <= r2) {
          const p = (y * WARP_WIDTH + x) * 4;
          buf[p] = luma;
          buf[p + 1] = luma;
          buf[p + 2] = luma;
        }
      }
    }
  };

  const targetSbd = '24010589';
  for (let c = 0; c < 8; c++) {
    fillCircle(SBD_COLS_U[c], SBD_ROWS_V[Number(targetSbd[c])], SBD_RADIUS_U, 198);
  }
  const targetCode = '0102';
  for (let c = 0; c < 4; c++) {
    fillCircle(EXAM_CODE_COLS_U[c], EXAM_CODE_ROWS_V[Number(targetCode[c])], EXAM_CODE_RADIUS_U, 198);
  }
  const targetP1: Part1Choice[] = ['A', 'C', 'B', 'D', 'A', 'B', 'C', 'D', 'D', 'A', 'B', 'C'];
  const opts: Part1Choice[] = ['A', 'B', 'C', 'D'];
  for (let q = 1; q <= 12; q++) {
    const block = Math.floor((q - 1) / 10);
    const row = (q - 1) % 10;
    const oi = opts.indexOf(targetP1[q - 1]);
    fillCircle(PART1_BLOCK_COLS_U[block][oi], PART1_ROWS_V[row], PART1_RADIUS_U, 198);
  }

  const cfg: ExamConfig = {
    part1Count: 12,
    part1PointsPerQ: 0.25,
    part2Count: 0,
    part2MaxPointsPerQ: 1,
    part3Count: 0,
    part3PointsPerQ: 0.5,
    includePart4Essay: false,
    part4MaxPoints: 0,
  };

  // Manual 0.24 misses faint pencil marks
  const manualRes = analyzeWarpedSheetRgba(
    buf,
    WARP_WIDTH,
    WARP_HEIGHT,
    0,
    0,
    WARP_WIDTH,
    WARP_HEIGHT,
    cfg,
    0.24,
    false
  );
  assert.equal(manualRes.sbd, '????????');

  // Auto-calibrated recovers SBD, exam code, and all 12 answers
  const autoRes = analyzeWarpedSheetRgba(
    buf,
    WARP_WIDTH,
    WARP_HEIGHT,
    0,
    0,
    WARP_WIDTH,
    WARP_HEIGHT,
    cfg,
    0.24,
    true
  );
  assert.equal(autoRes.autoCalibrated, true);
  assert.ok((autoRes.calibratedSensitivity ?? 1) < 0.20);
  assert.equal(autoRes.sbd, targetSbd);
  assert.equal(autoRes.examCode, targetCode);
  for (let q = 1; q <= 12; q++) {
    assert.equal(autoRes.part1[q], targetP1[q - 1], `Auto-calibrated Q${q} mismatch`);
  }

  // Blank warped sheet with autoCalibrate=true produces zero false positives
  const blankBuf = new Uint8ClampedArray(WARP_WIDTH * WARP_HEIGHT * 4);
  blankBuf.fill(245);
  const blankRes = analyzeWarpedSheetRgba(
    blankBuf,
    WARP_WIDTH,
    WARP_HEIGHT,
    0,
    0,
    WARP_WIDTH,
    WARP_HEIGHT,
    cfg,
    0.24,
    true
  );
  assert.equal(blankRes.autoCalibrated, false);
  assert.equal(blankRes.sbd, '????????');
  for (let q = 1; q <= 12; q++) {
    assert.equal(blankRes.part1[q], null, `Blank sheet Q${q} should stay null`);
  }
});

test('Saved Class Rosters merge, multi-class comparison, cross-exam comparison, and backup round-trip', async () => {
  const {
    mergeSavedClassRosters,
    computeMultiClassComparison,
    computeCrossExamComparison,
  } = await import('../utils/rosterUtils');
  const { buildWorkspaceBackupPayload, validateWorkspaceBackupPayload } = await import(
    '../utils/backupRestore'
  );

  const class12A1 = {
    id: 'cls-12a1',
    name: '12A1',
    students: { '001234': 'Nguyễn Văn A', '001235': 'Trần Thị B' },
    updatedAt: '2026-05-20T08:00:00.000Z',
  };
  const class12A2 = {
    id: 'cls-12a2',
    name: '12A2',
    students: { '002001': 'Lê Văn C', '002002': 'Phạm Thị D' },
    updatedAt: '2026-05-20T08:00:00.000Z',
  };

  const mergedRoster = mergeSavedClassRosters([class12A1, class12A2]);
  assert.equal(Object.keys(mergedRoster).length, 4);
  assert.equal(mergedRoster['001234'], 'Nguyễn Văn A');
  assert.equal(mergedRoster['002002'], 'Phạm Thị D');

  const cfg: ExamConfig = {
    part1Count: 20,
    part1PointsPerQ: 0.5,
    part2Count: 0,
    part2MaxPointsPerQ: 0,
    part3Count: 0,
    part3PointsPerQ: 0,
    includePart4Essay: false,
    part4MaxPoints: 0,
  };
  const key = createEmptyAnswerKey('0101', cfg);
  for (let q = 1; q <= 20; q++) {
    key.part1[q] = 'A';
  }

  const makeScoredPaper = (id: string, sbd: string, totalScore: number): GradedPaper => {
    const correctCount = Math.round(totalScore / 0.5);
    const part1: Record<number, Part1Choice | null> = {};
    for (let q = 1; q <= 20; q++) {
      part1[q] = q <= correctCount ? 'A' : 'B';
    }
    const detected = {
      sbd,
      sbdDigits: [],
      examCode: '0101',
      examCodeDigits: [],
      part1,
      part2: {},
      part3: {},
      part3Columns: {},
      warnings: [],
      averageConfidence: 1,
    };
    return {
      id,
      examId: 'ex-multi',
      sbd,
      examCode: '0101',
      scannedAt: '2026-05-20T09:00:00.000Z',
      detected,
      part4Score: 0,
      breakdown: gradeSheet(detected, key, cfg, 0),
    };
  };

  // Note: '1234' matches '001234' via leading-zero normalization; '999999' goes to Chưa xếp lớp
  const papers: GradedPaper[] = [
    makeScoredPaper('p1', '1234', 9.0),
    makeScoredPaper('p2', '001235', 7.0),
    makeScoredPaper('p3', '002001', 4.0),
    makeScoredPaper('p4', '002002', 6.0),
    makeScoredPaper('p5', '999999', 8.5),
  ];

  const rows = computeMultiClassComparison(papers, [class12A1, class12A2]);
  assert.equal(rows.length, 3);
  const rowA1 = rows.find((r) => r.classId === 'cls-12a1')!;
  const rowA2 = rows.find((r) => r.classId === 'cls-12a2')!;
  const rowUnassigned = rows.find((r) => r.classId === '__unassigned__')!;
  assert.equal(rowA1.gradedCount, 2);
  assert.equal(rowA1.averageScore, 8);
  assert.equal(rowA1.passRate, 100);
  assert.equal(rowA2.gradedCount, 2);
  assert.equal(rowA2.averageScore, 5);
  assert.equal(rowA2.passRate, 50);
  assert.equal(rowUnassigned.gradedCount, 1);

  const examA: Exam = {
    id: 'ex-a',
    name: 'Toán 12A1',
    subject: 'Toán',
    date: '2026-05-20',
    presetId: 'toan-2025',
    config: cfg,
    answerKeys: [key],
    papers: [makeScoredPaper('ea1', '001234', 9.0)],
  };
  const examB: Exam = {
    id: 'ex-b',
    name: 'Toán 12A2',
    subject: 'Toán',
    date: '2026-05-20',
    presetId: 'toan-2025',
    config: cfg,
    answerKeys: [key],
    papers: [makeScoredPaper('eb1', '002001', 5.0)],
  };
  const crossRows = computeCrossExamComparison([examA, examB]);
  assert.equal(crossRows.length, 2);
  assert.equal(crossRows[0].averageScore, 9);
  assert.equal(crossRows[1].averageScore, 5);

  // Backup round-trip with savedClassRosters & prototype-pollution sanitization
  const backup = buildWorkspaceBackupPayload([examA], [], [class12A1, class12A2]);
  const rawWithProto = JSON.parse(JSON.stringify(backup)) as Record<string, unknown>;
  const rostersArr = rawWithProto.savedClassRosters as Array<{ students: Record<string, string> }>;
  rostersArr[0].students['__proto__'] = 'bad';
  const validated = validateWorkspaceBackupPayload(rawWithProto);
  assert.equal(validated.ok, true);
  if (validated.ok) {
    assert.equal(validated.savedClassRosters.length, 2);
    assert.equal(Object.prototype.hasOwnProperty.call(validated.savedClassRosters[0].students, '__proto__'), false);
    assert.equal(validated.savedClassRosters[0].students['001234'], 'Nguyễn Văn A');
  }
});

test('All 8 built-in Vietnamese templates (CV 1239 + 40/50/60/100/120/Horizontal/Rọc Phách) auto-detect and grade 100%', async () => {
  const {
    ALL_BUILT_IN_TEMPLATES,
    STANDARD_BUILT_IN_TEMPLATES,
    renderCustomTemplateSampleRgba,
    warpAndScanWithTemplateAutoDetect,
  } = await import('./customTemplates');

  assert.equal(ALL_BUILT_IN_TEMPLATES.length, 8);
  assert.equal(STANDARD_BUILT_IN_TEMPLATES.length, 7);

  const letters: Part1Choice[] = ['A', 'B', 'C', 'D'];
  for (const tpl of STANDARD_BUILT_IN_TEMPLATES) {
    const totalQ = tpl.geometry.part1Blocks.reduce((sum, b) => sum + b.questionCount, 0);
    const hasSbd = Boolean(tpl.geometry.sbdRegion);
    const codeCols = tpl.geometry.examCodeRegion?.columns ?? 3;
    const targetSbd = hasSbd ? '240589' : '';
    const targetCode = codeCols === 4 ? '1201' : '307';
    const expectedCode = codeCols === 4 ? '1201' : `0${targetCode}`;
    const targetP1: Record<number, Part1Choice> = {};
    for (let q = 1; q <= totalQ; q++) {
      targetP1[q] = letters[(q * 5 + totalQ) % 4];
    }

    const rendered = renderCustomTemplateSampleRgba(tpl, {
      width: tpl.aspectRatio < 1 ? 1200 : 1000,
      sbd: targetSbd || undefined,
      examCode: targetCode,
      part1Answers: targetP1,
    });

    const det = detectFiducialCorners(rendered.data, rendered.width, rendered.height, {
      mode: 'auto',
      allow180Flip: true,
    });
    assert.equal(det.autoDetected, true, `${tpl.id}: fiducial auto-detect failed`);
    assert.equal(det.foundCount, 4, `${tpl.id}: expected 4 corners`);

    const cfg: ExamConfig = {
      part1Count: totalQ,
      part1PointsPerQ: 10 / totalQ,
      part2Count: 0,
      part2MaxPointsPerQ: 0,
      part3Count: 0,
      part3PointsPerQ: 0,
      includePart4Essay: false,
      part4MaxPoints: 0,
    };

    const res = warpAndScanWithTemplateAutoDetect(
      rendered.data,
      rendered.width,
      rendered.height,
      det.quad,
      cfg,
      0.24,
      ALL_BUILT_IN_TEMPLATES,
      'auto',
      det.verifiedInnerMarkers,
      true
    );

    assert.equal(res.templateUsed.id, tpl.id, `${tpl.id}: auto-detect picked wrong template ${res.templateUsed.id}`);
    assert.equal(res.detected.sbd, targetSbd, `${tpl.id}: SBD mismatch`);
    assert.equal(res.detected.examCode, expectedCode, `${tpl.id}: examCode mismatch`);
    for (let q = 1; q <= totalQ; q++) {
      assert.equal(res.detected.part1[q], targetP1[q], `${tpl.id}: Q${q} mismatch`);
    }
  }
});

test('Transparent PNG compositing, landscape 180-deg flip, bold-header tilted 120Q, and blank-sheet auto-cal guard', async () => {
  const {
    ALL_BUILT_IN_TEMPLATES,
    STANDARD_BUILT_IN_TEMPLATES,
    renderCustomTemplateSampleRgba,
    warpAndScanWithTemplateAutoDetect,
  } = await import('./customTemplates');
  const { BUILT_IN_CLASSIC120_4X30_TEMPLATE_ID, BUILT_IN_HORIZONTAL40_TEMPLATE_ID } = await import(
    './standardTemplates'
  );
  const { rgbaToGrayscale } = await import('./detector');

  // 1. Transparent PNG alpha=0 pixels composite onto white paper (255), never black (0)
  const alphaRgba = new Uint8ClampedArray([
    0, 0, 0, 0, // fully transparent -> 255
    0, 0, 0, 255, // opaque black -> 0
    100, 100, 100, 128, // 50% alpha gray -> ~177
  ]);
  const alphaGray = rgbaToGrayscale(alphaRgba, 3, 1);
  assert.equal(alphaGray[0], 255);
  assert.equal(alphaGray[1], 0);
  assert.ok(alphaGray[2] >= 170 && alphaGray[2] <= 185);

  const letters: Part1Choice[] = ['A', 'B', 'C', 'D'];

  // 2. Landscape Horizontal 40Q held 180° upside-down under auto mode (must NOT be hijacked by CV 1239)
  const horizTpl = STANDARD_BUILT_IN_TEMPLATES.find((t) => t.id === BUILT_IN_HORIZONTAL40_TEMPLATE_ID)!;
  const horizAnswers: Record<number, Part1Choice> = {};
  for (let q = 1; q <= 40; q++) horizAnswers[q] = letters[(q * 3 + 1) % 4];
  const horizSheet = renderCustomTemplateSampleRgba(horizTpl, {
    width: 1200,
    sbd: '123456',
    examCode: '405',
    part1Answers: horizAnswers,
  });
  // Rotate 180°
  const horizRot = new Uint8ClampedArray(horizSheet.data.length);
  const hTotal = horizSheet.width * horizSheet.height;
  for (let i = 0; i < hTotal; i++) {
    const src = (hTotal - 1 - i) * 4;
    const dst = i * 4;
    horizRot[dst] = horizSheet.data[src];
    horizRot[dst + 1] = horizSheet.data[src + 1];
    horizRot[dst + 2] = horizSheet.data[src + 2];
    horizRot[dst + 3] = 255;
  }
  const hDet = detectFiducialCorners(horizRot, horizSheet.width, horizSheet.height, {
    mode: 'auto',
    allow180Flip: true,
  });
  assert.equal(hDet.autoDetected, true);
  assert.equal(hDet.verifiedInnerMarkers, 0, 'Landscape sheet must never receive CV 1239 inner marker bonus');
  const hCfg: ExamConfig = {
    part1Count: 40,
    part1PointsPerQ: 0.25,
    part2Count: 0,
    part2MaxPointsPerQ: 0,
    part3Count: 0,
    part3PointsPerQ: 0,
    includePart4Essay: false,
    part4MaxPoints: 0,
  };
  const hRes = warpAndScanWithTemplateAutoDetect(
    horizRot,
    horizSheet.width,
    horizSheet.height,
    hDet.quad,
    hCfg,
    0.24,
    ALL_BUILT_IN_TEMPLATES,
    'auto',
    hDet.verifiedInnerMarkers,
    true
  );
  assert.equal(hRes.templateUsed.id, BUILT_IN_HORIZONTAL40_TEMPLATE_ID);
  assert.equal(hRes.wasFlipped180, true);
  assert.equal(hRes.detected.sbd, '123456');
  assert.equal(hRes.detected.examCode, '0405');
  for (let q = 1; q <= 40; q++) {
    assert.equal(hRes.detected.part1[q], horizAnswers[q], `Horizontal 180° Q${q} mismatch`);
  }

  // 3. Classic 120Q with bold black top header bar & tilted 6.5° on dark desk locks outer corners and reads 120/120
  const tpl120 = STANDARD_BUILT_IN_TEMPLATES.find((t) => t.id === BUILT_IN_CLASSIC120_4X30_TEMPLATE_ID)!;
  const ans120: Record<number, Part1Choice> = {};
  for (let q = 1; q <= 120; q++) ans120[q] = letters[(q * 7 + 2) % 4];
  const sheet120 = renderCustomTemplateSampleRgba(tpl120, {
    width: 1000,
    sbd: '654321',
    examCode: '809',
    part1Answers: ans120,
  });
  // Paint a bold black header title bar right along the top edge between TL and TR (simulating "PHIẾU TRẢ LỜI TRẮC NGHIỆM")
  const titleY0 = Math.round(sheet120.quad.tl.y);
  const titleY1 = Math.round(sheet120.quad.tl.y + 18);
  const titleX0 = Math.round(sheet120.quad.tl.x + (sheet120.quad.tr.x - sheet120.quad.tl.x) * 0.22);
  const titleX1 = Math.round(sheet120.quad.tl.x + (sheet120.quad.tr.x - sheet120.quad.tl.x) * 0.56);
  for (let y = titleY0; y <= titleY1; y++) {
    for (let x = titleX0; x <= titleX1; x++) {
      if ((x % 14) < 8) {
        const p = (y * sheet120.width + x) * 4;
        sheet120.data[p] = 25;
        sheet120.data[p + 1] = 25;
        sheet120.data[p + 2] = 25;
      }
    }
  }
  // Tilt 6.5° onto a dark desk
  const deskW = Math.round(sheet120.width * 1.18);
  const deskH = Math.round(sheet120.height * 1.18);
  const desk = new Uint8ClampedArray(deskW * deskH * 4);
  for (let i = 0; i < deskW * deskH; i++) {
    const p = i * 4;
    desk[p] = 132;
    desk[p + 1] = 138;
    desk[p + 2] = 146;
    desk[p + 3] = 255;
  }
  const rad = (6.5 * Math.PI) / 180;
  const ca = Math.cos(rad);
  const sa = Math.sin(rad);
  for (let dy = 0; dy < deskH; dy++) {
    const ry = dy - deskH * 0.5;
    for (let dx = 0; dx < deskW; dx++) {
      const rx = dx - deskW * 0.5;
      const sx = Math.round((rx * ca + ry * sa) / 0.88 + sheet120.width * 0.5);
      const sy = Math.round((-rx * sa + ry * ca) / 0.88 + sheet120.height * 0.5);
      if (sx >= 0 && sx < sheet120.width && sy >= 0 && sy < sheet120.height) {
        const sp = (sy * sheet120.width + sx) * 4;
        const dp = (dy * deskW + dx) * 4;
        desk[dp] = sheet120.data[sp];
        desk[dp + 1] = sheet120.data[sp + 1];
        desk[dp + 2] = sheet120.data[sp + 2];
      }
    }
  }
  const det120 = detectFiducialCorners(desk, deskW, deskH, { mode: 'auto', allow180Flip: true });
  assert.equal(det120.autoDetected, true);
  const cfg120: ExamConfig = {
    part1Count: 120,
    part1PointsPerQ: 10 / 120,
    part2Count: 0,
    part2MaxPointsPerQ: 0,
    part3Count: 0,
    part3PointsPerQ: 0,
    includePart4Essay: false,
    part4MaxPoints: 0,
  };
  const res120 = warpAndScanWithTemplateAutoDetect(
    desk,
    deskW,
    deskH,
    det120.quad,
    cfg120,
    0.24,
    ALL_BUILT_IN_TEMPLATES,
    'auto',
    det120.verifiedInnerMarkers,
    true
  );
  assert.equal(res120.templateUsed.id, BUILT_IN_CLASSIC120_4X30_TEMPLATE_ID);
  assert.equal(res120.detected.sbd, '654321');
  assert.equal(res120.detected.examCode, '0809');
  for (let q = 1; q <= 120; q++) {
    assert.equal(res120.detected.part1[q], ans120[q], `Tilted 120Q Q${q} mismatch`);
  }

  // 4. Blank 120Q sheet with autoCalibrate=true stays conservative with 0 false positives
  const blank120 = renderCustomTemplateSampleRgba(tpl120, {
    width: 1000,
    sbd: '',
    examCode: '',
    part1Answers: {},
  });
  const blankRes = warpAndScanWithTemplateAutoDetect(
    blank120.data,
    blank120.width,
    blank120.height,
    blank120.quad,
    cfg120,
    0.24,
    ALL_BUILT_IN_TEMPLATES,
    BUILT_IN_CLASSIC120_4X30_TEMPLATE_ID,
    0,
    true
  );
  assert.equal(blankRes.detected.autoCalibrated, false);
  assert.equal(
    Object.values(blankRes.detected.part1).filter((v) => v !== null).length,
    0
  );
});

test('Real PDFs in phieu_test/ (Form40, Form50, Form60, Form100, Form120, FormHorizontal) pass CV discovery, blank guard, and 24-scenario grading', async (t) => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const { execFileSync } = await import('node:child_process');

  const phieuDir = path.resolve(process.cwd(), 'phieu_test');
  if (!fs.existsSync(phieuDir) || !fs.existsSync('/usr/bin/sips')) {
    t.skip('phieu_test/ PDFs or macOS sips unavailable in this environment');
    return;
  }

  let canvasMod: { createCanvas: (w: number, h: number) => any; loadImage: (p: string) => Promise<any> };
  try {
    canvasMod = await import('@napi-rs/canvas');
  } catch {
    t.skip('@napi-rs/canvas unavailable in this environment');
    return;
  }

  const {
    ALL_BUILT_IN_TEMPLATES,
    getGridColsU,
    getGridRowsV,
    inferTemplateGeometryFromWarpedGray,
    warpAndScanWithTemplateAutoDetect,
  } = await import('./customTemplates');
  const {
    BUILT_IN_CLASSIC120_4X30_TEMPLATE_ID,
    BUILT_IN_CLASSIC50_2X25_TEMPLATE_ID,
    BUILT_IN_HORIZONTAL40_TEMPLATE_ID,
    BUILT_IN_TN100_TEMPLATE_ID,
    BUILT_IN_TN40_TEMPLATE_ID,
    BUILT_IN_TN60_TEMPLATE_ID,
  } = await import('./standardTemplates');
  const { rgbaToGrayscale } = await import('./detector');
  const { warpRgbaPerspective } = await import('./homography');

  const specs = [
    { file: 'Form40_VI_6SBD_NOLABEL.pdf', tplId: BUILT_IN_TN40_TEMPLATE_ID, qCount: 40 },
    { file: 'Form_50_VI_NOLABEL - BLACK.pdf', tplId: BUILT_IN_CLASSIC50_2X25_TEMPLATE_ID, qCount: 50 },
    { file: 'Form60_VI_6SBD_NOLABEL.pdf', tplId: BUILT_IN_TN60_TEMPLATE_ID, qCount: 60 },
    { file: 'Form100_VI_6SBD_NOLABEL.pdf', tplId: BUILT_IN_TN100_TEMPLATE_ID, qCount: 100 },
    { file: 'Form_120_VI_NOLABEL-BLACK.pdf', tplId: BUILT_IN_CLASSIC120_4X30_TEMPLATE_ID, qCount: 120 },
    { file: 'Form_Horizontal_Black.pdf', tplId: BUILT_IN_HORIZONTAL40_TEMPLATE_ID, qCount: 40 },
  ];

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'omr-phieu-test-'));
  try {
    const letters: Part1Choice[] = ['A', 'B', 'C', 'D'];

    const paintCircle = (
      rgba: Uint8ClampedArray,
      w: number,
      h: number,
      cx: number,
      cy: number,
      rx: number,
      ry: number,
      luma: number
    ) => {
      const x0 = Math.max(0, Math.floor(cx - rx));
      const x1 = Math.min(w - 1, Math.ceil(cx + rx));
      const y0 = Math.max(0, Math.floor(cy - ry));
      const y1 = Math.min(h - 1, Math.ceil(cy + ry));
      for (let y = y0; y <= y1; y++) {
        const dy = (y - cy) / Math.max(1, ry);
        for (let x = x0; x <= x1; x++) {
          const dx = (x - cx) / Math.max(1, rx);
          if (dx * dx + dy * dy <= 0.82) {
            const p = (y * w + x) * 4;
            rgba[p] = Math.min(rgba[p], luma);
            rgba[p + 1] = Math.min(rgba[p + 1], luma);
            rgba[p + 2] = Math.min(rgba[p + 2], luma);
          }
        }
      }
    };

    for (const spec of specs) {
      const pdfPath = path.join(phieuDir, spec.file);
      assert.ok(fs.existsSync(pdfPath), `Missing sample PDF ${spec.file}`);
      const pngPath = path.join(tmpDir, `${spec.tplId}.png`);
      execFileSync('/usr/bin/sips', ['-s', 'format', 'png', '-Z', '1600', pdfPath, '--out', pngPath], {
        stdio: 'ignore',
      });

      const img = await canvasMod.loadImage(pngPath);
      const w: number = img.width;
      const h: number = img.height;

      // Test raw (potentially alpha-transparent) PNG directly via alpha-compositing detector!
      const rawCanvas = canvasMod.createCanvas(w, h);
      const rawCtx = rawCanvas.getContext('2d');
      rawCtx.drawImage(img, 0, 0);
      const rawRgba = new Uint8ClampedArray(rawCtx.getImageData(0, 0, w, h).data);
      const detRaw = detectFiducialCorners(rawRgba, w, h, { mode: 'auto', allow180Flip: true });
      assert.equal(detRaw.autoDetected, true, `${spec.file}: raw PNG fiducial auto-detect failed`);
      assert.equal(detRaw.foundCount, 4, `${spec.file}: expected 4 corners`);

      // White-composited buffer for warping, CV discovery, blank check, and synthetic filling
      const c = canvasMod.createCanvas(w, h);
      const ctx = c.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, w, h);
      ctx.drawImage(img, 0, 0);
      const rgba = new Uint8ClampedArray(ctx.getImageData(0, 0, w, h).data);

      const q = detRaw.quad;
      const topW = Math.hypot(q.tr.x - q.tl.x, q.tr.y - q.tl.y);
      const leftH = Math.hypot(q.bl.x - q.tl.x, q.bl.y - q.tl.y);
      const aspect = leftH / Math.max(1, topW);

      // 1. Offline CV geometry discovery check
      const warped = warpRgbaPerspective(rgba, w, h, q, 1000, Math.round(1000 * aspect));
      const gray = rgbaToGrayscale(warped.data, warped.width, warped.height);
      const inferred = inferTemplateGeometryFromWarpedGray(
        gray,
        warped.width,
        warped.height,
        warped.offsetX,
        warped.offsetY,
        warped.innerW,
        warped.innerH
      );
      assert.ok(inferred, `${spec.file}: offline CV discovery returned null`);
      assert.equal(inferred!.sbdRegion?.columns, 6, `${spec.file}: SBD columns mismatch`);
      assert.equal(inferred!.sbdRegion?.rows, 10, `${spec.file}: SBD rows mismatch`);
      assert.equal(inferred!.sbdRegion?.rowCoordsV?.length, 10, `${spec.file}: SBD rowCoordsV length mismatch`);
      assert.equal(inferred!.examCodeRegion?.columns, 3, `${spec.file}: examCode columns mismatch`);
      assert.equal(inferred!.examCodeRegion?.rows, 10, `${spec.file}: examCode rows mismatch`);
      const inferredTotalQ = inferred!.part1Blocks.reduce((s, b) => s + b.questionCount, 0);
      assert.equal(inferredTotalQ, spec.qCount, `${spec.file}: inferred question count mismatch`);

      // 2. Blank real PDF auto-detect & zero false-positives check
      const cfg: ExamConfig = {
        part1Count: spec.qCount,
        part1PointsPerQ: 10 / spec.qCount,
        part2Count: 0,
        part2MaxPointsPerQ: 0,
        part3Count: 0,
        part3PointsPerQ: 0,
        includePart4Essay: false,
        part4MaxPoints: 0,
      };
      const blankScan = warpAndScanWithTemplateAutoDetect(
        rgba,
        w,
        h,
        q,
        cfg,
        0.24,
        ALL_BUILT_IN_TEMPLATES,
        'auto',
        detRaw.verifiedInnerMarkers,
        true
      );
      assert.equal(blankScan.templateUsed.id, spec.tplId, `${spec.file}: blank auto-detect mismatch`);
      assert.equal(
        Object.values(blankScan.detected.part1).filter((v) => v !== null).length,
        0,
        `${spec.file}: blank sheet produced false positives`
      );

      // 3. Filled real PDF: Clean Dark, Faint 2B Pencil, Tilted 6.5° on dark desk, and 180° Upside-Down
      const tpl = ALL_BUILT_IN_TEMPLATES.find((x) => x.id === spec.tplId)!;
      const H = computeRectToQuadHomography(1000, Math.round(1000 * tpl.aspectRatio), q);
      const mapUV = (u: number, v: number) =>
        applyHomography(H, u * 1000, v * Math.round(1000 * tpl.aspectRatio));
      const targetSbd = '240589';
      const targetCode = '307';
      const targetP1: Record<number, Part1Choice> = {};
      for (let qi = 1; qi <= spec.qCount; qi++) {
        targetP1[qi] = letters[(qi * 3 + spec.qCount) % 4];
      }

      const buildFilled = (luma: number) => {
        const buf = new Uint8ClampedArray(rgba);
        const g = tpl.geometry;
        if (g.sbdRegion) {
          const cols = getGridColsU(g.sbdRegion.u0, g.sbdRegion.u1, g.sbdRegion.columns, g.sbdRegion.colCoordsU);
          const rows = getGridRowsV(g.sbdRegion.v0, g.sbdRegion.v1, g.sbdRegion.rows, g.sbdRegion.rowCoordsV);
          for (let ci = 0; ci < cols.length; ci++) {
            const pt = mapUV(cols[ci], rows[Number(targetSbd[ci])]);
            paintCircle(buf, w, h, pt.x, pt.y, g.sbdRegion.radiusU * topW, g.sbdRegion.radiusV * leftH, luma);
          }
        }
        if (g.examCodeRegion) {
          const cols = getGridColsU(g.examCodeRegion.u0, g.examCodeRegion.u1, g.examCodeRegion.columns, g.examCodeRegion.colCoordsU);
          const rows = getGridRowsV(g.examCodeRegion.v0, g.examCodeRegion.v1, g.examCodeRegion.rows, g.examCodeRegion.rowCoordsV);
          for (let ci = 0; ci < cols.length; ci++) {
            const pt = mapUV(cols[ci], rows[Number(targetCode[ci])]);
            paintCircle(buf, w, h, pt.x, pt.y, g.examCodeRegion.radiusU * topW, g.examCodeRegion.radiusV * leftH, luma);
          }
        }
        for (const blk of g.part1Blocks) {
          const cols = getGridColsU(blk.u0, blk.u1, 4, blk.colCoordsU);
          const rows = getGridRowsV(blk.v0, blk.v1, blk.questionCount, blk.rowCoordsV);
          for (let ri = 0; ri < rows.length; ri++) {
            const qNum = blk.startQuestion + ri;
            const oi = letters.indexOf(targetP1[qNum]);
            const pt = mapUV(cols[oi], rows[ri]);
            paintCircle(buf, w, h, pt.x, pt.y, blk.radiusU * topW, blk.radiusV * leftH, luma);
          }
        }
        return buf;
      };

      const verifyFilled = (label: string, buf: Uint8ClampedArray, bw: number, bh: number, expectFlip = false) => {
        const d = detectFiducialCorners(buf, bw, bh, { mode: 'auto', allow180Flip: true });
        assert.equal(d.autoDetected, true, `${spec.file} (${label}): detect failed`);
        const r = warpAndScanWithTemplateAutoDetect(
          buf,
          bw,
          bh,
          d.quad,
          cfg,
          0.24,
          ALL_BUILT_IN_TEMPLATES,
          'auto',
          d.verifiedInnerMarkers,
          true
        );
        assert.equal(r.templateUsed.id, spec.tplId, `${spec.file} (${label}): wrong template ${r.templateUsed.id}`);
        assert.equal(r.wasFlipped180, expectFlip, `${spec.file} (${label}): flip180 mismatch`);
        assert.equal(r.detected.sbd, targetSbd, `${spec.file} (${label}): SBD mismatch`);
        assert.equal(r.detected.examCode, `0${targetCode}`, `${spec.file} (${label}): code mismatch`);
        for (let qi = 1; qi <= spec.qCount; qi++) {
          assert.equal(r.detected.part1[qi], targetP1[qi], `${spec.file} (${label}): Q${qi} mismatch`);
        }
      };

      const filledDark = buildFilled(38);
      const filledFaint = buildFilled(182);
      verifyFilled('clean-dark', filledDark, w, h, false);
      verifyFilled('faint-2B', filledFaint, w, h, false);

      // 180° upside-down
      const rot = new Uint8ClampedArray(filledDark.length);
      const totalPx = w * h;
      for (let i = 0; i < totalPx; i++) {
        const src = (totalPx - 1 - i) * 4;
        const dst = i * 4;
        rot[dst] = filledDark[src];
        rot[dst + 1] = filledDark[src + 1];
        rot[dst + 2] = filledDark[src + 2];
        rot[dst + 3] = 255;
      }
      verifyFilled('upside-down', rot, w, h, true);

      // Tilted 6.5° on dark desk
      const deskW = Math.round(w * 1.18);
      const deskH = Math.round(h * 1.18);
      const desk = new Uint8ClampedArray(deskW * deskH * 4);
      for (let i = 0; i < deskW * deskH; i++) {
        const p = i * 4;
        desk[p] = 135;
        desk[p + 1] = 142;
        desk[p + 2] = 150;
        desk[p + 3] = 255;
      }
      const rad = (6.5 * Math.PI) / 180;
      const ca = Math.cos(rad);
      const sa = Math.sin(rad);
      for (let dy = 0; dy < deskH; dy++) {
        const ry = dy - deskH * 0.5;
        for (let dx = 0; dx < deskW; dx++) {
          const rx = dx - deskW * 0.5;
          const sx = Math.round((rx * ca + ry * sa) / 0.88 + w * 0.5);
          const sy = Math.round((-rx * sa + ry * ca) / 0.88 + h * 0.5);
          if (sx >= 0 && sx < w && sy >= 0 && sy < h) {
            const sp = (sy * w + sx) * 4;
            const dp = (dy * deskW + dx) * 4;
            desk[dp] = filledDark[sp];
            desk[dp + 1] = filledDark[sp + 1];
            desk[dp + 2] = filledDark[sp + 2];
          }
        }
      }
      verifyFilled('tilted-6.5deg', desk, deskW, deskH, false);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Built-in Rọc Phách GDPT 2025 template: real photo 100% OMR accuracy, audit safety, and CSV phách preservation', async () => {
  const fs = await import('node:fs');
  const {
    ALL_BUILT_IN_TEMPLATES,
    buildDetectFiducialOptions,
    warpAndScanWithTemplateAutoDetect,
  } = await import('./customTemplates');
  const { BUILT_IN_ROC_PHACH_2025_TEMPLATE_ID } = await import('./standardTemplates');
  const { auditExamPapers } = await import('../utils/rosterUtils');
  const { buildBatchCsv } = await import('./batch');

  const phachTpl = ALL_BUILT_IN_TEMPLATES.find((t) => t.id === BUILT_IN_ROC_PHACH_2025_TEMPLATE_ID);
  assert.ok(phachTpl, 'builtin_roc_phach_2025 must exist in ALL_BUILT_IN_TEMPLATES');
  assert.equal(phachTpl.geometry.sbdRegion, undefined, 'Rọc phách template has no SBD region');
  assert.ok(phachTpl.geometry.phachRegion, 'Rọc phách template defines phachRegion for AI OCR');

  // 1. Audit safety & CSV preservation for alphanumeric Số phách (e.g. "X07")
  const phachConfig: ExamConfig = {
    part1Count: 40,
    part1PointsPerQ: 0.25,
    part2Count: 8,
    part2MaxPointsPerQ: 1,
    part3Count: 6,
    part3PointsPerQ: 0.5,
    includePart4Essay: false,
    part4MaxPoints: 0,
  };
  const dummyKey = createEmptyAnswerKey('1201', phachConfig);
  const dummyExam: Exam = {
    id: 'exam-phach-test',
    name: 'Thi thử Toán Rọc Phách',
    subject: 'Toán',
    date: '2025-05-01',
    presetId: 'toan_2025',
    config: phachConfig,
    answerKeys: [dummyKey],
    roster: { '24010001': 'Nguyễn Văn A' },
    papers: [
      {
        id: 'p-valid-phach',
        examId: 'exam-phach-test',
        sbd: 'X07',
        studentName: 'STT 01',
        studentNameSource: 'ai',
        examCode: '1201',
        scannedAt: new Date().toISOString(),
        detected: {
          sbd: 'X07',
          sbdDigits: [],
          examCode: '1201',
          examCodeDigits: ['1', '2', '0', '1'],
          soPhach: 'X07',
          soThuTu: '01',
          part1: {},
          part2: {},
          part3: {},
          part3Columns: {},
          warnings: [],
          averageConfidence: 0.95,
          templateIdUsed: BUILT_IN_ROC_PHACH_2025_TEMPLATE_ID,
        },
        part4Score: 0,
        breakdown: gradeSheet(
          {
            sbd: 'X07',
            sbdDigits: [],
            examCode: '1201',
            examCodeDigits: ['1', '2', '0', '1'],
            part1: {},
            part2: {},
            part3: {},
            part3Columns: {},
            warnings: [],
            averageConfidence: 0.95,
          },
          dummyKey,
          phachConfig,
          0
        ),
        templateIdUsed: BUILT_IN_ROC_PHACH_2025_TEMPLATE_ID,
      },
      {
        id: 'p-empty-phach',
        examId: 'exam-phach-test',
        sbd: '',
        examCode: '1201',
        scannedAt: new Date().toISOString(),
        detected: {
          sbd: '',
          sbdDigits: [],
          examCode: '1201',
          examCodeDigits: ['1', '2', '0', '1'],
          part1: {},
          part2: {},
          part3: {},
          part3Columns: {},
          warnings: [],
          averageConfidence: 0.95,
          templateIdUsed: BUILT_IN_ROC_PHACH_2025_TEMPLATE_ID,
        },
        part4Score: 0,
        breakdown: gradeSheet(
          {
            sbd: '',
            sbdDigits: [],
            examCode: '1201',
            examCodeDigits: ['1', '2', '0', '1'],
            part1: {},
            part2: {},
            part3: {},
            part3Columns: {},
            warnings: [],
            averageConfidence: 0.95,
          },
          dummyKey,
          phachConfig,
          0
        ),
        templateIdUsed: BUILT_IN_ROC_PHACH_2025_TEMPLATE_ID,
      },
    ],
  };

  const audit = auditExamPapers(dummyExam);
  assert.equal(
    audit.recordsByPaperId['p-valid-phach'].issues.length,
    0,
    'Valid alphanumeric Số phách X07 must not trigger invalid_sbd or unlisted_sbd'
  );
  assert.equal(
    audit.recordsByPaperId['p-empty-phach'].issues[0]?.label,
    'Chưa có Số phách',
    'Missing Số phách should display friendly rọc phách warning label'
  );

  const csv = buildBatchCsv(dummyExam, [
    {
      id: 'b1',
      order: 1,
      fileName: 'phach_X07.jpg',
      sbd: 'X07',
      studentName: 'STT 01',
      examCode: '1201',
      status: 'ok',
      detected: dummyExam.papers[0].detected,
      breakdown: dummyExam.papers[0].breakdown,
      cornerInfo: null,
      scannedAt: dummyExam.papers[0].scannedAt,
    },
  ]);
  assert.ok(csv.includes('=""X07""'), 'Batch CSV export must preserve alphanumeric Số phách');

  // 2. Real photographed rọc phách sheet end-to-end verification (when sample image is present)
  const realPhotoPath =
    '/Users/manh/.gemini/antigravity/brain/02d65945-c00f-4d49-96f0-2c229549e5b5/.user_uploaded/media_1798280406788_ff89cf01.jpg';
  if (fs.existsSync(realPhotoPath)) {
    const { loadImage, createCanvas } = await import('@napi-rs/canvas');
    const img = await loadImage(realPhotoPath);
    const canvas = createCanvas(img.width, img.height);
    const ctx = canvas.getContext('2d');
    ctx.drawImage(img, 0, 0);
    const idata = ctx.getImageData(0, 0, img.width, img.height);

    const expectedP1: Record<number, Part1Choice> = {
      1: 'D',
      2: 'C',
      3: 'D',
      4: 'D',
      5: 'C',
      6: 'C',
      7: 'D',
      8: 'C',
      9: 'A',
      10: 'A',
      11: 'D',
      12: 'B',
    };
    const expectedP2: Record<number, Record<'a' | 'b' | 'c' | 'd', Part2Choice>> = {
      1: { a: 'S', b: 'D', c: 'D', d: 'S' },
      2: { a: 'D', b: 'S', c: 'D', d: 'D' },
      3: { a: 'D', b: 'S', c: 'S', d: 'D' },
      4: { a: 'D', b: 'D', c: 'S', d: 'S' },
    };
    const expectedP3: Record<number, string> = {
      1: '2',
      2: '17',
      3: '',
      4: '3',
      5: '',
      6: '',
    };

    for (const pref of ['auto', BUILT_IN_ROC_PHACH_2025_TEMPLATE_ID]) {
      const det = detectFiducialCorners(
        idata.data,
        img.width,
        img.height,
        buildDetectFiducialOptions(pref, ALL_BUILT_IN_TEMPLATES)
      );
      assert.equal(det.autoDetected, true, `Real rọc phách photo (${pref}): corner detection failed`);
      for (const autoCal of [false, true]) {
        const res = warpAndScanWithTemplateAutoDetect(
          idata.data,
          img.width,
          img.height,
          det.quad,
          phachConfig,
          0.24,
          ALL_BUILT_IN_TEMPLATES,
          pref,
          det.verifiedInnerMarkers,
          autoCal
        );
        assert.equal(res.templateUsed.id, BUILT_IN_ROC_PHACH_2025_TEMPLATE_ID);
        assert.equal(res.detected.sbd, '');
        assert.equal(res.detected.examCode, '1201');
        assert.equal(res.detected.warnings.length, 0);
        for (let q = 1; q <= 40; q++) {
          assert.equal(res.detected.part1[q] ?? null, expectedP1[q] ?? null, `P1 Q${q} mismatch`);
        }
        for (let q = 1; q <= 8; q++) {
          const row = res.detected.part2[q];
          const exp = expectedP2[q];
          for (const sk of ['a', 'b', 'c', 'd'] as const) {
            assert.equal(row?.[sk] ?? null, exp?.[sk] ?? null, `P2 Q${q}${sk} mismatch`);
          }
        }
        for (let q = 1; q <= 6; q++) {
          assert.equal(res.detected.part3[q] ?? '', expectedP3[q], `P3 Q${q} mismatch`);
        }
      }
    }
  }
});

test('Excel multi-sheet answer key import (MyLT 1201-1204) and unified quick paste (ABCD + ĐSĐS + Điền số)', async () => {
  const XLSX = await import('xlsx');
  const {
    parseAnswerKeysFromExcelBuffer,
    parseAnswerKeyMatrix,
    parseUnifiedQuickPaste,
  } = await import('../utils/answerKeyImport');

  const baseConfig: ExamConfig = {
    part1Count: 12,
    part1PointsPerQ: 0.25,
    part2Count: 4,
    part2MaxPointsPerQ: 1,
    part3Count: 4,
    part3PointsPerQ: 0.5,
    includePart4Essay: false,
    part4MaxPoints: 0,
  };

  // 1. Build exact multi-sheet Excel workbook matching user's file (empty Sheet 1 + MyLT Sheet 2)
  const myLtRows: (string | number)[][] = [
    ['Câu\\Đề', '1201', '1202', '1203', '1204'],
    [1, 'D', 'C', 'C', 'C'],
    [2, 'C', 'B', 'B', 'D'],
    [3, 'D', 'A', 'D', 'C'],
    [4, 'D', 'C', 'B', 'C'],
    [5, 'C', 'A', 'B', 'A'],
    [6, 'C', 'C', 'A', 'C'],
    [7, 'D', 'B', 'D', 'D'],
    [8, 'C', 'A', 'D', 'A'],
    [9, 'A', 'A', 'B', 'A'],
    [10, 'D', 'B', 'A', 'C'],
    [11, 'D', 'D', 'C', 'D'],
    [12, 'B', 'B', 'C', 'A'],
    [13, 'ĐSĐS', 'ĐSSĐ', 'ĐSSĐ', 'ĐSSĐ'],
    [14, 'ĐSSĐ', 'ĐSSĐ', 'ĐSĐS', 'ĐĐĐS'],
    [15, 'ĐSSĐ', 'ĐSĐS', 'ĐSSĐ', 'ĐSSĐ'],
    [16, 'ĐĐĐS', 'ĐĐĐS', 'ĐĐĐS', 'ĐSĐS'],
    [17, 2, 2, 3, 3],
    [18, 13, '6,2', 13, 2],
    [19, '6,2', 13, 2, '6,2'],
    [20, 3, 3, '6,2', 13],
  ];

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([]), 'Trang_tính1');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(myLtRows), 'MyLT');
  const xlsxBuf = XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer;

  const parsedWb = await parseAnswerKeysFromExcelBuffer(xlsxBuf, baseConfig);
  assert.equal(parsedWb.selectedSheetName, 'MyLT');
  assert.equal(parsedWb.keys.length, 4);
  assert.deepEqual(
    parsedWb.keys.map((k) => k.code),
    ['1201', '1202', '1203', '1204']
  );
  assert.deepEqual(parsedWb.structure, { maxP1: 12, maxP2: 4, maxP3: 4 });

  const key1201 = parsedWb.keys.find((k) => k.code === '1201')!;
  assert.equal(key1201.part1[1], 'D');
  assert.equal(key1201.part1[9], 'A');
  assert.equal(key1201.part1[12], 'B');
  assert.deepEqual(key1201.part2[1], { a: 'D', b: 'S', c: 'D', d: 'S' });
  assert.deepEqual(key1201.part2[4], { a: 'D', b: 'D', c: 'D', d: 'S' });
  assert.equal(key1201.part3[1], '2');
  assert.equal(key1201.part3[2], '13');
  assert.equal(key1201.part3[3], '6,2');
  assert.equal(key1201.part3[4], '3');

  const key1204 = parsedWb.keys.find((k) => k.code === '1204')!;
  assert.equal(key1204.part1[12], 'A');
  assert.deepEqual(key1204.part2[2], { a: 'D', b: 'D', c: 'D', d: 'S' });
  assert.equal(key1204.part3[4], '13');

  // 2. Multi-code table pasted directly via Ctrl+C from Excel (TSV)
  const pastedTsv = myLtRows.map((r) => r.join('\t')).join('\n');
  const multiPaste = parseUnifiedQuickPaste(pastedTsv, baseConfig);
  assert.equal(multiPaste.mode, 'multi');
  assert.equal(multiPaste.keys.length, 4);
  assert.deepEqual(multiPaste.structure, { maxP1: 12, maxP2: 4, maxP3: 4 });
  assert.equal(multiPaste.keys[0].part3[3], '6,2');

  // 3. Single-code inline mixed paste (numbered ABCD + ĐSĐS + Điền số with decimals)
  const mixedInline =
    '1.D 2.C 3.D 4.D 5.C 6.C 7.D 8.C 9.A 10.D 11.D 12.B 13.ĐSĐS 14.ĐSSĐ 15.ĐSSĐ 16.ĐĐĐS 17.2 18.13 19.6,2 20.3';
  const singleMixed = parseUnifiedQuickPaste(mixedInline, baseConfig);
  assert.equal(singleMixed.mode, 'single');
  assert.deepEqual(singleMixed.counts, { p1: 12, p2: 4, p3: 4 });
  assert.equal(singleMixed.part1[1], 'D');
  assert.equal(singleMixed.part1[12], 'B');
  assert.deepEqual(singleMixed.part2[1], { a: 'D', b: 'S', c: 'D', d: 'S' });
  assert.deepEqual(singleMixed.part2[4], { a: 'D', b: 'D', c: 'D', d: 'S' });
  assert.equal(singleMixed.part3[1], '2');
  assert.equal(singleMixed.part3[2], '13');
  assert.equal(singleMixed.part3[3], '6,2');
  assert.equal(singleMixed.part3[4], '3');

  // 4. Sectioned paste with negative dot-decimal & labeled Part II
  const sectioned = [
    'Phần I: DCDDCCDCADDB',
    'Phần II: 1. a-Đ b-S c-Đ d-S',
    '2. ĐSSĐ',
    'Phần III: -1.5; 13; 6,2; 3',
  ].join('\n');
  const parsedSectioned = parseUnifiedQuickPaste(sectioned, baseConfig);
  assert.equal(parsedSectioned.mode, 'single');
  assert.deepEqual(parsedSectioned.counts, { p1: 12, p2: 2, p3: 4 });
  assert.deepEqual(parsedSectioned.part2[1], { a: 'D', b: 'S', c: 'D', d: 'S' });
  assert.equal(parsedSectioned.part3[1], '-1,5');
  assert.equal(parsedSectioned.part3[3], '6,2');

  // 5. Per-sub-row Part II matrix (1a/1b/1c/1d)
  const subRowMatrix = parseAnswerKeyMatrix(
    [
      ['Câu', '101'],
      ['1', 'A'],
      ['1a', 'Đ'],
      ['1b', 'S'],
      ['1c', 'Đ'],
      ['1d', 'S'],
      ['3', '-2,5'],
    ],
    baseConfig,
    'SubRows'
  );
  assert.equal(subRowMatrix.keys.length, 1);
  assert.equal(subRowMatrix.keys[0].code, '0101');
  assert.equal(subRowMatrix.keys[0].part1[1], 'A');
  assert.deepEqual(subRowMatrix.keys[0].part2[1], { a: 'D', b: 'S', c: 'D', d: 'S' });
  assert.equal(subRowMatrix.keys[0].part3[1], '-2,5');
});

test('Shared Số phách across same exam room is never flagged as duplicate SBD and merges by (phách, STT)', async () => {
  const { BUILT_IN_ROC_PHACH_2025_TEMPLATE_ID } = await import('./standardTemplates');
  const { auditExamPapers } = await import('../utils/rosterUtils');
  const { summarizeBatchResults, mergeBatchIntoPapers } = await import('./batch');

  const cfg: ExamConfig = {
    part1Count: 12,
    part1PointsPerQ: 0.25,
    part2Count: 4,
    part2MaxPointsPerQ: 1,
    part3Count: 4,
    part3PointsPerQ: 0.5,
    includePart4Essay: false,
    part4MaxPoints: 0,
  };
  const key = createEmptyAnswerKey('1201', cfg);

  const makePhachPaper = (id: string, soPhach: string, soThuTu: string): GradedPaper => {
    const det: GradedPaper['detected'] = {
      sbd: soPhach,
      sbdDigits: [],
      examCode: '1201',
      examCodeDigits: ['1', '2', '0', '1'],
      soPhach,
      soThuTu,
      part1: {},
      part2: {},
      part3: {},
      part3Columns: {},
      warnings: [],
      averageConfidence: 0.95,
      templateIdUsed: BUILT_IN_ROC_PHACH_2025_TEMPLATE_ID,
    };
    return {
      id,
      examId: 'exam-room-x07',
      sbd: soPhach,
      studentName: soThuTu ? `STT ${soThuTu}` : undefined,
      studentNameSource: soThuTu ? 'ai' : 'none',
      examCode: '1201',
      scannedAt: new Date().toISOString(),
      detected: det,
      part4Score: 0,
      breakdown: gradeSheet(det, key, cfg, 0),
      templateIdUsed: BUILT_IN_ROC_PHACH_2025_TEMPLATE_ID,
    };
  };

  const p1 = makePhachPaper('p1', 'X07', '01');
  const p2 = makePhachPaper('p2', 'X07', '02');
  const p3 = makePhachPaper('p3', 'X07', '');

  const exam: Exam = {
    id: 'exam-room-x07',
    name: 'Phòng X07',
    subject: 'Toán',
    date: '2025-05-01',
    presetId: 'toan_2025',
    config: cfg,
    answerKeys: [key],
    papers: [p1, p2, p3],
  };

  const audit = auditExamPapers(exam);
  assert.equal(audit.countsByType.duplicate_sbd, 0, 'Shared Số phách must NOT count as duplicate_sbd');
  assert.equal(audit.recordsByPaperId['p1'].duplicateGroupSize, 0);
  assert.equal(audit.recordsByPaperId['p2'].duplicateGroupSize, 0);
  assert.equal(audit.totalFlagged, 0);

  const summary = summarizeBatchResults(
    [
      {
        id: 'b1',
        order: 1,
        fileName: 'x07_01.jpg',
        sbd: 'X07',
        studentName: 'STT 01',
        examCode: '1201',
        status: 'ok',
        detected: p1.detected,
        breakdown: p1.breakdown,
        cornerInfo: null,
        scannedAt: p1.scannedAt,
      },
      {
        id: 'b2',
        order: 2,
        fileName: 'x07_02.jpg',
        sbd: 'X07',
        studentName: 'STT 02',
        examCode: '1201',
        status: 'ok',
        detected: p2.detected,
        breakdown: p2.breakdown,
        cornerInfo: null,
        scannedAt: p2.scannedAt,
      },
    ],
    [key]
  );
  assert.equal(summary.duplicateCount, 0);
  assert.equal(summary.duplicateSbdSet.size, 0);

  // Batch overwrite keeps all papers in the same room (X07 STT 01, 02, and blank STT)
  const mergedRoom = mergeBatchIntoPapers([p1], [p2, p3], 'overwrite');
  assert.equal(mergedRoom.length, 3);

  // Re-scanning X07 STT 01 overwrites only STT 01, preserving STT 02
  const p1Rescan = makePhachPaper('p1-new', 'X07', '01');
  const mergedRescan = mergeBatchIntoPapers([p1, p2], [p1Rescan], 'overwrite');
  assert.equal(mergedRescan.length, 2);
  assert.ok(mergedRescan.some((p) => p.id === 'p1-new'));
  assert.ok(mergedRescan.some((p) => p.id === 'p2'));
});

test('Phach matcher & Excel export: parses TSV bảng phách, unmasks (Số phách, STT), and exports dedicated phách columns cleanly', async () => {
  const { matchPhachMappingsToPapers, parsePhachMappingText } = await import(
    '../utils/phachMatcher'
  );
  const { buildExamWorkbook } = await import('../utils/excelExport');
  const { BUILT_IN_ROC_PHACH_2025_TEMPLATE_ID } = await import('./standardTemplates');
  const XLSX = await import('xlsx');

  const config: ExamConfig = {
    part1Count: 2,
    part1PointsPerQ: 5,
    part2Count: 0,
    part2MaxPointsPerQ: 1,
    part3Count: 0,
    part3PointsPerQ: 0,
    includePart4Essay: false,
    part4MaxPoints: 0,
  };
  const key: AnswerKey = { code: '1201', part1: { 1: 'A', 2: 'B' }, part2: {}, part3: {} };

  const makePhachPaper = (id: string, soPhach: string, soThuTu: string): GradedPaper => {
    const det: GradedPaper['detected'] = {
      sbd: soPhach,
      sbdDigits: [],
      examCode: '1201',
      examCodeDigits: ['1', '2', '0', '1'],
      part1: { 1: 'A', 2: 'B' },
      part2: {},
      part3: {},
      part3Columns: {},
      warnings: [],
      averageConfidence: 0.95,
      templateIdUsed: BUILT_IN_ROC_PHACH_2025_TEMPLATE_ID,
      soPhach,
      soThuTu,
    };
    return {
      id,
      examId: 'ex-phach-xl',
      sbd: soPhach,
      studentName: `STT ${soThuTu}`,
      studentNameSource: 'ai',
      examCode: '1201',
      templateIdUsed: BUILT_IN_ROC_PHACH_2025_TEMPLATE_ID,
      scannedAt: '2026-06-12T08:00:00.000Z',
      detected: det,
      part4Score: 0,
      breakdown: gradeSheet(det, key, config, 0),
    };
  };

  const p1 = makePhachPaper('ph1', 'X07', '01');
  const p2 = makePhachPaper('ph2', 'x07', '2');

  const pasted = [
    'Số phách\tSTT\tSBD\tHọ và tên',
    'x07\t1\t25001234\tTrần Thị Diệp Hải Dung',
    'X07\t02\t25001235\tNguyễn Văn An',
  ].join('\n');

  const parsed = parsePhachMappingText(pasted);
  assert.equal(parsed.mappings.length, 2);

  const matchRes = matchPhachMappingsToPapers([p1, p2], parsed.mappings, { overwriteSbd: true });
  assert.equal(matchRes.matchedCount, 2);
  assert.equal(matchRes.unmatchedCount, 0);
  assert.equal(matchRes.updatedPapers[0].sbd, '25001234');
  assert.equal(matchRes.updatedPapers[0].studentName, 'Trần Thị Diệp Hải Dung');
  assert.equal(matchRes.updatedPapers[0].detected.soPhach, 'X07');
  assert.equal(matchRes.updatedPapers[0].detected.soThuTu, '01');
  assert.equal(matchRes.updatedPapers[1].sbd, '25001235');
  assert.equal(matchRes.updatedPapers[1].studentName, 'Nguyễn Văn An');

  // Verify Excel workbook has dedicated Số phách & Số thứ tự columns and NO bogus "Kiểm tra SBD" warning
  const exam: Exam = {
    id: 'ex-phach-xl',
    name: 'Thi Rọc Phách',
    subject: 'Toán',
    date: '2026-06-12',
    presetId: 'custom',
    templateId: BUILT_IN_ROC_PHACH_2025_TEMPLATE_ID,
    config,
    answerKeys: [key],
    papers: [p1, matchRes.updatedPapers[1]],
  };

  const wb = await buildExamWorkbook(exam);
  const sheet1 = XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets['Bảng điểm'], { header: 1 });
  const headerRow = sheet1[4] as string[];
  assert.equal(headerRow[1], 'Số phách');
  assert.equal(headerRow[2], 'Số thứ tự');
  assert.equal(headerRow[3], 'Số báo danh');

  const dataRow1 = sheet1[5] as (string | number)[];
  assert.equal(dataRow1[1], 'X07');
  assert.equal(dataRow1[2], '01');
  // Last column is Ghi chú — must NOT contain bogus "Kiểm tra SBD" for 3-char phách
  assert.equal(String(dataRow1[dataRow1.length - 1]).includes('Kiểm tra SBD'), false);
});







