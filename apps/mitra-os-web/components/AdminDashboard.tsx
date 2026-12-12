import React, { useState, useEffect, useMemo, useCallback } from "react";
import {
  ShieldCheck,
  RefreshCw,
  IndianRupee,
  Store,
  TrendingUp,
  UserMinus,
  Search,
  AlertCircle,
  Inbox,
} from "lucide-react";
import {
  subscribeGlobalMetrics,
  subscribePlatformShops,
  isPermissionDeniedError,
  formatInr,
  formatCompactInr,
  formatPaidTill,
  formatPlanLabel,
  formatShopStatusLabel,
  normalizeConversionPercent,
  deriveDeliveryOpsStatus,
  computeDeliveryHandoffCounts,
  computeMrrByPlan,
  type GlobalMetrics,
  type Shop,
  type DeliveryOpsTone,
} from "../services/adminAdapter";
import { ErrorBanner } from "./ui/ErrorBanner";
import { SkeletonCard } from "./ui/SkeletonCard";

type ShopFilterTab = "all" | "active" | "trial" | "delivery";

const DELIVERY_PILL_STYLES: Record<DeliveryOpsTone, { badge: string; dot: string }> = {
  success: {
    badge: "bg-emerald-50 text-emerald-800 border border-emerald-200/70",
    dot: "bg-emerald-600",
  },
  primary: {
    badge: "bg-indigo-50 text-indigo-700 border border-indigo-200/70",
    dot: "bg-indigo-600",
  },
  warning: {
    badge: "bg-amber-50 text-amber-800 border border-amber-200/70",
    dot: "bg-amber-600",
  },
  neutral: {
    badge: "bg-slate-100 text-slate-600 border border-slate-200/70",
    dot: "bg-slate-400",
  },
};

function getShopStatusStyles(status?: string): { badge: string; dot: string } {
  const normalized = (status || "trial").toLowerCase();
  if (normalized === "active") {
    return {
      badge: "bg-emerald-100/80 text-emerald-800",
      dot: "bg-emerald-600",
    };
  }
  if (normalized === "trial") {
    return {
      badge: "bg-amber-100/80 text-amber-800",
      dot: "bg-amber-600",
    };
  }
  return {
    badge: "bg-rose-100/80 text-rose-800",
    dot: "bg-rose-600",
  };
}

