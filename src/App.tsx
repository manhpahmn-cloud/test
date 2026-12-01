import React, { useState } from 'react';
import { BarChart3, Camera, ClipboardList, KeyRound, Settings } from 'lucide-react';
import type { AppTab, ScanMode } from './types/exam';
import { useExamStore } from './hooks/useExamStore';
import { ExamsView } from './components/ExamsView';
import { AnswerKeysView } from './components/AnswerKeysView';
import { ScannerView } from './components/ScannerView';
import { ResultsView } from './components/ResultsView';
import { TemplateStudioModal } from './components/TemplateStudioModal';
import { SettingsDrawer } from './components/SettingsDrawer';
import { RosterDrawerModal } from './components/RosterDrawerModal';
import { OfflineIndicator } from './components/OfflineIndicator';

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
  const [activeTab, setActiveTab] = useState<AppTab>('exams');
  const [scanMode, setScanMode] = useState<ScanMode>('grade');
  const [showTemplateStudio, setShowTemplateStudio] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [showRosterModal, setShowRosterModal] = useState(false);

  const activeExam = store.activeExam;

  const openScanner = (mode: ScanMode = 'grade') => {
    setScanMode(mode);
    setActiveTab('scan');
  };

  return (
    <div className="min-h-screen bg-[#F8FAFC] text-slate-900 flex flex-col">
      {/* Desktop Top Navigation Bar (Strict 3-zone contract: Brand | 5 single-line nav items | 1 primary CTA) */}
      <header className="no-print hidden lg:block sticky top-0 z-30 bg-white/92 backdrop-blur-md border-b border-slate-200/80">
        <div className="max-w-6xl mx-auto px-6 h-16 flex items-center justify-between gap-8">
          <a
            href="#top"
            onClick={(e) => {
              e.preventDefault();
              setActiveTab('exams');
            }}
            className="text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0"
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
                  onClick={() => {
                    if (item.id === 'scan') setScanMode('grade');
                    setActiveTab(item.id);
                  }}
                  aria-current={isActive ? 'page' : undefined}
                  className={`relative py-2 text-sm font-medium transition-colors whitespace-nowrap shrink-0 ${
                    isActive ? 'text-[#0D5C63] font-semibold' : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {item.label}
                  {isActive && (
                    <span className="absolute bottom-0 inset-x-0 h-0.5 bg-[#0D5C63] rounded-full" />
                  )}
                </button>
              );
            })}
            <button
              type="button"
              data-testid="desktop-open-settings-btn"
              onClick={() => setShowSettings(true)}
              className="py-2 text-sm font-medium text-slate-600 hover:text-slate-900 transition-colors whitespace-nowrap shrink-0"
            >
              Cài đặt
            </button>
          </nav>

          <div className="shrink-0">
            <button
              type="button"
              onClick={() => openScanner('grade')}
              className="inline-flex items-center gap-2 min-h-[42px] px-4 py-2 text-sm font-semibold text-white bg-[#0D5C63] hover:bg-[#09474D] rounded-xl transition whitespace-nowrap shrink-0"
            >
              <Camera className="w-4 h-4 shrink-0" aria-hidden="true" />
              <span>Quét phiếu</span>
            </button>
          </div>
        </div>
      </header>

      {/* Mobile iPhone Compact Top Bar (52px height — within 15% aggregate sticky cap with 64px bottom bar) */}
      <header className="no-print lg:hidden sticky top-0 z-30 h-[52px] pt-safe bg-white/95 backdrop-blur-md border-b border-slate-200/80 px-4 flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => setActiveTab('exams')}
          className="text-base font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0 min-h-[44px] flex items-center"
        >
          Chấm Thi 2025
        </button>

        <div className="flex items-center gap-1 min-w-0">
          {activeExam && (
            <button
              type="button"
              onClick={() => setActiveTab('exams')}
              className="text-xs font-medium text-slate-500 truncate max-w-[165px] text-right min-h-[44px] flex items-center px-1"
            >
              {activeExam.name}
            </button>
          )}
          <button
            type="button"
            data-testid="mobile-open-settings-btn"
            onClick={() => setShowSettings(true)}
            aria-label="Mở Cài đặt & Dữ liệu"
            className="min-h-[44px] min-w-[44px] -mr-2 flex items-center justify-center text-slate-600 hover:text-slate-900 rounded-xl transition shrink-0"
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
            onSelectExam={store.setActiveExamId}
            onCreateExam={store.createExam}
            onDeleteExam={store.deleteExam}
            onUpdateConfig={store.updateExamConfig}
            onNavigate={(tab) => {
              if (tab === 'scan') setScanMode('grade');
              setActiveTab(tab);
            }}
            onOpenBatch={() => openScanner('batch')}
            onOpenRoster={() => setShowRosterModal(true)}
            onOpenSettings={() => setShowSettings(true)}
          />
        )}

        {activeTab === 'keys' && activeExam && (
          <AnswerKeysView
            exam={activeExam}
            onUpsertKey={(key) => store.upsertAnswerKey(activeExam.id, key)}
            onImportKeysBatch={(keys, updatedConfig) =>
              store.upsertAnswerKeysBatch(activeExam.id, keys, updatedConfig)
            }
            onDeleteKey={(code) => store.deleteAnswerKey(activeExam.id, code)}
            onStartScanMasterKey={() => openScanner('masterKey')}
          />
        )}

        {activeTab === 'scan' && activeExam && (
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
          />
        )}

        {activeTab === 'results' && activeExam && (
          <ResultsView
            exam={activeExam}
            onDeletePaper={(paperId) => store.deleteGradedPaper(activeExam.id, paperId)}
            onUpdatePaperDetails={(paperId, patch) =>
              store.updatePaperDetails(activeExam.id, paperId, patch)
            }
            onFixAnomaly={(anomaly) => store.applyAnomalyFix(activeExam.id, anomaly)}
            onOpenRoster={() => setShowRosterModal(true)}
            onStartScan={() => openScanner('grade')}
          />
        )}
      </main>

      {/* Mobile iPhone Fixed Bottom Tab Bar (64px height, 4 ergonomic thumb-zone tabs >= 44px) */}
      <nav
        aria-label="Thanh điều hướng di động"
        className="no-print lg:hidden fixed bottom-0 left-0 right-0 z-40 bg-white/95 backdrop-blur-md border-t border-slate-200/80 pb-safe"
      >
        <div className="grid grid-cols-4 h-16 items-center">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const isActive = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  if (item.id === 'scan') setScanMode('grade');
                  setActiveTab(item.id);
                }}
                aria-current={isActive ? 'page' : undefined}
                className={`min-h-[48px] flex flex-col items-center justify-center gap-1 transition-colors ${
                  isActive ? 'text-[#0D5C63]' : 'text-slate-500'
                }`}
              >
                <Icon className="w-[22px] h-[22px]" aria-hidden="true" />
                <span className={`text-[11px] leading-none whitespace-nowrap ${isActive ? 'font-semibold' : 'font-medium'}`}>
                  {item.label}
                </span>
              </button>
            );
          })}
        </div>
      </nav>

      {showSettings && (
        <SettingsDrawer
          templateCount={store.allTemplates.length}
          vaultInfo={store.vaultInfo}
          cloudUserEmail={store.cloudUser?.email ?? null}
          signingIn={store.signingIn}
          syncStatus={store.syncStatus}
          syncError={store.syncError}
          lastSyncedAt={store.lastSyncedAt}
          onSignInGoogle={() => void store.signInWithGoogle()}
          onSignOutCloud={() => void store.signOutCloud()}
          onSyncNow={() => void store.syncNow()}
          onExportBackup={store.exportBackupJson}
          onImportBackup={store.importBackupJson}
          onOpenTemplateStudio={() => setShowTemplateStudio(true)}
          onClose={() => setShowSettings(false)}
        />
      )}

      {showRosterModal && activeExam && (
        <RosterDrawerModal
          exam={activeExam}
          onUpdateRoster={(roster) => store.updateExamRoster(activeExam.id, roster)}
          onClose={() => setShowRosterModal(false)}
        />
      )}

      {showTemplateStudio && (
        <TemplateStudioModal
          templates={store.allTemplates}
          onSaveTemplate={store.upsertCustomTemplate}
          onDeleteTemplate={store.deleteCustomTemplate}
          onClose={() => setShowTemplateStudio(false)}
        />
      )}

      <OfflineIndicator />
    </div>
  );
}
