import React, { Suspense, lazy, useEffect, useState } from 'react';
import {
  BarChart3,
  Camera,
  ClipboardList,
  Cloud,
  CloudOff,
  KeyRound,
  Loader2,
  Settings,
} from 'lucide-react';
import { LayoutGroup, MotionConfig, motion } from 'motion/react';
import type { AppTab, ScanMode } from './types/exam';
import { useExamStore } from './hooks/useExamStore';
import { useThemeMode } from './hooks/useThemeMode';
import { ExamsView } from './components/ExamsView';
import { OfflineIndicator } from './components/OfflineIndicator';
import { Button } from './components/ui/Button';
import { EmptyState } from './components/ui/EmptyState';
import { ConfirmDialog } from './components/ui/ConfirmDialog';
import { ToastProvider } from './components/ui/ToastProvider';
import { SkeletonBlock } from './components/ui/SkeletonBlock';
import { AmbientFireflies } from './components/ui/AmbientFireflies';
import { ForestBackdrop } from './components/ui/ForestBackdrop';

const loadAnswerKeysView = () =>
  import('./components/AnswerKeysView').then((m) => ({ default: m.AnswerKeysView }));
const loadScannerView = () =>
  import('./components/ScannerView').then((m) => ({ default: m.ScannerView }));
const loadResultsView = () =>
  import('./components/ResultsView').then((m) => ({ default: m.ResultsView }));
const loadTemplateStudioModal = () =>
  import('./components/TemplateStudioModal').then((m) => ({ default: m.TemplateStudioModal }));
const loadSettingsDrawer = () =>
  import('./components/SettingsDrawer').then((m) => ({ default: m.SettingsDrawer }));
const loadRosterDrawerModal = () =>
  import('./components/RosterDrawerModal').then((m) => ({ default: m.RosterDrawerModal }));

const AnswerKeysView = lazy(loadAnswerKeysView);
const ScannerView = lazy(loadScannerView);
const ResultsView = lazy(loadResultsView);
const TemplateStudioModal = lazy(loadTemplateStudioModal);
const SettingsDrawer = lazy(loadSettingsDrawer);
const RosterDrawerModal = lazy(loadRosterDrawerModal);

const ViewLoadingFallback: React.FC = () => (
  <div
    role="status"
    aria-label="Đang tải dữ liệu"
    className="bg-surface border border-border-subtle rounded-card p-6 space-y-4 shadow-card overflow-hidden"
  >
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2 text-xs text-ink-secondary">
        <span className="font-medium">Đang chuẩn bị không gian chấm bài...</span>
        <span className="w-2 h-2 rounded-full bg-ochre animate-pulse" aria-hidden="true" />
      </div>
      <div className="h-1 w-full rounded-full scanning-bar-track">
        <div className="scanning-bar-beam rounded-full" />
      </div>
    </div>
    <SkeletonBlock variant="card" className="h-28" />
    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
      <SkeletonBlock variant="card" className="h-32" />
      <SkeletonBlock variant="card" className="h-32" />
    </div>
  </div>
);

const ModalLoadingFallback: React.FC = () => (
  <div className="fixed inset-0 z-50 flex items-center justify-center bg-forest-deep/55 dark:bg-black/70 backdrop-blur-xs">
    <div
      role="status"
      className="bg-surface border border-border-subtle rounded-xl px-5 py-3.5 shadow-modal min-w-[200px] space-y-2"
    >
      <div className="text-xs font-semibold text-ink">Đang mở...</div>
      <div className="h-1 w-full rounded-full scanning-bar-track">
        <div className="scanning-bar-beam rounded-full" />
      </div>
    </div>
  </div>
);

const NAV_ITEMS: ReadonlyArray<{
  id: AppTab;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { id: 'exams', label: 'Kỳ thi', icon: ClipboardList },
  { id: 'keys', label: 'Đáp án', icon: KeyRound },
  { id: 'scan', label: 'Chấm bài', icon: Camera },
  { id: 'results', label: 'Bảng điểm', icon: BarChart3 },
];

