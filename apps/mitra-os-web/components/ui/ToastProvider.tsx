import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Info,
  X,
  XCircle,
} from "lucide-react";
import { cn } from "../../lib/utils";

export type ToastVariant = "info" | "success" | "warning" | "error";

export interface ToastAction {
  label: string;
  onClick: () => void;
}

export interface ToastOptions {
  id?: string;
  title: string;
  description?: string;
  variant?: ToastVariant;
  action?: ToastAction;
  /** Auto-dismiss duration in ms. Pass 0 to keep persistent until dismissed. */
  duration?: number;
}

interface ToastItem extends Required<Pick<ToastOptions, "id" | "title" | "variant">> {
  description?: string;
  action?: ToastAction;
  duration: number;
}

interface ToastContextValue {
  toast: (options: ToastOptions) => string;
  dismissToast: (id: string) => void;
  clearToasts: () => void;
}

const noopToast = (): string => "";

const defaultContextValue: ToastContextValue = {
  toast: noopToast,
  dismissToast: () => {},
  clearToasts: () => {},
};

const ToastContext = createContext<ToastContextValue>(defaultContextValue);

const VARIANT_STYLES: Record<
  ToastVariant,
  { badge: string; icon: React.ReactNode }
> = {
  info: {
    badge: "bg-indigo-50 border-indigo-200/70 text-indigo-600",
    icon: <Info className="w-4 h-4" aria-hidden="true" />,
  },
  success: {
    badge: "bg-emerald-50 border-emerald-200/70 text-emerald-600",
    icon: <CheckCircle2 className="w-4 h-4" aria-hidden="true" />,
  },
  warning: {
    badge: "bg-amber-50 border-amber-200/70 text-amber-600",
    icon: <AlertTriangle className="w-4 h-4" aria-hidden="true" />,
  },
  error: {
    badge: "bg-rose-50 border-rose-200/70 text-rose-600",
    icon: <XCircle className="w-4 h-4" aria-hidden="true" />,
  },
};

export const ToastProvider: React.FC<{ children: React.ReactNode }> = ({
  children,
}) => {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const timersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(
    new Map(),
  );

  const dismissToast = useCallback((id: string) => {
    const existingTimer = timersRef.current.get(id);
    if (existingTimer) {
      clearTimeout(existingTimer);
      timersRef.current.delete(id);
    }
    setToasts((prev) => {
      if (!prev.some((item) => item.id === id)) {
        return prev;
      }
      return prev.filter((item) => item.id !== id);
    });
  }, []);

  const clearToasts = useCallback(() => {
    timersRef.current.forEach((timer) => clearTimeout(timer));
    timersRef.current.clear();
    setToasts((prev) => (prev.length === 0 ? prev : []));
  }, []);

  const toast = useCallback(
    (options: ToastOptions): string => {
      const id =
        options.id ||
        `toast_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      const variant: ToastVariant = options.variant || "info";
      const duration =
        options.duration !== undefined
          ? options.duration
          : options.action
            ? 8000
            : 5000;

      const existingTimer = timersRef.current.get(id);
      if (existingTimer) {
        clearTimeout(existingTimer);
        timersRef.current.delete(id);
      }

      const nextItem: ToastItem = {
        id,
        title: options.title,
        description: options.description,
        variant,
        action: options.action,
        duration,
      };

      setToasts((prev) => {
        const filtered = prev.filter((item) => item.id !== id);
        return [...filtered.slice(-4), nextItem];
      });

      if (duration > 0) {
        const timer = setTimeout(() => {
          dismissToast(id);
        }, duration);
        timersRef.current.set(id, timer);
      }

      return id;
    },
    [dismissToast],
  );

  useEffect(() => {
    const timers = timersRef.current;
    return () => {
      timers.forEach((timer) => clearTimeout(timer));
      timers.clear();
    };
  }, []);

  const value = useMemo(
    () => ({ toast, dismissToast, clearToasts }),
    [toast, dismissToast, clearToasts],
  );

  return (
    <ToastContext.Provider value={value}>
      {children}
      <div
        aria-live="polite"
        aria-label="Notifications"
        className="fixed top-5 right-5 z-[200] flex flex-col gap-3 w-80 max-w-[calc(100vw-2.5rem)] pointer-events-none"
      >
        {toasts.map((item) => {
          const style = VARIANT_STYLES[item.variant];
          return (
            <div
              key={item.id}
              role={
                item.variant === "error" || item.variant === "warning"
                  ? "alert"
                  : "status"
              }
              className="pointer-events-auto bg-white border border-slate-200 rounded-2xl shadow-lg shadow-slate-200/70 p-3.5 flex items-start gap-3"
            >
              <div
                className={cn(
                  "w-8 h-8 rounded-full border flex items-center justify-center shrink-0 mt-0.5",
                  style.badge,
                )}
              >
                {style.icon}
              </div>
              <div className="flex-1 min-w-0">
                <div className="flex items-start justify-between gap-2">
                  <p className="text-xs font-bold text-slate-900 leading-snug">
                    {item.title}
                  </p>
                  <button
                    type="button"
                    aria-label="Dismiss notification"
                    onClick={() => dismissToast(item.id)}
                    className="text-slate-400 hover:text-slate-600 p-0.5 -mt-0.5 -mr-1 rounded transition cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" aria-hidden="true" />
                  </button>
                </div>
                {item.description && (
                  <p className="text-[11px] text-slate-500 mt-0.5 leading-relaxed">
                    {item.description}
                  </p>
                )}
                {item.action && (
                  <button
                    type="button"
                    onClick={() => {
                      item.action?.onClick();
                      dismissToast(item.id);
                    }}
                    className="mt-2 text-[11px] font-bold text-indigo-600 hover:text-indigo-700 transition cursor-pointer"
                  >
                    {item.action.label}
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </ToastContext.Provider>
  );
};

export const useToast = (): ToastContextValue => {
  return useContext(ToastContext);
};
