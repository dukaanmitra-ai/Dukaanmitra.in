import React, { useState } from "react";
import { CheckCircle2, AlertCircle } from "lucide-react";
import { cn } from "../../lib/utils";
import { ParsedTransaction, TransactionType } from "../../types";
import { useStoreDashboard } from "./StoreDashboardContext";

const ENTRY_TYPES: { id: TransactionType; label: string }[] = [
  { id: "sale", label: "Sale" },
  { id: "udhaar", label: "Udhaar" },
  { id: "payment", label: "Payment" },
];

export const QuickEntryBar: React.FC = () => {
  const { recordTransaction } = useStoreDashboard();
  const [entryType, setEntryType] = useState<TransactionType>("sale");
  const [customerName, setCustomerName] = useState("");
  const [items, setItems] = useState("");
  const [amount, setAmount] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSuccessMsg(null);

    const parsedAmount = Number(amount);
    const trimmedCustomer = customerName.trim();
    const trimmedItems = items.trim();

    if (!amount || Number.isNaN(parsedAmount) || parsedAmount <= 0) {
      setError("Enter a valid amount greater than ₹0.");
      return;
    }

    if ((entryType === "udhaar" || entryType === "payment") && !trimmedCustomer) {
      setError(
        `Customer name is required for ${entryType === "udhaar" ? "Udhaar" : "Payment"} entries.`,
      );
      return;
    }

    let payload: ParsedTransaction;
    if (entryType === "sale") {
      payload = {
        type: "sale",
        amount: parsedAmount,
        customerName: trimmedCustomer || undefined,
        items: trimmedItems || "Walk-in sale",
        description: trimmedItems || "Walk-in sale",
      };
    } else if (entryType === "udhaar") {
      payload = {
        type: "udhaar",
        amount: parsedAmount,
        customerName: trimmedCustomer,
        items: trimmedItems || "Credit purchase",
        description: trimmedItems || "Credit purchase",
      };
    } else {
      payload = {
        type: "payment",
        amount: parsedAmount,
        customerName: trimmedCustomer,
        description: trimmedItems || "Udhaar payment received",
      };
    }

    setSubmitting(true);
    try {
      await recordTransaction(payload);
      setCustomerName("");
      setItems("");
      setAmount("");
      setSuccessMsg(
        `Recorded ${entryType === "sale" ? "Sale" : entryType === "udhaar" ? "Udhaar" : "Payment"} of ₹${parsedAmount.toLocaleString()}${trimmedCustomer ? ` for ${trimmedCustomer}` : ""}.`,
      );
    } catch (err) {
      console.error("Quick entry submission failed:", err);
      setError("Could not record transaction. Please try again.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <section
      aria-label="Quick Entry"
      className="bg-white rounded-3xl shadow-sm border border-slate-100 p-4 sm:p-5"
    >
      <form
        onSubmit={handleSubmit}
        noValidate
        className="flex flex-col xl:flex-row xl:items-center gap-3.5"
      >
        <div className="flex flex-wrap items-center gap-3 shrink-0">
          <span className="text-xs font-extrabold uppercase tracking-wider text-slate-400 pl-1">
            Quick Entry
          </span>
          <div
            role="group"
            aria-label="Transaction Type"
            className="inline-flex p-1 rounded-xl bg-slate-100 border border-slate-200/60"
          >
            {ENTRY_TYPES.map((t) => {
              const isActive = entryType === t.id;
              return (
                <button
                  key={t.id}
                  type="button"
                  aria-pressed={isActive}
                  onClick={() => {
                    setEntryType(t.id);
                    setError(null);
                  }}
                  className={cn(
                    "px-3.5 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer",
                    isActive
                      ? "bg-[#4F39F6] text-white shadow-sm"
                      : "text-slate-600 hover:text-slate-900",
                  )}
                >
                  {t.label}
                </button>
              );
            })}
          </div>
        </div>

        <div className="flex-1 grid grid-cols-1 sm:grid-cols-12 gap-3 items-center">
          <div className="sm:col-span-3">
            <input
              type="text"
              aria-label="Customer Name"
              value={customerName}
              onChange={(e) => {
                setCustomerName(e.target.value);
                if (error) setError(null);
              }}
              placeholder={
                entryType === "sale"
                  ? "Customer Name"
                  : "Customer Name *"
              }
              className="w-full rounded-xl border border-slate-200 bg-slate-50/70 px-3.5 py-2.5 text-sm text-slate-800 placeholder-slate-400 focus:border-[#4F39F6] focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#4F39F6]/20 transition-all"
            />
          </div>

          <div className="sm:col-span-4">
            <input
              type="text"
              aria-label="Items"
              value={items}
              onChange={(e) => setItems(e.target.value)}
              placeholder={
                entryType === "payment"
                  ? "Note (e.g. UPI / Cash payment)"
                  : "Items (e.g. 2kg Sugar, Milk)"
              }
              className="w-full rounded-xl border border-slate-200 bg-slate-50/70 px-3.5 py-2.5 text-sm text-slate-800 placeholder-slate-400 focus:border-[#4F39F6] focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#4F39F6]/20 transition-all"
            />
          </div>

          <div className="sm:col-span-3 relative">
            <span className="absolute left-3 top-1/2 -translate-y-1/2 text-sm font-bold text-slate-400">
              ₹
            </span>
            <input
              type="number"
              min="1"
              step="any"
              aria-label="Amount"
              value={amount}
              onChange={(e) => {
                setAmount(e.target.value);
                if (error) setError(null);
              }}
              placeholder="Amount"
              className="w-full rounded-xl border border-slate-200 bg-slate-50/70 pl-7 pr-3 py-2.5 text-sm font-semibold text-slate-800 placeholder-slate-400 focus:border-[#4F39F6] focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#4F39F6]/20 transition-all"
            />
          </div>

          <div className="sm:col-span-2">
            <button
              type="submit"
              disabled={submitting}
              className="w-full py-2.5 px-4 rounded-xl bg-[#4F39F6] hover:bg-[#432EE0] disabled:opacity-60 text-white text-xs font-bold tracking-wider uppercase shadow-sm hover:shadow-md transition-all cursor-pointer"
            >
              {submitting ? "Saving..." : "Record"}
            </button>
          </div>
        </div>
      </form>

      {error && (
        <div
          role="alert"
          className="mt-3 flex items-center gap-2 text-xs font-bold text-rose-600 bg-rose-50 border border-rose-100 rounded-xl px-3.5 py-2"
        >
          <AlertCircle size={14} className="shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {successMsg && !error && (
        <div
          role="status"
          className="mt-3 flex items-center gap-2 text-xs font-bold text-emerald-700 bg-emerald-50 border border-emerald-100 rounded-xl px-3.5 py-2"
        >
          <CheckCircle2 size={14} className="shrink-0" />
          <span>{successMsg}</span>
        </div>
      )}
    </section>
  );
};
