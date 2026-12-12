import React, { useState, useEffect, useMemo, useCallback } from "react";
import { useInRouterContext, useSearchParams } from "react-router-dom";
import { db } from "../firebase";
import {
  collection,
  query,
  where,
  limit,
  doc,
  updateDoc,
  serverTimestamp,
  DocumentData,
  DocumentSnapshot,
  QuerySnapshot,
} from "firebase/firestore";
import QRCode from "qrcode";
import {
  TrendingUp,
  Users,
  CreditCard,
  Clock,
  ArrowUpRight,
  ArrowDownRight,
  IndianRupee,
  CheckCircle2,
  Download,
  Package,
  AlertCircle,
  ExternalLink,
  FileText,
} from "lucide-react";
import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
  Cell,
} from "recharts";
import { cn } from "../lib/utils";
import { standeeOrderSchema } from "../lib/leadSchemas";
import { useFirestoreSubscription } from "../hooks/useFirestoreSubscription";
import { Button } from "./ui/Button";
import { Input } from "./ui/Input";
import { Card } from "./ui/Card";
import { StatWidget } from "./ui/StatWidget";
import { BulkCatalogImport } from "./BulkCatalogImport";
import { SkeletonCard } from "./ui/SkeletonCard";
import { EmptyState } from "./ui/EmptyState";
import { ErrorBanner } from "./ui/ErrorBanner";
import { useToast } from "./ui/ToastProvider";

const ENABLE_EXPERIMENTAL_TABS =
  import.meta.env.VITE_ENABLE_EXPERIMENTAL_TABS === "true";

interface StoreData {
  id: string;
  name: string;
  totalSales: number;
  totalUdhaar: number;
}

interface DashboardTransaction {
  id: string;
  type: "sale" | "udhaar" | "payment";
  amount: number;
  items?: string;
  description?: string;
  date?: string;
  timestamp: number;
  customerName?: string;
  customerPhone?: string;
}

interface DashboardCustomer {
  id?: string;
  phone: string;
  whatsappNumber?: string;
  name: string;
  totalLTV?: number;
  balance: number;
  lastSeen?: string;
}

type StoreTab = "overview" | "inventory" | "qr";

function parseStoreTab(raw: string | null): StoreTab | null {
  if (raw === "overview" || raw === "inventory" || raw === "qr") {
    return raw;
  }
  return null;
}

const RouterTabSync: React.FC<{ onTabChange: (tab: StoreTab) => void }> = ({
  onTabChange,
}) => {
  const [searchParams] = useSearchParams();
  useEffect(() => {
    const nextTab = parseStoreTab(searchParams.get("tab"));
    if (nextTab) {
      onTabChange(nextTab);
    }
  }, [searchParams, onTabChange]);
  return null;
};

export function buildUpiUri(upiId: string, shopName: string): string {
  const cleanUpi = upiId.trim();
  const cleanName = shopName.trim() || "DukaanMitra Merchant";
  return `upi://pay?pa=${encodeURIComponent(cleanUpi)}&pn=${encodeURIComponent(cleanName)}&cu=INR`;
}

export function buildWhatsAppReminderUrl(
  customer: Pick<DashboardCustomer, "name" | "phone" | "whatsappNumber" | "balance" | "totalLTV">,
  storeName: string,
): string {
  const rawPhone = customer.whatsappNumber || customer.phone || "";
  const digits = rawPhone.replace(/\D/g, "");
  const waPhone =
    digits.length === 10 ? `91${digits}` : digits.startsWith("91") ? digits : digits;
  const amount = customer.balance || customer.totalLTV || 0;
  const cleanStore = storeName.replace(/\s*\(Live Demo\)\s*$/i, "");
  const message = `Namaste ${customer.name}, this is a gentle reminder from ${cleanStore} regarding your pending udhaar balance of ₹${amount.toLocaleString("en-IN")}. Please settle at your convenience. Thank you!`;
  return `https://wa.me/${waPhone}?text=${encodeURIComponent(message)}`;
}

