import React from "react";
import { AlertCircle, CheckCircle2 } from "lucide-react";
import { cn } from "../../lib/utils";

export interface FormAlertProps {
  variant?: "error" | "status";
  title?: string;
  children: React.ReactNode;
  className?: string;
}

export const FormAlert: React.FC<FormAlertProps> = ({
  variant = "error",
  title,
  children,
  className,
}) => {
  const isError = variant === "error";

  return (
    <div
      role={isError ? "alert" : "status"}
      className={cn(
        isError
          ? "p-3 bg-red-950/60 border border-red-900/60 rounded-xl text-xs text-red-200 flex items-start gap-2.5"
          : "bg-emerald-500/10 border border-emerald-500/25 text-emerald-300 p-5 rounded-2xl flex items-start gap-3",
        className,
      )}
    >
      {isError ? (
        <AlertCircle
          aria-hidden="true"
          className="w-4 h-4 text-red-400 shrink-0 mt-0.5"
        />
      ) : (
        <CheckCircle2
          aria-hidden="true"
          className="w-5 h-5 text-emerald-400 shrink-0 mt-0.5"
        />
      )}
      <div className="space-y-1">
        {title && (
          <p className="font-black uppercase tracking-wider text-sm">
            {title}
          </p>
        )}
        <div className={cn(title ? "text-sm font-medium" : undefined)}>
          {children}
        </div>
      </div>
    </div>
  );
};
