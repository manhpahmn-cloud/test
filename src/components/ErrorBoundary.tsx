import React from 'react';
import { AlertTriangle, RotateCcw } from 'lucide-react';

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  ErrorBoundaryState
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      message: error?.message || 'Đã xảy ra lỗi không mong muốn trong giao diện.',
    };
  }

  componentDidCatch(error: Error): void {
    console.error('App ErrorBoundary caught:', error);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen bg-canvas flex items-center justify-center p-6">
          <div className="max-w-md w-full bg-surface border border-border-subtle rounded-2xl p-6 space-y-4 shadow-[var(--shadow-card)]">
            <div className="flex items-center gap-3 text-rose-700 dark:text-rose-400">
              <AlertTriangle className="w-6 h-6 shrink-0" aria-hidden="true" />
              <h1 className="text-lg font-bold text-ink">Đã xảy ra sự cố hiển thị</h1>
            </div>
            <p className="text-sm text-ink-secondary leading-relaxed">
              Dữ liệu bài chấm của bạn vẫn được bảo toàn an toàn trong bộ nhớ cục bộ. Nhấn tải lại để tiếp tục.
            </p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="focus-ring inline-flex items-center justify-center gap-2 w-full min-h-[44px] px-4 py-2.5 text-sm font-semibold text-white bg-brand hover:bg-brand-hover rounded-xl transition"
            >
              <RotateCcw className="w-4 h-4" aria-hidden="true" />
              <span>Tải lại ứng dụng</span>
            </button>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
