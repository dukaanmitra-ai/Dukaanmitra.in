import React from "react";
import { cn } from "../../lib/utils";
import { Button } from "../ui/Button";
import { Card } from "../ui/Card";
import { useStoreDashboard } from "./StoreDashboardContext";

export const AlertsModule: React.FC = () => {
  const {
    customers,
    openAlertAction,
    triggeredAlerts,
    removingAlerts,
    hiddenAlerts,
  } = useStoreDashboard();

  const totalPendingUdhaar = customers.reduce(
    (sum, c) => sum + (c.balance > 0 ? c.balance : 0),
    0,
  );
  const pendingCount = customers.filter((c) => c.balance > 0).length;

  const alerts = [
    {
      title: "Udhaar Recovery",
      icon: "💸",
      desc: `${pendingCount || 2} customers have pending balances. Recover ₹${(totalPendingUdhaar || 4000).toLocaleString()}.`,
      count: pendingCount || 2,
      priority: "High",
    },
    {
      title: "Review Prompt",
      icon: "⭐",
      desc: "12 happy customers from yesterday. Ask for Google Reviews.",
      count: 12,
      priority: "Med",
    },
    {
      title: "Restock: Sugar",
      icon: "📦",
      desc: "Frequently logged in bills, but stock is low.",
      count: 1,
      priority: "Urgent",
    },
  ];

  return (
    <div className="space-y-8 animate-in fade-in duration-500">
      <Card
        variant="glass"
        className="bg-indigo-950 p-8 sm:p-10 text-white flex flex-col md:flex-row items-center justify-between gap-8 relative overflow-hidden shadow-2xl"
      >
        <div className="relative z-10 space-y-4">
          <div className="flex items-center gap-4">
            <div className="w-12 h-12 bg-white/10 rounded-2xl flex items-center justify-center text-2xl">
              🤖
            </div>
            <h3 className="text-3xl sm:text-4xl font-black italic tracking-tighter uppercase leading-none">
              Smart Recovery
            </h3>
          </div>
          <p className="text-indigo-200 text-sm sm:text-base font-bold max-w-xl opacity-80 uppercase tracking-tight italic leading-relaxed">
            Automated debt management protocols to improve cash flow without
            damaging local shop relationships.
          </p>
        </div>
        <div className="relative z-10 bg-white/10 backdrop-blur-xl p-8 rounded-[2.5rem] border border-white/10 text-center min-w-[240px] shadow-2xl">
          <p className="text-4xl sm:text-5xl font-black italic tracking-tighter text-indigo-300">
            ₹{(totalPendingUdhaar || 4000).toLocaleString()}
          </p>
          <p className="text-[10px] font-black uppercase tracking-[0.3em] opacity-60 mt-3 leading-none">
            Potential Recovery
          </p>
        </div>
        <div className="absolute top-0 right-0 w-96 h-96 bg-indigo-500/20 rounded-full blur-[120px] translate-x-1/4 -translate-y-1/4"></div>
      </Card>

      <div className="grid md:grid-cols-2 lg:grid-cols-3 gap-6">
        {alerts.map((alert, i) => {
          if (hiddenAlerts.has(alert.title)) return null;
          return (
            <div
              key={i}
              className={cn(
                "transition-all duration-500 ease-in-out transform",
                removingAlerts.has(alert.title)
                  ? "opacity-0 scale-90 translate-y-4 pointer-events-none"
                  : "opacity-100 scale-100 translate-y-0",
              )}
            >
              <Card
                className={cn(
                  "border-2 transition-all group relative overflow-hidden h-full",
                  triggeredAlerts.has(alert.title)
                    ? "border-emerald-300 bg-emerald-50/20"
                    : "border-slate-100 hover:border-indigo-200 shadow-sm hover:shadow-xl",
                )}
              >
                <Card.Header className="flex-row items-center justify-between">
                  <div
                    className={cn(
                      "w-14 h-14 rounded-2xl flex items-center justify-center text-3xl shadow-inner transition-colors",
                      triggeredAlerts.has(alert.title)
                        ? "bg-emerald-100"
                        : "bg-slate-50 group-hover:bg-indigo-50",
                    )}
                  >
                    {alert.icon}
                  </div>
                  <span
                    className={cn(
                      "px-3 py-1.5 rounded-full text-[9px] font-black uppercase tracking-widest shadow-sm",
                      alert.priority === "Urgent"
                        ? "bg-rose-100 text-rose-600"
                        : alert.priority === "High"
                          ? "bg-orange-100 text-orange-600"
                          : "bg-blue-100 text-blue-600",
                    )}
                  >
                    {alert.priority} Priority
                  </span>
                </Card.Header>
                <Card.Content>
                  <Card.Title className="text-xl">{alert.title}</Card.Title>
                  <Card.Description>"{alert.desc}"</Card.Description>
                  <div
                    className={cn(
                      "h-1 w-12 rounded-full transition-all duration-700",
                      triggeredAlerts.has(alert.title)
                        ? "w-full bg-emerald-500"
                        : "bg-indigo-200 group-hover:w-full",
                    )}
                  />
                </Card.Content>
                <Card.Footer className="border-none mt-4 pt-0">
                  <Button
                    type="button"
                    onClick={() =>
                      openAlertAction(alert.title, alert.desc, alert.count)
                    }
                    disabled={triggeredAlerts.has(alert.title)}
                    variant={
                      triggeredAlerts.has(alert.title) ? "primary" : "secondary"
                    }
                    className={cn(
                      "w-full py-4 h-12",
                      triggeredAlerts.has(alert.title) &&
                        "bg-emerald-600 hover:bg-emerald-600",
                    )}
                  >
                    {triggeredAlerts.has(alert.title)
                      ? "COMMAND DEPLOYED"
                      : "RESOLVE & SEND ➔"}
                  </Button>
                </Card.Footer>
                {triggeredAlerts.has(alert.title) && (
                  <div className="absolute top-4 right-4 text-emerald-500 text-xl font-black">
                    ✓
                  </div>
                )}
              </Card>
            </div>
          );
        })}
      </div>
    </div>
  );
};
