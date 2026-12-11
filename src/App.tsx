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
import { MotionConfig, motion } from 'motion/react';
import type { AppTab, ScanMode } from './types/exam';
import { useExamStore } from './hooks/useExamStore';
import { useThemeMode } from './hooks/useThemeMode';
import { ExamsView } from './components/ExamsView';
import { OfflineIndicator } from './components/OfflineIndicator';
import { EmptyState } from './components/ui/EmptyState';
import { ConfirmDialog } from './components/ui/ConfirmDialog';
import { ToastProvider } from './components/ui/ToastProvider';
import { SkeletonBlock } from './components/ui/SkeletonBlock';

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
  <div className="bg-surface border border-border-subtle rounded-2xl p-6 space-y-4">
    <div className="flex items-center gap-2.5 text-sm text-ink-secondary">
      <Loader2 className="w-4 h-4 animate-spin text-brand-text" aria-hidden="true" />
      <span>Đang tải giao diện...</span>
    </div>
    <SkeletonBlock className="h-24 rounded-xl" />
    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
      <SkeletonBlock className="h-32 rounded-xl" />
      <SkeletonBlock className="h-32 rounded-xl" />
    </div>
  </div>
);

const ModalLoadingFallback: React.FC = () => (
  <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/45 backdrop-blur-xs">
    <div className="bg-surface border border-border-subtle rounded-2xl px-5 py-3.5 shadow-xl flex items-center gap-2.5 text-sm font-medium text-ink">
      <Loader2 className="w-4 h-4 animate-spin text-brand-text" aria-hidden="true" />
      <span>Đang mở...</span>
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

  const syncPillLabel =
    store.syncStatus === 'syncing'
      ? 'Đang đồng bộ'
      : store.cloudUser
        ? store.syncStatus === 'error'
          ? 'Lỗi đồng bộ'
          : 'Đã đồng bộ'
        : 'Ngoại tuyến';

  return (
    <MotionConfig reducedMotion="user">
      <ToastProvider>
        <div className="min-h-screen bg-canvas text-ink flex flex-col">
          {/* Desktop Top Navigation Bar (Strict 3-zone contract: Brand | nav items | primary CTA + sync pill) */}
          <header className="no-print hidden lg:block sticky top-0 z-30 bg-surface/92 backdrop-blur-md border-b border-border-subtle">
            <div className="max-w-6xl mx-auto px-6 h-16 flex items-center justify-between gap-8">
              <a
                href="#top"
                onClick={(e) => {
                  e.preventDefault();
                  navigateTab('exams');
                }}
                className="focus-ring rounded-lg text-lg font-bold tracking-tight text-ink whitespace-nowrap shrink-0"
              >
                Chấm Thi 2025
              </a>

              <nav aria-label="Điều hướng chính" className="flex items-center gap-7">
                {NAV_ITEMS.map((item) => {
                  const isActive = activeTab === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => navigateTab(item.id)}
                      aria-current={isActive ? 'page' : undefined}
                      className={`focus-ring rounded-lg relative py-2 text-sm font-medium transition-colors whitespace-nowrap shrink-0 ${
                        isActive ? 'text-brand-text font-semibold' : 'text-ink-secondary hover:text-ink'
                      }`}
                    >
                      {item.label}
                      {isActive && (
                        <motion.span
                          layoutId="desktop-nav-underline"
                          transition={{ type: 'spring', stiffness: 460, damping: 36 }}
                          className="absolute bottom-0 inset-x-0 h-0.5 bg-brand-text rounded-full"
                        />
                      )}
                    </button>
                  );
                })}
                <button
                  type="button"
                  data-testid="desktop-open-settings-btn"
                  onClick={() => setShowSettings(true)}
                  className="focus-ring rounded-lg py-2 text-sm font-medium text-ink-secondary hover:text-ink transition-colors whitespace-nowrap shrink-0"
                >
                  Cài đặt
                </button>
              </nav>

              <div className="flex items-center gap-2.5 shrink-0">
                <button
                  type="button"
                  onClick={() => setShowSettings(true)}
                  title="Trạng thái đồng bộ đám mây"
                  className="focus-ring inline-flex items-center gap-1.5 min-h-[36px] px-2.5 py-1 rounded-xl bg-subtle border border-border-subtle text-xs font-medium text-ink-secondary hover:text-ink transition whitespace-nowrap"
                >
                  {store.syncStatus === 'syncing' ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin text-brand-text" aria-hidden="true" />
                  ) : store.cloudUser ? (
                    <Cloud
                      className={`w-3.5 h-3.5 ${
                        store.syncStatus === 'error'
                          ? 'text-rose-600 dark:text-rose-400'
                          : 'text-emerald-600 dark:text-emerald-400'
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
                  onClick={() => openScanner('grade')}
                  className="focus-ring inline-flex items-center gap-2 min-h-[42px] px-4 py-2 text-sm font-semibold text-white bg-brand hover:bg-brand-hover rounded-xl transition whitespace-nowrap shrink-0"
                >
                  <Camera className="w-4 h-4 shrink-0" aria-hidden="true" />
                  <span>Quét phiếu</span>
                </button>
              </div>
            </div>
          </header>

          {/* Mobile iPhone Compact Top Bar (min 52px + safe-area top) */}
          <header className="no-print lg:hidden sticky top-0 z-30 min-h-[52px] pt-safe bg-surface/95 backdrop-blur-md border-b border-border-subtle px-4 flex items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => navigateTab('exams')}
              className="focus-ring rounded-lg text-base font-bold tracking-tight text-ink whitespace-nowrap shrink-0 min-h-[44px] flex items-center"
            >
              Chấm Thi 2025
            </button>

            <div className="flex items-center gap-1 min-w-0">
              {activeExam && (
                <button
                  type="button"
                  onClick={() => navigateTab('exams')}
                  className="focus-ring rounded-lg text-xs font-medium text-ink-secondary truncate max-w-[140px] text-right min-h-[44px] flex items-center px-1"
                >
                  {activeExam.name}
                </button>
              )}
              <button
                type="button"
                onClick={() => setShowSettings(true)}
                aria-label={syncPillLabel}
                title={syncPillLabel}
                className="focus-ring min-h-[38px] px-2 flex items-center justify-center rounded-xl bg-subtle text-ink-secondary shrink-0"
              >
                {store.syncStatus === 'syncing' ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-brand-text" aria-hidden="true" />
                ) : store.cloudUser ? (
                  <Cloud className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
                ) : (
                  <CloudOff className="w-3.5 h-3.5 text-ink-muted" aria-hidden="true" />
                )}
              </button>
              <button
                type="button"
                data-testid="mobile-open-settings-btn"
                onClick={() => setShowSettings(true)}
                aria-label="Mở Cài đặt & Dữ liệu"
                className="focus-ring min-h-[44px] min-w-[44px] -mr-2 flex items-center justify-center text-ink-secondary hover:text-ink rounded-xl transition shrink-0"
              >
                <Settings className="w-5 h-5" aria-hidden="true" />
              </button>
            </div>
          </header>

      {/* Main Content Stage */}
      <main id="top" className="flex-1 w-full max-w-6xl mx-auto px-4 sm:px-6 py-5 lg:py-8 pb-24 lg:pb-12">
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
            icon={<ClipboardList className="w-6 h-6" aria-hidden="true" />}
            title="Chưa chọn kỳ thi nào"
            description="Hãy tạo mới hoặc chọn một kỳ thi ở mục Kỳ thi trước khi nhập đáp án, quét phiếu hoặc xem bảng điểm."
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
              savedClassRosters={store.savedClassRosters}
              linkedClassIds={store.examClassIdsMap[activeExam.id] ?? []}
              dismissedAnomalies={store.dismissedAnomalies[activeExam.id] ?? []}
              onDeletePaper={(paperId) => store.deleteGradedPaper(activeExam.id, paperId)}
              onUpdatePaperDetails={(paperId, patch) =>
                store.updatePaperDetails(activeExam.id, paperId, patch)
              }
              onFixAnomaly={(anomaly) => store.applyAnomalyFix(activeExam.id, anomaly)}
              onDismissAnomaly={(anomalyKey) =>
                store.dismissExamAnomaly(activeExam.id, anomalyKey)
              }
              onRestoreAnomalies={() => store.restoreExamAnomalies(activeExam.id)}
              onLoadPaperThumbnail={store.loadPaperThumbnail}
              onOpenRoster={() => setShowRosterModal(true)}
              onStartScan={() => openScanner('grade')}
            />
          </Suspense>
        )}
      </main>

      {/* Mobile iPhone Fixed Bottom Tab Bar (64px height, 4 ergonomic thumb-zone tabs >= 44px) */}
      <nav
        aria-label="Thanh điều hướng di động"
        className="no-print lg:hidden fixed bottom-0 left-0 right-0 z-40 bg-surface/95 backdrop-blur-md border-t border-border-subtle pb-safe"
      >
        <div className="grid grid-cols-4 h-16 items-center">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const isActive = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => navigateTab(item.id)}
                aria-current={isActive ? 'page' : undefined}
                className={`focus-ring min-h-[48px] flex flex-col items-center justify-center gap-1 transition-colors ${
                  isActive ? 'text-brand-text' : 'text-ink-muted'
                }`}
              >
                <Icon className="w-[22px] h-[22px]" aria-hidden="true" />
                <span className={`text-xs leading-none whitespace-nowrap ${isActive ? 'font-semibold' : 'font-medium'}`}>
                  {item.label}
                </span>
              </button>
            );
          })}
        </div>
      </nav>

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
            theme={theme}
            onSetTheme={setTheme}
            onSignInGoogle={() => void store.signInWithGoogle()}
            onSignOutCloud={() => void store.signOutCloud()}
            onSyncNow={() => void store.syncNow()}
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
