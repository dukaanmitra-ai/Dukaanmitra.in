import React, { useState, useEffect, useMemo, useCallback, useRef } from "react";
import { db } from "../firebase";
import {
  collection,
  getDocs,
  query,
  orderBy,
  limit,
  startAfter,
  getAggregateFromServer,
  count,
  sum,
  type QueryDocumentSnapshot,
  type DocumentData,
} from "firebase/firestore";
import {
  LayoutDashboard,
  Store,
  TrendingUp,
  Search,
  MoreVertical,
  ShieldCheck,
  IndianRupee,
  AlertCircle,
  Clock,
  ChevronLeft,
  ChevronRight,
  RefreshCw,
} from "lucide-react";
import { BarChart, Bar, Tooltip, ResponsiveContainer, XAxis } from "recharts";
import { Button } from "./ui/Button";
import { Card } from "./ui/Card";
import { Input } from "./ui/Input";
import { StatWidget } from "./ui/StatWidget";

const PAGE_SIZE = 50;

interface StoreData {
  id: string;
  name: string;
  ownerUid?: string;
  whatsappNumber?: string;
  planTier?: string;
  monthlyFee?: number;
  subscriptionStatus?: string;
  totalSales: number;
  totalUdhaar: number;
  createdAt?: { toMillis?: () => number } | string | null;
}

interface MrrSnapshot {
  snapshot_date: string;
  total_mrr_inr: number;
  active_paid_subscriptions: number;
  active_free_subscriptions: number;
  total_businesses: number;
  pending_approvals: number;
}

interface MrrSummaryResponse {
  total_mrr_inr: number;
  currency: string;
  active_paid_subscriptions: number;
  active_free_subscriptions: number;
  total_active_subscriptions: number;
  total_businesses: number;
  pending_approvals: number;
  mrr_growth_pct: number | null;
  paid_conversion_pct: number;
  snapshots: MrrSnapshot[];
  stores: Array<{
    id: string;
    name: string;
    kind: string;
    plan_tier: string;
    subscription_status: string;
    monthly_fee: number;
    total_sales: number;
    total_udhaar: number;
    created_at: string;
  }>;
}

interface PlatformKpis {
  totalStores: number;
  totalSales: number;
  totalUdhaar: number;
}