const DEMO_STORE: StoreData = {
  id: "sharma-kirana-demo",
  name: "Sharma Kirana & General Store (Live Demo)",
  totalSales: 45200,
  totalUdhaar: 12500,
};

const DEMO_TRANSACTIONS: DashboardTransaction[] = [
  {
    id: "1",
    type: "sale",
    amount: 500,
    items: "2kg Sugar, Milk",
    date: "Just now",
    timestamp: 5,
    customerName: "Walk-in",
    customerPhone: "",
  },
  {
    id: "2",
    type: "udhaar",
    amount: 1500,
    items: "Flour 10kg, Cooking Oil",
    date: "2 hours ago",
    timestamp: 4,
    customerName: "Suresh Kumar",
    customerPhone: "9876543211",
  },
  {
    id: "3",
    type: "payment",
    amount: 800,
    items: "Paid old udhaar",
    date: "Yesterday",
    timestamp: 3,
    customerName: "Ramesh Singh",
    customerPhone: "9876543210",
  },
  {
    id: "4",
    type: "sale",
    amount: 1250,
    items: "Basmati Rice 5kg, Dal 2kg",
    date: "Yesterday",
    timestamp: 2,
    customerName: "Anita Devi",
    customerPhone: "9876543213",
  },
  {
    id: "5",
    type: "udhaar",
    amount: 950,
    items: "Monthly Groceries",
    date: "2 days ago",
    timestamp: 1,
    customerName: "Ramesh Singh",
    customerPhone: "9876543210",
  },
];

const DEMO_CUSTOMERS: DashboardCustomer[] = [
  {
    id: "demo-cust-1",
    phone: "9876543210",
    name: "Ramesh Singh",
    totalLTV: 4500,
    balance: 4500,
    lastSeen: "Today",
  },
  {
    id: "demo-cust-2",
    phone: "9876543211",
    name: "Suresh Kumar",
    totalLTV: 1500,
    balance: 1500,
    lastSeen: "Yesterday",
  },
];

