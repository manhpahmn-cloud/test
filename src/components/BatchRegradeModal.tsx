import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, Check, Play, RefreshCw, Sparkles, Square } from 'lucide-react';
import {
  BUILT_IN_CV1239_TEMPLATE_ID,
  type CornerQuad,
  type Exam,
  type GradedPaper,
  type SheetTemplate,
} from '../types/exam';
import { warpAndScanAsync } from '../omr/omrWorkerClient';
import { gradeSheet } from '../omr/scoring';
import { drawGradingOverlay } from '../omr/sampleSheet';
import { countAnswerDiffs } from '../utils/rosterUtils';
import {
  loadPaperSourceBundleFromVault,
  releaseCanvas,
  savePaperSourceMetaToVault,
} from '../utils/mediaVault';
import { ModalSheet } from './ui/ModalSheet';
import { Button } from './ui/Button';
import { StatusBadge } from './ui/StatusBadge';

interface BatchRegradeModalProps {
  papers: GradedPaper[];
  exam: Exam;
  templates: SheetTemplate[];
  onCommitBatch: (updatedPapers: GradedPaper[]) => void;
  onClose: () => void;
}

interface RegradeRowResult {
  paperId: string;
  sbd: string;
  studentName?: string;
  oldScore: number;
  newScore: number;
  answerDiffs: number;
  updatedPaper: GradedPaper;
}

function buildExactWarpedInnerQuad(
  width: number,
  height: number,
  templateIdUsed?: string
): CornerQuad {
  const isCv1239 = templateIdUsed === BUILT_IN_CV1239_TEMPLATE_ID;
  const marginU = isCv1239 ? 0.045 : 0.05;
  const marginV = isCv1239 ? 0.03 : 0.035;
  const innerW = width / (1 + 2 * marginU);
  const innerH = height / (1 + 2 * marginV);
  const padX = marginU * innerW;
  const padY = marginV * innerH;
  return {
    tl: { x: padX, y: padY },
    tr: { x: padX + innerW, y: padY },
    br: { x: padX + innerW, y: padY + innerH },
    bl: { x: padX, y: padY + innerH },
  };
}

function loadDataUrlToCanvasExact(dataUrl: string): Promise<HTMLCanvasElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const w = Math.max(1, img.naturalWidth || img.width);
      const h = Math.max(1, img.naturalHeight || img.height);
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) {
        reject(new Error('Không khởi tạo được canvas 2D.'));
        return;
      }
      ctx.drawImage(img, 0, 0, w, h);
      resolve(canvas);
    };
    img.onerror = () => reject(new Error('Không tải được ảnh gốc từ kho máy.'));
    img.src = dataUrl;
  });
}