export const AdminDashboard: React.FC = () => {
  const [firestoreStores, setFirestoreStores] = useState<StoreData[]>([]);
  const [mrrSummary, setMrrSummary] = useState<MrrSummaryResponse | null>(null);
  const [mrrError, setMrrError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [isPageLoading, setIsPageLoading] = useState(false);
  const [searchTerm, setSearchTerm] = useState("");
  const [kpis, setKpis] = useState<PlatformKpis>({
    totalStores: 0,
    totalSales: 0,
    totalUdhaar: 0,
  });
  const [cursorStack, setCursorStack] = useState<
    QueryDocumentSnapshot<DocumentData>[]
  >([]);
  const [hasNextPage, setHasNextPage] = useState(false);
  const [refreshToken, setRefreshToken] = useState(0);

  const lastVisibleDocRef = useRef<QueryDocumentSnapshot<DocumentData> | null>(
    null,
  );
  const firestoreLoadedRef = useRef(false);
  const apiLoadedRef = useRef(false);

  // Fetch live MRR summary from Core Brain API
  useEffect(() => {
    let cancelled = false;

    const fetchMrrSummary = async () => {
      try {
        const res = await fetch("/api/v1/core-brain/mrr/summary", {
          method: "GET",
          headers: {
            "Content-Type": "application/json",
            "X-User-Role": "super_admin",
          },
        });
        if (!res.ok) {
          const body = await res.json().catch(() => ({}));
          throw new Error(body.detail || body.error || `HTTP ${res.status}`);
        }
        const data = (await res.json()) as MrrSummaryResponse;
        if (!cancelled) {
          setMrrSummary(data);
          setMrrError(null);
        }
      } catch (err: unknown) {
        if (!cancelled) {
          setMrrError(
            err instanceof Error
              ? err.message
              : "Failed to fetch live MRR metrics",
          );
        }
      } finally {
        apiLoadedRef.current = true;
        if (!cancelled && firestoreLoadedRef.current) {
          setLoading(false);
        }
      }
    };

    fetchMrrSummary();

    return () => {
      cancelled = true;
    };
  }, [refreshToken]);

  // Fetch server-side platform KPIs without downloading the full stores collection
  useEffect(() => {
    let cancelled = false;
    const storesRef = collection(db, "stores");

    getAggregateFromServer(storesRef, {
      totalStores: count(),
      totalSales: sum("totalSales"),
      totalUdhaar: sum("totalUdhaar"),
    })
      .then((aggregateSnapshot) => {
        if (cancelled) return;
        const data = aggregateSnapshot.data();
        setKpis({
          totalStores: Number(data.totalStores ?? 0),
          totalSales: Number(data.totalSales ?? 0),
          totalUdhaar: Number(data.totalUdhaar ?? 0),
        });
      })
      .catch((error) => {
        if (cancelled) return;
        console.error("Failed to fetch platform KPI aggregations:", error);
      });

    return () => {
      cancelled = true;
    };
  }, [refreshToken]);

  // Fetch cursor-paginated stores ordered by createdAt desc
  useEffect(() => {
    let cancelled = false;
    setIsPageLoading(true);

    const storesRef = collection(db, "stores");
    const activeCursor =
      cursorStack.length > 0 ? cursorStack[cursorStack.length - 1] : null;
    const q = activeCursor
      ? query(
          storesRef,
          orderBy("createdAt", "desc"),
          startAfter(activeCursor),
          limit(PAGE_SIZE),
        )
      : query(storesRef, orderBy("createdAt", "desc"), limit(PAGE_SIZE));

    getDocs(q)
      .then((snapshot) => {
        if (cancelled) return;
        const storesList = snapshot.docs.map(
          (doc) => ({ id: doc.id, ...doc.data() }) as StoreData,
        );

        setFirestoreStores(storesList);
        setHasNextPage(snapshot.docs.length === PAGE_SIZE);
        lastVisibleDocRef.current =
          snapshot.docs.length > 0
            ? snapshot.docs[snapshot.docs.length - 1]
            : null;
        firestoreLoadedRef.current = true;
        if (apiLoadedRef.current) {
          setLoading(false);
        }
        setIsPageLoading(false);
      })
      .catch((error) => {
        if (cancelled) return;
        console.error("Failed to fetch stores page:", error);
        setFirestoreStores([]);
        setHasNextPage(false);
        lastVisibleDocRef.current = null;
        firestoreLoadedRef.current = true;
        if (apiLoadedRef.current) {
          setLoading(false);
        }
        setIsPageLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [cursorStack, refreshToken]);

  const hasPrevPage = cursorStack.length > 0;

  const handleNextPage = useCallback(() => {
    const cursor = lastVisibleDocRef.current;
    if (!hasNextPage || isPageLoading || !cursor) return;
    setCursorStack((prev) => [...prev, cursor]);
  }, [hasNextPage, isPageLoading]);

  const handlePrevPage = useCallback(() => {
    if (isPageLoading) return;
    setCursorStack((prev) => (prev.length > 0 ? prev.slice(0, -1) : prev));
  }, [isPageLoading]);

  const handleRefresh = useCallback(() => {
    if (isPageLoading) return;
    setRefreshToken((token) => token + 1);
  }, [isPageLoading]);

  const backendStores = useMemo<StoreData[]>(
    () =>
      (mrrSummary?.stores || []).map((s) => ({
        id: s.id,
        name: s.name,
        whatsappNumber: s.kind,
        planTier: s.plan_tier,
        monthlyFee: s.monthly_fee,
        subscriptionStatus: s.subscription_status,
        totalSales: s.total_sales || 0,
        totalUdhaar: s.total_udhaar || 0,
        createdAt: s.created_at,
      })),
    [mrrSummary],
  );

  const stores = useMemo<StoreData[]>(
    () => (firestoreStores.length > 0 ? firestoreStores : backendStores),
    [firestoreStores, backendStores],
  );

  const fallbackTotalSales = useMemo(
    () => stores.reduce((acc, s) => acc + (s.totalSales || 0), 0),
    [stores],
  );
  const fallbackTotalUdhaar = useMemo(
    () => stores.reduce((acc, s) => acc + (s.totalUdhaar || 0), 0),
    [stores],
  );
  const displayTotalStores =
    kpis.totalStores > 0
      ? kpis.totalStores
      : (mrrSummary?.total_businesses ?? stores.length);
  const displayTotalSales =
    kpis.totalSales > 0 ? kpis.totalSales : fallbackTotalSales;
  const displayTotalUdhaar =
    kpis.totalUdhaar > 0 ? kpis.totalUdhaar : fallbackTotalUdhaar;

  const totalMrr = mrrSummary?.total_mrr_inr ?? 0;
  const mrrGrowthPct = mrrSummary?.mrr_growth_pct ?? null;
  const paidConversionPct = mrrSummary?.paid_conversion_pct ?? 0;
  const pendingApprovals = mrrSummary?.pending_approvals ?? 0;

  const filteredStores = useMemo(
    () =>
      stores.filter((s) => {
        const term = searchTerm.toLowerCase();
        return (
          (s.name || "").toLowerCase().includes(term) ||
          (s.whatsappNumber || "").toLowerCase().includes(term) ||
          (s.planTier || "").toLowerCase().includes(term)
        );
      }),
    [stores, searchTerm],
  );

  const hasMrrSnapshots = (mrrSummary?.snapshots?.length || 0) > 0;

  const chartData = useMemo(
    () =>
      hasMrrSnapshots
        ? mrrSummary!.snapshots.slice(-7).map((snap) => ({
            name: snap.snapshot_date.slice(5),
            mrr: snap.total_mrr_inr,
            paid: snap.active_paid_subscriptions,
          }))
        : stores.slice(0, 5).map((s) => ({
            name: s.name,
            sales: s.totalSales || 0,
            udhaar: s.totalUdhaar || 0,
          })),
    [hasMrrSnapshots, mrrSummary, stores],
  );

  const mrrGrowthBarWidth =
    mrrGrowthPct !== null
      ? Math.max(0, Math.min(100, Math.round(Math.abs(mrrGrowthPct))))
      : 0;
  const paidConversionBarWidth = Math.max(
    0,
    Math.min(100, Math.round(paidConversionPct)),
  );
  if (loading)
    return (
      <div className="p-8 text-center text-gray-500">
        Loading Admin Dashboard...
      </div>
    );

  return (
    <div className="p-8 space-y-10 max-w-7xl mx-auto">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-4">
          <div className="w-12 h-12 bg-indigo-600 text-white rounded-2xl flex items-center justify-center shadow-lg shadow-indigo-200">
            <ShieldCheck size={28} />
          </div>
          <div>
            <h1 className="text-3xl font-black text-gray-900 tracking-tight">
              Super Admin
            </h1>
            <p className="text-gray-500 font-medium">
              DukaanMitra Platform Overview &amp; Live MRR Rollups
            </p>
          </div>
        </div>
        <div className="flex items-center gap-3">
          {pendingApprovals > 0 && (
            <div className="flex items-center gap-2 bg-amber-50 text-amber-700 px-4 py-2 rounded-2xl border border-amber-200 text-xs font-black uppercase tracking-wider">
              <Clock size={16} />
              {pendingApprovals} Pending Approval{pendingApprovals > 1 ? "s" : ""}
            </div>
          )}
          <div className="flex items-center gap-3 bg-white p-2 rounded-2xl shadow-sm border border-gray-100">
            <div className="w-10 h-10 bg-indigo-50 text-indigo-600 rounded-xl flex items-center justify-center">
              <LayoutDashboard size={20} />
            </div>
            <span className="font-bold text-gray-700 pr-4">Dashboard</span>
          </div>
        </div>
      </div>

      {mrrError && (
        <div
          role="alert"
          className="flex items-center gap-3 p-4 rounded-2xl bg-rose-50 border border-rose-200 text-rose-700 text-sm font-semibold"
        >
          <AlertCircle size={18} className="shrink-0" />
          <span>Live MRR telemetry unavailable: {mrrError}</span>
        </div>
      )}

      {/* Stats Grid */}
      <div className="grid grid-cols-1 md:grid-cols-4 gap-6">
        <StatWidget
          label="Monthly Recurring Revenue"
          value={`₹${totalMrr.toLocaleString("en-IN")}`}
          icon={<IndianRupee size={24} />}
          color="emerald"
          trend={
            mrrGrowthPct !== null
              ? { value: Math.abs(mrrGrowthPct), isUp: mrrGrowthPct >= 0 }
              : undefined
          }
        />
        <StatWidget
          label="Total Stores"
          value={displayTotalStores}
          icon={<Store size={24} />}
          color="indigo"
        />
        <StatWidget
          label="Platform Sales"
          value={`₹${displayTotalSales.toLocaleString()}`}
          icon={<TrendingUp size={24} />}
          color="amber"
        />
        <StatWidget
          label="Active Udhaar"
          value={`₹${displayTotalUdhaar.toLocaleString()}`}
          icon={<IndianRupee size={24} />}
          color="rose"
        />
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-10">
        {/* Stores List */}
        <Card className="lg:col-span-2 p-0 flex flex-col overflow-hidden">
          <Card.Header className="flex-row items-center justify-between p-8 border-b border-slate-50 bg-slate-50/50">
            <Card.Title>Active Stores</Card.Title>
            <div className="w-72">
              <Input
                placeholder="Search stores..."
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                leftIcon={<Search size={18} />}
                className="bg-white border-2 border-slate-100"
              />
            </div>
          </Card.Header>
          <div className="overflow-x-auto flex-1">
            {stores.length === 0 ? (
              <div
                data-testid="empty-stores-state"
                className="p-16 text-center space-y-3"
              >
                <div className="w-14 h-14 mx-auto rounded-2xl bg-slate-100 text-slate-400 flex items-center justify-center">
                  <Store size={28} />
                </div>
                <h3 className="text-lg font-black text-slate-900">
                  No stores onboarded yet
                </h3>
                <p className="text-sm text-slate-500 max-w-md mx-auto">
                  Live store metrics and subscription tiers will appear here
                  automatically once merchants complete onboarding or payment
                  verification.
                </p>
              </div>
            ) : filteredStores.length === 0 ? (
              <div className="p-12 text-center text-sm text-slate-500 font-medium">
                No stores match &ldquo;{searchTerm}&rdquo;.
              </div>
            ) : (
              <div className="overflow-x-auto pb-4">
                <table className="w-full text-left">
                  <thead>
                    <tr className="bg-slate-50/50 text-[10px] font-black text-slate-400 uppercase tracking-[0.2em] italic">
                      <th className="px-8 py-5">Store Name</th>
                      <th className="px-8 py-5">Plan / Contact</th>
                      <th className="px-8 py-5 text-right">Sales</th>
                      <th className="px-8 py-5 text-right">Udhaar</th>
                      <th className="px-8 py-5">Status</th>
                      <th className="px-8 py-5"></th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-50">
                    {filteredStores.map((s) => (
                      <tr
                        key={s.id}
                        className="hover:bg-slate-50/50 transition-colors group"
                      >
                        <td className="px-8 py-6">
                          <div className="flex items-center gap-4">
                            <div className="w-12 h-12 bg-indigo-100 text-indigo-600 rounded-2xl flex items-center justify-center font-black text-xl shadow-inner italic">
                              {s.name?.[0] || "S"}
                            </div>
                            <span className="font-black text-slate-900 italic tracking-tight">
                              {s.name}
                            </span>
                          </div>
                        </td>
                        <td className="px-8 py-6 text-sm text-slate-500 font-bold italic opacity-80">
                          {s.planTier
                            ? `${s.planTier} (₹${(s.monthlyFee || 0).toLocaleString("en-IN")}/mo)`
                            : s.whatsappNumber || "—"}
                        </td>
                        <td className="px-8 py-6 text-right">
                          <span className="text-sm font-black text-slate-900 italic tracking-tighter">
                            ₹{(s.totalSales || 0).toLocaleString()}
                          </span>
                        </td>
                        <td className="px-8 py-6 text-right">
                          <span className="text-sm font-black text-rose-600 italic tracking-tighter">
                            ₹{(s.totalUdhaar || 0).toLocaleString()}
                          </span>
                        </td>
                        <td className="px-8 py-6">
                          <span className="px-3 py-1 bg-emerald-100 text-emerald-600 rounded-full text-[10px] font-black uppercase tracking-widest leading-none">
                            {s.subscriptionStatus || "Active"}
                          </span>
                        </td>
                        <td className="px-8 py-6 text-right">
                          <Button
                            variant="ghost"
                            size="icon"
                            className="h-10 w-10"
                          >
                            <MoreVertical size={20} />
                          </Button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
          <div className="flex items-center justify-between gap-2 px-8 py-4 border-t border-slate-100 bg-slate-50/50">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={handleRefresh}
              disabled={isPageLoading}
              leftIcon={
                <RefreshCw
                  size={14}
                  className={isPageLoading ? "animate-spin" : ""}
                />
              }
            >
              Refresh
            </Button>
            <div className="flex items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={handlePrevPage}
                disabled={!hasPrevPage || isPageLoading}
                leftIcon={<ChevronLeft size={14} />}
              >
                Previous
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={handleNextPage}
                disabled={!hasNextPage || isPageLoading}
                rightIcon={<ChevronRight size={14} />}
              >
                Next
              </Button>
            </div>
          </div>
        </Card>

        {/* Platform Insights */}
        <div className="space-y-8 h-full flex flex-col">
          <Card className="flex-1 space-y-10">
            <Card.Title>Platform Insights</Card.Title>

            <div className="space-y-8">
              <div className="space-y-3">
                <div className="flex items-center justify-between text-[10px] font-black uppercase tracking-[0.2em] text-slate-400 leading-none">
                  <span>MRR Growth (Snapshot)</span>
                  <span
                    className={
                      mrrGrowthPct === null
                        ? "text-slate-400 font-black"
                        : mrrGrowthPct >= 0
                          ? "text-emerald-500 font-black"
                          : "text-rose-500 font-black"
                    }
                  >
                    {mrrGrowthPct === null
                      ? "Awaiting snapshots"
                      : `${mrrGrowthPct >= 0 ? "+" : ""}${mrrGrowthPct}%`}
                  </span>
                </div>
                <div className="h-4 bg-slate-100 rounded-full overflow-hidden p-1 shadow-inner">
                  <div
                    className="h-full bg-indigo-600 rounded-full shadow-lg shadow-indigo-100 transition-all duration-500"
                    style={{ width: `${mrrGrowthBarWidth}%` }}
                  />
                </div>
              </div>

              <div className="space-y-3">
                <div className="flex items-center justify-between text-[10px] font-black uppercase tracking-[0.2em] text-slate-400 leading-none">
                  <span>Paid Conversion Rate</span>
                  <span className="text-emerald-600 font-black">
                    {paidConversionPct}%
                  </span>
                </div>
                <div className="h-4 bg-slate-100 rounded-full overflow-hidden p-1 shadow-inner">
                  <div
                    className="h-full bg-emerald-500 rounded-full shadow-lg shadow-emerald-100 transition-all duration-500"
                    style={{ width: `${paidConversionBarWidth}%` }}
                  />
                </div>
              </div>
            </div>

            <div className="h-64 pt-4">
              {chartData.length === 0 ? (
                <div className="h-full flex items-center justify-center rounded-2xl border border-dashed border-slate-200 text-xs font-bold text-slate-400 uppercase tracking-wider">
                  No snapshot or store chart data yet
                </div>
              ) : (
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={chartData}>
                    <XAxis dataKey="name" tick={{ fontSize: 10 }} />
                    <Tooltip cursor={{ fill: "transparent" }} />
                    {hasMrrSnapshots ? (
                      <Bar dataKey="mrr" fill="#4f46e5" radius={[12, 12, 0, 0]} />
                    ) : (
                      <>
                        <Bar dataKey="sales" fill="#4f46e5" radius={[12, 12, 0, 0]} />
                        <Bar dataKey="udhaar" fill="#e11d48" radius={[12, 12, 0, 0]} />
                      </>
                    )}
                  </BarChart>
                </ResponsiveContainer>
              )}
            </div>

            <Card className="bg-indigo-600 text-white border-none shadow-2xl relative overflow-hidden group p-8 -mx-2 mb-2">
              <div className="relative z-10 space-y-3">
                <h4 className="font-black text-xl italic tracking-tighter uppercase leading-none">
                  Automated MRR Rollups
                </h4>
                <p className="text-xs text-indigo-50 font-bold italic leading-relaxed opacity-90">
                  {mrrSummary
                    ? `${mrrSummary.active_paid_subscriptions} paid and ${mrrSummary.active_free_subscriptions} free active subscriptions tracked via daily UTC snapshots.`
                    : "Connect Core Brain telemetry to view automated daily MRR snapshots and renewal alerts."}
                </p>
              </div>
              <div className="absolute top-0 right-0 w-32 h-32 bg-white/10 rounded-full -translate-y-1/2 translate-x-1/2 blur-2xl group-hover:scale-110 transition-transform duration-500" />
            </Card>
          </Card>
        </div>
      </div>
    </div>
  );
};
