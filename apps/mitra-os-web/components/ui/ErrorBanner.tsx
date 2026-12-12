import React from "react";
import { AlertTriangle, RefreshCw } from "lucide-react";
import { cn } from "../../lib/utils";

export interface ErrorBannerProps {
  title?: string;
  message: string;
  onRetry?: () => void;
  retryLabel?: string;
  isRetrying?: boolean;
  variant?: "light" | "dark";
  className?: string;
}

export const ErrorBanner: React.FC<ErrorBannerProps> = ({
  title = "Something went wrong",
  message,
  onRetry,
  retryLabel = "Retry Sync",
  isRetrying = false,
  variant = "light",
  className,
}) => {
  const isDark = variant === "dark";

  return (
    <div
      role="alert"
      className={cn(
        "rounded-2xl border p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4 text-left",
        isDark
          ? "bg-rose-950/60 border-rose-500/40 text-rose-100"
          : "bg-rose-50 border-rose-200 text-rose-900",
        className,
      )}
    >
      <div className="flex items-start gap-3 min-w-0">
        <div
          className={cn(
            "w-9 h-9 rounded-full flex items-center justify-center shrink-0 mt-0.5",
            isDark
              ? "bg-rose-500/20 text-rose-300"
              : "bg-rose-100 text-rose-600",
          )}
        >
          <AlertTriangle className="w-4 h-4" aria-hidden="true" />
        </div>
        <div className="min-w-0">
          <h4
            className={cn(
              "text-sm font-bold leading-snug",
              isDark ? "text-white" : "text-rose-950",
            )}
          >
            {title}
          </h4>
          <p
            className={cn(
              "text-xs mt-0.5 leading-relaxed break-words",
              isDark ? "text-rose-200/90" : "text-rose-700",
            )}
          >
            {message}
          </p>
        </div>
      </div>

      {onRetry && (
        <button
          type="button"
          onClick={onRetry}
          disabled={isRetrying}
          className={cn(
            "inline-flex items-center justify-center gap-2 px-4 py-2 rounded-xl text-xs font-bold transition shrink-0 cursor-pointer disabled:opacity-50",
            isDark
              ? "bg-white text-slate-900 hover:bg-rose-50"
              : "bg-white border border-rose-200 text-rose-700 hover:bg-rose-100 shadow-xs",
          )}
        >
          <RefreshCw
            className={cn("w-3.5 h-3.5", isRetrying && "animate-spin")}
            aria-hidden="true"
          />
          {retryLabel}
        </button>
      )}
    </div>
  );
};
