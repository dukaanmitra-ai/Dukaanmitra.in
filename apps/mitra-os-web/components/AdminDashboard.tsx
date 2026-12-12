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
  Store,
  TrendingUp,
  Search,
  MoreVertical,
  ShieldCheck,
  ArrowUpRight,
  IndianRupee,
  ChevronLeft,
  ChevronRight,
  RefreshCw,
} from "lucide-react";
import { BarChart, Bar, Tooltip, ResponsiveContainer } from "recharts";
import { ApprovalQueuePanel } from "./ApprovalQueuePanel";
import { Button } from "./ui/Button";
import { Card } from "./ui/Card";
import { ErrorBanner } from "./ui/ErrorBanner";
import { Input } from "./ui/Input";
import { SkeletonCard } from "./ui/SkeletonCard";
import { StatWidget } from "./ui/StatWidget";

const PAGE_SIZE = 50;

interface StoreData {
  id: string;
  name: string;
  ownerUid: string;
  whatsappNumber: string;
  totalSales: number;
  totalUdhaar: number;
  createdAt: { toMillis?: () => number } | null;
}

interface PlatformKpis {
  totalStores: number;
  totalSales: number;
  totalUdhaar: number;
}

const DUMMY_STORES: StoreData[] = [
  {
    id: "dummy-1",
    name: "Ramesh Inventory Business",
    ownerUid: "1",
    whatsappNumber: "+91 98765 00001",
    totalSales: 45000,
    totalUdhaar: 12000,
    createdAt: null,
  },
  {
    id: "dummy-2",
    name: "Suresh Supermart",
    ownerUid: "2",
    whatsappNumber: "+91 98765 00002",
    totalSales: 89000,
    totalUdhaar: 5500,
    createdAt: null,
  },
  {
    id: "dummy-3",
    name: "Gupta General Store",
    ownerUid: "3",
    whatsappNumber: "+91 98765 00003",
    totalSales: 120500,
    totalUdhaar: 0,
    createdAt: null,
  },
  {
    id: "dummy-4",
    name: "Sharma Daily Needs",
    ownerUid: "4",
    whatsappNumber: "+91 98765 00004",
    totalSales: 32000,
    totalUdhaar: 18000,
    createdAt: null,
  },
];

const DUMMY_KPIS: PlatformKpis = {
  totalStores: DUMMY_STORES.length,
  totalSales: DUMMY_STORES.reduce((acc, s) => acc + s.totalSales, 0),
  totalUdhaar: DUMMY_STORES.reduce((acc, s) => acc + s.totalUdhaar, 0),
};

