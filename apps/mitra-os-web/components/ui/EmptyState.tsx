import React from "react";
import { cn } from "../../lib/utils";

export interface EmptyStateProps {
  icon: React.ReactNode;
  title: string;
  description: string;
  actionLabel?: string;
  onAction?: () => void;
  actionVariant?: "primary" | "outline";
  iconTone?: "indigo" | "rose" | "emerald" | "slate";
  className?: string;
}

const TONE_CLASSES: Record<NonNullable<EmptyStateProps["iconTone"]>, string> = {
  indigo: "bg-indigo-50 text-indigo-600",
  rose: "bg-rose-50 text-rose-500",
  emerald: "bg-emerald-50 text-emerald-600",
  slate: "bg-slate-100 text-slate-600",
};

export const EmptyState: React.FC<EmptyStateProps> = ({
  icon,
  title,
  description,
  actionLabel,
  onAction,
  actionVariant = "primary",
  iconTone = "indigo",
  className,
}) => {
  return (
    <div
      className={cn(
        "flex-1 flex flex-col items-center justify-center text-center py-8 px-4 min-h-[220px]",
        className,
      )}
    >
      <div
        className={cn(
          "w-12 h-12 rounded-full flex items-center justify-center mb-4 shrink-0",
          TONE_CLASSES[iconTone],
        )}
      >
        {icon}
      </div>
      <h4 className="text-sm font-bold text-slate-900">{title}</h4>
      <p className="text-xs text-slate-500 mt-1.5 max-w-xs leading-relaxed">
        {description}
      </p>
      {actionLabel && onAction && (
        <button
          type="button"
          onClick={onAction}
          className={cn(
            "mt-5 px-5 py-2.5 rounded-xl text-xs font-bold transition cursor-pointer",
            actionVariant === "primary"
              ? "bg-indigo-600 hover:bg-indigo-700 text-white shadow-sm"
              : "bg-white border border-slate-200 hover:bg-slate-50 text-slate-700",
          )}
        >
          {actionLabel}
        </button>
      )}
    </div>
  );
};
