import React, { useState, useEffect, useMemo } from "react";
import { Link } from "react-router-dom";
import { db } from "../firebase";
import {
  collection,
  query,
  where,
  limit,
  onSnapshot,
  doc,
} from "firebase/firestore";
import {
  TrendingUp,
  Users,
  CreditCard,
  Clock,
  ArrowUpRight,
  ArrowDownRight,
  IndianRupee,
  Bell,
  Sparkles,
  Download,
  ExternalLink,
  CheckCircle2,
  AlertCircle,
  Lock,
  MessageSquare,
  Camera,
  Megaphone,
  Copy,
  X,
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
import {
  StoreCustomer,
  StoreSubscription,
  StoreTransaction,
} from "../types";
import {
  buildUpiPaymentUri,
  exportStandeePdf,
  exportStandeePng,
  generateUpiQrDataUrl,
  isValidUpiId,
} from "../lib/upiQr";
import { Button } from "./ui/Button";
import { Input } from "./ui/Input";
import { Card } from "./ui/Card";
import { StatWidget } from "./ui/StatWidget";

interface StoreData {
  id: string;
  name: string;
  totalSales: number;
  totalUdhaar: number;
  whatsappNumber?: string;
  subscription?: StoreSubscription;
}

type DashboardTab =
  | "overview"
  | "live-desk"
  | "inventory"
  | "alerts"
  | "marketing"
  | "qr";

interface NoticeBanner {
  type: "success" | "error" | "info";
  message: string;
}

export function toTimestampMs(value: unknown): number {
  if (!value) return 0;
  if (typeof value === "number") return value;
  if (value instanceof Date) return value.getTime();
  if (typeof value === "string") {
    const parsed = Date.parse(value);
    return Number.isNaN(parsed) ? 0 : parsed;
  }
  if (typeof value === "object") {
    const maybeTs = value as {
      toMillis?: () => number;
      toDate?: () => Date;
      seconds?: number;
    };
    if (typeof maybeTs.toMillis === "function") return maybeTs.toMillis();
    if (typeof maybeTs.toDate === "function") return maybeTs.toDate().getTime();
    if (typeof maybeTs.seconds === "number") return maybeTs.seconds * 1000;
  }
  return 0;
}

export function formatTimestamp(value: unknown, fallback = "No date recorded"): string {
  const ms = toTimestampMs(value);
  if (!ms) {
    if (typeof value === "string" && value.trim()) return value.trim();
    return fallback;
  }
  return new Intl.DateTimeFormat("en-IN", {
    day: "numeric",
    month: "short",
    year: "numeric",
  }).format(new Date(ms));
}

export function buildWhatsAppReminderUrl(
  customer: StoreCustomer,
  shopName: string,
): string {
  const amountText = `₹${Number(customer.balance || 0).toLocaleString("en-IN")}`;
  const message = `Namaste ${customer.name} ji, ${shopName} ki taraf se reminder: aapka ${amountText} ka udhaar balance pending hai. Kripya suvidha anusar payment kar dein. Dhanyavaad!`;
  const rawPhone = customer.whatsappNumber || customer.phone || "";
  const cleanDigits = rawPhone.replace(/\D/g, "");
  const phoneWithCountry =
    cleanDigits.length === 10 ? `91${cleanDigits}` : cleanDigits;
  return phoneWithCountry
    ? `https://wa.me/${phoneWithCountry}?text=${encodeURIComponent(message)}`
    : `https://wa.me/?text=${encodeURIComponent(message)}`;
}

interface GatedTabProps {
  badge: string;
  title: string;
  description: string;
  icon: React.ReactNode;
  highlights: string[];
  actionLabel: string;
  onAction?: () => void;
  actionTo?: string;
}

const GatedFeatureCard: React.FC<GatedTabProps> = ({
  badge,
  title,
  description,
  icon,
  highlights,
  actionLabel,
  onAction,
  actionTo,
}) => (
  <Card className="p-8 sm:p-12 border-2 border-slate-200 bg-gradient-to-br from-slate-50 to-white">
    <div className="max-w-2xl mx-auto text-center space-y-6">
      <div className="inline-flex items-center gap-2 px-4 py-1.5 rounded-full bg-amber-100 text-amber-900 text-xs font-black uppercase tracking-widest">
        <Lock size={14} />
        <span>{badge}</span>
      </div>

      <div className="w-16 h-16 mx-auto rounded-2xl bg-indigo-50 text-indigo-600 flex items-center justify-center">
        {icon}
      </div>

      <div className="space-y-2">
        <h2 className="text-2xl sm:text-3xl font-black text-slate-900 tracking-tight">
          {title}
        </h2>
        <p className="text-sm sm:text-base text-slate-600 leading-relaxed">
          {description}
        </p>
      </div>

      <div className="grid sm:grid-cols-3 gap-3 text-left pt-2">
        {highlights.map((item) => (
          <div
            key={item}
            className="p-4 rounded-2xl bg-white border border-slate-200 text-xs font-semibold text-slate-700"
          >
            {item}
          </div>
        ))}
      </div>

      <div className="pt-2 flex justify-center">
        {actionTo ? (
          <Link
            to={actionTo}
            className="inline-flex items-center gap-2 px-6 py-3 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-bold transition-colors"
          >
            <span>{actionLabel}</span>
            <ExternalLink size={16} />
          </Link>
        ) : (
          <Button variant="primary" onClick={onAction}>
            {actionLabel}
          </Button>
        )}
      </div>
    </div>
  </Card>
);

export const StoreDashboard: React.FC<{ storeId: string }> = ({ storeId }) => {
  const isDemoMode = storeId === "demo-mode";

  const [store, setStore] = useState<StoreData | null>(null);
  const [transactions, setTransactions] = useState<StoreTransaction[]>([]);
  const [customers, setCustomers] = useState<StoreCustomer[]>([]);
  const [loading, setLoading] = useState(true);

  const [activeTab, setActiveTab] = useState<DashboardTab>("overview");
  const [notice, setNotice] = useState<NoticeBanner | null>(null);
  const [showAllTransactionsModal, setShowAllTransactionsModal] = useState(false);
  const [showRemindAllModal, setShowRemindAllModal] = useState(false);

  // UPI QR Standee state
  const [qrShopName, setQrShopName] = useState("My Retail Store");
  const [qrUpi, setQrUpi] = useState("dukaan@upi");
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);
  const [qrError, setQrError] = useState<string | null>(null);
  const [isExportingStandee, setIsExportingStandee] = useState(false);

  useEffect(() => {
    if (isDemoMode) {
      const now = Date.now();
      setStore({
        id: "demo-mode",
        name: "Sharma Kirana & General Store (Live Demo)",
        totalSales: 45200,
        totalUdhaar: 4000,
      });
      setQrShopName("Sharma Kirana & General Store");
      setTransactions([
        {
          id: "demo-tx-1",
          storeId: "demo-mode",
          customerId: "demo-cust-1",
          type: "sale",
          amount: 500,
          description: "2kg Sugar, Amul Milk",
          timestamp: now - 15 * 60 * 1000,
        },
        {
          id: "demo-tx-2",
          storeId: "demo-mode",
          customerId: "demo-cust-1",
          type: "udhaar",
          amount: 1500,
          description: "Flour 10kg, Cooking Oil",
          timestamp: now - 2 * 60 * 60 * 1000,
        },
        {
          id: "demo-tx-3",
          storeId: "demo-mode",
          customerId: "demo-cust-2",
          type: "payment",
          amount: 800,
          description: "Paid previous udhaar balance",
          timestamp: now - 24 * 60 * 60 * 1000,
        },
      ]);
      setCustomers([
        {
          id: "demo-cust-1",
          storeId: "demo-mode",
          name: "Ramesh Singh",
          whatsappNumber: "9876543210",
          balance: 2500,
          lastTransactionAt: now - 2 * 60 * 60 * 1000,
        },
        {
          id: "demo-cust-2",
          storeId: "demo-mode",
          name: "Suresh Kumar",
          whatsappNumber: "9876543211",
          balance: 1500,
          lastTransactionAt: now - 24 * 60 * 60 * 1000,
        },
      ]);
      setLoading(false);
      return;
    }

    if (!storeId) {
      setLoading(false);
      return;
    }

    setLoading(true);
    const storeRef = doc(db, "stores", storeId);

    const unsubscribeStore = onSnapshot(storeRef, (snapshot) => {
      if (snapshot.exists()) {
        const data = { id: snapshot.id, ...snapshot.data() } as StoreData;
        setStore(data);
        if (data.name) {
          setQrShopName((prev) =>
            prev === "My Retail Store" ? data.name : prev,
          );
        }
      }
      setLoading(false);
    });

    const transactionsRef = collection(storeRef, "transactions");
    const qTransactions = query(transactionsRef, limit(50));
    const unsubscribeTransactions = onSnapshot(qTransactions, (snapshot) => {
      const txs = snapshot.docs.map(
        (d) => ({ id: d.id, ...d.data() }) as StoreTransaction,
      );
      txs.sort((a, b) => toTimestampMs(b.timestamp) - toTimestampMs(a.timestamp));
      setTransactions(txs);
      setLoading(false);
    });

    const customersRef = collection(storeRef, "customers");
    const qCustomers = query(customersRef, where("balance", ">", 0), limit(50));
    const unsubscribeCustomers = onSnapshot(qCustomers, (snapshot) => {
      const custs = snapshot.docs.map(
        (d) => ({ id: d.id, ...d.data() }) as StoreCustomer,
      );
      custs.sort((a, b) => Number(b.balance || 0) - Number(a.balance || 0));
      setCustomers(custs);
    });

    return () => {
      unsubscribeStore();
      unsubscribeTransactions();
      unsubscribeCustomers();
    };
  }, [storeId, isDemoMode]);

  const upiUri = useMemo(
    () => (isValidUpiId(qrUpi) ? buildUpiPaymentUri(qrUpi, qrShopName) : ""),
    [qrUpi, qrShopName],
  );

  useEffect(() => {
    let cancelled = false;
    if (!isValidUpiId(qrUpi)) {
      setQrDataUrl(null);
      setQrError("Enter a valid UPI ID (example: yourshop@okaxis or shop@upi).");
      return;
    }
    setQrError(null);
    generateUpiQrDataUrl(qrUpi, qrShopName, 320)
      .then((url) => {
        if (!cancelled) {
          setQrDataUrl(url);
        }
      })
      .catch((err: Error) => {
        if (!cancelled) {
          setQrDataUrl(null);
          setQrError(err.message || "Unable to generate UPI QR code.");
        }
      });
    return () => {
      cancelled = true;
    };
  }, [qrUpi, qrShopName]);

  const handleSendReminder = (customer: StoreCustomer) => {
    const url = buildWhatsAppReminderUrl(customer, store?.name || "DukaanMitra Store");
    window.open(url, "_blank", "noopener,noreferrer");
    setNotice({
      type: "success",
      message: `Opened WhatsApp reminder for ${customer.name} (₹${Number(customer.balance || 0).toLocaleString("en-IN")}).`,
    });
  };

  const handleCopyAllReminders = async () => {
    const shop = store?.name || "DukaanMitra Store";
    const lines = customers.map(
      (c) =>
        `${c.name}: ₹${Number(c.balance || 0).toLocaleString("en-IN")} — ${buildWhatsAppReminderUrl(c, shop)}`,
    );
    try {
      await navigator.clipboard.writeText(lines.join("\n"));
      setNotice({
        type: "success",
        message: `Copied ${customers.length} udhaar reminder links to clipboard.`,
      });
    } catch {
      setNotice({
        type: "info",
        message: "Select individual WhatsApp links below to send reminders.",
      });
    }
  };

  const handleDownloadStandeePdf = async () => {
    if (!isValidUpiId(qrUpi)) {
      setNotice({
        type: "error",
        message: "Please enter a valid UPI ID before exporting your standee.",
      });
      return;
    }
    setIsExportingStandee(true);
    try {
      const pdfBlob = await exportStandeePdf(qrUpi, qrShopName);
      const url = URL.createObjectURL(pdfBlob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `${(qrShopName.trim() || "dukaanmitra-standee").toLowerCase().replace(/[^a-z0-9]+/g, "-")}-upi-standee.pdf`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);
      setNotice({
        type: "success",
        message: "Downloaded printable UPI Standee PDF.",
      });
    } catch (err: any) {
      setNotice({
        type: "error",
        message: err?.message || "Failed to export standee PDF.",
      });
    } finally {
      setIsExportingStandee(false);
    }
  };

  const handleDownloadStandeePng = async () => {
    if (!isValidUpiId(qrUpi)) {
      setNotice({
        type: "error",
        message: "Please enter a valid UPI ID before exporting your standee.",
      });
      return;
    }
    setIsExportingStandee(true);
    try {
      const pngDataUrl = await exportStandeePng(qrUpi, qrShopName);
      const link = document.createElement("a");
      link.href = pngDataUrl;
      link.download = `${(qrShopName.trim() || "dukaanmitra-standee").toLowerCase().replace(/[^a-z0-9]+/g, "-")}-upi-standee.png`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      setNotice({
        type: "success",
        message: "Downloaded UPI Standee PNG image.",
      });
    } catch (err: any) {
      setNotice({
        type: "error",
        message: err?.message || "Failed to export standee PNG.",
      });
    } finally {
      setIsExportingStandee(false);
    }
  };

  const chartData = [
    { name: "Sales", value: store?.totalSales || 0, color: "#10b981" },
    { name: "Udhaar", value: store?.totalUdhaar || 0, color: "#ef4444" },
  ];

  const recentTransactions = transactions.slice(0, 6);
  const isEmptyNewStore =
    !isDemoMode && transactions.length === 0 && customers.length === 0;

  if (loading) {
    return (
      <div className="p-8 text-center text-gray-500">Loading your Munim...</div>
    );
  }

  return (
    <div className="p-6 space-y-8 max-w-6xl mx-auto">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-3 flex-wrap">
            <h1 className="text-3xl font-bold text-gray-900">
              {store?.name || "Your Retail Store"}
            </h1>
            {isDemoMode && (
              <span className="px-3 py-1 rounded-full bg-amber-100 text-amber-800 text-xs font-bold uppercase tracking-wider">
                Sample Demo Data
              </span>
            )}
            {store?.subscription?.status === "active" && (
              <span
                data-testid="active-plan-badge"
                className="px-3 py-1 rounded-full bg-emerald-100 text-emerald-800 text-xs font-bold uppercase tracking-wider inline-flex items-center gap-1.5"
              >
                <CheckCircle2 size={14} />
                <span>{store.subscription.planName}</span>
              </span>
            )}
          </div>
          <p className="text-gray-500">Aapka Digital Munim Dashboard</p>
        </div>
        <div className="flex items-center gap-3">
          {!isDemoMode && store?.subscription?.status !== "active" && (
            <Link
              to="/pricing"
              className="px-4 py-2 rounded-full bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold uppercase tracking-wider transition-colors"
            >
              Upgrade Plan
            </Link>
          )}
          <div className="bg-indigo-100 text-indigo-700 px-4 py-2 rounded-full flex items-center gap-2 font-medium text-sm">
            <Clock size={16} />
            <span>{isDemoMode ? "Demo Preview" : "Live Updates"}</span>
          </div>
        </div>
      </div>

      {/* Inline status banner */}
      {notice && (
        <div
          role="status"
          className={cn(
            "flex items-center justify-between gap-4 px-5 py-3.5 rounded-2xl border text-sm font-medium",
            notice.type === "success"
              ? "bg-emerald-50 border-emerald-200 text-emerald-900"
              : notice.type === "error"
                ? "bg-rose-50 border-rose-200 text-rose-900"
                : "bg-indigo-50 border-indigo-200 text-indigo-900",
          )}
        >
          <div className="flex items-center gap-2.5">
            {notice.type === "error" ? (
              <AlertCircle size={18} />
            ) : (
              <CheckCircle2 size={18} />
            )}
            <span>{notice.message}</span>
          </div>
          <button
            type="button"
            onClick={() => setNotice(null)}
            className="text-current opacity-60 hover:opacity-100"
            aria-label="Dismiss notification"
          >
            <X size={16} />
          </button>
        </div>
      )}

      {/* Tabs */}
      <div className="flex space-x-6 border-b border-gray-200 overflow-x-auto no-scrollbar">
        <button
          type="button"
          onClick={() => setActiveTab("overview")}
          className={`pb-3 text-sm font-bold uppercase tracking-wider transition-colors whitespace-nowrap ${
            activeTab === "overview"
              ? "border-b-2 border-indigo-600 text-indigo-600"
              : "text-gray-500 hover:text-gray-700"
          }`}
        >
          Overview
        </button>
        <button
          type="button"
          onClick={() => setActiveTab("qr")}
          className={`pb-3 text-sm font-bold uppercase tracking-wider transition-colors whitespace-nowrap ${
            activeTab === "qr"
              ? "border-b-2 border-indigo-600 text-indigo-600"
              : "text-gray-500 hover:text-gray-700"
          }`}
        >
          QR Assets
        </button>
        <button
          type="button"
          onClick={() => setActiveTab("live-desk")}
          className={`pb-3 text-sm font-bold uppercase tracking-wider transition-colors flex items-center gap-2 whitespace-nowrap ${
            activeTab === "live-desk"
              ? "border-b-2 border-indigo-600 text-indigo-600"
              : "text-gray-500 hover:text-gray-700"
          }`}
        >
          <span>Live Desk</span>
          <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-500 text-[9px] font-black">
            SOON
          </span>
        </button>
        <button
          type="button"
          onClick={() => setActiveTab("inventory")}
          className={`pb-3 text-sm font-bold uppercase tracking-wider transition-colors flex items-center gap-2 whitespace-nowrap ${
            activeTab === "inventory"
              ? "border-b-2 border-indigo-600 text-indigo-600"
              : "text-gray-500 hover:text-gray-700"
          }`}
        >
          <span>Inventory Scanner</span>
          <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-500 text-[9px] font-black">
            SOON
          </span>
        </button>
        <button
          type="button"
          onClick={() => setActiveTab("alerts")}
          className={`pb-3 text-sm font-bold uppercase tracking-wider transition-colors flex items-center gap-2 whitespace-nowrap ${
            activeTab === "alerts"
              ? "border-b-2 border-indigo-600 text-indigo-600"
              : "text-gray-500 hover:text-gray-700"
          }`}
        >
          <Bell size={16} />
          <span>Smart Alerts</span>
          <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-500 text-[9px] font-black">
            BETA
          </span>
        </button>
        <button
          type="button"
          onClick={() => setActiveTab("marketing")}
          className={`pb-3 text-sm font-bold uppercase tracking-wider transition-colors flex items-center gap-2 whitespace-nowrap ${
            activeTab === "marketing"
              ? "border-b-2 border-indigo-600 text-indigo-600"
              : "text-gray-500 hover:text-gray-700"
          }`}
        >
          <span>Marketing Hub</span>
          <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-500 text-[9px] font-black">
            SOON
          </span>
        </button>
      </div>

      {/* OVERVIEW TAB */}
      {activeTab === "overview" && (
        <>
          {isEmptyNewStore && (
            <Card className="p-6 bg-indigo-50 border-indigo-200 border">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div className="space-y-1">
                  <h2 className="text-lg font-black text-indigo-950">
                    Welcome to your clean Digital Khata!
                  </h2>
                  <p className="text-sm text-indigo-800">
                    Your store starts at ₹0 sales and ₹0 udhaar with zero sample entries.
                    Log your first sale, udhaar, or customer payment via WhatsApp Munim AI.
                  </p>
                </div>
                <Link
                  to="/whatsapp"
                  className="inline-flex items-center justify-center gap-2 px-5 py-3 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-bold whitespace-nowrap transition-colors"
                >
                  <Sparkles size={16} />
                  <span>Log First Transaction</span>
                </Link>
              </div>
            </Card>
          )}

          {/* Stats Grid */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
            <StatWidget
              label="Total Sales"
              value={`₹${(store?.totalSales || 0).toLocaleString("en-IN")}`}
              icon={<TrendingUp size={24} />}
              color="emerald"
            />
            <StatWidget
              label="Total Udhaar"
              value={`₹${(store?.totalUdhaar || 0).toLocaleString("en-IN")}`}
              icon={<CreditCard size={24} />}
              color="rose"
            />
            <StatWidget
              label="Pending Customers"
              value={customers.length}
              icon={<Users size={24} />}
              color="indigo"
            />
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-8">
            {/* Recent Transactions */}
            <Card>
              <Card.Header className="flex-row items-center justify-between">
                <Card.Title>Recent Transactions</Card.Title>
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-10"
                  disabled={transactions.length === 0}
                  onClick={() => setShowAllTransactionsModal(true)}
                >
                  View All
                </Button>
              </Card.Header>
              <Card.Content>
                {recentTransactions.length === 0 ? (
                  <div className="py-10 text-center text-sm text-slate-500">
                    No transactions logged yet. Your real sales and udhaar entries will appear here.
                  </div>
                ) : (
                  recentTransactions.map((tx) => (
                    <div
                      key={tx.id}
                      className="flex items-center justify-between p-4 hover:bg-slate-50 rounded-[1.5rem] transition-colors border border-transparent hover:border-slate-100"
                    >
                      <div className="flex items-center gap-3">
                        <div
                          className={cn(
                            "w-10 h-10 rounded-full flex items-center justify-center",
                            tx.type === "sale"
                              ? "bg-emerald-100 text-success-fg"
                              : tx.type === "udhaar"
                                ? "bg-rose-100 text-danger-fg"
                                : "bg-blue-100 text-blue-600",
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
                            {tx.description || tx.items || "No description"}
                          </p>
                        </div>
                      </div>
                      <div className="text-right">
                        <p
                          className={cn(
                            "text-sm font-bold",
                            tx.type === "sale"
                              ? "text-success-fg"
                              : tx.type === "udhaar"
                                ? "text-danger-fg"
                                : "text-blue-600",
                          )}
                        >
                          {tx.type === "udhaar" ? "-" : "+"}₹
                          {Number(tx.amount || 0).toLocaleString("en-IN")}
                        </p>
                        <p className="text-[10px] text-muted-on-light">
                          {formatTimestamp(tx.timestamp, tx.date || "Recent")}
                        </p>
                      </div>
                    </div>
                  ))
                )}
              </Card.Content>
            </Card>

            {/* Top Udhaar Customers */}
            <Card>
              <Card.Header className="flex-row items-center justify-between">
                <Card.Title>Top Udhaar Customers</Card.Title>
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-10"
                  disabled={customers.length === 0}
                  onClick={() => setShowRemindAllModal(true)}
                >
                  Remind All
                </Button>
              </Card.Header>
              <Card.Content>
                {customers.length === 0 ? (
                  <div className="py-10 text-center text-sm text-slate-500">
                    No pending udhaar balances. Customers with active balances will appear here.
                  </div>
                ) : (
                  customers.map((cust) => (
                    <div
                      key={cust.id || cust.name}
                      className="flex items-center justify-between p-4 bg-slate-50 rounded-[1.5rem] border border-slate-100"
                    >
                      <div className="flex items-center gap-3">
                        <div className="w-10 h-10 bg-indigo-600 text-white rounded-full flex items-center justify-center font-bold">
                          {(cust.name || "?")[0].toUpperCase()}
                        </div>
                        <div>
                          <p className="text-sm font-bold text-slate-900">
                            {cust.name}
                          </p>
                          <p className="text-xs text-slate-500">
                            Last activity: {formatTimestamp(cust.lastTransactionAt)}
                          </p>
                        </div>
                      </div>
                      <div className="text-right">
                        <p className="text-sm font-bold text-danger-fg">
                          ₹{Number(cust.balance || 0).toLocaleString("en-IN")}
                        </p>
                        <Button
                          size="sm"
                          variant="primary"
                          className="mt-1 h-7 px-3 text-[10px]"
                          onClick={() => handleSendReminder(cust)}
                        >
                          Send Reminder
                        </Button>
                      </div>
                    </div>
                  ))
                )}
              </Card.Content>

              {/* Chart */}
              <div className="h-48 mt-8">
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

      {/* GATED TABS */}
      {activeTab === "live-desk" && (
        <GatedFeatureCard
          badge="Coming Soon • Preview"
          title="Live WhatsApp Desk"
          description="Unified multi-customer WhatsApp inbox orchestration is currently under development. In the meantime, you can log bills and udhaar entries using the WhatsApp Munim AI simulator."
          icon={<MessageSquare size={28} />}
          highlights={[
            "Real-time WhatsApp Business Cloud webhook inbox",
            "One-click order confirmation and UPI payment links",
            "Customer context synced directly with your Khata ledger",
          ]}
          actionLabel="Open WhatsApp Munim Simulator"
          actionTo="/whatsapp"
        />
      )}

      {activeTab === "inventory" && (
        <GatedFeatureCard
          badge="Coming Soon • Unavailable"
          title="Visual Inventory Scanner"
          description="Camera-based shelf scanning and automated SKU stock-out detection require our upcoming Edge-AI vision pipeline and are not yet active in this workspace."
          icon={<Camera size={28} />}
          highlights={[
            "Real camera capture and shelf SKU detection",
            "Automated low-stock alerts tied to billed items",
            "Direct supplier reorder drafts",
          ]}
          actionLabel="Return to Overview Ledger"
          onAction={() => setActiveTab("overview")}
        />
      )}

      {activeTab === "alerts" && (
        <GatedFeatureCard
          badge="Private Beta • Coming Soon"
          title="Automated Smart Alerts & Bulk Recovery"
          description="Scheduled bulk WhatsApp recovery campaigns and automated stock alerts are in private beta. You can send individual udhaar reminders right now from your Overview tab."
          icon={<Bell size={28} />}
          highlights={[
            "Automated 15-day overdue udhaar nudges",
            "Post-purchase Google Review prompts",
            "Real-time WhatsApp delivery receipts",
          ]}
          actionLabel="Send Udhaar Reminders on Overview"
          onAction={() => setActiveTab("overview")}
        />
      )}

      {activeTab === "marketing" && (
        <GatedFeatureCard
          badge="Coming Soon • Unavailable"
          title="Marketing Hub & Campaign Dispatch"
          description="Bulk festival campaign creation, media library storage, and WhatsApp broadcast dispatch are not yet enabled in this release."
          icon={<Megaphone size={28} />}
          highlights={[
            "Festival offer templates tailored to your store",
            "Printable counter posters and WhatsApp status assets",
            "Opt-in broadcast scheduling via WhatsApp Business API",
          ]}
          actionLabel="Create Counter UPI Standee"
          onAction={() => setActiveTab("qr")}
        />
      )}

      {/* QR STANDY TAB */}
      {activeTab === "qr" && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 items-center py-4">
          <div className="lg:col-span-7 space-y-8">
            <div className="space-y-4">
              <h3 className="text-4xl font-black text-slate-900 italic tracking-tighter leading-none">
                Smart Standee
              </h3>
              <p className="text-slate-500 text-sm font-bold uppercase opacity-80 italic tracking-tight">
                Generate a scannable UPI QR standee for your shop counter.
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
                  onChange={(e) => setQrShopName(e.target.value)}
                  placeholder="Sharma Kirana Store"
                />
                <Input
                  label="UPI Identifier"
                  value={qrUpi}
                  onChange={(e) => setQrUpi(e.target.value)}
                  placeholder="yourshop@upi"
                />
              </div>

              {qrError && (
                <p role="alert" className="text-xs font-semibold text-rose-600">
                  {qrError}
                </p>
              )}

              {upiUri && (
                <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 text-xs text-slate-600 font-mono break-all">
                  <span className="font-bold text-slate-800">UPI Intent:</span>{" "}
                  {upiUri}
                </div>
              )}

              <div className="flex flex-col sm:flex-row gap-4 pt-2">
                <Button
                  variant="primary"
                  className="flex-1 inline-flex items-center justify-center gap-2"
                  disabled={!qrDataUrl || isExportingStandee}
                  isLoading={isExportingStandee}
                  onClick={handleDownloadStandeePdf}
                >
                  <Download size={16} />
                  <span>Download PDF</span>
                </Button>
                <Button
                  variant="secondary"
                  className="flex-1 inline-flex items-center justify-center gap-2"
                  disabled={!qrDataUrl || isExportingStandee}
                  onClick={handleDownloadStandeePng}
                >
                  <Download size={16} />
                  <span>Download PNG</span>
                </Button>
              </div>
            </Card>
          </div>

          <div className="lg:col-span-5 flex justify-center">
            <div
              data-upi-uri={upiUri}
              className="bg-white p-2 shadow-2xl rounded-[3rem] border-[8px] border-gray-900 max-w-sm w-full"
            >
              <div className="bg-indigo-600 rounded-[2.5rem] p-8 text-center text-white space-y-6 flex flex-col items-center">
                <div className="space-y-1">
                  <h4 className="text-3xl font-black italic tracking-tighter">
                    DukaanMitra
                  </h4>
                  <p className="text-[8px] font-black uppercase tracking-[0.4em] opacity-80">
                    Aapka Digital Munim
                  </p>
                </div>

                <div className="bg-white p-4 rounded-3xl shadow-inner flex items-center justify-center w-56 h-56">
                  {qrDataUrl ? (
                    <img
                      src={qrDataUrl}
                      alt={`UPI QR code for ${qrShopName} (${qrUpi})`}
                      className="w-full h-full object-contain"
                    />
                  ) : (
                    <div className="text-center text-xs font-semibold text-slate-500 px-4">
                      Enter a valid UPI ID to render a scannable QR code
                    </div>
                  )}
                </div>

                <div className="space-y-2 w-full">
                  <p className="font-black text-xl tracking-tight truncate px-4">
                    {qrShopName || "Your Shop"}
                  </p>
                  <div className="bg-indigo-800/50 py-2 px-4 rounded-full inline-block max-w-full">
                    <p className="text-[11px] font-bold tracking-wider opacity-95 truncate">
                      {qrUpi || "yourshop@upi"}
                    </p>
                  </div>
                  <p className="text-[10px] opacity-80 font-medium pt-1">
                    Scan & Pay with GPay • PhonePe • Paytm • BHIM
                  </p>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Full Transaction Ledger Modal */}
      {showAllTransactionsModal && (
        <div className="fixed inset-0 bg-slate-950/70 backdrop-blur-sm z-[150] flex items-center justify-center p-4">
          <div className="w-full max-w-2xl bg-white rounded-3xl shadow-2xl overflow-hidden max-h-[85vh] flex flex-col">
            <div className="p-6 border-b border-slate-100 flex items-center justify-between">
              <div>
                <h3 className="text-xl font-black text-slate-900">
                  Full Transaction Ledger
                </h3>
                <p className="text-xs text-slate-500">
                  Showing {transactions.length} recorded transactions
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowAllTransactionsModal(false)}
                className="p-2 rounded-full hover:bg-slate-100 text-slate-500"
                aria-label="Close ledger modal"
              >
                <X size={20} />
              </button>
            </div>
            <div className="p-6 overflow-y-auto space-y-3">
              {transactions.map((tx) => (
                <div
                  key={tx.id}
                  className="flex items-center justify-between p-4 bg-slate-50 rounded-2xl border border-slate-100"
                >
                  <div>
                    <p className="text-sm font-bold text-slate-900 capitalize">
                      {tx.type}
                    </p>
                    <p className="text-xs text-slate-600">
                      {tx.description || tx.items || "No description"}
                    </p>
                  </div>
                  <div className="text-right">
                    <p
                      className={cn(
                        "text-sm font-bold",
                        tx.type === "sale"
                          ? "text-emerald-600"
                          : tx.type === "udhaar"
                            ? "text-rose-600"
                            : "text-blue-600",
                      )}
                    >
                      {tx.type === "udhaar" ? "-" : "+"}₹
                      {Number(tx.amount || 0).toLocaleString("en-IN")}
                    </p>
                    <p className="text-[11px] text-slate-400">
                      {formatTimestamp(tx.timestamp, tx.date || "Recent")}
                    </p>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Remind All Modal */}
      {showRemindAllModal && (
        <div className="fixed inset-0 bg-slate-950/70 backdrop-blur-sm z-[150] flex items-center justify-center p-4">
          <div className="w-full max-w-2xl bg-white rounded-3xl shadow-2xl overflow-hidden max-h-[85vh] flex flex-col">
            <div className="p-6 border-b border-slate-100 flex items-center justify-between">
              <div>
                <h3 className="text-xl font-black text-slate-900">
                  Udhaar WhatsApp Reminder Queue
                </h3>
                <p className="text-xs text-slate-500">
                  {customers.length} customers with pending balances
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowRemindAllModal(false)}
                className="p-2 rounded-full hover:bg-slate-100 text-slate-500"
                aria-label="Close reminder modal"
              >
                <X size={20} />
              </button>
            </div>
            <div className="p-6 overflow-y-auto space-y-3">
              {customers.map((cust) => (
                <div
                  key={cust.id || cust.name}
                  className="flex items-center justify-between p-4 bg-slate-50 rounded-2xl border border-slate-100 gap-4"
                >
                  <div>
                    <p className="text-sm font-bold text-slate-900">
                      {cust.name}
                    </p>
                    <p className="text-xs text-slate-500">
                      Pending: ₹{Number(cust.balance || 0).toLocaleString("en-IN")} •{" "}
                      {formatTimestamp(cust.lastTransactionAt)}
                    </p>
                  </div>
                  <Button
                    size="sm"
                    variant="primary"
                    onClick={() => handleSendReminder(cust)}
                  >
                    Open WhatsApp
                  </Button>
                </div>
              ))}
            </div>
            <div className="p-4 border-t border-slate-100 flex items-center justify-between gap-3 bg-slate-50">
              <Button
                variant="outline"
                size="sm"
                className="inline-flex items-center gap-2"
                onClick={handleCopyAllReminders}
              >
                <Copy size={14} />
                <span>Copy All Links</span>
              </Button>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => setShowRemindAllModal(false)}
              >
                Done
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