export const AdminDashboard: React.FC = () => {
  const [stores, setStores] = useState<StoreData[]>([]);
  const [loading, setLoading] = useState(true);
  const [isPageLoading, setIsPageLoading] = useState(false);
  const [error, setError] = useState<Error | null>(null);
  const [searchTerm, setSearchTerm] = useState("");
  const [isUsingDummyData, setIsUsingDummyData] = useState(false);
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
  const [activeTab, setActiveTab] = useState<"overview" | "approvals">("overview");
  const [pendingApprovalsCount, setPendingApprovalsCount] = useState<number>(4);

  const lastVisibleDocRef = useRef<QueryDocumentSnapshot<DocumentData> | null>(
    null,
  );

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

        // Add dummy data if completely empty on first page so admin dashboard doesn't look blank
        if (cursorStack.length === 0 && storesList.length === 0) {
          setStores(DUMMY_STORES);
          setIsUsingDummyData(true);
          setHasNextPage(false);
          lastVisibleDocRef.current = null;
        } else {
          setStores(storesList);
          setIsUsingDummyData(false);
          setHasNextPage(snapshot.docs.length === PAGE_SIZE);
          lastVisibleDocRef.current =
            snapshot.docs.length > 0
              ? snapshot.docs[snapshot.docs.length - 1]
              : null;
        }
        setError(null);
        setLoading(false);
        setIsPageLoading(false);
      })
      .catch((err) => {
        if (cancelled) return;
        console.error("Failed to fetch stores page:", err);
        setError(
          err instanceof Error
            ? err
            : new Error("We could not connect to Firestore to load store metrics."),
        );
        if (cursorStack.length === 0) {
          setStores(DUMMY_STORES);
          setIsUsingDummyData(true);
        }
        setHasNextPage(false);
        setLoading(false);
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
    setError(null);
    setRefreshToken((token) => token + 1);
  }, [isPageLoading]);

  const retry = handleRefresh;

  const displayKpis = useMemo(
    () => (isUsingDummyData ? DUMMY_KPIS : kpis),
    [isUsingDummyData, kpis],
  );

  const filteredStores = useMemo(
    () =>
      stores.filter(
        (s) =>
          (s.name || "").toLowerCase().includes(searchTerm.toLowerCase()) ||
          (s.whatsappNumber || "").includes(searchTerm),
      ),
    [stores, searchTerm],
  );

  const chartData = useMemo(
    () =>
      stores.slice(0, 5).map((s) => ({
        name: s.name,
        sales: s.totalSales || 0,
        udhaar: s.totalUdhaar || 0,
      })),
    [stores],
  );

  if (loading) {
    return (
      <div
        className="p-8 space-y-10 max-w-7xl mx-auto"
        aria-busy="true"
        aria-label="Loading Admin Dashboard"
      >
        <div className="flex items-center justify-between animate-pulse">
          <div className="flex items-center gap-4">
            <div className="w-12 h-12 rounded-2xl bg-slate-200" />
            <div className="space-y-2">
              <div className="h-7 w-40 rounded-xl bg-slate-200" />
              <div className="h-4 w-56 rounded-lg bg-slate-100" />
            </div>
          </div>
          <div className="h-12 w-36 rounded-2xl bg-slate-100" />
        </div>

        <div className="grid grid-cols-1 md:grid-cols-4 gap-6">
          <SkeletonCard variant="stat" />
          <SkeletonCard variant="stat" />
          <SkeletonCard variant="stat" />
          <SkeletonCard variant="stat" />
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-10">
          <SkeletonCard variant="table" rows={4} className="lg:col-span-2" />
          <SkeletonCard variant="panel" />
        </div>
      </div>
    );
  }

  return (
    <div className="p-8 space-y-10 max-w-7xl mx-auto">
      {error && (
        <ErrorBanner
          title="Unable to sync platform stores"
          message={
            error.message ||
            "We could not connect to Firestore to load store metrics."
          }
          onRetry={retry}
          retryLabel="Retry Sync"
        />
      )}
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-4">
          <div className="w-12 h-12 bg-indigo-600 text-white rounded-2xl flex items-center justify-center shadow-lg shadow-indigo-200">
            <ShieldCheck size={28} />
          </div>
          <div>
            <h1 className="text-3xl font-black text-gray-900 tracking-tight">
              Super Admin
            </h1>
            <p className="text-gray-500 font-medium">
              DukaanMitra Platform Overview
            </p>
          </div>
        </div>
        <nav
          aria-label="Admin Dashboard Sections"
          className="flex items-center gap-1 bg-slate-50 p-1 rounded-xl border border-slate-200 shadow-sm"
        >
          <button
            type="button"
            onClick={() => setActiveTab("overview")}
            aria-current={activeTab === "overview" ? "page" : undefined}
            className={`px-4 py-2 rounded-lg text-sm font-semibold transition-colors ${
              activeTab === "overview"
                ? "bg-indigo-600 text-white shadow-sm"
                : "text-slate-600 hover:text-slate-900"
            }`}
          >
            Platform Overview
          </button>
          <button
            type="button"
            onClick={() => setActiveTab("approvals")}
            aria-current={activeTab === "approvals" ? "page" : undefined}
            className={`px-4 py-2 rounded-lg text-sm font-semibold transition-colors inline-flex items-center gap-2 ${
              activeTab === "approvals"
                ? "bg-indigo-600 text-white shadow-sm"
                : "text-slate-600 hover:text-slate-900"
            }`}
          >
            <span>Approval Queue</span>
            <span
              className={`px-2 py-0.5 rounded-full text-xs font-bold tabular-nums ${
                activeTab === "approvals"
                  ? "bg-white/20 text-white"
                  : "bg-amber-100 text-amber-900"
              }`}
              data-testid="tab-pending-count"
            >
              {pendingApprovalsCount} pending
            </span>
          </button>
        </nav>
      </div>

      {activeTab === "approvals" ? (
        <ApprovalQueuePanel onPendingCountChange={setPendingApprovalsCount} />
      ) : (
        <>
          {/* Stats Grid */}
      <div className="grid grid-cols-1 md:grid-cols-4 gap-6">
        <StatWidget
          label="Total Stores"
          value={displayKpis.totalStores}
          icon={<Store size={24} />}
          color="indigo"
          trend={{ value: 12, isUp: true }}
        />
        <StatWidget
          label="Platform Sales"
          value={`₹${displayKpis.totalSales.toLocaleString()}`}
          icon={<TrendingUp size={24} />}
          color="emerald"
        />
        <StatWidget
          label="Active Udhaar"
          value={`₹${displayKpis.totalUdhaar.toLocaleString()}`}
          icon={<IndianRupee size={24} />}
          color="rose"
        />
        <StatWidget
          label="Avg. Store Sales"
          value={`₹${Math.round(displayKpis.totalSales / (displayKpis.totalStores || 1)).toLocaleString()}`}
          icon={<ArrowUpRight size={24} />}
          color="amber"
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
            <div className="overflow-x-auto pb-4">
              <table className="w-full text-left">
                <thead>
                  <tr className="bg-slate-50/50 text-[10px] font-black text-slate-400 uppercase tracking-[0.2em] italic">
                    <th className="px-8 py-5">Store Name</th>
                    <th className="px-8 py-5">WhatsApp</th>
                    <th className="px-8 py-5 text-right">Sales</th>
                    <th className="px-8 py-5 text-right">Udhaar</th>
                    <th className="px-8 py-5">Status</th>
                    <th className="px-8 py-5"></th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-50">
                  {filteredStores.length === 0 ? (
                    <tr>
                      <td
                        colSpan={6}
                        className="px-8 py-10 text-center text-sm text-slate-400 font-medium"
                      >
                        No stores found on this page.
                      </td>
                    </tr>
                  ) : (
                    filteredStores.map((s) => (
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
                        <td className="px-8 py-6 text-sm text-slate-500 font-bold italic opacity-70 underline decoration-indigo-200">
                          {s.whatsappNumber}
                        </td>
                        <td className="px-8 py-6 text-right">
                          <span className="text-sm font-black text-slate-900 italic tracking-tighter">
                            ₹{s.totalSales?.toLocaleString() || 0}
                          </span>
                        </td>
                        <td className="px-8 py-6 text-right">
                          <span className="text-sm font-black text-rose-600 italic tracking-tighter">
                            ₹{s.totalUdhaar?.toLocaleString() || 0}
                          </span>
                        </td>
                        <td className="px-8 py-6">
                          <span className="px-3 py-1 bg-emerald-100 text-emerald-600 rounded-full text-[10px] font-black uppercase tracking-widest leading-none">
                            Active
                          </span>
                        </td>
                        <td className="px-8 py-6 text-right">
                          <Button
                            variant="ghost"
                            size="icon"
                            aria-label={`More actions for ${s.name}`}
                            className="h-10 w-10"
                          >
                            <MoreVertical size={20} aria-hidden="true" />
                          </Button>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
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
                  <span>Sales Growth</span>
                  <span className="text-emerald-500 font-black">+24%</span>
                </div>
                <div className="h-4 bg-slate-100 rounded-full overflow-hidden p-1 shadow-inner">
                  <div className="h-full bg-indigo-600 w-[74%] rounded-full shadow-lg shadow-indigo-100" />
                </div>
              </div>

              <div className="space-y-3">
                <div className="flex items-center justify-between text-[10px] font-black uppercase tracking-[0.2em] text-slate-400 leading-none">
                  <span>Udhaar Recovery</span>
                  <span className="text-rose-500 font-black">-12%</span>
                </div>
                <div className="h-4 bg-slate-100 rounded-full overflow-hidden p-1 shadow-inner">
                  <div className="h-full bg-emerald-500 w-[42%] rounded-full shadow-lg shadow-emerald-100" />
                </div>
              </div>
            </div>

            <div className="h-64 pt-4">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={chartData}>
                  <Tooltip cursor={{ fill: "transparent" }} />
                  <Bar dataKey="sales" fill="#4f46e5" radius={[12, 12, 0, 0]} />
                  <Bar
                    dataKey="udhaar"
                    fill="#e11d48"
                    radius={[12, 12, 0, 0]}
                  />
                </BarChart>
              </ResponsiveContainer>
            </div>

            <Card className="bg-indigo-600 text-white border-none shadow-2xl relative overflow-hidden group p-8 -mx-2 mb-2">
              <div className="relative z-10 space-y-3">
                <h4 className="font-black text-xl italic tracking-tighter uppercase leading-none">
                  Munim AI v2.0
                </h4>
                <p className="text-xs text-indigo-50 font-bold italic leading-relaxed opacity-90">
                  Automatic voice-to-ledger parsing is now live for all stores.
                  High intent detected across Tier-2 cities.
                </p>
              </div>
              <div className="absolute top-0 right-0 w-32 h-32 bg-white/10 rounded-full -translate-y-1/2 translate-x-1/2 blur-2xl group-hover:scale-110 transition-transform duration-500" />
            </Card>
          </Card>
        </div>
      </div>
        </>
      )}
    </div>
  );
};
