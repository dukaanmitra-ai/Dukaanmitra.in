import React, { useState, useEffect, useCallback, useMemo } from "react";
import {
  Link,
  Outlet,
  useInRouterContext,
  useLocation,
  useNavigate,
  useSearchParams,
} from "react-router-dom";
import { Clock, CloudOff, RefreshCw, Users } from "lucide-react";
import { coreApi } from "../services/coreApi";
import { cn } from "../lib/utils";
import { useOfflineSync } from "../hooks/useOfflineSync";
import { generateAlertAction } from "../services/geminiService";
import { logTransaction } from "../services/storeService";
import {
  Transaction,
  Customer as CustomerType,
  InventoryItem,
  ParsedTransaction,
} from "../types";
import { SkeletonCard } from "./ui/SkeletonCard";
import { ErrorBanner } from "./ui/ErrorBanner";
import { useToast } from "./ui/ToastProvider";
import {
  StoreDashboardContext,
  StoreData,
  AlertModalTarget,
  StaffRole,
} from "./dashboard/StoreDashboardContext";
import { ReminderModal } from "./dashboard/ReminderModal";

const INITIAL_DEMO_STORE: StoreData = {
  id: "sharma-kirana-demo",
  name: "Sharma Kirana & General Store (Live Demo)",
  totalSales: 45200,
  totalUdhaar: 12500,
};

const INITIAL_DEMO_TRANSACTIONS: Transaction[] = [
  {
    id: "1",
    type: "sale",
    amount: 500,
    items: "2kg Sugar, Milk",
    date: "Just now",
    timestamp: Date.now(),
    customerName: "",
    customerPhone: "",
  },
  {
    id: "2",
    type: "udhaar",
    amount: 1200,
    items: "Atta 10kg, Mustard Oil",
    date: "2 hrs ago",
    timestamp: Date.now() - 7200000,
    customerName: "Ramesh Singh",
    customerPhone: "9876543210",
  },
  {
    id: "3",
    type: "payment",
    amount: 800,
    items: "Paid old udhaar",
    date: "Yesterday",
    timestamp: Date.now() - 86400000,
    customerName: "Suresh Kumar",
    customerPhone: "9876543211",
  },
];

const INITIAL_DEMO_CUSTOMERS: CustomerType[] = [
  {
    id: "cust-ramesh",
    phone: "9876543210",
    name: "Ramesh Singh",
    totalLTV: 4500,
    balance: 2500,
    lastSeen: "Today",
  },
  {
    id: "cust-suresh",
    phone: "9876543211",
    name: "Suresh Kumar",
    totalLTV: 1500,
    balance: 1500,
    lastSeen: "Yesterday",
  },
];

const INITIAL_DEMO_INVENTORY: InventoryItem[] = [
  {
    id: "inv-1",
    name: "Amul Gold 500ml",
    quantity: 4,
    unit: "pack",
    price: 34,
    lowStockThreshold: 5,
    updatedAt: "Today",
  },
  {
    id: "inv-2",
    name: "Aashirvaad Atta 10kg",
    quantity: 14,
    unit: "pack",
    price: 420,
    lowStockThreshold: 5,
    updatedAt: "Today",
  },
  {
    id: "inv-3",
    name: "Tata Salt 1kg",
    quantity: 0,
    unit: "pack",
    price: 28,
    lowStockThreshold: 5,
    updatedAt: "Yesterday",
  },
  {
    id: "inv-4",
    name: "Fortune Mustard Oil 1L",
    quantity: 18,
    unit: "L",
    price: 165,
    lowStockThreshold: 5,
    updatedAt: "Today",
  },
];

function getTimestampMillis(ts: Transaction["timestamp"]): number {
  if (typeof ts === "number") return ts;
  if (
    ts &&
    typeof ts === "object" &&
    "toMillis" in ts &&
    typeof ts.toMillis === "function"
  ) {
    return ts.toMillis();
  }
  return 0;
}

