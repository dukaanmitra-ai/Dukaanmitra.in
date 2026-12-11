import React, { useState, useEffect, useCallback, useMemo } from "react";
import { Outlet, useLocation } from "react-router-dom";
import { db } from "../firebase";
import {
  collection,
  query,
  where,
  limit,
  onSnapshot,
  doc,
} from "firebase/firestore";
import { Clock } from "lucide-react";
import { generateAlertAction } from "../services/geminiService";
import { logTransaction } from "../services/storeService";
import {
  Transaction,
  Customer as CustomerType,
  InventoryItem,
  ParsedTransaction,
} from "../types";
import {
  StoreDashboardContext,
  StoreData,
  AlertModalTarget,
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
  if (ts && typeof ts === "object" && "toMillis" in ts && typeof ts.toMillis === "function") {
    return ts.toMillis();
  }
  return 0;
}

export const StoreDashboard: React.FC<{ storeId: string }> = ({ storeId }) => {
  const location = useLocation();
  const isDemoMode =
    storeId === "demo-mode" || storeId === "sharma-kirana-demo" || !storeId;
  const basePath = location.pathname.startsWith("/demo")
    ? "/demo"
    : "/dashboard";

  const [store, setStore] = useState<StoreData | null>(null);
  const [transactions, setTransactions] = useState<Transaction[]>([]);
  const [customers, setCustomers] = useState<CustomerType[]>([]);
  const [inventoryItems, setInventoryItems] = useState<InventoryItem[]>(
    INITIAL_DEMO_INVENTORY,
  );
  const [loading, setLoading] = useState(true);

  const [selectedAlert, setSelectedAlert] = useState<AlertModalTarget | null>(
    null,
  );
  const [alertNudge, setAlertNudge] = useState("");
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
      setStore(INITIAL_DEMO_STORE);
      setTransactions(INITIAL_DEMO_TRANSACTIONS);
      setCustomers(INITIAL_DEMO_CUSTOMERS);
      setLoading(false);
      return;
    }

    const storeRef = doc(db, "stores", storeId);
    const unsubscribeStore = onSnapshot(storeRef, (snapshot) => {
      if (snapshot.exists()) {
        setStore({ id: snapshot.id, ...snapshot.data() } as StoreData);
      }
    });

    const transactionsRef = collection(storeRef, "transactions");
    const qTransactions = query(transactionsRef, limit(50));
    const unsubscribeTransactions = onSnapshot(qTransactions, (snapshot) => {
      const txs = snapshot.docs.map(
        (d) => ({ id: d.id, ...d.data() }) as Transaction,
      );
      txs.sort(
        (a, b) =>
          getTimestampMillis(b.timestamp) - getTimestampMillis(a.timestamp),
      );
      setTransactions(txs);
      setLoading(false);
    });

    const customersRef = collection(storeRef, "customers");
    const qCustomers = query(customersRef, where("balance", ">", 0), limit(50));
    const unsubscribeCustomers = onSnapshot(qCustomers, (snapshot) => {
      const custs = snapshot.docs.map(
        (d) => ({ id: d.id, ...d.data() }) as unknown as CustomerType,
      );
      custs.sort((a, b) => b.balance - a.balance);
      setCustomers(custs);
    });

    return () => {
      unsubscribeStore();
      unsubscribeTransactions();
      unsubscribeCustomers();
    };
  }, [storeId, isDemoMode]);

  const recordTransaction = useCallback(
    async (parsed: ParsedTransaction) => {
      if (!isDemoMode) {
        await logTransaction(storeId, parsed);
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
      };

      setTransactions((prev) => [newTx, ...prev]);

      setStore((prev) => {
        if (!prev) return prev;
        return {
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
        };
      });

      if (customerName) {
        setCustomers((prev) => {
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
    [isDemoMode, storeId],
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
    setIsAlertProcessing(false);
    setAlertNudge(
      `Namaste, aapka kirana khata udhaar baki hai (Total ₹${totalPending.toLocaleString()} across ${pending.length} accounts). Kripya jaldi payment karein. — ${store?.name?.replace(/\s*\(Live Demo\)\s*/i, "") || "DukaanMitra"}`,
    );
  }, [customers, store?.name]);

  const openAlertAction = useCallback(
    async (title: string, desc: string, count: number) => {
      setSelectedAlert({ title, desc, count });
      setIsAlertProcessing(true);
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
      setIsAlertProcessing(false);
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
      <div className="p-8 text-center text-gray-500">Loading your Munim...</div>
    );
  }

  return (
    <StoreDashboardContext.Provider value={contextValue}>
      <div className="px-6 py-7 lg:px-10 space-y-6 max-w-6xl mx-auto">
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
          <div className="inline-flex items-center gap-2 px-4 py-2.5 rounded-full bg-[#EEF0FF] text-[#4F39F6] text-xs font-bold self-start sm:self-auto">
            <Clock size={16} />
            <span>Live Updates</span>
          </div>
        </header>

        {/* Dedicated Route Module Content */}
        <Outlet />

        {/* Shared Reminder / Smart Alert Modal */}
        <ReminderModal
          selectedAlert={selectedAlert}
          alertNudge={alertNudge}
          isAlertProcessing={isAlertProcessing}
          isBlasting={isBlasting}
          blastProgress={blastProgress}
          onClose={() => setSelectedAlert(null)}
          onExecuteBlast={handleExecuteBlast}
        />
      </div>
    </StoreDashboardContext.Provider>
  );
};