export const StoreDashboard: React.FC<{ storeId: string }> = ({ storeId }) => {
  const isDemoMode =
    storeId === "demo-mode" || storeId === "sharma-kirana-demo" || !storeId;
  const { toast, dismissToast } = useToast();
  const inRouter = useInRouterContext();
  const initialTab: StoreTab =
    (typeof window !== "undefined"
      ? parseStoreTab(new URLSearchParams(window.location.search).get("tab"))
      : null) ?? "overview";
  const [activeTab, setActiveTab] = useState<StoreTab>(initialTab);
  const [showAllTransactions, setShowAllTransactions] = useState(false);

  const storeSub = useFirestoreSubscription<StoreData | null>(
    () => doc(db, "stores", storeId),
    {
      enabled: !isDemoMode,
      initialData: null,
      key: `store:${storeId}`,
      transform: (snapshot) => {
        const docSnap = snapshot as DocumentSnapshot<DocumentData>;
        return docSnap.exists()
          ? ({ id: docSnap.id, ...docSnap.data() } as StoreData)
          : null;
      },
    },
  );

  const transactionsSub = useFirestoreSubscription<DashboardTransaction[]>(
    () =>
      query(
        collection(doc(db, "stores", storeId), "transactions"),
        limit(showAllTransactions ? 100 : 10),
      ),
    {
      enabled: !isDemoMode,
      initialData: [],
      key: `transactions:${storeId}:${showAllTransactions ? "all" : "recent"}`,
      transform: (snapshot) => {
        const querySnap = snapshot as QuerySnapshot<DocumentData>;
        const txs = querySnap.docs.map(
          (item) => ({ id: item.id, ...item.data() }) as DashboardTransaction,
        );
        // Memory sort to prevent index missing errors
        txs.sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));
        return txs;
      },
    },
  );

  const customersSub = useFirestoreSubscription<DashboardCustomer[]>(
    () =>
      query(
        collection(doc(db, "stores", storeId), "customers"),
        where("balance", ">", 0),
        limit(25),
      ),
    {
      enabled: !isDemoMode,
      initialData: [],
      key: `customers:${storeId}`,
      transform: (snapshot) => {
        const querySnap = snapshot as QuerySnapshot<DocumentData>;
        const custs = querySnap.docs.map(
          (item) => ({ id: item.id, ...item.data() }) as DashboardCustomer,
        );
        // Memory sort to prevent index missing errors
        custs.sort((a, b) => (b.balance || 0) - (a.balance || 0));
        return custs;
      },
    },
  );

  const store = isDemoMode ? DEMO_STORE : storeSub.data;
  const transactions = isDemoMode ? DEMO_TRANSACTIONS : transactionsSub.data;
  const customers = isDemoMode ? DEMO_CUSTOMERS : customersSub.data;
  const storeError = storeSub.error;
  const transactionsError = transactionsSub.error;
  const customersError = customersSub.error;
  const retryStore = storeSub.retry;
  const retryTransactions = transactionsSub.retry;
  const retryCustomers = customersSub.retry;

  const syncError = isDemoMode
    ? null
    : storeError || transactionsError || customersError;
  const loading =
    !isDemoMode && !syncError && (storeSub.loading || transactionsSub.loading);

  const handleRetrySync = useCallback(() => {
    if (isDemoMode) return;
    if (storeError) retryStore();
    if (transactionsError) retryTransactions();
    if (customersError) retryCustomers();
    if (!storeError && !transactionsError && !customersError) {
      retryStore();
      retryTransactions();
      retryCustomers();
    }
  }, [
    isDemoMode,
    storeError,
    transactionsError,
    customersError,
    retryStore,
    retryTransactions,
    retryCustomers,
  ]);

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

  // Udhaar reminder state
  const [reminderBanner, setReminderBanner] = useState<string | null>(null);
  const [reminderLinks, setReminderLinks] = useState<
    { name: string; url: string }[]
  >([]);
  const [remindedAt, setRemindedAt] = useState<Record<string, string>>({});

  // QR Standee state
  const [qrShopName, setQrShopName] = useState("Sharma Kirana & General Store");
  const [qrUpi, setQrUpi] = useState("sharmakirana@upi");
  const [hasEditedQrShop, setHasEditedQrShop] = useState(false);
  const [qrSvg, setQrSvg] = useState<string>("");
  const [qrError, setQrError] = useState<string | null>(null);
  const [qrFeedback, setQrFeedback] = useState<{
    type: "success" | "error";
    text: string;
  } | null>(null);

  // Acrylic Standee Order state
  const [showAcrylicForm, setShowAcrylicForm] = useState(false);
  const [acrylicPhone, setAcrylicPhone] = useState("");
  const [isOrderingAcrylic, setIsOrderingAcrylic] = useState(false);

  useEffect(() => {
    if (!isDemoMode && !hasEditedQrShop && store?.name) {
      setQrShopName(store.name);
    }
  }, [isDemoMode, hasEditedQrShop, store?.name]);

  const upiUri = useMemo(
    () => (qrUpi.trim() ? buildUpiUri(qrUpi, qrShopName) : ""),
    [qrUpi, qrShopName],
  );

  useEffect(() => {
    let cancelled = false;
    if (!upiUri || !qrUpi.includes("@")) {
      setQrSvg("");
      setQrError("Enter a valid UPI ID (e.g. shop@upi) to generate a scannable QR code.");
      return;
    }

    setQrError(null);
    QRCode.toString(upiUri, {
      type: "svg",
      width: 192,
      margin: 1,
      errorCorrectionLevel: "M",
      color: {
        dark: "#0f172a",
        light: "#ffffff",
      },
    })
      .then((svg) => {
        if (!cancelled) {
          setQrSvg(svg);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setQrError("Unable to generate QR code. Please check your UPI ID.");
          setQrSvg("");
        }
      });

    return () => {
      cancelled = true;
    };
  }, [upiUri, qrUpi]);

  const logReminderTimestamp = async (cust: DashboardCustomer) => {
    const key = cust.id || cust.phone;
    const formattedTime = new Date().toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit",
    });
    setRemindedAt((prev) => ({ ...prev, [key]: formattedTime }));

    if (!isDemoMode && cust.id) {
      try {
        await updateDoc(doc(db, "stores", storeId, "customers", cust.id), {
          lastReminderAt: serverTimestamp(),
        });
      } catch (err) {
        console.warn("Could not persist reminder timestamp:", err);
      }
    }
  };

  const handleSendReminder = async (cust: DashboardCustomer) => {
    const url = buildWhatsAppReminderUrl(
      cust,
      store?.name || "DukaanMitra Store",
    );
    window.open(url, "_blank", "noopener,noreferrer");
    await logReminderTimestamp(cust);
    setReminderLinks([]);
    setReminderBanner(`WhatsApp reminder opened for ${cust.name}`);
  };

  const handleRemindAll = async () => {
    if (customers.length === 0) {
      setReminderBanner("No pending udhaar customers to remind.");
      setReminderLinks([]);
      return;
    }

    const storeName = store?.name || "DukaanMitra Store";
    const links = customers.map((cust) => ({
      name: cust.name,
      url: buildWhatsAppReminderUrl(cust, storeName),
    }));

    // Open the first WhatsApp reminder immediately to respect browser popup policies,
    // and provide direct one-click links for every remaining pending customer inline.
    if (links[0]) {
      window.open(links[0].url, "_blank", "noopener,noreferrer");
    }

    await Promise.all(customers.map((cust) => logReminderTimestamp(cust)));
    setReminderLinks(links);
    setReminderBanner(
      `WhatsApp reminders ready for all ${customers.length} pending customers`,
    );
  };

  const handleDownloadStandeePdf = () => {
    setQrFeedback(null);
    if (!qrSvg) {
      setQrFeedback({
        type: "error",
        text: "Please enter a valid UPI ID before exporting the standee.",
      });
      return;
    }

    const safeShopName = qrShopName
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;");
    const safeUpi = qrUpi
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;");

    const printableHtml = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>${safeShopName} - UPI QR Standee</title>
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; display: flex; justify-content: center; align-items: center; min-height: 100vh; margin: 0; background: #f8fafc; }
    .standee { width: 340px; border: 8px solid #0f172a; border-radius: 36px; padding: 12px; background: #fff; }
    .card { background: #4f46e5; border-radius: 28px; padding: 32px 24px; text-align: center; color: #fff; }
    .brand { font-size: 28px; font-weight: 900; font-style: italic; margin: 0; }
    .sub { font-size: 10px; letter-spacing: 0.35em; text-transform: uppercase; opacity: 0.85; margin: 6px 0 24px; }
    .qr-box { background: #fff; border-radius: 20px; padding: 16px; display: inline-block; }
    .qr-box svg { width: 192px; height: 192px; display: block; }
    .shop { font-size: 20px; font-weight: 800; margin: 20px 0 8px; }
    .upi { display: inline-block; background: rgba(30, 27, 75, 0.5); padding: 6px 14px; border-radius: 999px; font-size: 12px; font-weight: 700; letter-spacing: 0.08em; }
  </style>
</head>
<body>
  <div class="standee">
    <div class="card">
      <h1 class="brand">DukaanMitra</h1>
      <p class="sub">Scan &amp; Pay with any UPI App</p>
      <div class="qr-box">${qrSvg}</div>
      <p class="shop">${safeShopName}</p>
      <div class="upi">${safeUpi}</div>
    </div>
  </div>
  <script>window.onload = function() { window.print(); };</script>
</body>
</html>`;

    const printWindow = window.open("", "_blank", "width=480,height=680");
    if (printWindow) {
      printWindow.document.open();
      printWindow.document.write(printableHtml);
      printWindow.document.close();
      setQrFeedback({
        type: "success",
        text: "Print-ready standee opened. Choose 'Save as PDF' in the print dialog.",
      });
      return;
    }

    // Fallback when popups are blocked: download the standee SVG directly
    const blob = new Blob([qrSvg], { type: "image/svg+xml;charset=utf-8" });
    const objectUrl = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = objectUrl;
    link.download = `${qrShopName.toLowerCase().replace(/[^a-z0-9]+/g, "-") || "dukaanmitra"}-upi-qr.svg`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(objectUrl);

    setQrFeedback({
      type: "success",
      text: "QR standee file downloaded (popups were blocked by your browser).",
    });
  };

  const handleOrderAcrylicSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setQrFeedback(null);

    const parsed = standeeOrderSchema.safeParse({
      shopName: qrShopName,
      upiId: qrUpi,
      phone: acrylicPhone,
      storeId: store?.id || storeId || "demo-mode",
    });

    if (!parsed.success) {
      setQrFeedback({
        type: "error",
        text:
          parsed.error.issues[0]?.message ||
          "Please provide a valid shop name, UPI ID, and 10-digit WhatsApp number.",
      });
      return;
    }

    setIsOrderingAcrylic(true);
    try {
      const response = await fetch("/api/standee-orders", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(parsed.data),
      });
      const payload = await response.json().catch(() => ({}));

      if (response.status !== 201) {
        setQrFeedback({
          type: "error",
          text:
            payload.error ||
            "Unable to submit your acrylic standee order right now. Please try again.",
        });
        return;
      }

      setQrFeedback({
        type: "success",
        text:
          payload.message ||
          "Acrylic standee order request submitted! We will confirm delivery details on WhatsApp.",
      });
      setAcrylicPhone("");
      setShowAcrylicForm(false);
    } catch {
      setQrFeedback({
        type: "error",
        text: "Network error while submitting your acrylic standee request. Please try again.",
      });
    } finally {
      setIsOrderingAcrylic(false);
    }
  };

  const visibleTransactions = showAllTransactions
    ? transactions
    : transactions.slice(0, 3);

  const chartData = [
    { name: "Sales", value: store?.totalSales || 0, color: "#10b981" },
    { name: "Udhaar", value: store?.totalUdhaar || 0, color: "#ef4444" },
  ];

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
    <div className="p-6 space-y-8 max-w-6xl mx-auto">
      {inRouter && <RouterTabSync onTabChange={setActiveTab} />}
      {syncError && (
        <ErrorBanner
          title="Unable to sync live store data"
          message={
            syncError.message ||
            "We could not connect to Firestore to refresh your store dashboard."
          }
          onRetry={handleRetrySync}
          retryLabel="Retry Sync"
        />
      )}
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl sm:text-3xl font-extrabold text-slate-900 tracking-tight">
            {store?.name}
          </h1>
          <p className="text-sm text-slate-500 font-medium mt-0.5">
            Aapka Digital Munim Dashboard
          </p>
        </div>
        <div className="inline-flex items-center gap-2 bg-indigo-50 text-indigo-700 px-4 py-2 rounded-full text-xs font-semibold self-start sm:self-auto">
          <Clock size={16} />
          <span>{isDemoMode ? "Live Demo Data" : "Live Updates"}</span>
        </div>
      </div>

      {/* Tabs — pruned to verified functional surfaces (Overview & QR Assets) */}
      <div className="flex space-x-8 border-b border-slate-200 overflow-x-auto no-scrollbar">
        <button
          type="button"
          onClick={() => setActiveTab("overview")}
          className={`pb-3.5 text-xs font-extrabold uppercase tracking-wider transition-colors whitespace-nowrap ${
            activeTab === "overview"
              ? "border-b-2 border-indigo-600 text-indigo-600"
              : "border-b-2 border-transparent text-slate-500 hover:text-slate-800"
          }`}
        >
          Overview
        </button>
        <button
          type="button"
          onClick={() => setActiveTab("inventory")}
          className={`pb-3.5 text-xs font-extrabold uppercase tracking-wider transition-colors whitespace-nowrap ${
            activeTab === "inventory"
              ? "border-b-2 border-indigo-600 text-indigo-600"
              : "border-b-2 border-transparent text-slate-500 hover:text-slate-800"
          }`}
        >
          Inventory
        </button>
        <button
          type="button"
          onClick={() => setActiveTab("qr")}
          className={`pb-3.5 text-xs font-extrabold uppercase tracking-wider transition-colors whitespace-nowrap ${
            activeTab === "qr"
              ? "border-b-2 border-indigo-600 text-indigo-600"
              : "border-b-2 border-transparent text-slate-500 hover:text-slate-800"
          }`}
        >
          QR Assets
        </button>
        {ENABLE_EXPERIMENTAL_TABS && (
          <span className="pb-3.5 text-xs font-bold uppercase tracking-wider text-slate-400">
            Experimental Modules Enabled
          </span>
        )}
      </div>

      {activeTab === "inventory" && (
        <BulkCatalogImport
          storeId={storeId}
          onSwitchToScanner={() => setActiveTab("overview")}
        />
      )}
      {activeTab === "overview" && (
        <>
          {/* Stats Grid */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
            <StatWidget
              label="Total Sales"
              value={`₹${(store?.totalSales || 0).toLocaleString("en-IN")}`}
              icon={<TrendingUp size={24} />}
              color="emerald"
              trend={{ value: 12, isUp: true }}
            />
            <StatWidget
              label="Total Udhaar"
              value={`₹${(store?.totalUdhaar || 0).toLocaleString("en-IN")}`}
              icon={<CreditCard size={24} />}
              color="rose"
              trend={{ value: 5, isUp: false }}
            />
            <StatWidget
              label="Pending Customers"
              value={customers.length}
              icon={<Users size={24} />}
              color="indigo"
            />
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            {/* Recent Transactions */}
            <Card>
              <Card.Header className="flex-row items-center justify-between">
                <Card.Title as="h2">Recent Transactions</Card.Title>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-9 px-3 text-[11px]"
                  onClick={() => setShowAllTransactions((prev) => !prev)}
                >
                  {showAllTransactions
                    ? "Show Less"
                    : `View All${transactions.length > 3 ? ` (${transactions.length})` : ""}`}
                </Button>
              </Card.Header>
              <Card.Content>
                {visibleTransactions.length === 0 ? (
                  <EmptyState
                    icon={<FileText className="w-6 h-6" aria-hidden="true" />}
                    iconTone="indigo"
                    title="No transactions recorded yet"
                    description="New sales, udhaar entries, and payments logged via WhatsApp will appear here automatically."
                  />
                ) : (
                  visibleTransactions.map((tx) => (
                    <div
                      key={tx.id}
                      className="flex items-center justify-between p-3.5 hover:bg-slate-50 rounded-2xl transition-colors border border-transparent hover:border-slate-100"
                    >
                      <div className="flex items-center gap-3.5">
                        <div
                          className={cn(
                            "w-11 h-11 rounded-full flex items-center justify-center shrink-0",
                            tx.type === "sale"
                              ? "bg-emerald-100 text-success-fg"
                              : tx.type === "udhaar"
                                ? "bg-rose-100 text-danger-fg"
                                : "bg-emerald-100 text-success-fg",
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
                        <div>
                          <p className="text-sm font-bold text-slate-900 capitalize">
                            {tx.type}
                          </p>
                          <p className="text-xs text-slate-500">
                            {tx.items || tx.description || "No description"}
                          </p>
                        </div>
                      </div>
                      <div className="text-right">
                        <p
                          className={cn(
                            "text-sm font-extrabold",
                            tx.type === "udhaar"
                              ? "text-danger-fg"
                              : "text-success-fg",
                          )}
                        >
                          {tx.type === "udhaar" ? "-" : "+"}₹
                          {tx.amount.toLocaleString("en-IN")}
                        </p>
                        {tx.date && (
                          <p className="text-[11px] text-muted-on-light">{tx.date}</p>
                        )}
                      </div>
                    </div>
                  ))
                )}
              </Card.Content>
            </Card>

            {/* Top Udhaar Customers */}
            <Card>
              <Card.Header className="flex-row items-center justify-between">
                <Card.Title as="h2">Top Udhaar Customers</Card.Title>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-9 px-3 text-[11px]"
                  onClick={handleRemindAll}
                >
                  Remind All
                </Button>
              </Card.Header>
              <Card.Content>
                {reminderBanner && (
                  <div
                    role="status"
                    className="mb-3 px-3.5 py-2.5 rounded-xl bg-emerald-50 border border-emerald-200 text-xs font-semibold text-emerald-800 space-y-2"
                  >
                    <div className="flex items-center gap-2">
                      <CheckCircle2
                        size={16}
                        className="text-emerald-600 shrink-0"
                      />
                      <span>{reminderBanner}</span>
                    </div>
                    {reminderLinks.length > 1 && (
                      <div className="flex flex-wrap gap-2 pl-6">
                        {reminderLinks.map((item) => (
                          <a
                            key={item.name}
                            href={item.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white border border-emerald-200 text-emerald-700 hover:bg-emerald-100 text-[11px] font-bold transition-colors"
                          >
                            <span>{item.name}</span>
                            <ExternalLink size={11} />
                          </a>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {customers.length === 0 ? (
                  <EmptyState
                    icon={<Users className="w-6 h-6" aria-hidden="true" />}
                    iconTone="rose"
                    title="No pending udhaar balances"
                    description="Customers with open credit balances will appear here automatically."
                  />
                ) : (
                  customers.map((cust) => {
                    const key = cust.id || cust.phone;
                    const amount = cust.balance || cust.totalLTV || 0;
                    const lastReminded = remindedAt[key];
                    return (
                      <div
                        key={key}
                        className="flex items-center justify-between p-4 bg-slate-50/70 rounded-2xl border border-slate-100"
                      >
                        <div className="flex items-center gap-3.5">
                          <div className="w-11 h-11 bg-indigo-600 text-white rounded-full flex items-center justify-center font-bold text-sm shrink-0">
                            {cust.name[0]}
                          </div>
                          <div>
                            <p className="text-sm font-bold text-slate-900">
                              {cust.name}
                            </p>
                            <p className="text-xs text-slate-500">
                              {lastReminded
                                ? `Reminded at ${lastReminded}`
                                : `Last seen: ${cust.lastSeen || "Today"}`}
                            </p>
                          </div>
                        </div>
                        <div className="flex flex-col items-end gap-1.5">
                          <p className="text-sm font-extrabold text-danger-fg">
                            ₹{amount.toLocaleString("en-IN")}
                          </p>
                          <Button
                            type="button"
                            size="sm"
                            variant="primary"
                            className="h-7 px-3 text-[10px] rounded-lg"
                            onClick={() => handleSendReminder(cust)}
                          >
                            Send Reminder
                          </Button>
                        </div>
                      </div>
                    );
                  })
                )}
              </Card.Content>

              {/* Chart */}
              <div className="h-44 mt-6">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={chartData}>
                    <CartesianGrid strokeDasharray="3 3" vertical={false} />
                    <XAxis dataKey="name" axisLine={false} tickLine={false} />
                    <YAxis axisLine={false} tickLine={false} hide />
                    <Tooltip cursor={{ fill: "transparent" }} />
                    <Bar dataKey="value" radius={[8, 8, 0, 0]}>
                      {chartData.map((entry, index) => (
                        <Cell key={`cell-${index}`} fill={entry.color} />
                      ))}
                    </Bar>
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </Card>
          </div>
        </>
      )}

      {activeTab === "qr" && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 items-start py-4">
          <div className="lg:col-span-7 space-y-6">
            <div className="space-y-2">
              <h3 className="text-3xl font-black text-slate-900 italic tracking-tight leading-none">
                Smart Standee
              </h3>
              <p className="text-slate-500 text-sm font-bold uppercase opacity-80 italic tracking-tight">
                Scannable UPI QR code ready for counter print or acrylic standee order.
              </p>
            </div>

            <Card className="p-8 space-y-6">
              <h4 className="text-[10px] font-black text-slate-400 uppercase tracking-widest">
                Customize Standee
              </h4>
              <div className="grid sm:grid-cols-2 gap-6">
                <Input
                  label="Shop Display Name"
                  value={qrShopName}
                  onChange={(e) => {
                    setHasEditedQrShop(true);
                    setQrShopName(e.target.value);
                  }}
                />
                <Input
                  label="UPI Identifier"
                  value={qrUpi}
                  onChange={(e) => setQrUpi(e.target.value)}
                />
              </div>

              {qrFeedback && (
                <div
                  role={qrFeedback.type === "error" ? "alert" : "status"}
                  className={cn(
                    "px-4 py-3 rounded-2xl text-xs font-bold flex items-center gap-2 border",
                    qrFeedback.type === "success"
                      ? "bg-emerald-50 border-emerald-200 text-emerald-800"
                      : "bg-rose-50 border-rose-200 text-rose-700",
                  )}
                >
                  {qrFeedback.type === "success" ? (
                    <CheckCircle2 size={16} className="shrink-0" />
                  ) : (
                    <AlertCircle size={16} className="shrink-0" />
                  )}
                  <span>{qrFeedback.text}</span>
                </div>
              )}

              <div className="flex flex-col sm:flex-row gap-4 pt-2">
                <Button
                  type="button"
                  variant="secondary"
                  className="flex-1"
                  leftIcon={<Download size={16} />}
                  onClick={handleDownloadStandeePdf}
                >
                  Download PDF
                </Button>
                <Button
                  type="button"
                  variant="primary"
                  className="flex-1"
                  leftIcon={<Package size={16} />}
                  onClick={() => {
                    setQrFeedback(null);
                    setShowAcrylicForm((prev) => !prev);
                  }}
                >
                  {showAcrylicForm ? "Close Order Form" : "Order Acrylic"}
                </Button>
              </div>

              {showAcrylicForm && (
                <form
                  onSubmit={handleOrderAcrylicSubmit}
                  className="pt-4 border-t border-slate-100 space-y-4"
                  noValidate
                >
                  <p className="text-xs font-bold text-slate-600">
                    Enter your WhatsApp number so our team can confirm shipping
                    for your printed acrylic standee.
                  </p>
                  <div className="flex flex-col sm:flex-row gap-3">
                    <div className="flex-1">
                      <Input
                        label="WhatsApp Delivery Number"
                        type="tel"
                        placeholder="9876543210"
                        value={acrylicPhone}
                        onChange={(e) => setAcrylicPhone(e.target.value)}
                        disabled={isOrderingAcrylic}
                      />
                    </div>
                    <div className="flex items-end">
                      <Button
                        type="submit"
                        variant="primary"
                        isLoading={isOrderingAcrylic}
                        disabled={isOrderingAcrylic}
                        className="w-full sm:w-auto"
                      >
                        Submit Order Request
                      </Button>
                    </div>
                  </div>
                </form>
              )}
            </Card>
          </div>

          <div className="lg:col-span-5 flex justify-center">
            <div className="bg-white p-2 shadow-2xl rounded-[3rem] border-[8px] border-gray-900 max-w-sm w-full">
              <div className="bg-indigo-600 rounded-[2.5rem] p-8 text-center text-white space-y-6 flex flex-col items-center">
                <div className="space-y-1">
                  <h4 className="text-3xl font-black italic tracking-tighter">
                    DukaanMitra
                  </h4>
                  <p className="text-[8px] font-black uppercase tracking-[0.4em] opacity-80">
                    Scan &amp; Pay with UPI
                  </p>
                </div>

                <div
                  data-testid="upi-qr-preview"
                  data-upi-uri={upiUri}
                  className="bg-white p-4 rounded-3xl shadow-inner flex items-center justify-center w-52 h-52"
                >
                  {qrSvg ? (
                    <div
                      aria-label={`UPI Payment QR Code for ${qrShopName}`}
                      className="w-full h-full [&>svg]:w-full [&>svg]:h-full"
                      dangerouslySetInnerHTML={{ __html: qrSvg }}
                    />
                  ) : (
                    <p className="text-xs font-bold text-slate-500 px-3">
                      {qrError || "Generating QR..."}
                    </p>
                  )}
                </div>

                <div className="space-y-2 w-full">
                  <p className="font-black text-xl tracking-tight truncate px-4">
                    {qrShopName || "Your Shop Name"}
                  </p>
                  <div className="bg-indigo-800/50 py-2 px-4 rounded-full inline-block max-w-full">
                    <p className="text-[10px] font-bold tracking-widest opacity-90 truncate">
                      {qrUpi || "yourshop@upi"}
                    </p>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
