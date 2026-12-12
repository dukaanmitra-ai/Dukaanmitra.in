import React from "react";
import { AlertTriangle, RefreshCw } from "lucide-react";

interface AppErrorBoundaryProps {
  children: React.ReactNode;
  onReload?: () => void;
}

interface AppErrorBoundaryState {
  hasError: boolean;
}

export class AppErrorBoundary extends React.Component<
  AppErrorBoundaryProps,
  AppErrorBoundaryState
> {
  constructor(props: AppErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false };
  }

  static getDerivedStateFromError(): AppErrorBoundaryState {
    return { hasError: true };
  }

  componentDidCatch(error: Error, errorInfo: React.ErrorInfo): void {
    console.error("Application render error:", error, errorInfo);
  }

  private handleReload = () => {
    if (this.props.onReload) {
      this.props.onReload();
      return;
    }
    if (typeof window !== "undefined") {
      window.location.reload();
    }
  };

  render(): React.ReactNode {
    if (this.state.hasError) {
      return (
        <div
          role="alert"
          className="min-h-screen bg-[#050714] text-slate-100 flex items-center justify-center px-6 py-12 font-sans"
        >
          <div className="w-full max-w-md rounded-2xl border border-slate-800 bg-[#0F1326] p-8 text-center shadow-2xl space-y-6">
            <div className="mx-auto w-14 h-14 rounded-2xl bg-[#5235F5] flex items-center justify-center shadow-lg shadow-indigo-500/30">
              <AlertTriangle className="w-7 h-7 text-white" aria-hidden="true" />
            </div>

            <div className="space-y-2">
              <h1 className="text-2xl font-extrabold tracking-tight text-white">
                Something went wrong
              </h1>
              <p className="text-sm text-slate-300 leading-relaxed">
                DukaanMitra hit an unexpected display issue. Your shop records
                are safe. Reload the page to get back to your store console.
              </p>
            </div>

            <button
              type="button"
              onClick={this.handleReload}
              className="w-full bg-[#5235F5] hover:bg-[#4629EB] text-white text-sm font-bold py-3.5 px-5 rounded-xl shadow-lg shadow-indigo-600/25 transition-all flex items-center justify-center gap-2.5 cursor-pointer"
            >
              <RefreshCw className="w-4 h-4" aria-hidden="true" />
              <span>Reload Page</span>
            </button>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}

export default AppErrorBoundary;