export default function App() {
  const store = useExamStore();
  const { theme, isDark, setTheme, toggleTheme } = useThemeMode();
  const [activeTab, setActiveTab] = useState<AppTab>('exams');
  const [scanMode, setScanMode] = useState<ScanMode>('grade');
  const [showTemplateStudio, setShowTemplateStudio] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [showRosterModal, setShowRosterModal] = useState(false);
  const [hasUnsavedBatch, setHasUnsavedBatch] = useState(false);
  const [pendingLeaveAction, setPendingLeaveAction] = useState<(() => void) | null>(null);

  const activeExam = store.activeExam;

  useEffect(() => {
    const win = window as Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
      cancelIdleCallback?: (id: number) => void;
    };
    if (typeof win.requestIdleCallback === 'function') {
      const id = win.requestIdleCallback(() => {
        void loadScannerView();
      }, { timeout: 2500 });
      return () => win.cancelIdleCallback?.(id);
    }
    const timer = window.setTimeout(() => {
      void loadScannerView();
    }, 1500);
    return () => window.clearTimeout(timer);
  }, []);

  const runGuardedNavigation = (action: () => void) => {
    if (activeTab === 'scan' && scanMode === 'batch' && hasUnsavedBatch) {
      setPendingLeaveAction(() => action);
      return;
    }
    action();
  };

  const openScanner = (mode: ScanMode = 'grade') => {
    runGuardedNavigation(() => {
      setScanMode(mode);
      setActiveTab('scan');
    });
  };

  const navigateTab = (tab: AppTab) => {
    if (tab === activeTab && !(tab === 'scan' && scanMode !== 'grade')) return;
    runGuardedNavigation(() => {
      if (tab === 'scan') setScanMode('grade');
      setActiveTab(tab);
    });
  };

  const isQuotaPaused = store.quotaPausedUntil > Date.now();
  const activeSyncPct =
    store.syncProgress &&
    (store.syncProgress.phase === 'pushing' || store.syncProgress.phase === 'pulling') &&
    store.syncProgress.total > 0
      ? Math.min(100, Math.round((store.syncProgress.current / store.syncProgress.total) * 100))
      : null;
  const syncPillLabel =
    store.syncStatus === 'syncing'
      ? activeSyncPct !== null
        ? `Đang đồng bộ ${activeSyncPct}%`
        : 'Đang đồng bộ'
      : store.cloudUser
        ? isQuotaPaused
          ? 'Chạm hạn mức'
          : store.syncStatus === 'error'
            ? 'Lỗi đồng bộ'
            : !store.autoSyncEnabled
              ? store.pendingSyncCount > 0
                ? `${store.pendingSyncCount} chờ đẩy`
                : 'Thủ công'
              : 'Đã đồng bộ'
        : 'Ngoại tuyến';

  return (
    <MotionConfig reducedMotion="user">
      <ToastProvider>
        <div className="relative min-h-screen bg-canvas text-ink flex flex-col">
          {/* Atmospheric Frosted Forest backdrop + twilight ambient fireflies + canvas grain */}
          <ForestBackdrop />
          <AmbientFireflies />
          <div aria-hidden="true" className="fixed inset-0 z-50 canvas-grain" />

          {/* Desktop Top Navigation Bar */}
          <header className="no-print hidden lg:block sticky top-0 z-30 bg-surface/95 backdrop-blur-md border-b border-border-subtle">
            <div className="max-w-6xl mx-auto px-6 h-[68px] flex items-center justify-between gap-6">
              <a
                href="#top"
                onClick={(e) => {
                  e.preventDefault();
                  navigateTab('exams');
                }}
                className="focus-ring inline-flex items-center gap-2.5 rounded-xl pr-2 text-lg font-display font-semibold tracking-tight text-ink whitespace-nowrap shrink-0"
              >
                <span className="w-9 h-9 rounded-xl bg-forest text-[#88E55E] border border-border-mint/60 flex items-center justify-center shadow-card shrink-0">
                  <ClipboardList className="w-4 h-4" aria-hidden="true" />
                </span>
                <span>Chấm Thi 2025</span>
              </a>

              <LayoutGroup id="desktop-nav">
                <nav
                  aria-label="Điều hướng chính"
                  className="flex items-center gap-1 p-1 rounded-xl bg-subtle border border-border-subtle"
                >
                  {NAV_ITEMS.map((item) => {
                    const Icon = item.icon;
                    const isActive = activeTab === item.id;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => navigateTab(item.id)}
                        aria-current={isActive ? 'page' : undefined}
                        className={`focus-ring btn-spring relative inline-flex items-center gap-1.5 min-h-[38px] px-4 py-1.5 rounded-lg text-sm whitespace-nowrap shrink-0 cursor-pointer ${
                          isActive
                            ? 'text-lime-ink font-semibold'
                            : 'text-ink-secondary hover:text-ink font-medium'
                        }`}
                      >
                        {isActive && (
                          <motion.span
                            layoutId="desktop-nav-pill"
                            transition={{ type: 'spring', stiffness: 420, damping: 32, mass: 0.8 }}
                            aria-hidden="true"
                            className="absolute inset-0 rounded-lg bg-lime shadow-card"
                          />
                        )}
                        <Icon className="relative z-10 w-4 h-4 shrink-0" aria-hidden="true" />
                        <span className="relative z-10">{item.label}</span>
                      </button>
                    );
                  })}
                </nav>
              </LayoutGroup>

              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => setShowSettings(true)}
                  title="Trạng thái đồng bộ đám mây"
                  className={`focus-ring btn-spring relative overflow-hidden inline-flex items-center gap-1.5 min-h-[40px] px-3.5 py-1.5 rounded-xl border border-border-subtle text-xs font-medium text-ink-secondary hover:text-ink whitespace-nowrap cursor-pointer ${
                    store.syncStatus === 'syncing'
                      ? 'skeleton-shimmer text-ink border-border-mint'
                      : 'bg-subtle hover:bg-mint'
                  }`}
                >
                  {store.syncStatus === 'syncing' ? (
                    <span className="w-2 h-2 rounded-full bg-lime animate-pulse shrink-0" aria-hidden="true" />
                  ) : store.cloudUser ? (
                    <Cloud
                      className={`w-3.5 h-3.5 ${
                        store.syncStatus === 'error' ? 'text-danger' : 'text-success'
                      }`}
                      aria-hidden="true"
                    />
                  ) : (
                    <CloudOff className="w-3.5 h-3.5 text-ink-muted" aria-hidden="true" />
                  )}
                  <span>{syncPillLabel}</span>
                </button>

                <button
                  type="button"
                  data-testid="desktop-open-settings-btn"
                  onClick={() => setShowSettings(true)}
                  aria-label="Mở Cài đặt & Dữ liệu"
                  title="Cài đặt"
                  className="focus-ring btn-spring w-10 h-10 rounded-xl bg-mint/80 hover:bg-mint border border-border-mint/60 text-brand-text flex items-center justify-center shrink-0 cursor-pointer"
                >
                  <Settings className="w-4 h-4" aria-hidden="true" />
                </button>

                <Button
                  type="button"
                  variant="lime"
                  size="md"
                  laserScan
                  onClick={() => openScanner('grade')}
                  icon={<Camera className="w-4 h-4 shrink-0" aria-hidden="true" />}
                >
                  Quét phiếu
                </Button>
              </div>
            </div>
          </header>

          {/* Mobile Compact Top Bar */}
          <header className="no-print lg:hidden sticky top-0 z-30 min-h-[58px] pt-safe bg-surface/95 backdrop-blur-md border-b border-border-subtle px-4 flex items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => navigateTab('exams')}
              className="focus-ring inline-flex items-center gap-2 rounded-xl min-h-[44px] text-left min-w-0 cursor-pointer"
            >
              <span className="w-8 h-8 rounded-lg bg-forest text-[#88E55E] border border-border-mint/60 flex items-center justify-center shrink-0">
                <ClipboardList className="w-4 h-4" aria-hidden="true" />
              </span>
              <span className="min-w-0">
                <span className="block text-[15px] font-display font-semibold tracking-tight text-ink leading-tight whitespace-nowrap">
                  Chấm Thi 2025
                </span>
                {activeExam && (
                  <span className="block text-[11px] font-medium text-ink-muted truncate max-w-[165px]">
                    {activeExam.name}
                  </span>
                )}
              </span>
            </button>

            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => setShowSettings(true)}
                aria-label={syncPillLabel}
                title={syncPillLabel}
                className="focus-ring w-10 h-10 flex items-center justify-center rounded-xl bg-subtle hover:bg-mint border border-border-subtle text-ink-secondary transition active:scale-[0.96] shrink-0 cursor-pointer"
              >
                {store.syncStatus === 'syncing' ? (
                  <Loader2 className="w-4 h-4 animate-spin text-brand-text" aria-hidden="true" />
                ) : store.cloudUser ? (
                  <Cloud
                    className={`w-4 h-4 ${
                      store.syncStatus === 'error' ? 'text-danger' : 'text-success'
                    }`}
                    aria-hidden="true"
                  />
                ) : (
                  <CloudOff className="w-4 h-4 text-ink-muted" aria-hidden="true" />
                )}
              </button>
              <button
                type="button"
                data-testid="mobile-open-settings-btn"
                onClick={() => setShowSettings(true)}
                aria-label="Mở Cài đặt & Dữ liệu"
                className="focus-ring w-10 h-10 flex items-center justify-center rounded-xl bg-mint/80 hover:bg-mint border border-border-mint/60 text-brand-text transition active:scale-[0.96] shrink-0 cursor-pointer"
              >
                <Settings className="w-[18px] h-[18px]" aria-hidden="true" />
              </button>
            </div>
          </header>

      {/* Main Content Stage */}
      <main id="top" className="relative z-10 flex-1 w-full max-w-6xl mx-auto px-4 sm:px-6 py-5 lg:py-8 pb-28 lg:pb-12">
        {activeTab === 'exams' && (
          <ExamsView
            exams={store.exams}
            activeExam={activeExam}
            templates={store.allTemplates}
            savedClassRosters={store.savedClassRosters}
            onSelectExam={store.setActiveExamId}
            onCreateExam={store.createExam}
            onDeleteExam={store.deleteExam}
            onUpdateConfig={store.updateExamConfig}
            onUpdateTemplate={store.updateExamTemplate}
            onNavigate={(tab) => {
              if (tab === 'scan') setScanMode('grade');
              setActiveTab(tab);
            }}
            onOpenBatch={() => openScanner('batch')}
            onOpenRoster={() => setShowRosterModal(true)}
            onOpenSettings={() => setShowSettings(true)}
          />
        )}

        {activeTab !== 'exams' && !activeExam && (
          <EmptyState
            surface="mint"
            icon={<ClipboardList className="w-6 h-6" aria-hidden="true" />}
            title="Chưa chọn kỳ thi"
            description="Tạo hoặc chọn một kỳ thi trước khi nhập đáp án, quét phiếu hay xem bảng điểm."
            actionLabel="Về danh sách kỳ thi"
            actionIcon={<ClipboardList className="w-4 h-4" aria-hidden="true" />}
            onAction={() => setActiveTab('exams')}
          />
        )}

        {activeTab === 'keys' && activeExam && (
          <Suspense fallback={<ViewLoadingFallback />}>
            <AnswerKeysView
              exam={activeExam}
              onUpsertKey={(key) => store.upsertAnswerKey(activeExam.id, key)}
              onImportKeysBatch={(keys, updatedConfig) =>
                store.upsertAnswerKeysBatch(activeExam.id, keys, updatedConfig)
              }
              onDeleteKey={(code) => store.deleteAnswerKey(activeExam.id, code)}
              onStartScanMasterKey={() => openScanner('masterKey')}
            />
          </Suspense>
        )}

        {activeTab === 'scan' && activeExam && (
          <Suspense fallback={<ViewLoadingFallback />}>
            <ScannerView
              exam={activeExam}
              templates={store.allTemplates}
              scanMode={scanMode}
              onChangeScanMode={setScanMode}
              onSavePaper={(paper, replacePaperId) =>
                store.saveGradedPaper(activeExam.id, paper, replacePaperId)
              }
              onDeletePaper={(paperId) => store.deleteGradedPaper(activeExam.id, paperId)}
              onSaveBatchPapers={(papers, policy) =>
                store.saveGradedPapersBatch(activeExam.id, papers, policy)
              }
              onUpdateRoster={(roster) => store.updateExamRoster(activeExam.id, roster)}
              onSaveMasterKey={(key) => {
                store.upsertAnswerKey(activeExam.id, key);
                setScanMode('grade');
                setActiveTab('keys');
              }}
              onOpenTemplateStudio={() => setShowTemplateStudio(true)}
              onGoToResults={() => setActiveTab('results')}
              onUnsavedBatchChange={setHasUnsavedBatch}
              isDark={isDark}
              onToggleTheme={toggleTheme}
            />
          </Suspense>
        )}

        {activeTab === 'results' && activeExam && (
          <Suspense fallback={<ViewLoadingFallback />}>
            <ResultsView
              exam={activeExam}
              allExams={store.exams}
              templates={store.allTemplates}
              savedClassRosters={store.savedClassRosters}
              linkedClassIds={store.examClassIdsMap[activeExam.id] ?? []}
              dismissedAnomalies={store.dismissedAnomalies[activeExam.id] ?? []}
              onDeletePaper={(paperId) => store.deleteGradedPaper(activeExam.id, paperId)}
              onUpdatePaperDetails={(paperId, patch) =>
                store.updatePaperDetails(activeExam.id, paperId, patch)
              }
              onSavePaper={(paper, replacePaperId) =>
                store.saveGradedPaper(activeExam.id, paper, replacePaperId)
              }
              onFixAnomaly={(anomaly) => store.applyAnomalyFix(activeExam.id, anomaly)}
              onDismissAnomaly={(anomalyKey) =>
                store.dismissExamAnomaly(activeExam.id, anomalyKey)
              }
              onRestoreAnomalies={() => store.restoreExamAnomalies(activeExam.id)}
              onLoadPaperThumbnail={store.loadPaperThumbnail}
              vaultThumbRevision={store.vaultThumbRevision}
              onOpenRoster={() => setShowRosterModal(true)}
              onStartScan={() => openScanner('grade')}
            />
          </Suspense>
        )}
      </main>

      {/* Mobile Floating Pill Bottom Navigation (Forest pill + bright lime active pill) */}
      <LayoutGroup id="mobile-nav">
        <nav
          aria-label="Thanh điều hướng di động"
          className="no-print lg:hidden fixed bottom-0 left-0 right-0 z-40 pointer-events-none px-4 pb-safe"
        >
          <div className="pointer-events-auto max-w-sm mx-auto mb-2 bg-nav-pill rounded-2xl p-1.5 shadow-nav border border-border-mint/30">
            <div className="grid grid-cols-4 items-center gap-1">
              {NAV_ITEMS.map((item) => {
                const Icon = item.icon;
                const isActive = activeTab === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => navigateTab(item.id)}
                    aria-current={isActive ? 'page' : undefined}
                    className={`focus-ring btn-spring relative min-h-[48px] px-2 py-1.5 rounded-xl flex flex-col items-center justify-center gap-0.5 cursor-pointer ${
                      isActive ? 'text-nav-active-ink' : 'text-nav-ink/90 hover:text-nav-ink'
                    }`}
                  >
                    {isActive && (
                      <motion.span
                        layoutId="mobile-nav-pill"
                        transition={{ type: 'spring', stiffness: 420, damping: 32, mass: 0.8 }}
                        aria-hidden="true"
                        className="absolute inset-0 rounded-xl bg-nav-active shadow-soft"
                      />
                    )}
                    <Icon
                      className={`relative z-10 w-5 h-5 ${isActive ? 'stroke-[2.3]' : 'stroke-[1.9]'}`}
                      aria-hidden="true"
                    />
                    <span
                      className={`relative z-10 text-[10px] leading-none whitespace-nowrap ${
                        isActive ? 'font-bold' : 'font-medium opacity-90'
                      }`}
                    >
                      {item.label}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        </nav>
      </LayoutGroup>

      {showSettings && (
        <Suspense fallback={<ModalLoadingFallback />}>
          <SettingsDrawer
            templateCount={store.allTemplates.length}
            vaultInfo={store.vaultInfo}
            cloudUserEmail={store.cloudUser?.email ?? null}
            signingIn={store.signingIn}
            syncStatus={store.syncStatus}
            syncError={store.syncError}
            lastSyncedAt={store.lastSyncedAt}
            syncProgress={store.syncProgress}
            pendingSyncCount={store.pendingSyncCount}
            autoSyncEnabled={store.autoSyncEnabled}
            syncThumbnailsToCloud={store.syncThumbnailsToCloud}
            quotaPausedUntil={store.quotaPausedUntil}
            theme={theme}
            onSetTheme={setTheme}
            onSetAutoSyncEnabled={store.setAutoSyncEnabled}
            onSetSyncThumbnailsToCloud={store.setSyncThumbnailsToCloud}
            onSignInGoogle={() => void store.signInWithGoogle()}
            onSignOutCloud={() => void store.signOutCloud()}
            onSyncNow={() => void store.syncNow()}
            onForceFullSync={() => void store.syncNow({ forceFullRefresh: true })}
            onSyncThumbnailsNow={() => store.syncMissingThumbnailsToCloud()}
            onExportBackup={store.exportBackupJson}
            onImportBackup={store.importBackupJson}
            onCleanupVaultOrphans={store.cleanupVaultOrphans}
            onOpenTemplateStudio={() => setShowTemplateStudio(true)}
            onClose={() => setShowSettings(false)}
          />
        </Suspense>
      )}

      {showRosterModal && activeExam && (
        <Suspense fallback={<ModalLoadingFallback />}>
          <RosterDrawerModal
            exam={activeExam}
            savedClassRosters={store.savedClassRosters}
            linkedClassIds={store.examClassIdsMap[activeExam.id] ?? []}
            onUpdateRoster={(roster) => store.updateExamRoster(activeExam.id, roster)}
            onUpsertSavedClass={(name, students, existingId) =>
              store.upsertSavedClassRoster({ id: existingId, name, students })
            }
            onDeleteSavedClass={store.deleteSavedClassRoster}
            onApplySavedClasses={(classIds, mode) =>
              store.setExamClassRosterIds(activeExam.id, classIds, mode)
            }
            onClose={() => setShowRosterModal(false)}
          />
        </Suspense>
      )}

      {showTemplateStudio && (
        <Suspense fallback={<ModalLoadingFallback />}>
          <TemplateStudioModal
            templates={store.allTemplates}
            onSaveTemplate={store.upsertCustomTemplate}
            onDeleteTemplate={store.deleteCustomTemplate}
            onClose={() => setShowTemplateStudio(false)}
          />
        </Suspense>
      )}

      <OfflineIndicator />

      <ConfirmDialog
        open={pendingLeaveAction !== null}
        title="Rời khỏi Chấm hàng loạt?"
        description="Lô hiện tại đang có phiếu chưa lưu vào Bảng điểm. Nếu rời tab ngay, danh sách đang chờ sẽ bị mất."
        confirmLabel="Rời đi"
        tone="warning"
        onCancel={() => setPendingLeaveAction(null)}
        onConfirm={() => {
          const action = pendingLeaveAction;
          setPendingLeaveAction(null);
          setHasUnsavedBatch(false);
          action?.();
        }}
      />
        </div>
      </ToastProvider>
    </MotionConfig>
  );
}
