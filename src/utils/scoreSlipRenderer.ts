import type { Exam, GradedPaper, Part2SubKey } from '../types/exam';
import { loadPaperThumbnailFromVault, releaseCanvas } from './mediaVault';

function loadImage(src: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    if (!src) {
      resolve(null);
      return;
    }
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

/**
 * Renders a crisp, print- and Zalo-ready annotated Score Slip PNG for one graded student paper.
 * Combines exam metadata, prominent total score, section breakdown, real scanned sheet photo
 * (when available in IndexedDB), and a color-coded question-by-question answer grid.
 */
export async function renderGradedScoreSlipCanvas(
  paper: GradedPaper,
  exam: Exam
): Promise<HTMLCanvasElement> {
  const rawThumb = paper.thumbnailDataUrl || (await loadPaperThumbnailFromVault(paper.id));
  const thumbImg = rawThumb ? await loadImage(rawThumb) : null;
  const hasPhoto = Boolean(thumbImg && thumbImg.naturalWidth > 40);

  const W = hasPhoto ? 1420 : 1040;
  const p1Items = paper.breakdown.part1Items;
  const p2Items = paper.breakdown.part2Items;
  const p3Items = paper.breakdown.part3Items;

  const p1Cols = hasPhoto ? 4 : 5;
  const p1Rows = Math.ceil(p1Items.length / p1Cols);
  const p1Height = p1Items.length > 0 ? 52 + p1Rows * 38 : 0;
  const p2Rows = Math.ceil(p2Items.length / 2);
  const p2Height = p2Items.length > 0 ? 52 + p2Rows * 62 : 0;
  const p3Rows = Math.ceil(p3Items.length / 3);
  const p3Height = p3Items.length > 0 ? 52 + p3Rows * 46 : 0;

  const contentHeight = Math.max(hasPhoto ? 740 : 420, p1Height + p2Height + p3Height + 48);
  const H = 260 + contentHeight + 44;

  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d')!;

  // Background
  ctx.fillStyle = '#F7FAF7';
  ctx.fillRect(0, 0, W, H);

  // Top forest green header banner
  ctx.fillStyle = '#144520';
  ctx.fillRect(0, 0, W, 112);

  ctx.fillStyle = '#FFFFFF';
  ctx.font = '700 28px "Be Vietnam Pro", system-ui, sans-serif';
  ctx.fillText('PHIẾU BÁO ĐIỂM BÀI THI TRẮC NGHIỆM', 40, 50);

  ctx.fillStyle = 'rgba(255,255,255,0.85)';
  ctx.font = '500 17px "Be Vietnam Pro", system-ui, sans-serif';
  ctx.fillText(`${exam.name}  ·  ${exam.subject}  ·  ${exam.date}`, 40, 84);

  // Score badge on right of header
  drawRoundedRect(ctx, W - 260, 18, 220, 76, 14);
  ctx.fillStyle = '#FFFFFF';
  ctx.fill();

  ctx.fillStyle = '#64748B';
  ctx.font = '600 13px "Be Vietnam Pro", system-ui, sans-serif';
  ctx.fillText('TỔNG ĐIỂM', W - 238, 43);

  ctx.fillStyle = '#155326';
  ctx.font = '700 34px "JetBrains Mono", monospace';
  ctx.fillText(
    `${paper.breakdown.totalScore.toFixed(2)}`,
    W - 238,
    80
  );
  ctx.fillStyle = '#94A3B8';
  ctx.font = '500 17px "JetBrains Mono", monospace';
  ctx.fillText(`/${paper.breakdown.totalMax.toFixed(1)}`, W - 118, 79);

  // Student info card
  drawRoundedRect(ctx, 36, 132, W - 72, 102, 16);
  ctx.fillStyle = '#FFFFFF';
  ctx.fill();
  ctx.strokeStyle = '#E2E8F0';
  ctx.lineWidth = 1.5;
  ctx.stroke();

  ctx.fillStyle = '#64748B';
  ctx.font = '500 14px "Be Vietnam Pro", system-ui, sans-serif';
  ctx.fillText('Họ và tên thí sinh', 60, 162);
  ctx.fillText('Số báo danh', 440, 162);
  ctx.fillText('Mã đề', 650, 162);
  ctx.fillText('Chi tiết điểm thành phần', 790, 162);

  ctx.fillStyle = '#0F172A';
  ctx.font = '700 22px "Be Vietnam Pro", system-ui, sans-serif';
  ctx.fillText((paper.studentName || 'Chưa ghi họ tên').slice(0, 32), 60, 198);

  ctx.font = '700 22px "JetBrains Mono", monospace';
  ctx.fillText(paper.sbd || '—', 440, 198);
  ctx.fillText(paper.examCode || '—', 650, 198);

  ctx.font = '600 16px "JetBrains Mono", monospace';
  ctx.fillStyle = '#334155';
  const partsSummary = [
    `P.I: ${paper.breakdown.part1Score.toFixed(2)}`,
    exam.config.part2Count > 0 ? `P.II: ${paper.breakdown.part2Score.toFixed(2)}` : null,
    exam.config.part3Count > 0 ? `P.III: ${paper.breakdown.part3Score.toFixed(2)}` : null,
    exam.config.includePart4Essay ? `P.IV: ${paper.breakdown.part4Score.toFixed(2)}` : null,
  ]
    .filter(Boolean)
    .join('  ·  ');
  ctx.fillText(partsSummary, 790, 196);

  // Main body area
  const bodyTop = 254;
  let rightX = 36;
  let rightW = W - 72;

  if (hasPhoto && thumbImg) {
    const photoCardW = 460;
    const photoCardH = contentHeight;
    drawRoundedRect(ctx, 36, bodyTop, photoCardW, photoCardH, 16);
    ctx.fillStyle = '#FFFFFF';
    ctx.fill();
    ctx.strokeStyle = '#E2E8F0';
    ctx.stroke();

    ctx.fillStyle = '#0F172A';
    ctx.font = '700 16px "Be Vietnam Pro", system-ui, sans-serif';
    ctx.fillText('Ảnh phiếu bài làm đã chấm', 56, bodyTop + 34);

    const maxImgW = photoCardW - 36;
    const maxImgH = photoCardH - 64;
    const scale = Math.min(maxImgW / thumbImg.naturalWidth, maxImgH / thumbImg.naturalHeight);
    const drawW = thumbImg.naturalWidth * scale;
    const drawH = thumbImg.naturalHeight * scale;
    const imgX = 36 + (photoCardW - drawW) / 2;
    const imgY = bodyTop + 48 + (maxImgH - drawH) / 2;
    ctx.drawImage(thumbImg, imgX, imgY, drawW, drawH);

    rightX = 36 + photoCardW + 24;
    rightW = W - rightX - 36;
  }

  // Right card: Question-by-question answer grid
  drawRoundedRect(ctx, rightX, bodyTop, rightW, contentHeight, 16);
  ctx.fillStyle = '#FFFFFF';
  ctx.fill();
  ctx.strokeStyle = '#E2E8F0';
  ctx.stroke();

  let curY = bodyTop + 34;

  // Phần I
  if (p1Items.length > 0) {
    ctx.fillStyle = '#0F172A';
    ctx.font = '700 17px "Be Vietnam Pro", system-ui, sans-serif';
    ctx.fillText(
      `Phần I — Trắc nghiệm (${paper.breakdown.part1CorrectCount}/${p1Items.length} câu đúng · ${paper.breakdown.part1Score.toFixed(2)}đ)`,
      rightX + 24,
      curY
    );
    curY += 18;

    const cellW = Math.floor((rightW - 48 - (p1Cols - 1) * 10) / p1Cols);
    for (let i = 0; i < p1Items.length; i++) {
      const item = p1Items[i];
      const col = i % p1Cols;
      const row = Math.floor(i / p1Cols);
      const x = rightX + 24 + col * (cellW + 10);
      const y = curY + row * 38;

      drawRoundedRect(ctx, x, y, cellW, 30, 8);
      ctx.fillStyle = item.isCorrect ? '#ECFDF5' : '#FFF1F2';
      ctx.fill();
      ctx.strokeStyle = item.isCorrect ? '#A7F3D0' : '#FECDD3';
      ctx.lineWidth = 1;
      ctx.stroke();

      ctx.fillStyle = '#475569';
      ctx.font = '600 13px "JetBrains Mono", monospace';
      ctx.fillText(`C${String(item.question).padStart(2, '0')}`, x + 10, y + 20);

      const selText = item.selected === 'MULTI' ? '2+' : item.selected ?? '—';
      ctx.fillStyle = item.isCorrect ? '#047857' : '#BE123C';
      ctx.font = '700 14px "JetBrains Mono", monospace';
      if (item.isCorrect) {
        ctx.fillText(`${selText} ✓`, x + 52, y + 20);
      } else {
        ctx.fillText(`${selText} ✗ (${item.correct ?? '?'})`, x + 48, y + 20);
      }
    }
    curY += p1Rows * 38 + 26;
  }

  // Phần II
  if (p2Items.length > 0) {
    ctx.fillStyle = '#0F172A';
    ctx.font = '700 17px "Be Vietnam Pro", system-ui, sans-serif';
    ctx.fillText(
      `Phần II — Đúng / Sai (${paper.breakdown.part2Score.toFixed(2)}đ)`,
      rightX + 24,
      curY
    );
    curY += 16;

    const cardW = Math.floor((rightW - 48 - 14) / 2);
    const subKeys: Part2SubKey[] = ['a', 'b', 'c', 'd'];
    for (let i = 0; i < p2Items.length; i++) {
      const item = p2Items[i];
      const col = i % 2;
      const row = Math.floor(i / 2);
      const x = rightX + 24 + col * (cardW + 14);
      const y = curY + row * 62;

      drawRoundedRect(ctx, x, y, cardW, 52, 10);
      ctx.fillStyle = '#F8FAFC';
      ctx.fill();
      ctx.strokeStyle = '#E2E8F0';
      ctx.stroke();

      ctx.fillStyle = '#0F172A';
      ctx.font = '700 14px "Be Vietnam Pro", system-ui, sans-serif';
      ctx.fillText(`Câu ${item.question} (${item.correctSubCount}/4 ý · +${item.points.toFixed(2)}đ)`, x + 12, y + 21);

      let subX = x + 12;
      ctx.font = '600 13px "JetBrains Mono", monospace';
      for (const sk of subKeys) {
        const sub = item.subResults[sk];
        const sel = sub.selected === 'D' ? 'Đ' : sub.selected === 'S' ? 'S' : sub.selected === 'MULTI' ? '2+' : '—';
        const cor = sub.correct === 'D' ? 'Đ' : sub.correct === 'S' ? 'S' : '?';
        ctx.fillStyle = sub.isCorrect ? '#047857' : '#BE123C';
        const label = sub.isCorrect ? `${sk}:${sel}✓` : `${sk}:${sel}(${cor})`;
        ctx.fillText(label, subX, y + 41);
        subX += Math.max(72, Math.floor((cardW - 24) / 4));
      }
    }
    curY += p2Rows * 62 + 26;
  }

  // Phần III
  if (p3Items.length > 0) {
    ctx.fillStyle = '#0F172A';
    ctx.font = '700 17px "Be Vietnam Pro", system-ui, sans-serif';
    ctx.fillText(
      `Phần III — Trả lời ngắn (${paper.breakdown.part3CorrectCount}/${p3Items.length} đúng · ${paper.breakdown.part3Score.toFixed(2)}đ)`,
      rightX + 24,
      curY
    );
    curY += 16;

    const cellW = Math.floor((rightW - 48 - 20) / 3);
    for (let i = 0; i < p3Items.length; i++) {
      const item = p3Items[i];
      const col = i % 3;
      const row = Math.floor(i / 3);
      const x = rightX + 24 + col * (cellW + 10);
      const y = curY + row * 46;

      drawRoundedRect(ctx, x, y, cellW, 38, 8);
      ctx.fillStyle = item.isCorrect ? '#ECFDF5' : '#FFF1F2';
      ctx.fill();
      ctx.strokeStyle = item.isCorrect ? '#A7F3D0' : '#FECDD3';
      ctx.stroke();

      ctx.fillStyle = '#334155';
      ctx.font = '600 13px "JetBrains Mono", monospace';
      ctx.fillText(`C${item.question}:`, x + 10, y + 24);

      ctx.fillStyle = item.isCorrect ? '#047857' : '#BE123C';
      ctx.font = '700 14px "JetBrains Mono", monospace';
      const valText = item.isCorrect
        ? `${item.detected || '—'} ✓`
        : `${item.detected || '—'} ✗ (${item.correct || '?'})`;
      ctx.fillText(valText, x + 42, y + 24);
    }
  }

  // Footer timestamp
  ctx.fillStyle = '#94A3B8';
  ctx.font = '500 12px "Be Vietnam Pro", system-ui, sans-serif';
  ctx.fillText(
    `Chấm lúc ${new Date(paper.scannedAt).toLocaleString('vi-VN')}  ·  Chấm Thi 2025`,
    36,
    H - 16
  );

  return canvas;
}

function buildSlipFilename(paper: GradedPaper): string {
  const safeSbd = (paper.sbd || 'NoSBD').replace(/[^a-zA-Z0-9_-]/g, '');
  const safeName = (paper.studentName || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/gi, 'd')
    .replace(/[^a-zA-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 28);
  const scorePart = paper.breakdown.totalScore.toFixed(2).replace('.', 'p');
  return safeName ? `${safeSbd}_${safeName}_${scorePart}d.png` : `${safeSbd}_${scorePart}d.png`;
}

export async function downloadSingleScoreSlipPng(paper: GradedPaper, exam: Exam): Promise<string> {
  const canvas = await renderGradedScoreSlipCanvas(paper, exam);
  try {
    const filename = buildSlipFilename(paper);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
    if (!blob) {
      throw new Error('Không thể tạo ảnh phiếu báo điểm PNG.');
    }
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    window.setTimeout(() => URL.revokeObjectURL(url), 4000);
    return filename;
  } finally {
    releaseCanvas(canvas);
  }
}

export async function downloadAllScoreSlipsZip(
  exam: Exam,
  onProgress?: (done: number, total: number) => void
): Promise<string> {
  const { default: JSZip } = await import('jszip');
  const zip = new JSZip();
  const folder = zip.folder('Phieu_Tra_Bai') ?? zip;
  const usedNames = new Set<string>();

  for (let i = 0; i < exam.papers.length; i++) {
    const paper = exam.papers[i];
    const canvas = await renderGradedScoreSlipCanvas(paper, exam);
    try {
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
      if (blob) {
        let name = buildSlipFilename(paper);
        let suffix = 2;
        while (usedNames.has(name)) {
          name = name.replace(/\.png$/, `_${suffix++}.png`);
        }
        usedNames.add(name);
        folder.file(name, blob);
      }
    } finally {
      releaseCanvas(canvas);
    }
    onProgress?.(i + 1, exam.papers.length);
    if (i < exam.papers.length - 1) {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    }
  }

  const zipBlob = await zip.generateAsync({ type: 'blob' });
  const safeExam = exam.name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9]+/g, '_')
    .slice(0, 32);
  const filename = `PhieuTraBai_${safeExam || 'CV1239'}_${exam.papers.length}bai.zip`;
  const url = URL.createObjectURL(zipBlob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.setTimeout(() => URL.revokeObjectURL(url), 4000);
  return filename;
}
