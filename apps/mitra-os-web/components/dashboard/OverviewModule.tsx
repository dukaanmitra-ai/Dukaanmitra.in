import React from "react";
import { useNavigate } from "react-router-dom";
import {
  TrendingUp,
  Users,
  CreditCard,
  ArrowUpRight,
  ArrowDownRight,
  IndianRupee,
  FileText,
} from "lucide-react";
import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
  Cell,
} from "recharts";
import { cn } from "../../lib/utils";
import { Button } from "../ui/Button";
import { Card } from "../ui/Card";
import { EmptyState } from "../ui/EmptyState";
import { StatWidget } from "../ui/StatWidget";
import { QuickEntryBar } from "./QuickEntryBar";
import { useStoreDashboard } from "./StoreDashboardContext";

export const OverviewModule: React.FC = () => {
  const navigate = useNavigate();
  const {
    basePath,
    store,
    transactions,
    customers,
    openReminderForCustomer,
    openRemindAll,
  } = useStoreDashboard();

  const pendingCustomers = customers.filter((c) => c.balance > 0);

  const chartData = [
    { name: "Sales", value: store?.totalSales || 0, color: "#10b981" },
    { name: "Udhaar", value: store?.totalUdhaar || 0, color: "#ef4444" },
  ];

  return (
    <div className="space-y-6">
      {/* Inline Quick Entry Bar */}
      <QuickEntryBar />

      {/* Summary KPI Cards */}
      <section
        aria-label="Store Metrics Summary"
        className="grid grid-cols-1 md:grid-cols-3 gap-6"
      >
        <StatWidget
          label="Total Sales"
          value={`₹${store?.totalSales?.toLocaleString() || 0}`}
          icon={<TrendingUp size={24} />}
          color="emerald"
          trend={{ value: 12, isUp: true }}
        />
        <StatWidget
          label="Total Udhaar"
          value={`₹${store?.totalUdhaar?.toLocaleString() || 0}`}
          icon={<CreditCard size={24} />}
          color="rose"
          trend={{ value: 5, isUp: false }}
        />
        <StatWidget
          label="Pending Customers"
          value={pendingCustomers.length}
          icon={<Users size={24} />}
          color="indigo"
        />
      </section>

      {/* Two-Column Bottom Section */}
      <section className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Recent Transactions */}
        <Card className="p-6 sm:p-7 rounded-[28px]">
          <Card.Header className="flex-row items-start justify-between mb-6 space-y-0">
            <Card.Title className="text-xl md:text-2xl">
              Recent Transactions
            </Card.Title>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => navigate(`${basePath}/ledger`)}
              className="h-9 px-3 text-[11px] text-[#4F39F6] hover:text-[#3B27D6]"
            >
              View All
            </Button>
          </Card.Header>
          <Card.Content className="space-y-3">
            {transactions.length === 0 ? (
              <EmptyState
                icon={<FileText size={22} />}
                title="No transactions recorded yet"
                description="Use Quick Entry above or open Live Desk to record your first sale or udhaar entry."
                actionLabel="Open Live Desk"
                onAction={() => navigate("/whatsapp")}
                iconTone="indigo"
              />
            ) : (
              transactions.slice(0, 6).map((tx, idx) => (
                <div
                  key={tx.id || `tx-${idx}`}
                  className="flex items-center justify-between p-3.5 bg-slate-50/70 hover:bg-slate-50 rounded-2xl transition-colors border border-transparent hover:border-slate-100"
                >
                  <div className="flex items-center gap-3.5 min-w-0">
                    <div
                      className={cn(
                        "w-11 h-11 rounded-2xl flex items-center justify-center shrink-0",
                        tx.type === "sale"
                          ? "bg-emerald-100 text-emerald-600"
                          : tx.type === "udhaar"
                            ? "bg-rose-100 text-rose-600"
                            : "bg-blue-100 text-blue-600",
                      )}
                    >
                      {tx.type === "sale" ? (
                        <ArrowUpRight size={20} />
                      ) : tx.type === "udhaar" ? (
                        <ArrowDownRight size={20} />
                      ) : (
                        <IndianRupee size={20} />
                      )}
                    </div>
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <p className="text-sm font-bold text-slate-900 capitalize truncate">
                          {tx.type}
                          {tx.customerName ? ` • ${tx.customerName}` : ""}
                        </p>
                        {tx.hasPendingWrites && (
                          <span className="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-bold bg-amber-100 text-amber-800 shrink-0">
                            Queued locally
                          </span>
                        )}
                      </div>
                      <p className="text-xs text-slate-500 truncate">
                        {tx.items || tx.description || "No description"}
                      </p>
                    </div>
                  </div>
                  <div className="text-right shrink-0 ml-3">
                    <p
                      className={cn(
                        "text-sm font-extrabold",
                        tx.type === "sale"
                          ? "text-emerald-600"
                          : tx.type === "udhaar"
                            ? "text-rose-600"
                            : "text-blue-600",
                      )}
                    >
                      {tx.type === "udhaar" ? "-" : "+"}₹
                      {tx.amount.toLocaleString()}
                    </p>
                    <p className="text-[11px] text-slate-400">
                      {tx.date || "Just now"}
                    </p>
                  </div>
                </div>
              ))
            )}
          </Card.Content>
        </Card>

        {/* Top Udhaar Customers */}
        <Card className="p-6 sm:p-7 rounded-[28px]">
          <Card.Header className="flex-row items-start justify-between mb-6 space-y-0">
            <Card.Title className="text-xl md:text-2xl">
              Top Udhaar Customers
            </Card.Title>
            <Button
              variant="ghost"
              size="sm"
              disabled={pendingCustomers.length === 0}
              onClick={openRemindAll}
              className="h-9 px-3 text-[11px] text-[#4F39F6] hover:text-[#3B27D6]"
            >
              Remind All
            </Button>
          </Card.Header>
          <Card.Content className="space-y-3">
            {pendingCustomers.length === 0 ? (
              <EmptyState
                icon={<Users size={22} />}
                title="No pending udhaar balances"
                description="All customer Udhaar balances are settled. New credit entries will appear here automatically."
                iconTone="emerald"
              />
            ) : (
              pendingCustomers.map((cust) => (
                <div
                  key={cust.id || cust.phone || cust.name}
                  className="flex flex-wrap sm:flex-nowrap items-center justify-between gap-3 p-4 rounded-2xl border border-slate-100 bg-white shadow-sm"
                >
                  <div className="flex items-center gap-3.5 min-w-0">
                    <div className="w-11 h-11 rounded-full bg-[#4F39F6] text-white font-bold text-sm flex items-center justify-center shrink-0">
                      {cust.name?.[0] || "C"}
                    </div>
                    <div className="min-w-0">
                      <p className="text-sm font-bold text-slate-900 truncate">
                        {cust.name}
                      </p>
                      <p className="text-xs text-slate-400">
                        Last seen: {cust.lastSeen || "Today"}
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-3.5 ml-auto shrink-0">
                    <div className="text-right">
                      <p className="text-sm font-extrabold text-rose-600">
                        ₹{cust.balance.toLocaleString()}
                      </p>
                      <p className="text-[11px] text-slate-400">
                        Pending Udhaar
                      </p>
                      {typeof cust.totalLTV === "number" && cust.totalLTV > 0 && (
                        <p className="text-xs text-slate-400">
                          LTV: ₹{cust.totalLTV.toLocaleString()}
                        </p>
                      )}
                    </div>
                    <Button
                      size="sm"
                      variant="primary"
                      onClick={() => openReminderForCustomer(cust)}
                      className="h-9 px-3.5 rounded-xl bg-[#4F39F6] hover:bg-[#432EE0] text-xs font-bold tracking-wider uppercase shrink-0 not-italic"
                    >
                      Send Reminder
                    </Button>
                  </div>
                </div>
              ))
            )}
          </Card.Content>

          {/* Sales vs Udhaar Chart */}
          <div className="h-44 mt-6">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={chartData}>
                <CartesianGrid strokeDasharray="3 3" vertical={false} />
                <XAxis dataKey="name" axisLine={false} tickLine={false} />
                <YAxis axisLine={false} tickLine={false} hide />
                <Tooltip cursor={{ fill: "transparent" }} />
                <Bar dataKey="value" radius={[8, 8, 0, 0]}>
                  {chartData.map((entry, index) => (
                    <Cell key={`cell-${index}`} fill={entry.color} />
                  ))}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </div>
        </Card>
      </section>
    </div>
  );
};
