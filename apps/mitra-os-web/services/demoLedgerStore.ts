import type { ParsedTransaction, Transaction } from "../types";

export interface DemoStoreData {
  id: string;
  name: string;
  totalSales: number;
  totalUdhaar: number;
}

export interface DemoCustomerData {
  phone: string;
  name: string;
  totalLTV: number;
  balance: number;
  lastSeen: string;
}

export interface DemoLedgerSnapshot {
  store: DemoStoreData;
  transactions: Transaction[];
  customers: DemoCustomerData[];
}

const STORAGE_KEY = "dm_demo_ledger_v1";

type Listener = (snapshot: DemoLedgerSnapshot) => void;
const listeners = new Set<Listener>();

function createInitialSnapshot(): DemoLedgerSnapshot {
  const now = Date.now();
  return {
    store: {
      id: "sharma-kirana-demo",
      name: "Sharma Kirana & General Store (Live Demo)",
      totalSales: 45200,
      totalUdhaar: 12500,
    },
    transactions: [
      {
        id: "demo-tx-1",
        transId: "TXN-DEMO-1",
        storeId: "sharma-kirana-demo",
        phone: "",
        type: "sale",
        amount: 500,
        items: "2kg Sugar, Milk",
        description: "2kg Sugar, Milk",
        date: "Just now",
        timestamp: now - 60_000,
        customerName: "Walk-in Customer",
      },
      {
        id: "demo-tx-2",
        transId: "TXN-DEMO-2",
        storeId: "sharma-kirana-demo",
        phone: "9876543210",
        type: "udhaar",
        amount: 1500,
        items: "Flour 10kg, Cooking Oil",
        description: "Flour 10kg, Cooking Oil",
        date: "2 hours ago",
        timestamp: now - 7_200_000,
        customerName: "Ramesh Singh",
      },
      {
        id: "demo-tx-3",
        transId: "TXN-DEMO-3",
        storeId: "sharma-kirana-demo",
        phone: "9876543211",
        type: "payment",
        amount: 800,
        items: "Paid old udhaar",
        description: "Paid old udhaar",
        date: "Yesterday",
        timestamp: now - 86_400_000,
        customerName: "Suresh Kumar",
      },
    ],
    customers: [
      {
        phone: "9876543210",
        name: "Ramesh Singh",
        totalLTV: 4500,
        balance: 2500,
        lastSeen: "Today",
      },
      {
        phone: "9876543211",
        name: "Suresh Kumar",
        totalLTV: 1500,
        balance: 1500,
        lastSeen: "Yesterday",
      },
    ],
  };
}

function readFromStorage(): DemoLedgerSnapshot {
  if (typeof window === "undefined") {
    return createInitialSnapshot();
  }
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      return createInitialSnapshot();
    }
    const parsed = JSON.parse(raw) as DemoLedgerSnapshot;
    if (
      parsed &&
      parsed.store &&
      Array.isArray(parsed.transactions) &&
      Array.isArray(parsed.customers)
    ) {
      return parsed;
    }
  } catch {
    // Ignore storage read errors and fall back to default demo state
  }
  return createInitialSnapshot();
}

function writeToStorage(snapshot: DemoLedgerSnapshot): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(snapshot));
  } catch {
    // Ignore quota or privacy mode errors
  }
}

function notifyAll(snapshot: DemoLedgerSnapshot): void {
  listeners.forEach((listener) => {
    try {
      listener(snapshot);
    } catch {
      // Ignore subscriber errors
    }
  });
}

export function isDemoStore(storeId?: string): boolean {
  return !storeId || storeId === "demo-mode" || storeId === "sharma-kirana-demo";
}

export function getDemoLedgerSnapshot(): DemoLedgerSnapshot {
  return readFromStorage();
}

