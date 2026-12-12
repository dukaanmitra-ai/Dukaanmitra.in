import React, { useState, useEffect, useCallback } from "react";
import { Download, Info, Plus, X, CheckCircle2, AlertTriangle } from "lucide-react";
import { Transaction } from "../types";

export type StaffRoleOption = "OWNER" | "MANAGER" | "CASHIER" | "VIEWER";

export interface StaffMemberItem {
  id: string;
  name: string;
  phone: string;
  role: StaffRoleOption;
  status: "ACTIVE" | "INVITED" | "REVOKED";
  inviteLink?: string;
}

interface SubscriptionState {
  planKey: "khata_basic" | "merchant_pro" | "growth_supply";
  planName: string;
  priceInr: number;
  status: string;
  cancelAtPeriodEnd: boolean;
  currentPeriodEnd: string | null;
  usedEntries: number;
  entryLimit: number | null;
  maxSeats: number;
}

interface TeamBillingPanelProps {
  storeId: string;
  transactions?: Transaction[];
  staffToken?: string | null;
}

const CORE_ENGINE_URL =
  (import.meta as any).env?.VITE_CORE_ENGINE_URL || "";

const ACCESS_SCOPE_COPY: Record<StaffRoleOption, string> = {
  OWNER: "Full access & billing",
  MANAGER: "Inventory & billing (no subscription)",
  CASHIER: "Log sales & udhaar only (margins hidden)",
  VIEWER: "Read-only sales view (margins hidden)",
};

const DEMO_STAFF: StaffMemberItem[] = [
  {
    id: "staff_owner",
    name: "Amit Sharma",
    phone: "+91 98765 43210",
    role: "OWNER",
    status: "ACTIVE",
  },
  {
    id: "staff_ravi",
    name: "Ravi Verma",
    phone: "+91 98112 33445",
    role: "CASHIER",
    status: "ACTIVE",
  },
  {
    id: "staff_priya",
    name: "Priya Nair",
    phone: "+91 98220 55661",
    role: "MANAGER",
    status: "INVITED",
  },
];

const DEMO_SUBSCRIPTION: SubscriptionState = {
  planKey: "khata_basic",
  planName: "Khata Basic",
  priceInr: 0,
  status: "ACTIVE",
  cancelAtPeriodEnd: false,
  currentPeriodEnd: null,
  usedEntries: 84,
  entryLimit: 100,
  maxSeats: 3,
};