export const BatchRegradeModal: React.FC<BatchRegradeModalProps> = ({
  papers,
  exam,
  templates,
  onCommitBatch,
  onClose,
}) => {
  const [sensitivity, setSensitivity] = useState(0.24);
  const [autoCalibrate, setAutoCalibrate] = useState(true);
  const [templateOverride, setTemplateOverride] = useState<string>('keep_original');
  const [preserveMetadata, setPreserveMetadata] = useState(true);

  const [running, setRunning] = useState(false);
  const [processedCount, setProcessedCount] = useState(0);
  const [skippedNoSource, setSkippedNoSource] = useState(0);
  const [failedCount, setFailedCount] = useState(0);
  const [results, setResults] = useState<RegradeRowResult[]>([]);
  const [onlyChangedFilter, setOnlyChangedFilter] = useState(true);
  const cancelRef = useRef(false);

  useEffect(() => {
    return () => {
      cancelRef.current = true;
    };
  }, []);

  const changedResults = useMemo(
    () =>
      results.filter(
        (r) => Math.abs(r.newScore - r.oldScore) > 0.0005 || r.answerDiffs > 0
      ),
    [results]
  );

  const visibleResults = onlyChangedFilter ? changedResults : results;

  const handleRunBatch = async () => {
    cancelRef.current = false;
    setRunning(true);
    setProcessedCount(0);
    setSkippedNoSource(0);
    setFailedCount(0);
    setResults([]);

    const collected: RegradeRowResult[] = [];
    let skipped = 0;
    let failed = 0;

    for (let i = 0; i < papers.length; i++) {
      if (cancelRef.current) break;
      const paper = papers[i];

      let canvas: HTMLCanvasElement | null = null;
      try {
        const bundle = await loadPaperSourceBundleFromVault(paper.id);
        if (!bundle) {
          skipped += 1;
          setSkippedNoSource(skipped);
          setProcessedCount(i + 1);
          continue;
        }

        canvas = await loadDataUrlToCanvasExact(bundle.dataUrl);
        if (cancelRef.current) break;

        const meta = bundle.meta;
        const prefTplId =
          templateOverride === 'keep_original'
            ? meta?.templateIdUsed ||
              paper.templateIdUsed ||
              paper.detected?.templateIdUsed ||
              exam.templateId ||
              'auto'
            : templateOverride;

        const exactQuad: CornerQuad =
          meta && !meta.isAlreadyWarped
            ? {
                tl: {
                  x: meta.quad.tl.x * (meta.width > 0 ? canvas.width / meta.width : 1),
                  y: meta.quad.tl.y * (meta.height > 0 ? canvas.height / meta.height : 1),
                },
                tr: {
                  x: meta.quad.tr.x * (meta.width > 0 ? canvas.width / meta.width : 1),
                  y: meta.quad.tr.y * (meta.height > 0 ? canvas.height / meta.height : 1),
                },
                br: {
                  x: meta.quad.br.x * (meta.width > 0 ? canvas.width / meta.width : 1),
                  y: meta.quad.br.y * (meta.height > 0 ? canvas.height / meta.height : 1),
                },
                bl: {
                  x: meta.quad.bl.x * (meta.width > 0 ? canvas.width / meta.width : 1),
                  y: meta.quad.bl.y * (meta.height > 0 ? canvas.height / meta.height : 1),
                },
              }
            : buildExactWarpedInnerQuad(canvas.width, canvas.height, prefTplId);

        const innerMarkers = meta && !meta.isAlreadyWarped ? meta.verifiedInnerMarkers : 0;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (!ctx) throw new Error('No 2D context');
        const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);

        const { warped, detected, templateUsed } = await warpAndScanAsync({
          rgba: imgData.data,
          width: canvas.width,
          height: canvas.height,
          quad: exactQuad,
          config: exam.config,
          sensitivity,
          autoCalibrate,
          templates,
          preferredTemplateId: prefTplId,
          verifiedCv1239InnerMarkers: innerMarkers,
          transferRgba: true,
        });

        const nextSbd = preserveMetadata ? paper.sbd : detected.sbd || paper.sbd;
        const nextExamCode = preserveMetadata ? paper.examCode : detected.examCode || paper.examCode;
        const matchedKey = exam.answerKeys.find((k) => k.code === nextExamCode) ?? null;
        const nextDetected = {
          ...detected,
          sbd: nextSbd,
          examCode: nextExamCode,
          soPhach: paper.detected?.soPhach,
          soThuTu: paper.detected?.soThuTu,
        };
        const nextBreakdown = gradeSheet(nextDetected, matchedKey, exam.config, paper.part4Score);

        // Render refreshed compact overlay thumbnail
        const overlayCanvas = document.createElement('canvas');
        drawGradingOverlay(
          overlayCanvas,
          warped,
          nextDetected,
          matchedKey,
          exam.config,
          nextBreakdown,
          templateUsed
        );
        const thumbCanvas = document.createElement('canvas');
        thumbCanvas.width = 420;
        thumbCanvas.height = Math.max(
          1,
          Math.round((420 * overlayCanvas.height) / Math.max(1, overlayCanvas.width))
        );
        thumbCanvas
          .getContext('2d', { willReadFrequently: true })!
          .drawImage(overlayCanvas, 0, 0, thumbCanvas.width, thumbCanvas.height);
        const nextThumb = thumbCanvas.toDataURL('image/jpeg', 0.72);
        releaseCanvas(thumbCanvas);
        releaseCanvas(overlayCanvas);

        if (meta) {
          void savePaperSourceMetaToVault(paper.id, {
            ...meta,
            templateIdUsed: templateUsed.id,
            sensitivity,
            autoCalibrated: autoCalibrate,
          });
        }

        const updatedPaper: GradedPaper = {
          ...paper,
          sbd: nextSbd,
          examCode: nextExamCode,
          templateIdUsed: templateUsed.id,
          detected: nextDetected,
          breakdown: nextBreakdown,
          thumbnailDataUrl: nextThumb,
        };

        const diffs = countAnswerDiffs(paper.detected, nextDetected, exam.config);
        collected.push({
          paperId: paper.id,
          sbd: nextSbd,
          studentName: paper.studentName,
          oldScore: paper.breakdown.totalScore,
          newScore: nextBreakdown.totalScore,
          answerDiffs: diffs,
          updatedPaper,
        });
        setResults([...collected]);
      } catch {
        failed += 1;
        setFailedCount(failed);
      } finally {
        releaseCanvas(canvas);
        setProcessedCount(i + 1);
      }
    }

    setRunning(false);
  };

  const pct = papers.length > 0 ? Math.round((processedCount / papers.length) * 100) : 0;

  return (
    <ModalSheet
      open
      onClose={() => {
        cancelRef.current = true;
        onClose();
      }}
      size="lg"
      headerTone="mint"
      title={`Chấm lại hàng loạt (${papers.length} bài)`}
      subtitle="Sử dụng chính ảnh gốc độ phân giải đầy đủ và đúng 4 góc đã lưu trong kho máy"
      closeLabel="Đóng chấm lại hàng loạt"
      footer={
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <span className="text-xs text-ink-muted">
            {results.length > 0
              ? `Đổi điểm/đáp án: ${changedResults.length} · Giữ nguyên: ${results.length - changedResults.length}`
              : 'Chỉnh độ nhạy tô rồi bấm Bắt đầu để xem trước thay đổi.'}
          </span>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="secondary"
              size="md"
              onClick={() => {
                cancelRef.current = true;
                onClose();
              }}
            >
              Đóng
            </Button>
            <Button
              type="button"
              variant="lime"
              size="md"
              data-testid="commit-batch-regrade-btn"
              disabled={running || changedResults.length === 0}
              onClick={() => {
                onCommitBatch(changedResults.map((r) => r.updatedPaper));
                onClose();
              }}
              icon={<Check className="w-4 h-4" aria-hidden="true" />}
            >
              Lưu {changedResults.length} bài thay đổi
            </Button>
          </div>
        </div>
      }
    >
      <div className="space-y-4">
        {/* Controls */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5 p-4 rounded-xl bg-subtle/80 border border-border-subtle">
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-xs">
              <label htmlFor="batch-regrade-sens" className="font-semibold text-ink">
                Độ nhạy tô (Sensitivity)
              </label>
              <span className="font-mono font-bold text-ochre tabular-nums">
                {sensitivity.toFixed(2)}
              </span>
            </div>
            <input
              id="batch-regrade-sens"
              type="range"
              min={0.14}
              max={0.42}
              step={0.01}
              disabled={running}
              value={sensitivity}
              onChange={(e) => setSensitivity(Number(e.target.value))}
              className="w-full accent-brand cursor-pointer"
            />
            <p className="text-[11px] text-ink-muted">
              Giảm xuống 0.16–0.20 cho bút chì 2B nhạt; tăng 0.28–0.34 nếu phiếu in lem.
            </p>
          </div>

          <div className="space-y-2.5">
            <div className="space-y-1">
              <label htmlFor="batch-regrade-tpl" className="block text-xs font-semibold text-ink">
                Mẫu phiếu áp dụng
              </label>
              <select
                id="batch-regrade-tpl"
                disabled={running}
                value={templateOverride}
                onChange={(e) => setTemplateOverride(e.target.value)}
                className="focus-ring w-full min-h-[36px] px-2.5 py-1 text-xs rounded-lg bg-surface border border-border-subtle text-ink"
              >
                <option value="keep_original">Giữ nguyên mẫu gốc của từng bài (Khuyên dùng)</option>
                <option value="auto">Tự động nhận diện lại</option>
                {templates.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </select>
            </div>

            <div className="flex flex-col gap-1.5 text-xs text-ink-secondary">
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  disabled={running}
                  checked={autoCalibrate}
                  onChange={(e) => setAutoCalibrate(e.target.checked)}
                  className="h-4 w-4 accent-brand cursor-pointer"
                />
                <span className="inline-flex items-center gap-1">
                  <Sparkles className="w-3.5 h-3.5 text-ochre" aria-hidden="true" />
                  Tự cân chỉnh theo độ sáng từng phiếu
                </span>
              </label>
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  disabled={running}
                  checked={preserveMetadata}
                  onChange={(e) => setPreserveMetadata(e.target.checked)}
                  className="h-4 w-4 accent-brand cursor-pointer"
                />
                <span>Giữ nguyên SBD, Số phách, Mã đề &amp; Họ tên đã sửa</span>
              </label>
            </div>
          </div>
        </div>

        {/* Action + Progress */}
        <div className="flex items-center gap-2.5">
          {running ? (
            <Button
              type="button"
              variant="danger"
              size="md"
              onClick={() => {
                cancelRef.current = true;
              }}
              icon={<Square className="w-3.5 h-3.5" aria-hidden="true" />}
            >
              Dừng lại
            </Button>
          ) : (
            <Button
              type="button"
              variant="ochre"
              size="md"
              data-testid="start-batch-regrade-btn"
              onClick={() => void handleRunBatch()}
              icon={<Play className="w-3.5 h-3.5" aria-hidden="true" />}
            >
              {results.length > 0 ? 'Chạy lại với mức nhạy mới' : `Bắt đầu chấm lại (${papers.length} bài)`}
            </Button>
          )}

          {(running || processedCount > 0) && (
            <div className="flex-1 min-w-0 space-y-1">
              <div className="flex items-center justify-between text-xs font-mono tabular-nums">
                <span className="font-sans text-ink-secondary font-medium">
                  {running ? 'Đang chấm lại từ ảnh gốc...' : 'Đã quét xong'}
                </span>
                <span className="font-bold text-ink">
                  {processedCount}/{papers.length} ({pct}%)
                </span>
              </div>
              <div className="h-2 w-full rounded-full bg-subtle overflow-hidden border border-border-subtle">
                <div
                  className="h-full rounded-full bg-lime transition-all duration-200"
                  style={{ width: `${pct}%` }}
                />
              </div>
            </div>
          )}
        </div>

        {(skippedNoSource > 0 || failedCount > 0) && (
          <div className="flex items-start gap-2 px-3.5 py-2.5 rounded-xl bg-warning-soft border border-warning/35 text-xs text-ink">
            <AlertTriangle className="w-4 h-4 text-warning shrink-0 mt-0.5" aria-hidden="true" />
            <span>
              {skippedNoSource > 0 && (
                <>
                  <strong>{skippedNoSource}</strong> bài không có ảnh gốc trên máy này (bài đồng bộ từ
                  thiết bị khác hoặc đã dọn ảnh gốc).{' '}
                </>
              )}
              {failedCount > 0 && (
                <>
                  <strong>{failedCount}</strong> bài gặp lỗi đọc ảnh.
                </>
              )}
            </span>
          </div>
        )}

        {/* Diff table */}
        {results.length > 0 && (
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div className="flex items-center gap-1.5">
                <StatusBadge tone="ochre" size="sm">
                  Đổi kết quả: {changedResults.length}
                </StatusBadge>
                <StatusBadge tone="neutral" size="sm">
                  Không đổi: {results.length - changedResults.length}
                </StatusBadge>
              </div>
              <label className="inline-flex items-center gap-1.5 text-xs text-ink-secondary cursor-pointer">
                <input
                  type="checkbox"
                  checked={onlyChangedFilter}
                  onChange={(e) => setOnlyChangedFilter(e.target.checked)}
                  className="h-3.5 w-3.5 accent-brand cursor-pointer"
                />
                <span>Chỉ hiện bài thay đổi</span>
              </label>
            </div>

            {visibleResults.length > 0 ? (
              <div className="max-h-64 overflow-y-auto rounded-xl border border-border-subtle">
                <table className="w-full text-left text-xs">
                  <thead className="sticky top-0 bg-subtle text-ink-secondary border-b border-border-subtle">
                    <tr>
                      <th className="px-3 py-2 font-semibold">SBD / Phách</th>
                      <th className="px-3 py-2 font-semibold">Họ tên</th>
                      <th className="px-3 py-2 font-semibold text-right">Điểm cũ</th>
                      <th className="px-3 py-2 font-semibold text-right">Điểm mới</th>
                      <th className="px-3 py-2 font-semibold text-right">Thay đổi</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border-subtle/70">
                    {visibleResults.map((row) => {
                      const delta = row.newScore - row.oldScore;
                      return (
                        <tr key={row.paperId} className="hover:bg-subtle/40">
                          <td className="px-3 py-1.5 font-mono font-semibold text-ink">
                            {row.sbd || '—'}
                          </td>
                          <td className="px-3 py-1.5 text-ink-secondary truncate max-w-[160px]">
                            {row.studentName || '—'}
                          </td>
                          <td className="px-3 py-1.5 font-mono text-right text-ink-muted tabular-nums">
                            {row.oldScore.toFixed(2)}
                          </td>
                          <td className="px-3 py-1.5 font-mono text-right font-bold text-ink tabular-nums">
                            {row.newScore.toFixed(2)}
                          </td>
                          <td className="px-3 py-1.5 font-mono text-right tabular-nums">
                            <span
                              className={`font-semibold ${
                                delta > 0.0005
                                  ? 'text-success'
                                  : delta < -0.0005
                                    ? 'text-danger'
                                    : 'text-ink-muted'
                              }`}
                            >
                              {delta > 0.0005
                                ? `+${delta.toFixed(2)}`
                                : delta < -0.0005
                                  ? delta.toFixed(2)
                                  : '0.00'}
                            </span>
                            {row.answerDiffs > 0 && (
                              <span className="ml-1.5 text-[10px] text-ochre font-sans">
                                ({row.answerDiffs} câu)
                              </span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className="p-4 rounded-xl bg-subtle/60 border border-border-subtle text-center text-xs text-ink-muted inline-flex items-center justify-center gap-1.5 w-full">
                <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Không có bài nào thay đổi điểm hoặc đáp án ở mức nhạy {sensitivity.toFixed(2)}.</span>
              </div>
            )}
          </div>
        )}
      </div>
    </ModalSheet>
  );
};
