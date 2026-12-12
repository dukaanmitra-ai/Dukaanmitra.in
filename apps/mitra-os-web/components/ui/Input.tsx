import React, { useId } from "react";
import { cn } from "../../lib/utils";

export interface InputProps
  extends React.InputHTMLAttributes<HTMLInputElement> {
  label?: string;
  labelHidden?: boolean;
  requiredIndicator?: boolean;
  error?: string;
  helperText?: string;
  leftIcon?: React.ReactNode;
  leftAddon?: React.ReactNode;
  variant?: "light" | "dark";
  inputSize?: "default" | "compact";
  wrapperClassName?: string;
  labelClassName?: string;
  helperClassName?: string;
  ref?: React.Ref<HTMLInputElement>;
}

export function Input({
  className,
  label,
  labelHidden = false,
  requiredIndicator = false,
  error,
  helperText,
  leftIcon,
  leftAddon,
  variant = "light",
  inputSize = "default",
  wrapperClassName,
  labelClassName,
  helperClassName,
  id,
  ref,
  ...props
}: InputProps) {
  const generatedId = useId();
  const inputId = id || generatedId;
  const errorId = `${inputId}-error`;
  const helperId = `${inputId}-helper`;
  const describedBy =
    [error ? errorId : undefined, helperText && !error ? helperId : undefined]
      .filter(Boolean)
      .join(" ") || undefined;

  const isDark = variant === "dark";
  const isCompact = inputSize === "compact";

  const inputElement = (
    <div className={cn("relative", leftAddon && "flex-1")}>
      {leftIcon && (
        <div
          aria-hidden="true"
          className={cn(
            "absolute top-1/2 -translate-y-1/2 transition-colors",
            isDark
              ? "left-3.5 text-slate-400 group-focus-within:text-indigo-400"
              : "left-6 text-muted-on-light group-focus-within:text-indigo-600",
          )}
        >
          {leftIcon}
        </div>
      )}
      <input
        id={inputId}
        ref={ref}
        aria-invalid={!!error}
        aria-describedby={describedBy}
        className={cn(
          isDark
            ? cn(
                "w-full rounded-xl bg-[#131b2e] border border-slate-700/80 text-white placeholder:text-slate-400 focus:border-indigo-500 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-400 focus-visible:ring-2 focus-visible:ring-white transition-colors",
                isCompact ? "px-4 py-2.5 text-xs" : "px-4 py-3 text-sm",
                leftIcon && "pl-10",
                error &&
                  "border-rose-500/80 focus:ring-rose-500 focus:border-rose-500",
              )
            : cn(
                "w-full bg-slate-50 border-[3px] border-slate-100 rounded-[1.5rem] font-bold text-slate-800 placeholder:text-slate-300 focus:ring-4 focus:ring-indigo-100 focus:border-indigo-500 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600 focus-visible:ring-2 focus-visible:ring-white transition-all",
                isCompact ? "px-4 py-3 text-sm" : "px-6 py-5 text-base",
                leftIcon && "pl-16",
                error &&
                  "border-rose-200 focus:ring-rose-100 focus:border-rose-500",
              ),
          className,
        )}
        {...props}
      />
    </div>
  );

  return (
    <div
      className={cn(
        "w-full group",
        label && !labelHidden
          ? isDark
            ? "space-y-2"
            : "space-y-3"
          : error || helperText
            ? "space-y-2"
            : undefined,
        wrapperClassName,
      )}
    >
      {label &&
        (requiredIndicator && !labelHidden ? (
          <div className="flex items-center gap-1">
            <label
              htmlFor={inputId}
              className={cn(
                isDark
                  ? "block text-[11px] font-bold uppercase tracking-[0.08em] text-slate-300 group-focus-within:text-indigo-300 transition-colors"
                  : "block text-[10px] font-black text-muted-on-light uppercase tracking-[0.2em] ml-4 group-focus-within:text-indigo-600 transition-colors",
                labelClassName,
              )}
            >
              {label}
            </label>
            <span
              aria-hidden="true"
              className="text-[11px] font-bold text-indigo-400"
            >
              *
            </span>
          </div>
        ) : (
          <label
            htmlFor={inputId}
            className={cn(
              labelHidden
                ? "sr-only"
                : isDark
                  ? "block text-[11px] font-bold uppercase tracking-[0.08em] text-slate-300 group-focus-within:text-indigo-300 transition-colors"
                  : "block text-[10px] font-black text-muted-on-light uppercase tracking-[0.2em] ml-4 group-focus-within:text-indigo-600 transition-colors",
              labelClassName,
            )}
          >
            {label}
          </label>
        ))}
      {leftAddon ? (
        <div className="flex items-stretch gap-4">
          {leftAddon}
          {inputElement}
        </div>
      ) : (
        inputElement
      )}
      {error && (
        <p
          id={errorId}
          role="alert"
          className={cn(
            isDark
              ? "text-xs font-semibold text-rose-400"
              : "text-[10px] font-black text-danger-fg ml-4 uppercase tracking-widest animate-in fade-in slide-in-from-top-1",
          )}
        >
          {error}
        </p>
      )}
      {helperText && !error && (
        <p
          id={helperId}
          className={cn(
            isDark
              ? "text-xs text-slate-400"
              : "text-[10px] font-black text-muted-on-light ml-4 uppercase tracking-widest",
            helperClassName,
          )}
        >
          {helperText}
        </p>
      )}
    </div>
  );
}
