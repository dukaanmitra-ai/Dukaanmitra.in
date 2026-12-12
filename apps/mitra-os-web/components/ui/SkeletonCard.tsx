import React from "react";
import { cn } from "../../lib/utils";

export interface SkeletonCardProps extends React.HTMLAttributes<HTMLDivElement> {
  variant?: "stat" | "banner" | "list" | "table" | "panel";
  rows?: number;
}

export const SkeletonCard: React.FC<SkeletonCardProps> = ({
  variant = "list",
  rows = 3,
  className,
  ...props
}) => {
  if (variant === "stat") {
    return (
      <div
        role="status"
        aria-label="Loading metric"
        className={cn(
          "bg-white rounded-[2rem] md:rounded-[3rem] p-6 md:p-10 border border-slate-100 shadow-sm min-h-[144px] flex items-center gap-6 animate-pulse",
          className,
        )}
        {...props}
      >
        <div className="w-16 h-16 md:w-20 md:h-20 rounded-[2rem] bg-slate-200/80 shrink-0" />
        <div className="flex-1 space-y-3 min-w-0">
          <div className="h-2.5 w-24 rounded-full bg-slate-200/80" />
          <div className="h-8 w-32 rounded-xl bg-slate-200" />
          <div className="h-4 w-16 rounded-full bg-slate-100" />
        </div>
      </div>
    );
  }

  if (variant === "banner") {
    return (
      <div
        role="status"
        aria-label="Loading banner"
        className={cn(
          "bg-slate-50 rounded-[2rem] md:rounded-[3rem] px-6 py-5 border border-slate-100 min-h-[88px] flex items-center justify-between gap-4 animate-pulse",
          className,
        )}
        {...props}
      >
        <div className="flex items-center gap-4 flex-1">
          <div className="w-10 h-10 rounded-full bg-slate-200 shrink-0" />
          <div className="space-y-2 flex-1 max-w-md">
            <div className="h-3 w-40 rounded-full bg-slate-200" />
            <div className="h-3 w-full rounded-full bg-slate-200/70" />
          </div>
        </div>
        <div className="h-10 w-28 rounded-xl bg-slate-200 shrink-0" />
      </div>
    );
  }

  if (variant === "table") {
    return (
      <div
        role="status"
        aria-label="Loading table"
        className={cn(
          "bg-white rounded-[2rem] md:rounded-[3rem] border border-slate-100 shadow-sm overflow-hidden min-h-[420px] animate-pulse",
          className,
        )}
        {...props}
      >
        <div className="p-8 border-b border-slate-100 flex items-center justify-between gap-4">
          <div className="h-6 w-40 rounded-xl bg-slate-200" />
          <div className="h-11 w-64 rounded-2xl bg-slate-100" />
        </div>
        <div className="p-8 space-y-5">
          {Array.from({ length: rows }).map((_, idx) => (
            <div
              key={idx}
              className="flex items-center justify-between gap-4 py-2"
            >
              <div className="flex items-center gap-4 flex-1">
                <div className="w-12 h-12 rounded-2xl bg-slate-200 shrink-0" />
                <div className="space-y-2 flex-1 max-w-xs">
                  <div className="h-4 w-40 rounded-lg bg-slate-200" />
                  <div className="h-3 w-28 rounded-lg bg-slate-100" />
                </div>
              </div>
              <div className="h-4 w-20 rounded-lg bg-slate-200" />
              <div className="h-6 w-16 rounded-full bg-slate-100" />
            </div>
          ))}
        </div>
      </div>
    );
  }

  if (variant === "panel") {
    return (
      <div
        role="status"
        aria-label="Loading insights"
        className={cn(
          "bg-white rounded-[2rem] md:rounded-[3rem] p-6 md:p-10 border border-slate-100 shadow-sm min-h-[420px] flex flex-col justify-between space-y-8 animate-pulse",
          className,
        )}
        {...props}
      >
        <div className="space-y-6">
          <div className="h-6 w-44 rounded-xl bg-slate-200" />
          <div className="space-y-3">
            <div className="h-3 w-full rounded-full bg-slate-100" />
            <div className="h-4 w-full rounded-full bg-slate-200/80" />
          </div>
          <div className="space-y-3">
            <div className="h-3 w-full rounded-full bg-slate-100" />
            <div className="h-4 w-3/4 rounded-full bg-slate-200/80" />
          </div>
        </div>
        <div className="h-40 w-full rounded-2xl bg-slate-100" />
      </div>
    );
  }

  // Default: "list" variant matching Recent Transactions / Top Udhaar Customers cards
  return (
    <div
      role="status"
      aria-label="Loading section"
      className={cn(
        "bg-white rounded-[2rem] md:rounded-[3rem] p-6 md:p-10 border border-slate-100 shadow-sm min-h-[340px] flex flex-col animate-pulse",
        className,
      )}
      {...props}
    >
      <div className="flex items-center justify-between mb-8">
        <div className="h-6 w-48 rounded-xl bg-slate-200" />
        <div className="h-4 w-16 rounded-lg bg-slate-100" />
      </div>
      <div className="space-y-4 flex-1">
        {Array.from({ length: rows }).map((_, idx) => (
          <div
            key={idx}
            className="flex items-center justify-between gap-4 p-4 rounded-[1.5rem] bg-slate-50/80"
          >
            <div className="flex items-center gap-3 flex-1">
              <div className="w-10 h-10 rounded-full bg-slate-200 shrink-0" />
              <div className="space-y-2 flex-1 max-w-[180px]">
                <div className="h-3.5 w-28 rounded-lg bg-slate-200" />
                <div className="h-3 w-36 rounded-lg bg-slate-200/70" />
              </div>
            </div>
            <div className="space-y-2 text-right">
              <div className="h-3.5 w-14 rounded-lg bg-slate-200 ml-auto" />
              <div className="h-2.5 w-10 rounded-lg bg-slate-200/70 ml-auto" />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
};
