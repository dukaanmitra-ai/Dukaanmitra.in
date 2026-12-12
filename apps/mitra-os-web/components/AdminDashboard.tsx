import React, { useState, useEffect, useMemo, useCallback, useRef } from "react";
import { db } from "../firebase";
import {
  collection,
  doc,
  updateDoc,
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
  ArrowUpRight,
  IndianRupee,
  Eye,
  Copy,
  Flag,
  CheckCircle2,
  X,
  ExternalLink,
  AlertCircle,
  ChevronLeft,
  ChevronRight,
  RefreshCw,
} from "lucide-react";
import { BarChart, Bar, Tooltip, ResponsiveContainer } from "recharts";
import { Button } from "./ui/Button";
import { Card } from "./ui/Card";
import { ErrorBanner } from "./ui/ErrorBanner";
import { Input } from "./ui/Input";
import { SkeletonCard } from "./ui/SkeletonCard";
import { StatWidget } from "./ui/StatWidget";

const PAGE_SIZE = 50;

export interface StoreData {
  id: string;
  name: string;
  ownerUid: string;
  whatsappNumber: string;
  totalSales: number;
  totalUdhaar: number;
  status?: "active" | "flagged";
  createdAt: { toMillis?: () => number } | null;
}

interface PlatformKpis {
  totalStores: number;
  totalSales: number;
  totalUdhaar: number;
}

const DEMO_PREVIEW_STORES: StoreData[] = [
  {
    id: "demo-store-1",
    name: "Sharma Kirana & General Store",
    ownerUid: "demo-owner-1",
    whatsappNumber: "+91 98765 00001",
    totalSales: 45000,
    totalUdhaar: 12000,
    status: "active",
    createdAt: null,
  },
  {
    id: "demo-store-2",
    name: "Suresh Supermart",
    ownerUid: "demo-owner-2",
    whatsappNumber: "+91 98765 00002",
    totalSales: 89000,
    totalUdhaar: 5500,
    status: "active",
    createdAt: null,
  },
  {
    id: "demo-store-3",
    name: "Gupta General Store",
    ownerUid: "demo-owner-3",
    whatsappNumber: "+91 98765 00003",
    totalSales: 120500,
    totalUdhaar: 0,
    status: "active",
    createdAt: null,
  },
];

function buildWhatsAppUrl(phone: string): string {
  const digits = (phone || "").replace(/\D/g, "");
  const normalized = digits.length === 10 ? `91${digits}` : digits;
  return `https://wa.me/${normalized}`;
}