export function subscribeDemoLedger(listener: Listener): () => void {
  listeners.add(listener);

  const handleStorage = (event: StorageEvent) => {
    if (event.key === STORAGE_KEY) {
      listener(readFromStorage());
    }
  };

  if (typeof window !== "undefined") {
    window.addEventListener("storage", handleStorage);
  }

  return () => {
    listeners.delete(listener);
    if (typeof window !== "undefined") {
      window.removeEventListener("storage", handleStorage);
    }
  };
}

export function logDemoTransaction(
  parsed: ParsedTransaction,
  storeId = "sharma-kirana-demo",
  options?: { hasPendingWrites?: boolean },
): Transaction {
  const current = readFromStorage();
  const now = Date.now();
  const customerName = parsed.customerName?.trim() || "";
  const itemsText =
    ("items" in parsed && parsed.items?.trim()) ||
    parsed.description?.trim() ||
    (parsed.type === "payment"
      ? "Udhaar payment received"
      : parsed.type === "udhaar"
        ? "Credit purchase"
        : "Store sale");

  const newTx: Transaction = {
    id: `demo-tx-${now}-${Math.random().toString(36).slice(2, 6)}`,
    transId: `TXN-${now}`,
    storeId: isDemoStore(storeId) ? "sharma-kirana-demo" : storeId,
    phone: "",
    type: parsed.type,
    amount: parsed.amount,
    items: itemsText,
    description: parsed.description?.trim() || itemsText,
    customerName,
    date: "Just now",
    timestamp: now,
    ...(options?.hasPendingWrites ? { hasPendingWrites: true } : {}),
  };

  const nextStore: DemoStoreData = {
    ...current.store,
    totalSales:
      current.store.totalSales + (parsed.type === "sale" ? parsed.amount : 0),
    totalUdhaar: Math.max(
      0,
      current.store.totalUdhaar +
        (parsed.type === "udhaar"
          ? parsed.amount
          : parsed.type === "payment"
            ? -parsed.amount
            : 0),
    ),
  };

  const nextCustomers = [...current.customers];
  if (customerName) {
    const existingIdx = nextCustomers.findIndex(
      (c) => c.name.toLowerCase() === customerName.toLowerCase(),
    );
    const balanceDelta =
      parsed.type === "udhaar"
        ? parsed.amount
        : parsed.type === "payment"
          ? -parsed.amount
          : 0;

    if (existingIdx >= 0) {
      const existing = nextCustomers[existingIdx];
      nextCustomers[existingIdx] = {
        ...existing,
        balance: Math.max(0, existing.balance + balanceDelta),
        totalLTV: existing.totalLTV + (parsed.type === "sale" ? parsed.amount : 0),
        lastSeen: "Just now",
      };
    } else if (parsed.type === "udhaar" || parsed.type === "payment") {
      nextCustomers.unshift({
        phone: `demo-${now}`,
        name: customerName,
        totalLTV: Math.max(0, parsed.amount),
        balance: Math.max(0, balanceDelta),
        lastSeen: "Just now",
      });
    }
  }

  const nextSnapshot: DemoLedgerSnapshot = {
    store: nextStore,
    transactions: [newTx, ...current.transactions].slice(0, 50),
    customers: nextCustomers.sort((a, b) => b.balance - a.balance),
  };

  writeToStorage(nextSnapshot);
  notifyAll(nextSnapshot);
  return newTx;
}

export function clearDemoPendingWrites(): void {
  const current = readFromStorage();
  const hadPending = current.transactions.some((tx) => tx.hasPendingWrites);
  if (!hadPending) return;
  const nextSnapshot: DemoLedgerSnapshot = {
    ...current,
    transactions: current.transactions.map((tx) =>
      tx.hasPendingWrites ? { ...tx, hasPendingWrites: false } : tx,
    ),
  };
  writeToStorage(nextSnapshot);
  notifyAll(nextSnapshot);
}

export function resetDemoLedger(): void {
  const initial = createInitialSnapshot();
  writeToStorage(initial);
  notifyAll(initial);
}