export const AdminDashboard: React.FC = () => {
  const [shops, setShops] = useState<Shop[]>([]);
  const [metrics, setMetrics] = useState<GlobalMetrics | null>(null);
  const [shopsLoaded, setShopsLoaded] = useState(false);
  const [metricsLoaded, setMetricsLoaded] = useState(false);
  const [error, setError] = useState<(Error & { code?: string }) | null>(null);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [refreshToken, setRefreshToken] = useState(0);
  const [activeTab, setActiveTab] = useState<ShopFilterTab>("all");
  const [searchTerm, setSearchTerm] = useState("");

  useEffect(() => {
    setIsRefreshing(true);

    const unsubscribeMetrics = subscribeGlobalMetrics(
      (data) => {
        setMetrics(data);
        setMetricsLoaded(true);
        setIsRefreshing(false);
      },
      (err) => {
        console.error("Failed to subscribe to metrics/global:", err);
        setError(err);
        setMetrics(null);
        setMetricsLoaded(true);
        setIsRefreshing(false);
      },
    );

    const unsubscribeShops = subscribePlatformShops(
      (list) => {
        setShops(list);
        setShopsLoaded(true);
        setError(null);
        setIsRefreshing(false);
      },
      (err) => {
        console.error("Failed to subscribe to shops:", err);
        setError(err);
        setShops([]);
        setShopsLoaded(true);
        setIsRefreshing(false);
      },
    );

    return () => {
      unsubscribeMetrics();
      unsubscribeShops();
    };
  }, [refreshToken]);

  const loading = !shopsLoaded && !metricsLoaded;
  const permissionDenied = isPermissionDeniedError(error);

  const handleRefresh = useCallback(() => {
    setError(null);
    setRefreshToken((token) => token + 1);
  }, []);

  const conversionPercent = useMemo(
    () => normalizeConversionPercent(metrics?.trialToPaidConversionRate ?? 0),
    [metrics],
  );

  const handoffCounts = useMemo(
    () => computeDeliveryHandoffCounts(shops),
    [shops],
  );

  const mrrByPlan = useMemo(() => computeMrrByPlan(shops), [shops]);

  const totalPlanMrr = useMemo(
    () => mrrByPlan.reduce((acc, item) => acc + item.mrr, 0),
    [mrrByPlan],
  );

  const liveMrr = metrics ? metrics.mrr : totalPlanMrr;
  const activeSubscriptions = metrics
    ? metrics.activeSubscriptions
    : shops.filter((s) => (s.status || "").toLowerCase() === "active").length;
  const activeTrials = metrics
    ? metrics.activeTrials
    : shops.filter((s) => (s.status || "").toLowerCase() === "trial").length;
  const churnedShops = metrics
    ? metrics.churnedShops
    : shops.filter((s) => {
        const st = (s.status || "").toLowerCase();
        return st === "suspended" || st === "cancelled";
      }).length;

  const filteredShops = useMemo(() => {
    const queryText = searchTerm.trim().toLowerCase();
    return shops.filter((shop) => {
      const status = (shop.status || "trial").toLowerCase();
      const deliveryPill = deriveDeliveryOpsStatus(shop);

      let matchesTab = true;
      if (activeTab === "active") {
        matchesTab = status === "active";
      } else if (activeTab === "trial") {
        matchesTab = status === "trial";
      } else if (activeTab === "delivery") {
        matchesTab =
          deliveryPill.category === "qa" || deliveryPill.category === "pending";
      }

      if (!matchesTab) return false;
      if (!queryText) return true;

      const haystack = [
        shop.name,
        shop.whatsapp,
        shop.phone,
        shop.plan,
        shop.status,
        deliveryPill.label,
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();

      return haystack.includes(queryText);
    });
  }, [shops, activeTab, searchTerm]);

  if (loading) {
    return (
      <div
        className="min-h-screen bg-[#f8f9ff] p-6 space-y-6 max-w-[1440px] mx-auto"
        aria-busy="true"
        aria-label="Loading Admin Dashboard"
      >
        <div className="flex items-center justify-between animate-pulse">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-slate-200" />
            <div className="space-y-2">
              <div className="h-5 w-36 rounded-lg bg-slate-200" />
              <div className="h-3.5 w-48 rounded-lg bg-slate-100" />
            </div>
          </div>
          <div className="h-10 w-36 rounded-lg bg-slate-200" />
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5">
          <SkeletonCard variant="stat" />
          <SkeletonCard variant="stat" />
          <SkeletonCard variant="stat" />
          <SkeletonCard variant="stat" />
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          <SkeletonCard variant="table" rows={5} className="lg:col-span-8" />
          <SkeletonCard variant="panel" className="lg:col-span-4" />
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#f8f9ff] text-slate-900">
      {/* Top Header Bar */}
      <header className="sticky top-0 z-20 bg-white border-b border-slate-200/80 shadow-xs">
        <div className="max-w-[1440px] mx-auto px-6 py-3.5 flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-indigo-600 text-white flex items-center justify-center shrink-0 shadow-xs">
              <ShieldCheck size={22} aria-hidden="true" />
            </div>
            <div>
              <h1 className="text-lg font-bold text-slate-900 tracking-tight leading-tight">
                Super Admin
              </h1>
              <p className="text-xs text-slate-500">
                DukaanMitra Platform Overview
              </p>
            </div>
          </div>

          <div className="flex items-center gap-3">
            <div
              className={`inline-flex items-center gap-2 px-3 py-1.5 rounded-full text-xs font-semibold border ${
                permissionDenied
                  ? "bg-rose-50 border-rose-200 text-rose-700"
                  : "bg-emerald-50 border-emerald-200 text-emerald-800"
              }`}
            >
              <span
                className={`w-2 h-2 rounded-full ${
                  permissionDenied ? "bg-rose-500" : "bg-emerald-600 animate-pulse"
                }`}
              />
              <span>
                {permissionDenied ? "Access Restricted" : "Live Firestore Sync"}
              </span>
            </div>

            <button
              type="button"
              onClick={handleRefresh}
              disabled={isRefreshing}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-indigo-600 text-white text-sm font-semibold hover:bg-indigo-700 transition-colors cursor-pointer disabled:opacity-60"
            >
              <RefreshCw
                size={16}
                className={isRefreshing ? "animate-spin" : ""}
                aria-hidden="true"
              />
              <span>Refresh Metrics</span>
            </button>
          </div>
        </div>
      </header>

      {/* Main Dashboard Canvas */}
      <main className="max-w-[1440px] mx-auto p-6 space-y-5">
        {error && (
          <ErrorBanner
            title={
              permissionDenied
                ? "Super Admin access required"
                : "Unable to sync live platform data"
            }
            message={
              permissionDenied
                ? "Permission denied while reading Firestore shops or metrics/global. Sign in with an authorized super_admin or franchise_admin account."
                : error.message ||
                  "We could not connect to Firestore to load shops and global metrics."
            }
            onRetry={handleRefresh}
            retryLabel="Retry Sync"
            isRetrying={isRefreshing}
          />
        )}

        {!error && metricsLoaded && metrics === null && (
          <div
            role="status"
            className="rounded-xl border border-amber-200 bg-amber-50/80 px-4 py-3 flex items-center gap-3 text-xs text-amber-900"
          >
            <AlertCircle size={16} className="text-amber-600 shrink-0" aria-hidden="true" />
            <span>
              Global metrics document (<code>metrics/global</code>) is not yet populated in Firestore. KPI cards reflect live shop counts until the backend metrics aggregator publishes a snapshot.
            </span>
          </div>
        )}

        {/* Summary Strip (4 Live KPI Cards) */}
        <section
          aria-label="Platform KPIs"
          className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5"
        >
          {/* KPI 1: Live MRR */}
          <div className="bg-white border border-slate-200/80 rounded-xl p-5 flex flex-col justify-between shadow-2xs">
            <div className="flex items-center justify-between mb-2">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                Live MRR
              </span>
              <IndianRupee size={18} className="text-indigo-600" aria-hidden="true" />
            </div>
            <div className="text-[28px] leading-[34px] font-bold text-slate-900 tabular-nums tracking-tight">
              {formatInr(liveMrr)}
            </div>
            <div className="text-xs text-slate-500 mt-1">
              from {activeSubscriptions} paid shops
            </div>
          </div>

          {/* KPI 2: Active Subscriptions */}
          <div className="bg-white border border-slate-200/80 rounded-xl p-5 flex flex-col justify-between shadow-2xs">
            <div className="flex items-center justify-between mb-2">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                Active Subscriptions
              </span>
              <Store size={18} className="text-indigo-600" aria-hidden="true" />
            </div>
            <div className="text-[28px] leading-[34px] font-bold text-slate-900 tabular-nums tracking-tight">
              {activeSubscriptions}
            </div>
            <div className="text-xs text-slate-500 mt-1">
              {activeTrials} active trials
            </div>
          </div>

          {/* KPI 3: Trial-to-Paid Conversion */}
          <div className="bg-white border border-slate-200/80 rounded-xl p-5 flex flex-col justify-between shadow-2xs">
            <div className="flex items-center justify-between mb-2">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                Trial-to-Paid Conversion
              </span>
              <TrendingUp size={18} className="text-emerald-700" aria-hidden="true" />
            </div>
            <div className="text-[28px] leading-[34px] font-bold text-emerald-700 tabular-nums tracking-tight">
              {conversionPercent.toFixed(1)}%
            </div>
            <div className="text-xs text-slate-500 mt-1">
              Rolling 30-day cohort
            </div>
          </div>

          {/* KPI 4: Churned Shops */}
          <div className="bg-white border border-slate-200/80 rounded-xl p-5 flex flex-col justify-between shadow-2xs">
            <div className="flex items-center justify-between mb-2">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                Churned Shops
              </span>
              <UserMinus size={18} className="text-rose-600" aria-hidden="true" />
            </div>
            <div className="text-[28px] leading-[34px] font-bold text-rose-600 tabular-nums tracking-tight">
              {churnedShops}
            </div>
            <div className="text-xs text-slate-500 mt-1">last 30 days</div>
          </div>
        </section>

        {/* Main Two-Column Workspace */}
        <section className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
          {/* Left Column (Two-Thirds Width): Platform Shops */}
          <div className="lg:col-span-8 bg-white border border-slate-200/80 rounded-xl overflow-hidden shadow-2xs">
            <div className="p-5 border-b border-slate-200/70 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div>
                <h2 className="text-lg font-semibold text-slate-900">
                  Platform Shops
                </h2>
              </div>

              <div className="flex flex-wrap items-center gap-3">
                {/* Filter Tabs */}
                <div
                  role="tablist"
                  aria-label="Filter platform shops"
                  className="inline-flex items-center bg-slate-100/90 p-1 rounded-lg border border-slate-200/70"
                >
                  {(
                    [
                      { id: "all", label: "All Shops" },
                      { id: "active", label: "Active" },
                      { id: "trial", label: "Trial" },
                      { id: "delivery", label: "Delivery Ops" },
                    ] as const
                  ).map((tab) => {
                    const selected = activeTab === tab.id;
                    return (
                      <button
                        key={tab.id}
                        role="tab"
                        aria-selected={selected}
                        type="button"
                        onClick={() => setActiveTab(tab.id)}
                        className={`px-3 py-1.5 rounded-md text-xs font-semibold transition-all cursor-pointer ${
                          selected
                            ? "bg-white text-indigo-700 shadow-xs"
                            : "text-slate-600 hover:text-slate-900"
                        }`}
                      >
                        {tab.label}
                      </button>
                    );
                  })}
                </div>

                {/* Search Input */}
                <div className="relative">
                  <Search
                    size={16}
                    className="text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                    aria-hidden="true"
                  />
                  <input
                    type="text"
                    value={searchTerm}
                    onChange={(e) => setSearchTerm(e.target.value)}
                    placeholder="Search shops or WhatsApp..."
                    aria-label="Search shops or WhatsApp"
                    className="pl-9 pr-3 py-1.5 w-56 rounded-lg bg-white border border-slate-200 text-xs text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20"
                  />
                </div>
              </div>
            </div>

            {/* Data Table */}
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="bg-slate-50/90 border-b border-slate-200/70">
                    <th className="px-4 py-3 text-[11px] font-semibold text-slate-500 uppercase tracking-wider">
                      Shop Name
                    </th>
                    <th className="px-4 py-3 text-[11px] font-semibold text-slate-500 uppercase tracking-wider">
                      Plan
                    </th>
                    <th className="px-4 py-3 text-[11px] font-semibold text-slate-500 uppercase tracking-wider">
                      MRR
                    </th>
                    <th className="px-4 py-3 text-[11px] font-semibold text-slate-500 uppercase tracking-wider">
                      Paid Till
                    </th>
                    <th className="px-4 py-3 text-[11px] font-semibold text-slate-500 uppercase tracking-wider">
                      Delivery Ops
                    </th>
                    <th className="px-4 py-3 text-[11px] font-semibold text-slate-500 uppercase tracking-wider">
                      Status
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200/60">
                  {filteredShops.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="px-6 py-12 text-center">
                        <div className="flex flex-col items-center justify-center gap-2 text-slate-500">
                          <Inbox size={24} className="text-slate-400" aria-hidden="true" />
                          <p className="text-sm font-semibold text-slate-700">
                            {permissionDenied
                              ? "Platform shops are hidden until Super Admin access is granted."
                              : shops.length === 0
                                ? "No platform shops found in Firestore."
                                : "No shops match the current filter."}
                          </p>
                          <p className="text-xs text-slate-500 max-w-md">
                            {permissionDenied
                              ? "Firestore security rules restrict shops and metrics/global to super_admin and franchise_admin roles."
                              : shops.length === 0
                                ? "Live merchant records will appear here automatically once shops are onboarded."
                                : "Try switching filter tabs or clearing your search query."}
                          </p>
                        </div>
                      </td>
                    </tr>
                  ) : (
                    filteredShops.map((shop) => {
                      const deliveryPill = deriveDeliveryOpsStatus(shop);
                      const deliveryStyle = DELIVERY_PILL_STYLES[deliveryPill.tone];
                      const statusStyle = getShopStatusStyles(shop.status);
                      return (
                        <tr
                          key={shop.id}
                          className="hover:bg-slate-50/70 transition-colors"
                        >
                          <td className="px-4 py-3.5">
                            <div className="text-sm font-semibold text-slate-900">
                              {shop.name}
                            </div>
                            {(shop.whatsapp || shop.phone) && (
                              <div className="text-xs text-slate-500 tabular-nums">
                                {shop.whatsapp || shop.phone}
                              </div>
                            )}
                          </td>
                          <td className="px-4 py-3.5 text-sm text-slate-600">
                            {formatPlanLabel(shop.plan)}
                          </td>
                          <td className="px-4 py-3.5 text-sm font-semibold text-slate-900 tabular-nums">
                            {formatInr(shop.mrr ?? 0)}
                          </td>
                          <td className="px-4 py-3.5 text-sm text-slate-600 tabular-nums whitespace-nowrap">
                            {formatPaidTill(shop.paid_till)}
                          </td>
                          <td className="px-4 py-3.5">
                            <span
                              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold whitespace-nowrap ${deliveryStyle.badge}`}
                            >
                              <span
                                className={`w-1.5 h-1.5 rounded-full ${deliveryStyle.dot}`}
                              />
                              {deliveryPill.label}
                            </span>
                          </td>
                          <td className="px-4 py-3.5">
                            <span
                              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold whitespace-nowrap ${statusStyle.badge}`}
                            >
                              <span
                                className={`w-1.5 h-1.5 rounded-full ${statusStyle.dot}`}
                              />
                              {formatShopStatusLabel(shop.status)}
                            </span>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {/* Right Column (One-Third Width): Subscription & Delivery Insights */}
          <aside className="lg:col-span-4 bg-white border border-slate-200/80 rounded-xl p-5 space-y-6 shadow-2xs">
            <div>
              <h2 className="text-lg font-semibold text-slate-900">
                Subscription &amp; Delivery Insights
              </h2>
            </div>

            {/* Trial-to-Paid Progress Bar */}
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-slate-500">
                  Trial-to-Paid Conversion
                </span>
                <span className="text-sm font-semibold text-emerald-700 tabular-nums">
                  {conversionPercent.toFixed(1)}%
                </span>
              </div>
              <div className="w-full h-2.5 rounded-full bg-slate-100 overflow-hidden">
                <div
                  className="h-full rounded-full bg-emerald-600 transition-all duration-300"
                  style={{ width: `${conversionPercent}%` }}
                />
              </div>
              <p className="text-xs text-slate-500">
                {activeTrials} active trials currently in onboarding
              </p>
            </div>

            {/* Delivery Ops Handoff Summary Breakdown */}
            <div className="space-y-3 pt-4 border-t border-slate-200/70">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                Delivery Ops Handoff
              </div>
              <div className="space-y-2.5">
                <div className="flex items-center justify-between p-2.5 rounded-lg bg-slate-50">
                  <div className="flex items-center gap-2.5">
                    <span className="w-2 h-2 rounded-full bg-emerald-600" />
                    <span className="text-sm text-slate-800">ONDC Active</span>
                  </div>
                  <span
                    data-testid="handoff-ondc-count"
                    className="text-sm font-semibold text-slate-900 tabular-nums"
                  >
                    {handoffCounts.ondcActive}
                  </span>
                </div>
                <div className="flex items-center justify-between p-2.5 rounded-lg bg-slate-50">
                  <div className="flex items-center gap-2.5">
                    <span className="w-2 h-2 rounded-full bg-amber-600" />
                    <span className="text-sm text-slate-800">
                      Website Briefs in QA
                    </span>
                  </div>
                  <span
                    data-testid="handoff-qa-count"
                    className="text-sm font-semibold text-slate-900 tabular-nums"
                  >
                    {handoffCounts.websiteBriefsInQa}
                  </span>
                </div>
                <div className="flex items-center justify-between p-2.5 rounded-lg bg-slate-50">
                  <div className="flex items-center gap-2.5">
                    <span className="w-2 h-2 rounded-full bg-indigo-600" />
                    <span className="text-sm text-slate-800">
                      Pending Approvals
                    </span>
                  </div>
                  <span
                    data-testid="handoff-pending-count"
                    className="text-sm font-semibold text-slate-900 tabular-nums"
                  >
                    {handoffCounts.pendingApprovals}
                  </span>
                </div>
              </div>
            </div>

            {/* Compact Vertical Bar Chart: MRR by Plan */}
            <div className="space-y-3 pt-4 border-t border-slate-200/70">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                  MRR by Plan
                </span>
                <span className="text-xs text-slate-500 tabular-nums">
                  Total {formatInr(totalPlanMrr)}
                </span>
              </div>
              <div className="grid grid-cols-3 gap-4 items-end h-36 pt-4 px-2">
                {mrrByPlan.map((item) => {
                  const barColor =
                    item.key === "basic"
                      ? "bg-indigo-200"
                      : item.key === "pro"
                        ? "bg-indigo-600"
                        : "bg-indigo-800";
                  return (
                    <div
                      key={item.key}
                      className="flex flex-col items-center gap-2 h-full justify-end"
                    >
                      <span className="text-xs font-semibold text-slate-700 tabular-nums">
                        {formatCompactInr(item.mrr)}
                      </span>
                      <div
                        className={`w-full max-w-[44px] rounded-t-lg transition-all duration-300 ${barColor}`}
                        style={{ height: `${item.heightPercent}%` }}
                      />
                      <span className="text-xs font-semibold text-slate-800">
                        {item.plan}
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>
          </aside>
        </section>
      </main>
    </div>
  );
};