const RouterAwareBasePath: React.FC<{
  children: (basePath: string) => React.ReactNode;
}> = ({ children }) => {
  const location = useLocation();
  const basePath = location.pathname.startsWith("/demo")
    ? "/demo"
    : "/dashboard";
  return <>{children(basePath)}</>;
};

const LegacyTabRedirect: React.FC<{
  basePath: string;
  allowTeamBilling: boolean;
}> = ({ basePath, allowTeamBilling }) => {
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();

  useEffect(() => {
    const tab = searchParams.get("tab");
    if (tab === "team-billing" && allowTeamBilling) {
      navigate(`${basePath}/team-billing`, { replace: true });
    }
  }, [searchParams, allowTeamBilling, basePath, navigate]);

  return null;
};

const StoreDashboardShell: React.FC<{
  storeId: string;
  staffRole: StaffRole;
  basePath: string;
  inRouter: boolean;
}> = ({ storeId, staffRole, basePath, inRouter }) => {
  const { isOnline, pendingLedgerWrites, setPendingLedgerWrites } =
    useOfflineSync();
  const isDemoMode =
    storeId === "demo-mode" || storeId === "sharma-kirana-demo" || !storeId;
  const { toast, dismissToast } = useToast();

  const [demoStore, setDemoStore] = useState<StoreData>(INITIAL_DEMO_STORE);
  const [demoTransactions, setDemoTransactions] = useState<Transaction[]>(
    INITIAL_DEMO_TRANSACTIONS,
  );
  const [demoCustomers, setDemoCustomers] = useState<CustomerType[]>(
    INITIAL_DEMO_CUSTOMERS,
  );
  const [inventoryItems, setInventoryItems] = useState<InventoryItem[]>(
    INITIAL_DEMO_INVENTORY,
  );

  const [liveStore, setLiveStore] = useState<StoreData | null>(null);
  const [liveTransactions, setLiveTransactions] = useState<Transaction[]>([]);
  const [liveCustomers, setLiveCustomers] = useState<CustomerType[]>([]);
  const [loading, setLoading] = useState(!isDemoMode);
  const [syncError, setSyncError] = useState<Error | null>(null);
  const [refreshToken, setRefreshToken] = useState(0);

  const store = isDemoMode ? demoStore : liveStore;
  const transactions = isDemoMode ? demoTransactions : liveTransactions;
  const customers = isDemoMode ? demoCustomers : liveCustomers;

  const handleRetrySync = useCallback(() => {
    if (isDemoMode) return;
    setSyncError(null);
    setLoading(true);
    setRefreshToken((prev) => prev + 1);
  }, [isDemoMode]);

  useEffect(() => {
    if (syncError) {
      toast({
        id: "store-dashboard-sync-error",
        variant: "warning",
        title: "Sync delayed for live store data",
        description: "Your dashboard data is safe. Retry when ready.",
        action: {
          label: "Retry Sync",
          onClick: handleRetrySync,
        },
        duration: 0,
      });
    } else {
      dismissToast("store-dashboard-sync-error");
    }
  }, [syncError, toast, dismissToast, handleRetrySync]);

  const [selectedAlert, setSelectedAlert] = useState<AlertModalTarget | null>(
    null,
  );
  const [alertNudge, setAlertNudge] = useState("");
  const [alertError, setAlertError] = useState<string | null>(null);
  const [isAlertProcessing, setIsAlertProcessing] = useState(false);
  const [triggeredAlerts, setTriggeredAlerts] = useState<Set<string>>(
    new Set(),
  );
  const [removingAlerts, setRemovingAlerts] = useState<Set<string>>(new Set());
  const [hiddenAlerts, setHiddenAlerts] = useState<Set<string>>(new Set());
  const [isBlasting, setIsBlasting] = useState(false);
  const [blastProgress, setBlastProgress] = useState(0);

  useEffect(() => {
    if (isDemoMode) {
      setSyncError(null);
      setLoading(false);
      return;
    }

    let cancelled = false;
    setLoading(true);

    const loadCanonicalStoreData = async () => {
      try {
        const authCtx = { role: "STORE_OWNER" as const, storeId };
        const [summary, ledgerEntries, customerList] = await Promise.all([
          coreApi.getStoreSummary(storeId, authCtx),
          coreApi.listLedger(storeId, 50, authCtx),
          coreApi.listCustomers(storeId, authCtx),
        ]);

        if (cancelled) return;

        setLiveStore({
          id: storeId,
          name: summary.storeName || "DukaanMitra Store",
          totalSales: summary.totalSales || 0,
          totalUdhaar: summary.totalUdhaar || 0,
        });

        setLiveTransactions(
          ledgerEntries
            .map((entry: any) => ({
              id: entry.id,
              type:
                entry.type === "UDHAAR"
                  ? "udhaar"
                  : entry.type === "PAYMENT"
                    ? "payment"
                    : "sale",
              amount: entry.amount,
              items: entry.note || entry.mode || "",
              date: entry.createdAt
                ? new Date(entry.createdAt).toLocaleString()
                : "",
              timestamp: entry.createdAt
                ? new Date(entry.createdAt).getTime()
                : 0,
              customerName: entry.customerName || entry.customer?.name || "",
              customerPhone: entry.customerPhone || entry.customer?.phone || "",
            }))
            .sort(
              (a: Transaction, b: Transaction) =>
                getTimestampMillis(b.timestamp) -
                getTimestampMillis(a.timestamp),
            ) as Transaction[],
        );

        setLiveCustomers(
          customerList
            .map((c: any) => ({
              id: c.id,
              phone: c.phone,
              name: c.name || c.phone,
              totalLTV: c.totalSales || 0,
              balance: c.balance || 0,
              lastSeen: c.lastOrderAt
                ? new Date(c.lastOrderAt).toLocaleDateString()
                : "",
            }))
            .sort(
              (a: CustomerType, b: CustomerType) => b.balance - a.balance,
            ) as unknown as CustomerType[],
        );
        setSyncError(null);
      } catch (err) {
        if (cancelled) return;
        console.error("Failed to load store data from core-engine:", err);
        setSyncError(
          err instanceof Error
            ? err
            : new Error(
                "We could not connect to core-engine to refresh your store dashboard.",
              ),
        );
      } finally {
        if (!cancelled) setLoading(false);
      }
    };

    void loadCanonicalStoreData();
    return () => {
      cancelled = true;
    };
  }, [isDemoMode, storeId, refreshToken]);

  // Sync pending write count with OfflineSyncProvider
  useEffect(() => {
    const pendingCount = transactions.filter((tx) => tx.hasPendingWrites).length;
    setPendingLedgerWrites(pendingCount);
    return () => {
      setPendingLedgerWrites(0);
    };
  }, [transactions, setPendingLedgerWrites]);

  // Clear local demo pending flags when back online
  useEffect(() => {
    if (!isOnline || !isDemoMode) return;
    setDemoTransactions((prev) => {
      const hadPending = prev.some((tx) => tx.hasPendingWrites);
      if (!hadPending) return prev;
      return prev.map((tx) =>
        tx.hasPendingWrites ? { ...tx, hasPendingWrites: false } : tx,
      );
    });
  }, [isOnline, isDemoMode]);

  const recordTransaction = useCallback(
    async (parsed: ParsedTransaction) => {
      if (!isDemoMode) {
        await logTransaction(storeId, parsed);
        setRefreshToken((prev) => prev + 1);
        return;
      }

      const itemText =
        "items" in parsed && parsed.items
          ? parsed.items
          : parsed.description || "";
      const customerName = parsed.customerName?.trim() || "";

      const newTx: Transaction = {
        id: `demo-tx-${Date.now()}`,
        type: parsed.type,
        amount: parsed.amount,
        items: itemText,
        description: parsed.description || itemText,
        customerName,
        date: "Just now",
        timestamp: Date.now(),
        hasPendingWrites: !isOnline,
      };

      setDemoTransactions((prev) => [newTx, ...prev]);

      setDemoStore((prev) => ({
        ...prev,
        totalSales:
          prev.totalSales + (parsed.type === "sale" ? parsed.amount : 0),
        totalUdhaar: Math.max(
          0,
          prev.totalUdhaar +
            (parsed.type === "udhaar"
              ? parsed.amount
              : parsed.type === "payment"
                ? -parsed.amount
                : 0),
        ),
      }));

      if (customerName) {
        setDemoCustomers((prev) => {
          const idx = prev.findIndex(
            (c) => c.name.trim().toLowerCase() === customerName.toLowerCase(),
          );
          if (idx >= 0) {
            const updated = [...prev];
            const existing = updated[idx];
            const balanceDelta =
              parsed.type === "udhaar"
                ? parsed.amount
                : parsed.type === "payment"
                  ? -parsed.amount
                  : 0;
            const ltvDelta =
              parsed.type === "sale" || parsed.type === "udhaar"
                ? parsed.amount
                : 0;
            updated[idx] = {
              ...existing,
              balance: Math.max(0, existing.balance + balanceDelta),
              totalLTV: (existing.totalLTV || 0) + ltvDelta,
              lastSeen: "Just now",
            };
            updated.sort((a, b) => b.balance - a.balance);
            return updated;
          }

          if (parsed.type === "udhaar") {
            const added: CustomerType = {
              id: `demo-cust-${Date.now()}`,
              phone: "",
              name: customerName,
              balance: parsed.amount,
              totalLTV: parsed.amount,
              lastSeen: "Just now",
            };
            return [...prev, added].sort((a, b) => b.balance - a.balance);
          }

          return prev;
        });
      }
    },
    [isDemoMode, isOnline, storeId],
  );

  const addInventoryItem = useCallback(
    (item: Omit<InventoryItem, "id" | "updatedAt">) => {
      setInventoryItems((prev) => [
        {
          ...item,
          id: `inv-${Date.now()}`,
          updatedAt: "Just now",
        },
        ...prev,
      ]);
    },
    [],
  );

  const adjustInventoryQuantity = useCallback((id: string, delta: number) => {
    setInventoryItems((prev) =>
      prev.map((item) =>
        item.id === id
          ? {
              ...item,
              quantity: Math.max(0, item.quantity + delta),
              updatedAt: "Just now",
            }
          : item,
      ),
    );
  }, []);

  const openReminderForCustomer = useCallback((customer: CustomerType) => {
    const formattedBalance = customer.balance.toLocaleString();
    setSelectedAlert({
      title: `Udhaar Reminder • ${customer.name}`,
      desc: `Pending Udhaar balance of ₹${formattedBalance} for ${customer.name}.`,
      count: 1,
    });
    setAlertError(null);
    setIsAlertProcessing(false);
    setAlertNudge(
      `Namaste ${customer.name}, aapka ₹${formattedBalance} ka udhaar baki hai. Kripya aaj hi payment karein. DukaanMitra dwara bheja gaya sandesh.`,
    );
  }, []);

  const openRemindAll = useCallback(() => {
    const pending = customers.filter((c) => c.balance > 0);
    if (pending.length === 0) return;
    const totalPending = pending.reduce((sum, c) => sum + c.balance, 0);
    setSelectedAlert({
      title: "Bulk Udhaar Reminder",
      desc: `Send reminders to ${pending.length} customers with ₹${totalPending.toLocaleString()} total pending Udhaar.`,
      count: pending.length,
    });
    setAlertError(null);
    setIsAlertProcessing(false);
    setAlertNudge(
      `Namaste, aapka kirana khata udhaar baki hai (Total ₹${totalPending.toLocaleString()} across ${pending.length} accounts). Kripya jaldi payment karein. — ${store?.name?.replace(/\s*\(Live Demo\)\s*/i, "") || "DukaanMitra"}`,
    );
  }, [customers, store?.name]);

  const openAlertAction = useCallback(
    async (title: string, desc: string, count: number) => {
      setSelectedAlert({ title, desc, count });
      setAlertError(null);
      setAlertNudge("");
      setIsAlertProcessing(true);
      try {
        let nudge = "";
        if (isDemoMode) {
          await new Promise((r) => setTimeout(r, 800));
          const topCust = customers.find((c) => c.balance > 0);
          nudge = topCust
            ? `Namaste ${topCust.name}, aapka ₹${topCust.balance.toLocaleString()} ka udhaar baki hai. Kripya aaj hi payment karein. DukaanMitra dwara bheja gaya sandesh.`
            : "Namaste, aapka udhaar baki hai. Kripya aaj hi payment karein. DukaanMitra dwara bheja gaya sandesh.";
        } else {
          nudge = await generateAlertAction(title, desc);
        }
        setAlertNudge(nudge);
      } catch (error: unknown) {
        const message =
          error instanceof Error && error.message
            ? error.message
            : "Unable to generate WhatsApp nudge. Please try again.";
        setAlertError(message);
      } finally {
        setIsAlertProcessing(false);
      }
    },
    [isDemoMode, customers],
  );

  const handleExecuteBlast = async () => {
    setIsBlasting(true);
    setBlastProgress(0);

    const interval = setInterval(() => {
      setBlastProgress((prev) => {
        if (prev >= 100) {
          clearInterval(interval);
          return 100;
        }
        return prev + 10;
      });
    }, 100);

    await new Promise((r) => setTimeout(r, 1200));
    clearInterval(interval);
    setBlastProgress(100);
    setIsBlasting(false);

    if (selectedAlert) {
      const currentAlertTitle = selectedAlert.title;
      setTriggeredAlerts((prev) => new Set(prev).add(currentAlertTitle));
      setSelectedAlert(null);
      setTimeout(() => {
        setRemovingAlerts((prev) => new Set(prev).add(currentAlertTitle));
        setTimeout(() => {
          setHiddenAlerts((prev) => new Set(prev).add(currentAlertTitle));
        }, 500);
      }, 1000);
    }
  };

  const contextValue = useMemo(
    () => ({
      storeId,
      staffRole,
      isDemoMode,
      basePath,
      store,
      transactions,
      customers,
      inventoryItems,
      recordTransaction,
      addInventoryItem,
      adjustInventoryQuantity,
      openReminderForCustomer,
      openRemindAll,
      openAlertAction,
      triggeredAlerts,
      removingAlerts,
      hiddenAlerts,
    }),
    [
      storeId,
      staffRole,
      isDemoMode,
      basePath,
      store,
      transactions,
      customers,
      inventoryItems,
      recordTransaction,
      addInventoryItem,
      adjustInventoryQuantity,
      openReminderForCustomer,
      openRemindAll,
      openAlertAction,
      triggeredAlerts,
      removingAlerts,
      hiddenAlerts,
    ],
  );

  if (loading) {
    return (
      <div
        className="p-6 space-y-8 max-w-6xl mx-auto"
        aria-busy="true"
        aria-label="Loading Store Dashboard"
      >
        <div className="flex items-center justify-between animate-pulse">
          <div className="space-y-2">
            <div className="h-8 w-64 rounded-xl bg-slate-200" />
            <div className="h-4 w-44 rounded-lg bg-slate-100" />
          </div>
          <div className="h-10 w-32 rounded-full bg-indigo-50" />
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
          <SkeletonCard variant="stat" />
          <SkeletonCard variant="stat" />
          <SkeletonCard variant="stat" />
        </div>

        <SkeletonCard variant="banner" />

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-8">
          <SkeletonCard variant="list" rows={3} />
          <SkeletonCard variant="list" rows={3} />
        </div>
      </div>
    );
  }

  return (
    <StoreDashboardContext.Provider value={contextValue}>
      <div className="px-6 py-7 lg:px-10 space-y-6 max-w-6xl mx-auto">
        {inRouter && (
          <LegacyTabRedirect
            basePath={basePath}
            allowTeamBilling={staffRole === "OWNER"}
          />
        )}
        {syncError && (
          <ErrorBanner
            title="Unable to sync live store data"
            message={
              syncError.message ||
              "We could not connect to core-engine to refresh your store dashboard."
            }
            onRetry={handleRetrySync}
            retryLabel="Retry Sync"
          />
        )}

        {/* Store Header */}
        <header className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <div>
            <h1 className="text-2xl sm:text-[28px] font-extrabold text-slate-900 tracking-tight">
              {store?.name}
            </h1>
            <p className="text-sm font-medium text-slate-500 mt-0.5">
              Aapka Digital Munim Dashboard
            </p>
          </div>
          <div className="flex items-center gap-3 self-start sm:self-auto">
            {inRouter && staffRole === "OWNER" && (
              <Link
                to={`${basePath}/team-billing`}
                className="inline-flex items-center gap-2 px-4 py-2.5 rounded-full bg-white border border-slate-200 text-slate-700 hover:border-indigo-300 hover:text-indigo-700 text-xs font-bold transition-colors shadow-sm"
              >
                <Users size={15} />
                <span>Team &amp; Billing</span>
              </Link>
            )}
            <div
              className={cn(
                "inline-flex items-center gap-2 px-4 py-2.5 rounded-full text-xs font-bold",
                !isOnline
                  ? "bg-rose-100 text-rose-800"
                  : pendingLedgerWrites > 0
                    ? "bg-amber-100 text-amber-800"
                    : "bg-[#EEF0FF] text-[#4F39F6]",
              )}
            >
              {!isOnline ? (
                <>
                  <CloudOff size={16} />
                  <span>
                    Offline Cache
                    {pendingLedgerWrites > 0
                      ? ` (${pendingLedgerWrites} queued)`
                      : ""}
                  </span>
                </>
              ) : pendingLedgerWrites > 0 ? (
                <>
                  <RefreshCw size={16} className="animate-spin" />
                  <span>Syncing {pendingLedgerWrites} changes...</span>
                </>
              ) : (
                <>
                  <Clock size={16} />
                  <span>Live Updates</span>
                </>
              )}
            </div>
          </div>
        </header>

        {/* Dedicated Route Module Content */}
        {inRouter ? <Outlet /> : null}

        {/* Shared Reminder / Smart Alert Modal */}
        <ReminderModal
          selectedAlert={selectedAlert}
          alertNudge={alertNudge}
          alertError={alertError}
          isAlertProcessing={isAlertProcessing}
          isBlasting={isBlasting}
          blastProgress={blastProgress}
          onClose={() => {
            setSelectedAlert(null);
            setAlertError(null);
          }}
          onRetry={
            selectedAlert
              ? () =>
                  openAlertAction(
                    selectedAlert.title,
                    selectedAlert.desc,
                    selectedAlert.count,
                  )
              : undefined
          }
          onExecuteBlast={handleExecuteBlast}
        />
      </div>
    </StoreDashboardContext.Provider>
  );
};

export const StoreDashboard: React.FC<{
  storeId: string;
  staffRole?: StaffRole;
}> = ({ storeId, staffRole = "OWNER" }) => {
  const inRouter = useInRouterContext();

  if (inRouter) {
    return (
      <RouterAwareBasePath>
        {(basePath) => (
          <StoreDashboardShell
            storeId={storeId}
            staffRole={staffRole}
            basePath={basePath}
            inRouter={true}
          />
        )}
      </RouterAwareBasePath>
    );
  }

  return (
    <StoreDashboardShell
      storeId={storeId}
      staffRole={staffRole}
      basePath="/dashboard"
      inRouter={false}
    />
  );
};