export const AdminDashboard: React.FC = () => {
  const [firestoreStores, setFirestoreStores] = useState<StoreData[]>([]);
  const [demoStores, setDemoStores] = useState<StoreData[]>([]);
  const [isDemoPreview, setIsDemoPreview] = useState(false);
  const [loading, setLoading] = useState(true);
  const [isPageLoading, setIsPageLoading] = useState(false);
  const [error, setError] = useState<Error | null>(null);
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

  const [openMenuStoreId, setOpenMenuStoreId] = useState<string | null>(null);
  const [selectedStore, setSelectedStore] = useState<StoreData | null>(null);
  const [actionBanner, setActionBanner] = useState<{
    type: "success" | "error";
    text: string;
  } | null>(null);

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
      .catch((err) => {
        if (cancelled) return;
        console.error("Failed to fetch platform KPI aggregations:", err);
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
          (docSnap) => ({ id: docSnap.id, ...docSnap.data() }) as StoreData,
        );

        setFirestoreStores(storesList);
        if (storesList.length > 0) {
          setIsDemoPreview(false);
        }
        setHasNextPage(snapshot.docs.length === PAGE_SIZE);
        lastVisibleDocRef.current =
          snapshot.docs.length > 0
            ? snapshot.docs[snapshot.docs.length - 1]
            : null;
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

  const stores = useMemo(
    () => (isDemoPreview ? demoStores : firestoreStores),
    [isDemoPreview, demoStores, firestoreStores],
  );

  const displayKpis = useMemo<PlatformKpis>(() => {
    if (isDemoPreview) {
      return {
        totalStores: demoStores.length,
        totalSales: demoStores.reduce((acc, s) => acc + (s.totalSales || 0), 0),
        totalUdhaar: demoStores.reduce(
          (acc, s) => acc + (s.totalUdhaar || 0),
          0,
        ),
      };
    }
    return kpis;
  }, [isDemoPreview, demoStores, kpis]);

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

  const handleLoadDemoStores = () => {
    setDemoStores(DEMO_PREVIEW_STORES.map((s) => ({ ...s })));
    setIsDemoPreview(true);
    setActionBanner({
      type: "success",
      text: "Demo preview stores loaded locally. These rows are not saved in Firestore.",
    });
  };

  const handleClearDemoStores = () => {
    setIsDemoPreview(false);
    setDemoStores([]);
    setOpenMenuStoreId(null);
    setSelectedStore(null);
    setActionBanner(null);
  };

  const handleCopyWhatsApp = async (storeItem: StoreData) => {
    const waUrl = buildWhatsAppUrl(storeItem.whatsappNumber);
    setOpenMenuStoreId(null);
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(waUrl);
      }
      setActionBanner({
        type: "success",
        text: `WhatsApp link copied for ${storeItem.name} (${waUrl})`,
      });
    } catch {
      setActionBanner({
        type: "error",
        text: `Could not access clipboard. WhatsApp link: ${waUrl}`,
      });
    }
  };

  const handleToggleFlagStatus = async (storeItem: StoreData) => {
    const nextStatus: "active" | "flagged" =
      storeItem.status === "flagged" ? "active" : "flagged";
    setOpenMenuStoreId(null);

    if (isDemoPreview) {
      setDemoStores((prev) =>
        prev.map((s) =>
          s.id === storeItem.id ? { ...s, status: nextStatus } : s,
        ),
      );
      if (selectedStore?.id === storeItem.id) {
        setSelectedStore({ ...storeItem, status: nextStatus });
      }
      setActionBanner({
        type: "success",
        text: `${storeItem.name} marked as ${nextStatus === "flagged" ? "Flagged" : "Active"} (demo preview).`,
      });
      return;
    }

    try {
      await updateDoc(doc(db, "stores", storeItem.id), {
        status: nextStatus,
      });
      setFirestoreStores((prev) =>
        prev.map((s) =>
          s.id === storeItem.id ? { ...s, status: nextStatus } : s,
        ),
      );
      if (selectedStore?.id === storeItem.id) {
        setSelectedStore({ ...storeItem, status: nextStatus });
      }
      setActionBanner({
        type: "success",
        text: `${storeItem.name} status updated to ${nextStatus === "flagged" ? "Flagged" : "Active"}.`,
      });
    } catch (err) {
      console.error("Failed to update store status:", err);
      setActionBanner({
        type: "error",
        text: `Failed to update status for ${storeItem.name}. Please check Firestore permissions.`,
      });
    }
  };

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
    <div className="p-8 space-y-8 max-w-7xl mx-auto">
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
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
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
        <div className="flex items-center gap-3 bg-white p-2 rounded-2xl shadow-sm border border-gray-100 self-start sm:self-auto">
          <div className="w-10 h-10 bg-indigo-50 text-indigo-600 rounded-xl flex items-center justify-center">
            <LayoutDashboard size={20} />
          </div>
          <span className="font-bold text-gray-700 pr-4">Dashboard</span>
        </div>
      </div>

      {isDemoPreview && (
        <div
          role="status"
          className="px-5 py-3.5 rounded-2xl bg-amber-50 border border-amber-200 text-amber-900 text-sm font-bold flex flex-wrap items-center justify-between gap-3"
        >
          <span>
            Viewing Demo Preview Data — Firestore <code>stores</code> collection
            is currently empty.
          </span>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-9 bg-white"
            onClick={handleClearDemoStores}
          >
            Clear Demo Preview
          </Button>
        </div>
      )}

      {actionBanner && (
        <div
          role={actionBanner.type === "error" ? "alert" : "status"}
          className={`px-5 py-3.5 rounded-2xl text-sm font-bold flex items-center justify-between gap-3 border ${
            actionBanner.type === "success"
              ? "bg-emerald-50 border-emerald-200 text-emerald-800"
              : "bg-rose-50 border-rose-200 text-rose-700"
          }`}
        >
          <div className="flex items-center gap-2">
            {actionBanner.type === "success" ? (
              <CheckCircle2 size={18} className="shrink-0" />
            ) : (
              <AlertCircle size={18} className="shrink-0" />
            )}
            <span>{actionBanner.text}</span>
          </div>
          <button
            type="button"
            aria-label="Dismiss notification"
            onClick={() => setActionBanner(null)}
            className="opacity-70 hover:opacity-100"
          >
            <X size={16} />
          </button>
        </div>
      )}

      {/* Stats Grid */}
      <div className="grid grid-cols-1 md:grid-cols-4 gap-6">
        <StatWidget
          label="Total Stores"
          value={displayKpis.totalStores}
          icon={<Store size={24} />}
          color="indigo"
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
        <Card className="lg:col-span-2 p-0 flex flex-col overflow-visible">
          <Card.Header className="flex-row items-center justify-between p-8 border-b border-slate-50 bg-slate-50/50 rounded-t-[2rem]">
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
                data-testid="admin-empty-state"
                className="py-16 px-8 text-center space-y-5"
              >
                <div className="w-16 h-16 bg-slate-100 text-slate-400 rounded-2xl flex items-center justify-center mx-auto">
                  <Store size={32} />
                </div>
                <div className="space-y-2 max-w-md mx-auto">
                  <h3 className="text-xl font-black text-slate-900">
                    No stores registered yet
                  </h3>
                  <p className="text-sm text-slate-500 font-medium">
                    Your Firestore <code>stores</code> collection returned zero
                    merchant records. Real stores will appear here automatically
                    as merchants onboard.
                  </p>
                </div>
                <div>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={handleLoadDemoStores}
                  >
                    Load Demo Preview
                  </Button>
                </div>
              </div>
            ) : filteredStores.length === 0 ? (
              <div className="py-14 px-8 text-center text-sm font-medium text-slate-500">
                No stores match "{searchTerm}".
              </div>
            ) : (
              <div className="pb-16">
                <table className="w-full text-left">
                  <thead>
                    <tr className="bg-slate-50/50 text-[10px] font-black text-slate-400 uppercase tracking-[0.2em] italic">
                      <th className="px-6 py-5">Store Name</th>
                      <th className="px-6 py-5">WhatsApp</th>
                      <th className="px-6 py-5 text-right">Sales</th>
                      <th className="px-6 py-5 text-right">Udhaar</th>
                      <th className="px-6 py-5">Status</th>
                      <th className="px-6 py-5 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-50">
                    {filteredStores.map((s) => {
                      const isFlagged = s.status === "flagged";
                      const isMenuOpen = openMenuStoreId === s.id;
                      return (
                        <tr
                          key={s.id}
                          className="hover:bg-slate-50/50 transition-colors group"
                        >
                          <td className="px-6 py-5">
                            <div className="flex items-center gap-3.5">
                              <div className="w-11 h-11 bg-indigo-100 text-indigo-600 rounded-2xl flex items-center justify-center font-black text-lg shadow-inner italic shrink-0">
                                {(s.name || "S")[0]}
                              </div>
                              <span className="font-black text-slate-900 italic tracking-tight">
                                {s.name}
                              </span>
                            </div>
                          </td>
                          <td className="px-6 py-5 text-sm text-slate-500 font-bold italic">
                            {s.whatsappNumber}
                          </td>
                          <td className="px-6 py-5 text-right">
                            <span className="text-sm font-black text-slate-900 italic tracking-tighter">
                              ₹{(s.totalSales || 0).toLocaleString("en-IN")}
                            </span>
                          </td>
                          <td className="px-6 py-5 text-right">
                            <span className="text-sm font-black text-rose-600 italic tracking-tighter">
                              ₹{(s.totalUdhaar || 0).toLocaleString("en-IN")}
                            </span>
                          </td>
                          <td className="px-6 py-5">
                            <span
                              className={`px-3 py-1 rounded-full text-[10px] font-black uppercase tracking-widest leading-none ${
                                isFlagged
                                  ? "bg-rose-100 text-rose-700"
                                  : "bg-emerald-100 text-emerald-600"
                              }`}
                            >
                              {isFlagged ? "Flagged" : "Active"}
                            </span>
                          </td>
                          <td className="px-6 py-5 text-right relative">
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon"
                              aria-label={`More actions for ${s.name}`}
                              aria-haspopup="menu"
                              aria-expanded={isMenuOpen}
                              className="h-10 w-10"
                              onClick={() =>
                                setOpenMenuStoreId(isMenuOpen ? null : s.id)
                              }
                            >
                              <MoreVertical size={20} aria-hidden="true" />
                            </Button>

                            {isMenuOpen && (
                              <div
                                role="menu"
                                aria-label={`Store actions for ${s.name}`}
                                className="absolute right-6 top-14 z-30 w-52 bg-white rounded-2xl shadow-xl border border-slate-100 py-2 text-left"
                              >
                                <button
                                  type="button"
                                  role="menuitem"
                                  onClick={() => {
                                    setSelectedStore(s);
                                    setOpenMenuStoreId(null);
                                  }}
                                  className="w-full px-4 py-2.5 text-xs font-bold text-slate-700 hover:bg-slate-50 flex items-center gap-2.5"
                                >
                                  <Eye size={15} className="text-indigo-600" aria-hidden="true" />
                                  <span>Inspect Details</span>
                                </button>
                                <button
                                  type="button"
                                  role="menuitem"
                                  onClick={() => handleCopyWhatsApp(s)}
                                  className="w-full px-4 py-2.5 text-xs font-bold text-slate-700 hover:bg-slate-50 flex items-center gap-2.5"
                                >
                                  <Copy size={15} className="text-emerald-600" aria-hidden="true" />
                                  <span>Copy WhatsApp Link</span>
                                </button>
                                <button
                                  type="button"
                                  role="menuitem"
                                  onClick={() => handleToggleFlagStatus(s)}
                                  className="w-full px-4 py-2.5 text-xs font-bold text-rose-600 hover:bg-rose-50 flex items-center gap-2.5"
                                >
                                  <Flag size={15} aria-hidden="true" />
                                  <span>
                                    {isFlagged ? "Mark Active" : "Flag Store"}
                                  </span>
                                </button>
                              </div>
                            )}
                          </td>
                        </tr>
                      );
                    })}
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
          <Card className="flex-1 space-y-8">
            <Card.Title>Platform Insights</Card.Title>

            {chartData.length > 0 ? (
              <div className="h-64 pt-2">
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
            ) : (
              <div className="h-48 rounded-2xl bg-slate-50 border border-slate-100 flex items-center justify-center px-6 text-center">
                <p className="text-xs font-bold text-slate-400 uppercase tracking-wider">
                  Sales vs. Udhaar chart will populate once stores are registered.
                </p>
              </div>
            )}

            <Card className="bg-indigo-600 text-white border-none shadow-2xl relative overflow-hidden group p-8 -mx-2 mb-2">
              <div className="relative z-10 space-y-3">
                <h4 className="font-black text-xl italic tracking-tighter uppercase leading-none">
                  Munim AI v2.0
                </h4>
                <p className="text-xs text-indigo-50 font-bold italic leading-relaxed opacity-90">
                  Automatic voice-to-ledger parsing is active for onboarded
                  stores.
                </p>
              </div>
              <div className="absolute top-0 right-0 w-32 h-32 bg-white/10 rounded-full -translate-y-1/2 translate-x-1/2 blur-2xl group-hover:scale-110 transition-transform duration-500" />
            </Card>
          </Card>
        </div>
      </div>

      {/* Store Details Modal */}
      {selectedStore && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={`Details for ${selectedStore.name}`}
          className="fixed inset-0 bg-slate-950/60 backdrop-blur-sm z-50 flex items-center justify-center p-4"
        >
          <div className="bg-white rounded-3xl max-w-md w-full p-7 shadow-2xl border border-slate-100 space-y-6">
            <div className="flex items-start justify-between gap-4">
              <div>
                <h3 className="text-xl font-black text-slate-900">
                  {selectedStore.name}
                </h3>
                <p className="text-xs text-slate-500 font-medium mt-0.5">
                  Store ID: {selectedStore.id}
                </p>
              </div>
              <button
                type="button"
                aria-label="Close store details"
                onClick={() => setSelectedStore(null)}
                className="text-slate-400 hover:text-slate-700"
              >
                <X size={20} />
              </button>
            </div>

            <div className="grid grid-cols-2 gap-4 text-sm">
              <div className="p-3.5 rounded-2xl bg-slate-50">
                <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">
                  Total Sales
                </p>
                <p className="font-extrabold text-slate-900 mt-1">
                  ₹{(selectedStore.totalSales || 0).toLocaleString("en-IN")}
                </p>
              </div>
              <div className="p-3.5 rounded-2xl bg-slate-50">
                <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">
                  Total Udhaar
                </p>
                <p className="font-extrabold text-rose-600 mt-1">
                  ₹{(selectedStore.totalUdhaar || 0).toLocaleString("en-IN")}
                </p>
              </div>
              <div className="p-3.5 rounded-2xl bg-slate-50">
                <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">
                  WhatsApp
                </p>
                <p className="font-bold text-slate-700 mt-1">
                  {selectedStore.whatsappNumber}
                </p>
              </div>
              <div className="p-3.5 rounded-2xl bg-slate-50">
                <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">
                  Status
                </p>
                <p className="font-bold text-slate-700 capitalize mt-1">
                  {selectedStore.status || "active"}
                </p>
              </div>
            </div>

            <div className="flex items-center justify-between gap-3 pt-2">
              <a
                href={buildWhatsAppUrl(selectedStore.whatsappNumber)}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 text-xs font-black uppercase tracking-wider text-indigo-600 hover:underline"
              >
                <span>Open WhatsApp</span>
                <ExternalLink size={13} />
              </a>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => setSelectedStore(null)}
              >
                Close
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
