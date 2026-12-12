import React from "react";
import { Card } from "./Card";
import { cn } from "../../lib/utils";
import { TrendingUp, TrendingDown } from "lucide-react";

interface StatWidgetProps {
  label: string;
  value: string | number;
  icon: React.ReactNode;
  trend?: {
    value: number;
    isUp: boolean;
  };
  color?: "indigo" | "emerald" | "rose" | "amber";
  className?: string;
}

export const StatWidget: React.FC<StatWidgetProps> = ({
  label,
  value,
  icon,
  trend,
  color = "indigo",
  className,
}) => {
  const colors = {
    indigo: "bg-indigo-100 text-indigo-600",
    emerald: "bg-emerald-100 text-success-fg",
    rose: "bg-rose-100 text-danger-fg",
    amber: "bg-amber-100 text-amber-700",
  };

  return (
    <Card className={cn("overflow-hidden relative", className)}>
      <Card.Content className="flex items-center gap-5 p-0">
        <div
          className={cn(
            "w-16 h-16 rounded-2xl flex items-center justify-center text-2xl shadow-inner shrink-0 transform -rotate-3 hover:rotate-0 transition-transform duration-500",
            colors[color],
          )}
        >
          {icon}
        </div>
        <div className="space-y-1.5 min-w-0 flex-1">
          <p className="text-[11px] font-bold text-muted-on-light uppercase tracking-widest leading-none">
            {label}
          </p>
          <div className="flex flex-col items-start gap-1.5">
            <p className="text-2xl xl:text-3xl font-extrabold text-slate-900 italic tracking-tight leading-tight whitespace-nowrap">
              {value}
            </p>
            {trend && (
              <div
                className={cn(
                  "inline-flex items-center gap-1 text-[11px] font-bold uppercase tracking-tight px-2.5 py-0.5 rounded-full border",
                  trend.isUp
                    ? "bg-success-bg text-success-fg border-emerald-200"
                    : "bg-danger-bg text-danger-fg border-rose-200",
                )}
              >
                {trend.isUp ? (
                  <TrendingUp className="w-3 h-3" />
                ) : (
                  <TrendingDown className="w-3 h-3" />
                )}
                {trend.value}%
              </div>
            )}
          </div>
        </div>
      </Card.Content>
    </Card>
  );
};
