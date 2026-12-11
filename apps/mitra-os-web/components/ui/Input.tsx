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
}

export const Input = React.forwardRef<HTMLInputElement, InputProps>(
  (
    {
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
      ...props
    },
    ref,
  ) => {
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
                : "left-6 text-slate-400 group-focus-within:text-indigo-600",
            )}
          >
            {leftIcon}
          </div>
        )}
        <input
          id={inputId}
          ref={ref}
          aria-invalid={error ? true : undefined}
          aria-describedby={describedBy}
          className={cn(
            isDark
              ? cn(
                  "w-full rounded-xl bg-[#131b2e] border border-slate-700/80 text-white placeholder:text-slate-400 focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500 focus:outline-none transition-colors",
                  isCompact ? "px-4 py-2.5 text-xs" : "px-4 py-3 text-sm",
                  leftIcon && "pl-10",
                  error &&
                    "border-rose-500/80 focus:ring-rose-500 focus:border-rose-500",
                )
              : cn(
                  "w-full bg-slate-50 border-[3px] border-slate-100 rounded-[1.5rem] font-bold text-slate-800 placeholder:text-slate-300 focus:outline-none focus:ring-4 focus:ring-indigo-100 focus:border-indigo-500 transition-all",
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
        {label && (
          <label
            htmlFor={inputId}
            className={cn(
              labelHidden
                ? "sr-only"
                : isDark
                  ? "block text-[11px] font-bold uppercase tracking-[0.08em] text-slate-300 group-focus-within:text-indigo-300 transition-colors"
                  : "block text-[10px] font-black text-slate-400 uppercase tracking-[0.2em] ml-4 group-focus-within:text-indigo-600 transition-colors",
              labelClassName,
            )}
          >
            {label}
            {requiredIndicator && (
              <span aria-hidden="true" className="text-indigo-400">
                {" "}
                *
              </span>
            )}
          </label>
        )}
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
                : "text-[10px] font-black text-rose-500 ml-4 uppercase tracking-widest animate-in fade-in slide-in-from-top-1",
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
                : "text-[10px] font-black text-slate-400 ml-4 uppercase tracking-widest opacity-60",
              helperClassName,
            )}
          >
            {helperText}
          </p>
        )}
      </div>
    );
  },
);

Input.displayName = "Input";