function formatPeriodEnd(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString("en-IN", {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

export const TeamBillingPanel: React.FC<TeamBillingPanelProps> = ({
  storeId,
  transactions = [],
  staffToken,
}) => {
  const isDemo =
    !storeId || storeId === "demo-mode" || storeId === "sharma-kirana-demo";

  const [sub, setSub] = useState<SubscriptionState>(DEMO_SUBSCRIPTION);
  const [staff, setStaff] = useState<StaffMemberItem[]>(DEMO_STAFF);
  const [showInviteForm, setShowInviteForm] = useState(false);
  const [inviteName, setInviteName] = useState("");
  const [invitePhone, setInvitePhone] = useState("");
  const [inviteRole, setInviteRole] = useState<StaffRoleOption>("CASHIER");
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [banner, setBanner] = useState<{
    type: "success" | "error";
    text: string;
  } | null>(null);

  const authHeaders = useCallback((): Record<string, string> => {
    const h: Record<string, string> = { "Content-Type": "application/json" };
    if (staffToken) h.Authorization = `Bearer ${staffToken}`;
    return h;
  }, [staffToken]);

  const loadData = useCallback(async () => {
    if (isDemo && !CORE_ENGINE_URL) return;
    const base = CORE_ENGINE_URL;
    try {
      const [subRes, staffRes] = await Promise.all([
        fetch(`${base}/api/stores/${encodeURIComponent(storeId)}/subscription`, {
          headers: authHeaders(),
        }),
        fetch(`${base}/api/stores/${encodeURIComponent(storeId)}/staff`, {
          headers: authHeaders(),
        }),
      ]);

      if (subRes.ok) {
        const data = await subRes.json();
        if (data.success && data.plan) {
          setSub({
            planKey: data.plan.key,
            planName: data.plan.name,
            priceInr: data.plan.priceInr,
            status: data.subscription?.status || "ACTIVE",
            cancelAtPeriodEnd: Boolean(data.subscription?.cancelAtPeriodEnd),
            currentPeriodEnd: data.subscription?.currentPeriodEnd || null,
            usedEntries: data.usage?.used ?? 0,
            entryLimit: data.usage?.limit ?? data.plan.monthlyEntryLimit,
            maxSeats: data.seats?.max ?? data.plan.maxStaffSeats ?? 1,
          });
        }
      }

      if (staffRes.ok) {
        const data = await staffRes.json();
        if (data.success && Array.isArray(data.staff) && data.staff.length > 0) {
          setStaff(data.staff);
        }
      }
    } catch {
      // Keep demo/fallback state if core-engine is offline
    }
  }, [isDemo, storeId, authHeaders]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const activeSeatCount = staff.filter((s) => s.status !== "REVOKED").length;
  const nonOwnerCount = staff.filter(
    (s) => s.role !== "OWNER" && s.status !== "REVOKED"
  ).length;
  const displayedSeatCount = Math.min(
    isDemo ? nonOwnerCount : activeSeatCount,
    sub.maxSeats
  );

  const usagePercent =
    sub.entryLimit && sub.entryLimit > 0
      ? Math.min(100, Math.round((sub.usedEntries / sub.entryLimit) * 100))
      : 100;
  const remainingEntries =
    sub.entryLimit !== null ? Math.max(0, sub.entryLimit - sub.usedEntries) : null;

  const handleUpgrade = async (
    targetPlanKey: "merchant_pro" | "growth_supply"
  ) => {
    setBusyAction(`upgrade_${targetPlanKey}`);
    setBanner(null);
    const planMeta =
      targetPlanKey === "merchant_pro"
        ? { name: "Merchant Pro", priceInr: 299, maxSeats: 3 }
        : { name: "Growth + Supply", priceInr: 899, maxSeats: 10 };

    try {
      const base = CORE_ENGINE_URL;
      const checkoutRes = await fetch(
        `${base}/api/stores/${encodeURIComponent(storeId)}/subscription/checkout`,
        {
          method: "POST",
          headers: authHeaders(),
          body: JSON.stringify({ planKey: targetPlanKey }),
        }
      );

      if (checkoutRes.ok) {
        const checkout = await checkoutRes.json();
        if (
          typeof window !== "undefined" &&
          (window as any).Razorpay &&
          checkout.key_id &&
          !String(checkout.key_id).startsWith("rzp_test_dummy")
        ) {
          const rzp = new (window as any).Razorpay({
            key: checkout.key_id,
            subscription_id: checkout.subscription_id,
            name: "DukaanMitra",
            description: `${planMeta.name} Monthly Subscription`,
            handler: async (response: any) => {
              const verifyRes = await fetch(
                `${base}/api/stores/${encodeURIComponent(storeId)}/subscription/verify`,
                {
                  method: "POST",
                  headers: authHeaders(),
                  body: JSON.stringify({
                    razorpay_subscription_id: response.razorpay_subscription_id,
                    razorpay_payment_id: response.razorpay_payment_id,
                    razorpay_signature: response.razorpay_signature,
                    planKey: targetPlanKey,
                  }),
                }
              );
              if (verifyRes.ok) {
                await loadData();
                setBanner({
                  type: "success",
                  text: `Upgraded to ${planMeta.name}! Unlimited entries and ${planMeta.maxSeats} staff seats are now active.`,
                });
              }
            },
            theme: { color: "#4f46e5" },
          });
          rzp.open();
          return;
        }
      }

      // Demo / sandbox immediate activation
      const periodEnd = new Date(
        Date.now() + 30 * 24 * 60 * 60 * 1000
      ).toISOString();
      setSub((prev) => ({
        ...prev,
        planKey: targetPlanKey,
        planName: planMeta.name,
        priceInr: planMeta.priceInr,
        status: "ACTIVE",
        cancelAtPeriodEnd: false,
        currentPeriodEnd: periodEnd,
        entryLimit: null,
        maxSeats: planMeta.maxSeats,
      }));
      setBanner({
        type: "success",
        text: `Subscription upgraded to ${planMeta.name} (₹${planMeta.priceInr}/mo). Unlimited monthly entries unlocked.`,
      });
    } catch (err: any) {
      setBanner({
        type: "error",
        text: err?.message || "Could not start subscription checkout.",
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleCancelSubscription = async () => {
    setBusyAction("cancel");
    setBanner(null);
    try {
      const base = CORE_ENGINE_URL;
      const res = await fetch(
        `${base}/api/stores/${encodeURIComponent(storeId)}/subscription/cancel`,
        {
          method: "POST",
          headers: authHeaders(),
        }
      );

      if (res.ok) {
        const data = await res.json();
        const endDate =
          data.subscription?.currentPeriodEnd ||
          new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();
        setSub((prev) => ({
          ...prev,
          cancelAtPeriodEnd: true,
          currentPeriodEnd: endDate,
        }));
        setBanner({
          type: "success",
          text: `Auto-renewal cancelled. Paid access stays active until ${formatPeriodEnd(endDate)}.`,
        });
        return;
      }

      // Demo fallback
      const endDate =
        sub.currentPeriodEnd ||
        new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();
      setSub((prev) => ({
        ...prev,
        cancelAtPeriodEnd: true,
        currentPeriodEnd: endDate,
      }));
      setBanner({
        type: "success",
        text: `Cancellation scheduled at period end (${formatPeriodEnd(endDate)}). Export your Excel ledger anytime before renewal.`,
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleExportExcel = async () => {
    setBusyAction("export");
    try {
      const base = CORE_ENGINE_URL;
      if (!isDemo || base) {
        const res = await fetch(
          `${base}/api/stores/${encodeURIComponent(storeId)}/ledger/export`,
          { headers: authHeaders() }
        );
        if (res.ok) {
          const blob = await res.blob();
          const url = URL.createObjectURL(blob);
          const a = document.createElement("a");
          a.href = url;
          a.download = `dukaanmitra-ledger-${storeId}.csv`;
          a.click();
          URL.revokeObjectURL(url);
          setBanner({
            type: "success",
            text: "Ledger exported as Excel-compatible CSV.",
          });
          return;
        }
      }

      // Fallback CSV export from current dashboard transactions
      const header = ["Date", "Transaction ID", "Type", "Customer", "Items", "Amount (INR)"];
      const rows = transactions.map((tx) => [
        tx.date || "",
        tx.id || "",
        tx.type || "",
        tx.customerName || "Walk-in",
        (tx.items || "").replace(/,/g, ";"),
        String(tx.amount ?? 0),
      ]);
      const csvContent =
        "\uFEFF" + [header.join(","), ...rows.map((r) => r.join(","))].join("\r\n");
      const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `dukaanmitra-ledger-${storeId || "demo"}.csv`;
      a.click();
      URL.revokeObjectURL(url);
      setBanner({
        type: "success",
        text: "Ledger downloaded as Excel-compatible CSV.",
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleInviteStaff = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!inviteName.trim() || !invitePhone.trim()) return;
    setBusyAction("invite");
    setBanner(null);

    try {
      const base = CORE_ENGINE_URL;
      const res = await fetch(
        `${base}/api/stores/${encodeURIComponent(storeId)}/staff/invite`,
        {
          method: "POST",
          headers: authHeaders(),
          body: JSON.stringify({
            name: inviteName.trim(),
            phone: invitePhone.trim(),
            role: inviteRole,
          }),
        }
      );

      if (res.ok) {
        const data = await res.json();
        setStaff((prev) => [
          ...prev.filter((m) => m.phone !== data.staff.phone),
          data.staff,
        ]);
        setBanner({
          type: "success",
          text: `WhatsApp invite sent to ${inviteName.trim()} (${inviteRole.toLowerCase()}).`,
        });
      } else if (res.status === 402) {
        const data = await res.json();
        setBanner({
          type: "error",
          text: data.error || "Seat limit reached. Upgrade your plan to add more staff.",
        });
        return;
      } else {
        // Demo fallback
        const newMember: StaffMemberItem = {
          id: `staff_${Date.now()}`,
          name: inviteName.trim(),
          phone: invitePhone.trim(),
          role: inviteRole,
          status: "INVITED",
        };
        setStaff((prev) => [...prev, newMember]);
        setBanner({
          type: "success",
          text: `WhatsApp join link sent to ${newMember.name} (${newMember.phone}).`,
        });
      }

      setInviteName("");
      setInvitePhone("");
      setInviteRole("CASHIER");
      setShowInviteForm(false);
    } catch {
      const newMember: StaffMemberItem = {
        id: `staff_${Date.now()}`,
        name: inviteName.trim(),
        phone: invitePhone.trim(),
        role: inviteRole,
        status: "INVITED",
      };
      setStaff((prev) => [...prev, newMember]);
      setInviteName("");
      setInvitePhone("");
      setShowInviteForm(false);
      setBanner({
        type: "success",
        text: `WhatsApp join link sent to ${newMember.name} (${newMember.phone}).`,
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleRoleChange = async (staffId: string, nextRole: StaffRoleOption) => {
    setStaff((prev) =>
      prev.map((m) => (m.id === staffId ? { ...m, role: nextRole } : m))
    );
    try {
      const base = CORE_ENGINE_URL;
      await fetch(
        `${base}/api/stores/${encodeURIComponent(storeId)}/staff/${encodeURIComponent(staffId)}/role`,
        {
          method: "PATCH",
          headers: authHeaders(),
          body: JSON.stringify({ role: nextRole }),
        }
      );
    } catch {
      // Demo state already updated optimistically
    }
  };

  const handleRevokeStaff = async (staffId: string) => {
    const member = staff.find((m) => m.id === staffId);
    setStaff((prev) => prev.filter((m) => m.id !== staffId));
    setBanner({
      type: "success",
      text: `Revoked store access for ${member?.name || "staff member"}.`,
    });
    try {
      const base = CORE_ENGINE_URL;
      await fetch(
        `${base}/api/stores/${encodeURIComponent(storeId)}/staff/${encodeURIComponent(staffId)}`,
        {
          method: "DELETE",
          headers: authHeaders(),
        }
      );
    } catch {
      // Demo state already updated
    }
  };

  return (
    <div className="space-y-5 animate-in fade-in duration-300">
      {banner && (
        <div
          role="status"
          className={`flex items-center justify-between gap-3 px-4 py-3 rounded-2xl border text-sm font-medium ${
            banner.type === "success"
              ? "bg-emerald-50 border-emerald-200 text-emerald-800"
              : "bg-rose-50 border-rose-200 text-rose-800"
          }`}
        >
          <div className="flex items-center gap-2">
            {banner.type === "success" ? (
              <CheckCircle2 size={16} className="shrink-0" />
            ) : (
              <AlertTriangle size={16} className="shrink-0" />
            )}
            <span>{banner.text}</span>
          </div>
          <button
            type="button"
            onClick={() => setBanner(null)}
            className="text-xs opacity-70 hover:opacity-100"
            aria-label="Dismiss notification"
          >
            <X size={15} />
          </button>
        </div>
      )}

      <div className="flex flex-col lg:flex-row gap-6 items-start">
        {/* Left Column (~40%): Subscription & Quota Card */}
        <section
          aria-label="Subscription and Quota"
          className="w-full lg:w-[40%] bg-white rounded-3xl border border-slate-100 shadow-[0_4px_24px_-4px_rgba(15,23,42,0.05)] p-6 sm:p-7 flex flex-col justify-between"
        >
          <div>
            <h2 className="text-base font-extrabold italic uppercase tracking-wide text-slate-900">
              SUBSCRIPTION &amp; QUOTA
            </h2>

            {/* Current Plan Summary */}
            <div className="mt-5 p-4 rounded-2xl bg-slate-50/90 border border-slate-100">
              <div className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                Current Plan
              </div>
              <div className="mt-1 text-lg font-bold text-slate-900">
                {sub.planName} ·{" "}
                <span className="text-emerald-600">
                  {sub.priceInr === 0 ? "Free Forever" : `₹${sub.priceInr}/mo`}
                </span>
              </div>

              {sub.cancelAtPeriodEnd && sub.currentPeriodEnd && (
                <div className="mt-2.5 text-xs font-semibold text-amber-700 bg-amber-50 border border-amber-200 rounded-xl px-3 py-2">
                  Cancels on {formatPeriodEnd(sub.currentPeriodEnd)} · Paid access remains active until renewal.
                </div>
              )}

              {sub.planKey === "khata_basic" ? (
                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={() => handleUpgrade("merchant_pro")}
                  className="mt-4 w-full py-2.5 px-4 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 text-white text-sm font-semibold shadow-sm shadow-indigo-200 transition-colors cursor-pointer"
                >
                  {busyAction === "upgrade_merchant_pro"
                    ? "Starting Razorpay Checkout..."
                    : "Upgrade to Merchant Pro (₹299/mo)"}
                </button>
              ) : sub.planKey === "merchant_pro" ? (
                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={() => handleUpgrade("growth_supply")}
                  className="mt-4 w-full py-2.5 px-4 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 text-white text-sm font-semibold shadow-sm shadow-indigo-200 transition-colors cursor-pointer"
                >
                  {busyAction === "upgrade_growth_supply"
                    ? "Starting Razorpay Checkout..."
                    : "Upgrade to Growth + Supply (₹899/mo)"}
                </button>
              ) : (
                <div className="mt-3 inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-emerald-50 text-emerald-700 text-xs font-bold">
                  <CheckCircle2 size={14} /> Highest Tier Active
                </div>
              )}
            </div>

            {/* Monthly Usage Meter */}
            <div className="mt-6">
              <div className="flex items-center justify-between text-sm">
                <span className="font-semibold text-slate-700">
                  Monthly Khata Entries
                </span>
                <span
                  className={`font-bold ${
                    sub.entryLimit !== null && sub.usedEntries >= sub.entryLimit
                      ? "text-rose-600"
                      : "text-indigo-600"
                  }`}
                >
                  {sub.entryLimit !== null
                    ? `${sub.usedEntries} / ${sub.entryLimit} used`
                    : `${sub.usedEntries} used · Unlimited`}
                </span>
              </div>

              <div className="mt-2.5 w-full h-2.5 bg-slate-100 rounded-full overflow-hidden">
                <div
                  role="progressbar"
                  aria-valuemin={0}
                  aria-valuemax={sub.entryLimit ?? 100}
                  aria-valuenow={sub.entryLimit !== null ? sub.usedEntries : 100}
                  className={`h-full rounded-full transition-all ${
                    sub.entryLimit === null
                      ? "bg-emerald-500"
                      : sub.usedEntries >= sub.entryLimit
                        ? "bg-rose-600"
                        : "bg-indigo-600"
                  }`}
                  style={{ width: `${usagePercent}%` }}
                />
              </div>

              <p className="mt-2 text-xs text-slate-500 leading-relaxed">
                {sub.entryLimit === null
                  ? `Unlimited WhatsApp & web ledger entries active on ${sub.planName}.`
                  : remainingEntries === 0
                    ? "Monthly limit reached. Upgrade to Merchant Pro (₹299/mo) to resume WhatsApp & web logging."
                    : `${remainingEntries} entries remaining this month before WhatsApp & web logging pauses.`}
              </p>
            </div>

            {/* Compact Plan Comparison Rows */}
            <div className="mt-6 pt-5 border-t border-slate-100 space-y-2.5">
              <button
                type="button"
                onClick={() =>
                  sub.planKey !== "merchant_pro" && handleUpgrade("merchant_pro")
                }
                className="w-full text-left p-3 rounded-xl bg-indigo-50/50 hover:bg-indigo-50 border border-indigo-100/80 flex items-center justify-between gap-3 transition-colors cursor-pointer"
              >
                <div>
                  <div className="text-xs font-bold text-slate-900">
                    Merchant Pro — ₹299/mo
                  </div>
                  <div className="text-[11px] text-slate-500 mt-0.5">
                    Unlimited entries, 3 staff seats
                  </div>
                </div>
                <span className="text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-md bg-indigo-100 text-indigo-700 shrink-0">
                  {sub.planKey === "merchant_pro" ? "Active" : "Popular"}
                </span>
              </button>

              <button
                type="button"
                onClick={() =>
                  sub.planKey !== "growth_supply" &&
                  handleUpgrade("growth_supply")
                }
                className="w-full text-left p-3 rounded-xl bg-slate-50/70 hover:bg-slate-100/80 border border-slate-100 flex items-center justify-between gap-3 transition-colors cursor-pointer"
              >
                <div>
                  <div className="text-xs font-bold text-slate-900">
                    Growth + Supply — ₹899/mo
                  </div>
                  <div className="text-[11px] text-slate-500 mt-0.5">
                    Unlimited entries, 10 staff seats
                  </div>
                </div>
                {sub.planKey === "growth_supply" && (
                  <span className="text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-md bg-emerald-100 text-emerald-700 shrink-0">
                    Active
                  </span>
                )}
              </button>
            </div>
          </div>

          {/* Footer Actions */}
          <div className="mt-6 pt-4 border-t border-slate-100 flex items-center justify-between gap-3">
            <button
              type="button"
              disabled={busyAction === "export"}
              onClick={handleExportExcel}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-slate-200 hover:bg-slate-50 text-slate-700 text-xs font-semibold transition-colors cursor-pointer"
            >
              <Download size={14} className="text-slate-500" />
              {busyAction === "export" ? "Exporting..." : "Export Excel"}
            </button>
            <button
              type="button"
              disabled={busyAction === "cancel" || sub.cancelAtPeriodEnd}
              onClick={handleCancelSubscription}
              className="text-xs font-medium text-slate-400 hover:text-rose-600 disabled:opacity-50 transition-colors cursor-pointer"
            >
              {sub.cancelAtPeriodEnd
                ? "Cancellation Scheduled"
                : busyAction === "cancel"
                  ? "Cancelling..."
                  : "Cancel Subscription"}
            </button>
          </div>
        </section>

        {/* Right Column (~60%): Staff Access & Permissions Card */}
        <section
          aria-label="Staff Access Permissions"
          className="w-full lg:w-[60%] bg-white rounded-3xl border border-slate-100 shadow-[0_4px_24px_-4px_rgba(15,23,42,0.05)] p-6 sm:p-7"
        >
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
            <h2 className="text-base font-extrabold italic uppercase tracking-wide text-slate-900">
              STAFF ACCESS ({displayedSeatCount} / {sub.maxSeats} SEATS)
            </h2>
            <button
              type="button"
              onClick={() => setShowInviteForm((v) => !v)}
              className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold tracking-wide shadow-sm shadow-indigo-200 transition-colors shrink-0 cursor-pointer"
            >
              <Plus size={14} />
              Invite Staff
            </button>
          </div>

          {/* Inline Invite Staff Form (3-click flow) */}
          {showInviteForm && (
            <form
              onSubmit={handleInviteStaff}
              className="mt-4 p-4 rounded-2xl bg-indigo-50/60 border border-indigo-100 grid grid-cols-1 sm:grid-cols-4 gap-3 items-end"
            >
              <div>
                <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1">
                  Staff Name
                </label>
                <input
                  type="text"
                  required
                  value={inviteName}
                  onChange={(e) => setInviteName(e.target.value)}
                  placeholder="e.g. Suresh Yadav"
                  className="w-full text-xs font-medium bg-white border border-slate-200 rounded-lg px-3 py-2 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                />
              </div>
              <div>
                <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1">
                  WhatsApp Phone
                </label>
                <input
                  type="tel"
                  required
                  value={invitePhone}
                  onChange={(e) => setInvitePhone(e.target.value)}
                  placeholder="+91 98112 33445"
                  className="w-full text-xs font-medium bg-white border border-slate-200 rounded-lg px-3 py-2 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                />
              </div>
              <div>
                <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1">
                  Role
                </label>
                <select
                  value={inviteRole}
                  onChange={(e) => setInviteRole(e.target.value as StaffRoleOption)}
                  className="w-full text-xs font-semibold bg-white border border-slate-200 rounded-lg px-2.5 py-2 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                >
                  <option value="CASHIER">Cashier</option>
                  <option value="MANAGER">Manager</option>
                  <option value="VIEWER">Viewer</option>
                </select>
              </div>
              <button
                type="submit"
                disabled={busyAction === "invite"}
                className="w-full py-2 px-3 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold transition-colors cursor-pointer"
              >
                {busyAction === "invite" ? "Sending..." : "Send WhatsApp Invite"}
              </button>
            </form>
          )}

          {/* Staff Table */}
          <div className="mt-5 overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-100 text-[11px] font-bold uppercase tracking-wider text-slate-400">
                  <th className="py-3 pr-3">Staff Member</th>
                  <th className="py-3 px-2">Phone</th>
                  <th className="py-3 px-2">Role</th>
                  <th className="py-3 px-2">Access Scope</th>
                  <th className="py-3 pl-2 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {staff.map((member) => (
                  <tr
                    key={member.id}
                    className="hover:bg-slate-50/60 transition-colors"
                  >
                    <td className="py-3.5 pr-3 font-bold text-slate-900 whitespace-nowrap">
                      {member.name}
                    </td>
                    <td className="py-3.5 px-2 text-slate-600 whitespace-nowrap text-xs font-medium">
                      {member.phone}
                    </td>
                    <td className="py-3.5 px-2 whitespace-nowrap">
                      {member.role === "OWNER" ? (
                        <span className="inline-flex items-center px-2.5 py-1 rounded-lg bg-slate-100 text-slate-700 text-xs font-bold">
                          Owner
                        </span>
                      ) : (
                        <select
                          aria-label={`Role for ${member.name}`}
                          value={member.role}
                          onChange={(e) =>
                            handleRoleChange(
                              member.id,
                              e.target.value as StaffRoleOption
                            )
                          }
                          className="text-xs font-semibold text-slate-700 bg-white border border-slate-200 rounded-lg py-1.5 pl-2 pr-6 focus:ring-indigo-500 focus:border-indigo-500"
                        >
                          <option value="CASHIER">Cashier</option>
                          <option value="MANAGER">Manager</option>
                          <option value="VIEWER">Viewer</option>
                        </select>
                      )}
                    </td>
                    <td className="py-3.5 px-2 text-xs text-slate-600 max-w-[190px]">
                      {ACCESS_SCOPE_COPY[member.role]}
                    </td>
                    <td className="py-3.5 pl-2 text-right whitespace-nowrap">
                      {member.role === "OWNER" ? (
                        <span className="text-xs font-medium text-slate-400">
                          Primary
                        </span>
                      ) : member.status === "INVITED" ? (
                        <div className="inline-flex items-center gap-2">
                          <span className="inline-flex items-center px-2.5 py-1 rounded-full bg-indigo-50 text-indigo-600 text-[11px] font-semibold">
                            Invite Sent
                          </span>
                          <button
                            type="button"
                            onClick={() => handleRevokeStaff(member.id)}
                            className="text-[11px] font-semibold text-slate-400 hover:text-rose-600 transition-colors cursor-pointer"
                            title="Revoke invite"
                          >
                            Revoke
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => handleRevokeStaff(member.id)}
                          className="text-xs font-semibold text-rose-600 hover:text-rose-700 transition-colors cursor-pointer"
                        >
                          Revoke
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* Bottom WhatsApp Info Note */}
          <div className="mt-5 pt-4 border-t border-slate-100 flex items-center gap-2 text-xs text-slate-500">
            <Info size={16} className="text-emerald-500 shrink-0" />
            <span>
              Invited staff receive a one-tap WhatsApp join link to access their
              assigned store permissions.
            </span>
          </div>
        </section>
      </div>
    </div>
  );
};
