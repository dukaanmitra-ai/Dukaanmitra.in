import React from 'react';
import type { FallbackProps } from 'react-error-boundary';
import { AlertTriangle, LayoutDashboard, RefreshCw } from 'lucide-react';

export interface ErrorFallbackProps extends FallbackProps {
  title?: string;
  description?: string;
  onReturnToDashboard?: () => void;
  compact?: boolean;
}

export const ErrorFallback: React.FC<ErrorFallbackProps> = ({
  resetErrorBoundary,
  title = 'Something went wrong',
  description = 'This section ran into an unexpected hiccup. Your shop sales and udhaar records remain safe.',
  onReturnToDashboard,
  compact = false,
}) => {
  const handleReturnToDashboard = () => {
    resetErrorBoundary();
    if (onReturnToDashboard) {
      onReturnToDashboard();
    } else if (typeof window !== 'undefined') {
      window.location.assign('/dashboard');
    }
  };

  return (
    <div
      role="alert"
      className={
        compact
          ? 'p-6 max-w-2xl mx-auto my-8'
          : 'min-h-[60vh] flex items-center justify-center p-6 bg-[#F5F7FB]'
      }
    >
      <div className="w-full max-w-lg rounded-3xl bg-white border border-slate-200 shadow-sm p-8 text-center space-y-6">
        <div className="mx-auto w-14 h-14 rounded-2xl bg-amber-50 border border-amber-200 flex items-center justify-center text-amber-600">
          <AlertTriangle className="w-7 h-7" aria-hidden="true" />
        </div>

        <div className="space-y-2">
          <h2 className="text-xl font-extrabold text-slate-900 tracking-tight">
            {title}
          </h2>
          <p className="text-sm font-medium text-slate-600 leading-relaxed">
            {description}
          </p>
        </div>

        <div className="flex flex-col sm:flex-row items-center justify-center gap-3 pt-2">
          <button
            type="button"
            onClick={resetErrorBoundary}
            className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-semibold transition shadow-sm"
          >
            <RefreshCw className="w-4 h-4" aria-hidden="true" />
            <span>Try Again</span>
          </button>
          <button
            type="button"
            onClick={handleReturnToDashboard}
            className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-xl bg-white hover:bg-slate-50 border border-slate-300 text-slate-700 text-sm font-semibold transition"
          >
            <LayoutDashboard className="w-4 h-4" aria-hidden="true" />
            <span>Return to Dashboard</span>
          </button>
        </div>
      </div>
    </div>
  );
};

export default ErrorFallback;
