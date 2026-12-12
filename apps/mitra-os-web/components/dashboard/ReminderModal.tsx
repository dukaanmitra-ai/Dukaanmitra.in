import React, { useEffect } from "react";
import { Button } from "../ui/Button";
import { ErrorBanner } from "../ui/ErrorBanner";
import { AlertModalTarget } from "./StoreDashboardContext";

interface ReminderModalProps {
  selectedAlert: AlertModalTarget | null;
  alertNudge: string;
  alertError?: string | null;
  isAlertProcessing: boolean;
  isBlasting: boolean;
  blastProgress: number;
  onClose: () => void;
  onRetry?: () => void;
  onExecuteBlast: () => void;
}

export const ReminderModal: React.FC<ReminderModalProps> = ({
  selectedAlert,
  alertNudge,
  alertError,
  isAlertProcessing,
  isBlasting,
  blastProgress,
  onClose,
  onRetry,
  onExecuteBlast,
}) => {
  useEffect(() => {
    if (!selectedAlert) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [selectedAlert, onClose]);

  if (!selectedAlert) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="alert-modal-title"
      className="fixed inset-0 bg-slate-950/80 backdrop-blur-xl z-[150] flex items-center justify-center p-4"
    >
      <div className="w-full max-w-xl bg-white rounded-[3rem] overflow-hidden shadow-2xl animate-in zoom-in-95 duration-300 border border-white/10">
        <div className="bg-slate-900 p-8 text-white flex justify-between items-start relative overflow-hidden">
          <div className="relative z-10 space-y-2">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 bg-indigo-600 rounded-xl flex items-center justify-center text-2xl shadow-lg">
                🧠
              </div>
              <h4
                id="alert-modal-title"
                className="font-black text-2xl uppercase tracking-tighter italic leading-none"
              >
                Smart Reminder Preview
              </h4>
            </div>
            <p className="text-xs text-indigo-400 uppercase font-black tracking-[0.25em] ml-14 leading-none">
              Campaign: {selectedAlert.title}
            </p>
          </div>
          <Button
            variant="ghost"
            size="icon"
            aria-label="Close alert dialog"
            onClick={onClose}
            className="relative z-10 h-auto w-auto md:h-auto md:w-auto p-1 text-slate-400 hover:bg-transparent hover:text-white not-italic"
          >
            <span className="text-3xl font-light leading-none" aria-hidden="true">
              ✕
            </span>
          </Button>
          <div className="absolute top-0 right-0 w-64 h-64 bg-indigo-600/20 rounded-full blur-[100px] translate-x-1/3 -translate-y-1/3"></div>
        </div>

        <div className="p-8 sm:p-10 space-y-8">
          <div className="space-y-6">
            <div className="flex justify-between items-center px-2">
              <p className="text-xs font-black text-slate-400 uppercase tracking-widest leading-none">
                Optimized for {selectedAlert.count}{" "}
                {selectedAlert.count === 1 ? "Contact" : "Contacts"}
              </p>
              <span className="bg-emerald-500/10 text-emerald-600 text-xs font-black px-2.5 py-1 rounded-full border border-emerald-500/20">
                Ready to Send
              </span>
            </div>
            <div className="p-6 sm:p-8 bg-slate-50 rounded-[2rem] border-2 border-slate-100 min-h-[160px] flex items-center justify-center relative shadow-inner overflow-y-auto max-h-[300px]">
              {isAlertProcessing ? (
                <div className="flex flex-col items-center gap-6">
                  <div className="flex gap-3">
                    <div className="w-3 h-3 bg-indigo-600 rounded-full animate-bounce"></div>
                    <div className="w-3 h-3 bg-indigo-600 rounded-full animate-bounce delay-150"></div>
                    <div className="w-3 h-3 bg-indigo-600 rounded-full animate-bounce delay-300"></div>
                  </div>
                  <span className="text-xs font-black text-indigo-600 uppercase tracking-[0.4em] animate-pulse leading-none">
                    Preparing reminder message...
                  </span>
                </div>
              ) : alertError ? (
                <div data-testid="alert-error-banner" className="w-full">
                  <ErrorBanner
                    title="Could not generate reminder nudge"
                    message={alertError}
                    onRetry={onRetry}
                    retryLabel="Try Again"
                    isRetrying={isAlertProcessing}
                    className="w-full"
                  />
                </div>
              ) : (
                <div className="space-y-3 text-center animate-in fade-in duration-500">
                  <p className="text-lg sm:text-xl font-black italic text-slate-800 leading-relaxed tracking-tight">
                    "{alertNudge}"
                  </p>
                  <p className="text-xs text-slate-400 font-bold uppercase tracking-widest">
                    Nudge Tone: Persuasive Hinglish
                  </p>
                </div>
              )}
            </div>
          </div>

          <div className="grid grid-cols-2 gap-4 sm:gap-6">
            <Button
              type="button"
              onClick={onClose}
              variant="outline"
              className="py-4"
            >
              Reject & Close
            </Button>
            <Button
              type="button"
              onClick={onExecuteBlast}
              isLoading={isBlasting}
              disabled={isAlertProcessing || Boolean(alertError)}
              variant="primary"
              className="py-4 relative overflow-hidden"
            >
              {isBlasting ? "Sending..." : "Execute Blast ➔"}
              {isBlasting && (
                <div
                  className="absolute bottom-0 left-0 h-1 bg-white/40 transition-all duration-100"
                  style={{ width: `${blastProgress}%` }}
                />
              )}
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
};
