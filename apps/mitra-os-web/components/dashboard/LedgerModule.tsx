import React, { useMemo, useState } from "react";
import {
  ArrowDownRight,
  ArrowUpRight,
  IndianRupee,
  Search,
} from "lucide-react";
import { cn } from "../../lib/utils";
import { TransactionType } from "../../types";
import { Button } from "../ui/Button";
import { Card } from "../ui/Card";
import { QuickEntryBar } from "./QuickEntryBar";
import { useStoreDashboard } from "./StoreDashboardContext";

type FilterType = "all" | TransactionType;

export const LedgerModule: React.FC = () => {
  const {
    store,
    transactions,
    customers,
    openReminderForCustomer,
    openRemindAll,
  } = useStoreDashboard();

  const [typeFilter, setTypeFilter] = useState<FilterType>("all");
  const [searchQuery, setSearchQuery] = useState("");

  const pendingCustomers = useMemo(
    () => customers.filter((c) => c.balance > 0),
    [customers],
  );

  const filteredTransactions = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return transactions.filter((tx) => {
      if (typeFilter !== "all" && tx.type !== typeFilter) return false;
      if (!q) return true;
      const hay = `${tx.type} ${tx.customerName || ""} ${tx.items || ""} ${tx.description || ""}`.toLowerCase();
      return hay.includes(q);
    });
  }, [transactions, typeFilter, searchQuery]);

  return (
    <div className="space-y-6">
      <QuickEntryBar />

      {/* Summary Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="bg-white rounded-2xl border border-slate-100 p-5 shadow-sm">
          <p className="text-[11px] font-black uppercase tracking-widest text-slate-400">
            Total Sales Logged
          </p>
          <p className="text-2xl font-black italic text-emerald-600 mt-1">
            ₹{(store?.totalSales || 0).toLocaleString()}
          </p>
        </div>
        <div className="bg-white rounded-2xl border border-slate-100 p-5 shadow-sm">
          <p className="text-[11px] font-black uppercase tracking-widest text-slate-400">
            Outstanding Udhaar
          </p>
          <p className="text-2xl font-black italic text-rose-600 mt-1">
            ₹{(store?.totalUdhaar || 0).toLocaleString()}
          </p>
        </div>
        <div className="bg-white rounded-2xl border border-slate-100 p-5 shadow-sm">
          <p className="text-[11px] font-black uppercase tracking-widest text-slate-400">
            Ledger Entries
          </p>
          <p className="text-2xl font-black italic text-slate-900 mt-1">
            {transactions.length}
          </p>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Full Transaction History */}
        <Card className="lg:col-span-7 p-6 sm:p-7 rounded-[28px]">
          <Card.Header className="space-y-4 mb-6">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <Card.Title className="text-xl md:text-2xl">
                Sales &amp; Udhaar Ledger
              </Card.Title>
              <div
                role="group"
                aria-label="Filter transactions"
                className="inline-flex p-1 rounded-xl bg-slate-100 border border-slate-200/60"
              >
                {(
                  [
                    { id: "all", label: "All" },
                    { id: "sale", label: "Sale" },
                    { id: "udhaar", label: "Udhaar" },
                    { id: "payment", label: "Payment" },
                  ] as { id: FilterType; label: string }[]
                ).map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setTypeFilter(tab.id)}
                    className={cn(
                      "px-3 py-1 rounded-lg text-xs font-bold transition-all cursor-pointer",
                      typeFilter === tab.id
                        ? "bg-[#4F39F6] text-white shadow-sm"
                        : "text-slate-600 hover:text-slate-900",
                    )}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="relative">
              <Search
                size={16}
                className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400"
              />
              <input
                type="text"
                aria-label="Search ledger"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search by customer or item..."
                className="w-full rounded-xl border border-slate-200 bg-slate-50/70 pl-10 pr-4 py-2.5 text-sm text-slate-800 placeholder-slate-400 focus:border-[#4F39F6] focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#4F39F6]/20"
              />
            </div>
          </Card.Header>

          <Card.Content className="space-y-3">
            {filteredTransactions.length === 0 ? (
              <p className="text-sm text-slate-400 text-center py-8">
                No matching transactions found.
              </p>
            ) : (
              filteredTransactions.map((tx, idx) => (
                <div
                  key={tx.id || `ledger-tx-${idx}`}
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
                          <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 text-amber-800 shrink-0">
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

        {/* Udhaar Khata Balances */}
        <Card className="lg:col-span-5 p-6 sm:p-7 rounded-[28px]">
          <Card.Header className="flex-row items-start justify-between mb-6 space-y-0">
            <Card.Title className="text-xl md:text-2xl">
              Customer Udhaar Khata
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
              <p className="text-sm text-slate-400 text-center py-8">
                No pending customer Udhaar balances.
              </p>
            ) : (
              pendingCustomers.map((cust) => (
                <div
                  key={cust.id || cust.phone || cust.name}
                  className="flex flex-col gap-3 p-4 rounded-2xl border border-slate-100 bg-white shadow-sm"
                >
                  <div className="flex items-center justify-between gap-3">
                    <div className="flex items-center gap-3 min-w-0">
                      <div className="w-10 h-10 rounded-full bg-[#4F39F6] text-white font-bold text-sm flex items-center justify-center shrink-0">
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
                    <div className="text-right shrink-0">
                      <p className="text-sm font-extrabold text-rose-600">
                        ₹{cust.balance.toLocaleString()}
                      </p>
                      <p className="text-[11px] text-slate-400">
                        Pending Udhaar
                      </p>
                    </div>
                  </div>
                  <Button
                    size="sm"
                    variant="primary"
                    onClick={() => openReminderForCustomer(cust)}
                    className="w-full h-9 px-3 rounded-xl bg-[#4F39F6] hover:bg-[#432EE0] text-[10px] font-bold tracking-wider uppercase not-italic"
                  >
                    Send Reminder
                  </Button>
                </div>
              ))
            )}
          </Card.Content>
        </Card>
      </div>
    </div>
  );
};
