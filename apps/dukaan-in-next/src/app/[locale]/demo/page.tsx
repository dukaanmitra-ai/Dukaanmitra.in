"use client";

import React, { useMemo, useState } from "react";
import { useLocale } from "next-intl";
import { Link, useRouter } from "@/i18n/routing";
import {
  LayoutGrid,
  MessageSquare,
  Star,
  BookOpen,
  LogOut,
  ArrowUp,
  Bell,
  TrendingUp,
  CreditCard,
  Users,
  Clock,
  ArrowUpRight,
  Settings,
  Check,
  Plus,
  QrCode,
  Sparkles,
  ScanLine,
} from "lucide-react";
import { LocaleSegmentedSwitcher } from "@/components/dashboard/locale-segmented-switcher";
import { useToast } from "@/hooks/use-toast";

type DemoTab =
  | "overview"
  | "live-desk"
  | "inventory"
  | "alerts"
  | "marketing"
  | "qr"
  | "billing";

interface DemoTransaction {
  id: string;
  type: "sale" | "udhaar" | "payment";
  title: string;
  items: string;
  amount: number;
  time: string;
}

interface DemoCustomer {
  id: string;
  initial: string;
  name: string;
  lastSeen: string;
  balance: number;
  phone: string;
}

const LOCALE_COPY: Record<
  string,
  {
    subtitle: string;
    totalSales: string;
    totalUdhaar: string;
    pendingCustomers: string;
    trialStatus: string;
    syncStatus: string;
    activateCta: string;
    upgradeCta: string;
  }
> = {
  en: {
    subtitle: "Aapka Digital Munim Dashboard",
    totalSales: "Total Sales",
    totalUdhaar: "Total Udhaar",
    pendingCustomers: "Pending Customers",
    trialStatus: "Free Trial · 90 days left",
    syncStatus: "Unified Store Sync Active",
    activateCta: "Activate Mitra Plan · ₹499/mo",
    upgradeCta: "Upgrade Plan",
  },
  hi: {
    subtitle: "आपका डिजिटल मुनीम डैशबोर्ड",
    totalSales: "कुल बिक्री",
    totalUdhaar: "कुल उधार",
    pendingCustomers: "बाकी ग्राहक",
    trialStatus: "फ्री ट्रायल · 90 दिन शेष",
    syncStatus: "यूनिफाइड स्टोर सिंक सक्रिय",
    activateCta: "मित्र प्लान सक्रिय करें · ₹499/माह",
    upgradeCta: "प्लान अपग्रेड करें",
  },
  mr: {
    subtitle: "तुमचा डिजिटल मुनीम डॅशबोर्ड",
    totalSales: "एकूण विक्री",
    totalUdhaar: "एकूण उधार",
    pendingCustomers: "बाकी ग्राहक",
    trialStatus: "मोफत चाचणी · 90 दिवस शिल्लक",
    syncStatus: "युनिफाइड स्टोअर सिंक सक्रिय",
    activateCta: "मित्र प्लॅन सक्रिय करा · ₹499/महिना",
    upgradeCta: "प्लॅन अपग्रेड करा",
  },
};

const INITIAL_TRANSACTIONS: DemoTransaction[] = [
  {
    id: "tx-1",
    type: "sale",
    title: "Sale",
    items: "2kg Sugar, Milk",
    amount: 500,
    time: "Just now",
  },
  {
    id: "tx-2",
    type: "udhaar",
    title: "Udhaar",
    items: "10kg Atta, Cooking Oil",
    amount: 1500,
    time: "2 hours ago",
  },
  {
    id: "tx-3",
    type: "payment",
    title: "Payment Received",
    items: "Ramesh Singh settled bill",
    amount: 800,
    time: "Yesterday",
  },
];

const INITIAL_CUSTOMERS: DemoCustomer[] = [
  {
    id: "cust-1",
    initial: "R",
    name: "Ramesh Singh",
    lastSeen: "Last seen: Today",
    balance: 4500,
    phone: "+91 98765 43210",
  },
  {
    id: "cust-2",
    initial: "S",
    name: "Suresh Kumar",
    lastSeen: "Last seen: Yesterday",
    balance: 1500,
    phone: "+91 98765 43211",
  },
];

export default function DemoLedgerPage() {
  const locale = useLocale();
  const router = useRouter();
  const { toast } = useToast();
  const copy = LOCALE_COPY[locale] || LOCALE_COPY.en;

  const [activeTab, setActiveTab] = useState<DemoTab>("overview");
  const [transactions, setTransactions] =
    useState<DemoTransaction[]>(INITIAL_TRANSACTIONS);
  const [customers] = useState<DemoCustomer[]>(INITIAL_CUSTOMERS);
  const [quickInput, setQuickInput] = useState("");
  const [showAllTx, setShowAllTx] = useState(false);

  const totals = useMemo(() => {
    const baseSales = 44700;
    const baseUdhaar = 11000;
    const extraSales = transactions
      .filter((t) => t.type === "sale")
      .reduce((sum, t) => sum + t.amount, 0);
    const extraUdhaar = transactions
      .filter((t) => t.type === "udhaar")
      .reduce((sum, t) => sum + t.amount, 0);
    return {
      totalSales: baseSales + extraSales,
      totalUdhaar: baseUdhaar + extraUdhaar,
      pendingCustomers: customers.filter((c) => c.balance > 0).length,
    };
  }, [transactions, customers]);

  const handleSendReminder = (customerName: string, amount: number) => {
    toast({
      title: "WhatsApp Reminder Sent",
      description: `Polite payment reminder for ₹${amount.toLocaleString("en-IN")} queued for ${customerName}.`,
    });
  };

  const handleQuickAdd = (e: React.FormEvent) => {
    e.preventDefault();
    const text = quickInput.trim();
    if (!text) return;
    const amountMatch = text.match(/\d+/);
    const amount = amountMatch ? Number(amountMatch[0]) : 250;
    const isUdhaar = /udhaar|credit|baki/i.test(text);
    const newTx: DemoTransaction = {
      id: `tx-${Date.now()}`,
      type: isUdhaar ? "udhaar" : "sale",
      title: isUdhaar ? "Udhaar" : "Sale",
      items: text,
      amount,
      time: "Just now",
    };
    setTransactions((prev) => [newTx, ...prev]);
    setQuickInput("");
    toast({
      title: "Ledger Entry Recorded",
      description: `${newTx.title} of ₹${amount.toLocaleString("en-IN")} added to demo ledger.`,
    });
  };

  const tabs: { id: DemoTab; label: string; icon?: React.ReactNode }[] = [
    { id: "overview", label: "Overview" },
    { id: "live-desk", label: "Live Desk (WhatsApp)" },
    { id: "inventory", label: "Inventory Scanner" },
    {
      id: "alerts",
      label: "Smart Alerts",
      icon: <Bell className="w-3.5 h-3.5" />,
    },
    { id: "marketing", label: "Marketing Hub" },
    { id: "qr", label: "QR Assets" },
    { id: "billing", label: "Plan & Billing" },
  ];

  const visibleTransactions = showAllTx ? transactions : transactions.slice(0, 1);

  return (
    <div className="min-h-screen flex bg-[#F8FAFC] text-[#0F172A] antialiased">
      {/* Left Sidebar */}
      <aside className="hidden lg:flex w-64 shrink-0 bg-[#0F1422] text-white flex-col justify-between min-h-screen select-none">
        <div>
          {/* Brand Header */}
          <div className="px-6 pt-7 pb-6 border-b border-white/5">
            <Link
              href="/"
              className="text-2xl italic font-extrabold tracking-tight text-white block"
            >
              DukaanMitra
            </Link>
            <div className="mt-2 inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-[#1B2238] border border-indigo-500/20 text-[10px] font-bold tracking-widest text-indigo-300 uppercase">
              <Settings className="w-3 h-3 text-indigo-400" />
              RETAIL MERCHANT
            </div>
          </div>

          {/* Core Navigation */}
          <div className="px-4 pt-6">
            <div className="px-3 mb-4 flex items-center justify-between">
              <span className="text-[10px] font-bold tracking-[0.15em] text-slate-400 uppercase italic">
                Core Navigation
              </span>
              <span className="w-2 h-2 rounded-full bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.8)]" />
            </div>
            <nav aria-label="Main Sidebar Navigation" className="space-y-2">
              <button
                type="button"
                onClick={() => setActiveTab("overview")}
                className="w-full flex items-center gap-3.5 px-4 py-3 rounded-2xl text-white transition-all bg-gradient-to-br from-[#5B45FF] to-[#4F39F6] shadow-[0_8px_20px_-4px_rgba(91,69,255,0.45)]"
              >
                <span className="w-8 h-8 rounded-xl bg-white/15 flex items-center justify-center shrink-0">
                  <LayoutGrid className="w-4 h-4 text-white" />
                </span>
                <span className="text-xs font-extrabold tracking-wider uppercase italic">
                  Dashboard
                </span>
              </button>

              <button
                type="button"
                onClick={() => setActiveTab("live-desk")}
                className="w-full flex items-center gap-3.5 px-4 py-2.5 rounded-2xl text-slate-400 hover:text-white hover:bg-white/5 transition-colors"
              >
                <span className="w-8 h-8 rounded-xl bg-white/5 flex items-center justify-center shrink-0">
                  <MessageSquare className="w-4 h-4" />
                </span>
                <span className="text-xs font-bold tracking-wider uppercase italic">
                  WhatsApp Munim
                </span>
              </button>

              <Link
                href="/features"
                className="flex items-center gap-3.5 px-4 py-2.5 rounded-2xl text-slate-400 hover:text-white hover:bg-white/5 transition-colors"
              >
                <span className="w-8 h-8 rounded-xl bg-white/5 flex items-center justify-center shrink-0">
                  <Star className="w-4 h-4" />
                </span>
                <span className="text-xs font-bold tracking-wider uppercase italic">
                  Features
                </span>
              </Link>

              <Link
                href="/pricing"
                className="flex items-center gap-3.5 px-4 py-2.5 rounded-2xl text-slate-400 hover:text-white hover:bg-white/5 transition-colors"
              >
                <span className="w-8 h-8 rounded-xl bg-white/5 flex items-center justify-center shrink-0">
                  <Star className="w-4 h-4" />
                </span>
                <span className="text-xs font-bold tracking-wider uppercase italic">
                  Services
                </span>
              </Link>

              <Link
                href="/docs"
                className="flex items-center gap-3.5 px-4 py-2.5 rounded-2xl text-slate-400 hover:text-white hover:bg-white/5 transition-colors"
              >
                <span className="w-8 h-8 rounded-xl bg-white/5 flex items-center justify-center shrink-0">
                  <Star className="w-4 h-4" />
                </span>
                <span className="text-xs font-bold tracking-wider uppercase italic">
                  Free Tools
                </span>
              </Link>

              <Link
                href="/insights"
                className="flex items-center gap-3.5 px-4 py-2.5 rounded-2xl text-slate-400 hover:text-white hover:bg-white/5 transition-colors"
              >
                <span className="w-8 h-8 rounded-xl bg-white/5 flex items-center justify-center shrink-0">
                  <BookOpen className="w-4 h-4" />
                </span>
                <span className="text-xs font-bold tracking-wider uppercase italic">
                  Insights Hub
                </span>
              </Link>
            </nav>
          </div>
        </div>

        {/* Bottom End Session */}
        <div className="p-4">
          <button
            type="button"
            onClick={() => router.push("/")}
            className="w-full flex items-center justify-center gap-2.5 px-4 py-3 rounded-xl bg-white/5 hover:bg-white/10 border border-white/5 text-slate-400 hover:text-white transition-colors text-xs font-bold tracking-widest uppercase italic"
          >
            <LogOut className="w-4 h-4" />
            End Session
          </button>
        </div>
      </aside>

      {/* Main Content */}
      <main className="flex-1 min-w-0 px-5 md:px-8 py-6 flex flex-col gap-6">
        {/* Top Header */}
        <header className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h1 className="text-[22px] font-extrabold tracking-tight text-slate-900">
              Sharma Kirana &amp; General Store (Live Demo)
            </h1>
            <p className="text-sm text-slate-500 font-medium mt-0.5">
              {copy.subtitle}
            </p>
          </div>

          <div className="flex items-center gap-3 shrink-0 flex-wrap">
            <LocaleSegmentedSwitcher />
            <button
              type="button"
              onClick={() => setActiveTab("billing")}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-full bg-[#5B45FF] hover:bg-[#4A35E0] text-white text-xs font-bold tracking-wide shadow-sm shadow-indigo-500/25 transition-colors"
            >
              <ArrowUp className="w-3.5 h-3.5" />
              {copy.upgradeCta}
            </button>
          </div>
        </header>

        {/* Horizontal Tab Strip */}
        <nav
          aria-label="Dashboard Sections"
          className="flex items-center gap-7 border-b border-slate-200/80 overflow-x-auto"
        >
          {tabs.map((tab) => {
            const isActive = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                className={
                  isActive
                    ? "pb-3 border-b-2 border-[#5B45FF] text-[#5B45FF] text-xs font-extrabold tracking-wider uppercase whitespace-nowrap inline-flex items-center gap-1.5"
                    : "pb-3 border-b-2 border-transparent text-slate-500 hover:text-slate-800 text-xs font-bold tracking-wider uppercase whitespace-nowrap inline-flex items-center gap-1.5 transition-colors"
                }
              >
                {tab.icon}
                {tab.label}
              </button>
            );
          })}
        </nav>

        {/* Overview Tab */}
        {activeTab === "overview" && (
          <>
            {/* Top Summary Cards */}
            <section
              aria-label="Key Metrics"
              className="grid grid-cols-1 md:grid-cols-3 gap-6"
            >
              {/* Total Sales */}
              <article className="bg-white rounded-3xl border border-slate-200/70 shadow-[0_4px_20px_-2px_rgba(15,23,42,0.04)] p-6 flex items-center gap-5">
                <div className="w-16 h-16 rounded-2xl bg-emerald-100/80 text-emerald-600 flex items-center justify-center shrink-0">
                  <TrendingUp className="w-7 h-7" />
                </div>
                <div className="min-w-0">
                  <p className="text-[11px] font-bold tracking-widest text-slate-400 uppercase">
                    {copy.totalSales}
                  </p>
                  <p className="text-[28px] leading-tight italic font-extrabold tracking-tight text-slate-900 mt-0.5 whitespace-nowrap">
                    ₹{totals.totalSales.toLocaleString("en-IN")}
                  </p>
                  <div className="mt-2 inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-emerald-50 text-emerald-700 text-xs font-bold">
                    <span>↑</span>
                    <span>12%</span>
                  </div>
                </div>
              </article>

              {/* Total Udhaar */}
              <article className="bg-white rounded-3xl border border-slate-200/70 shadow-[0_4px_20px_-2px_rgba(15,23,42,0.04)] p-6 flex items-center gap-5">
                <div className="w-16 h-16 rounded-2xl bg-rose-100/80 text-rose-500 flex items-center justify-center shrink-0">
                  <CreditCard className="w-7 h-7" />
                </div>
                <div className="min-w-0">
                  <p className="text-[11px] font-bold tracking-widest text-slate-400 uppercase">
                    {copy.totalUdhaar}
                  </p>
                  <p className="text-[28px] leading-tight italic font-extrabold tracking-tight text-slate-900 mt-0.5 whitespace-nowrap">
                    ₹{totals.totalUdhaar.toLocaleString("en-IN")}
                  </p>
                  <div className="mt-2 inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-rose-50 text-rose-600 text-xs font-bold">
                    <span>↓</span>
                    <span>5%</span>
                  </div>
                </div>
              </article>

              {/* Pending Customers */}
              <article className="bg-white rounded-3xl border border-slate-200/70 shadow-[0_4px_20px_-2px_rgba(15,23,42,0.04)] p-6 flex items-center gap-5">
                <div className="w-16 h-16 rounded-2xl bg-indigo-100/80 text-indigo-600 flex items-center justify-center shrink-0">
                  <Users className="w-7 h-7" />
                </div>
                <div className="min-w-0">
                  <p className="text-[11px] font-bold tracking-widest text-slate-400 uppercase">
                    {copy.pendingCustomers}
                  </p>
                  <p className="text-[28px] leading-tight italic font-extrabold tracking-tight text-slate-900 mt-0.5">
                    {totals.pendingCustomers}
                  </p>
                </div>
              </article>
            </section>

            {/* Subscription and Store Sync Bar */}
            <section className="rounded-2xl bg-gradient-to-r from-indigo-50/90 via-blue-50/70 to-indigo-50/90 border border-indigo-200/80 px-6 py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4 shadow-sm">
              <div className="flex items-center gap-6 flex-wrap">
                <div className="flex items-center gap-2.5">
                  <span className="w-8 h-8 rounded-full bg-indigo-600 text-white flex items-center justify-center shrink-0">
                    <Clock className="w-4 h-4" />
                  </span>
                  <span className="text-sm font-bold text-slate-900">
                    {copy.trialStatus}
                  </span>
                </div>
                <span
                  aria-hidden="true"
                  className="hidden sm:block h-4 w-px bg-indigo-200"
                />
                <div className="flex items-center gap-2">
                  <span className="w-2.5 h-2.5 rounded-full bg-emerald-500" />
                  <span className="text-sm font-semibold text-slate-700">
                    {copy.syncStatus}
                  </span>
                </div>
              </div>
              <button
                type="button"
                onClick={() => router.push("/login?plan=mitra")}
                className="px-5 py-2.5 rounded-xl bg-[#5B45FF] hover:bg-[#4A35E0] text-white text-xs font-bold tracking-wide shadow-sm shadow-indigo-500/25 transition-colors whitespace-nowrap"
              >
                {copy.activateCta}
              </button>
            </section>

            {/* Bottom Activity Grid */}
            <section className="grid grid-cols-1 lg:grid-cols-2 gap-6 flex-1">
              {/* Recent Transactions */}
              <article className="bg-white rounded-3xl border border-slate-200/70 shadow-[0_4px_20px_-2px_rgba(15,23,42,0.04)] p-6 flex flex-col justify-between min-h-[340px]">
                <div className="flex items-start justify-between mb-5">
                  <h2 className="text-lg italic font-extrabold uppercase text-slate-900 leading-snug">
                    Recent
                    <br />
                    Transactions
                  </h2>
                  <button
                    type="button"
                    onClick={() => setShowAllTx((v) => !v)}
                    className="text-[11px] font-bold tracking-wider uppercase text-slate-500 hover:text-indigo-600 transition-colors text-right leading-tight"
                  >
                    {showAllTx ? (
                      <>
                        Show
                        <br />
                        Less
                      </>
                    ) : (
                      <>
                        View
                        <br />
                        All
                      </>
                    )}
                  </button>
                </div>

                <div className="mt-auto divide-y divide-slate-100">
                  {visibleTransactions.map((tx) => (
                    <div
                      key={tx.id}
                      className="flex items-center justify-between py-3"
                    >
                      <div className="flex items-center gap-3.5">
                        <span
                          className={
                            tx.type === "udhaar"
                              ? "w-10 h-10 rounded-full bg-rose-100 text-rose-600 flex items-center justify-center shrink-0"
                              : "w-10 h-10 rounded-full bg-emerald-100 text-emerald-600 flex items-center justify-center shrink-0"
                          }
                        >
                          <ArrowUpRight className="w-4 h-4" />
                        </span>
                        <div>
                          <p className="text-sm font-bold text-slate-900">
                            {tx.title}
                          </p>
                          <p className="text-xs text-slate-500">{tx.items}</p>
                        </div>
                      </div>
                      <div className="text-right">
                        <p
                          className={
                            tx.type === "udhaar"
                              ? "text-sm font-extrabold text-rose-600 whitespace-nowrap"
                              : "text-sm font-extrabold text-emerald-600 whitespace-nowrap"
                          }
                        >
                          {tx.type === "udhaar" ? "-" : "+"}₹
                          {tx.amount.toLocaleString("en-IN")}
                        </p>
                        <p className="text-[11px] text-slate-400">{tx.time}</p>
                      </div>
                    </div>
                  ))}
                </div>
              </article>

              {/* Top Udhaar Customers */}
              <article className="bg-white rounded-3xl border border-slate-200/70 shadow-[0_4px_20px_-2px_rgba(15,23,42,0.04)] p-6 flex flex-col justify-between min-h-[340px]">
                <div className="flex items-start justify-between mb-5">
                  <h2 className="text-lg italic font-extrabold uppercase text-slate-900 leading-snug">
                    Top Udhaar
                    <br />
                    Customers
                  </h2>
                  <button
                    type="button"
                    onClick={() =>
                      toast({
                        title: "Bulk Reminders Queued",
                        description: `Sent WhatsApp reminders to ${customers.length} customers with pending udhaar.`,
                      })
                    }
                    className="text-[11px] font-bold tracking-wider uppercase text-slate-500 hover:text-indigo-600 transition-colors text-right leading-tight"
                  >
                    Remind
                    <br />
                    All
                  </button>
                </div>

                <div className="mt-auto space-y-3">
                  {customers.slice(0, 1).map((customer) => (
                    <div
                      key={customer.id}
                      className="flex items-center justify-between p-3.5 rounded-2xl bg-slate-50/80 border border-slate-100"
                    >
                      <div className="flex items-center gap-3.5">
                        <span className="w-10 h-10 rounded-full bg-[#5B45FF] text-white font-bold text-sm flex items-center justify-center shrink-0">
                          {customer.initial}
                        </span>
                        <div>
                          <p className="text-sm font-bold text-slate-900">
                            {customer.name}
                          </p>
                          <p className="text-xs text-slate-500">
                            {customer.lastSeen}
                          </p>
                        </div>
                      </div>
                      <div className="text-right flex flex-col items-end gap-1.5">
                        <p className="text-sm font-extrabold text-rose-600 whitespace-nowrap">
                          ₹{customer.balance.toLocaleString("en-IN")}
                        </p>
                        <button
                          type="button"
                          onClick={() =>
                            handleSendReminder(customer.name, customer.balance)
                          }
                          className="px-3.5 py-1 rounded-full bg-[#5B45FF] hover:bg-[#4A35E0] text-white text-[10px] font-bold tracking-wider uppercase transition-colors"
                        >
                          Send Reminder
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </article>
            </section>
          </>
        )}

        {/* Live Desk (WhatsApp) Tab */}
        {activeTab === "live-desk" && (
          <section className="bg-white rounded-3xl border border-slate-200/70 shadow-sm p-6 space-y-6">
            <div>
              <h2 className="text-lg font-extrabold text-slate-900">
                WhatsApp Munim Live Sandbox
              </h2>
              <p className="text-sm text-slate-500">
                Type a sale or udhaar message in English or Hinglish to test instant ledger extraction.
              </p>
            </div>
            <form onSubmit={handleQuickAdd} className="flex gap-3">
              <input
                type="text"
                value={quickInput}
                onChange={(e) => setQuickInput(e.target.value)}
                placeholder='e.g. "Ramesh udhaar 450 5kg rice" or "Sold 2L milk 120"'
                className="flex-1 rounded-xl border border-slate-200 px-4 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-[#5B45FF]"
              />
              <button
                type="submit"
                className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-[#5B45FF] hover:bg-[#4A35E0] text-white text-xs font-bold uppercase tracking-wider"
              >
                <Plus className="w-4 h-4" />
                Log Entry
              </button>
            </form>
            <div className="divide-y divide-slate-100">
              {transactions.map((tx) => (
                <div
                  key={tx.id}
                  className="flex items-center justify-between py-3"
                >
                  <div>
                    <p className="text-sm font-bold text-slate-900">
                      {tx.title} — {tx.items}
                    </p>
                    <p className="text-xs text-slate-400">{tx.time}</p>
                  </div>
                  <p
                    className={
                      tx.type === "udhaar"
                        ? "text-sm font-extrabold text-rose-600"
                        : "text-sm font-extrabold text-emerald-600"
                    }
                  >
                    {tx.type === "udhaar" ? "-" : "+"}₹
                    {tx.amount.toLocaleString("en-IN")}
                  </p>
                </div>
              ))}
            </div>
          </section>
        )}

        {/* Plan & Billing Tab */}
        {activeTab === "billing" && (
          <section className="space-y-6">
            <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
              {[
                {
                  id: "free",
                  name: "Free Trial",
                  price: "₹0",
                  period: "/ 90 days",
                  features: [
                    "WhatsApp Digital Munim",
                    "Daily Profit Summaries",
                    "Unlimited Customers",
                  ],
                  cta: "Start Free Trial",
                  highlighted: false,
                },
                {
                  id: "mitra",
                  name: "Mitra Plan",
                  price: "₹499",
                  period: "/ month",
                  features: [
                    "Auto Payment Reminders",
                    "Loyalty & Winback Alerts",
                    "Unified Firestore Sync",
                  ],
                  cta: "Activate Mitra Plan",
                  highlighted: true,
                },
                {
                  id: "vyapari_pro",
                  name: "Vyapari Pro",
                  price: "₹999",
                  period: "/ month",
                  features: [
                    "Everything in Mitra",
                    "Multi-Staff Access",
                    "Inventory & Regional AI",
                  ],
                  cta: "Upgrade to Pro",
                  highlighted: false,
                },
              ].map((plan) => (
                <div
                  key={plan.id}
                  className={
                    plan.highlighted
                      ? "bg-white rounded-3xl border-2 border-[#5B45FF] p-6 shadow-md flex flex-col justify-between"
                      : "bg-white rounded-3xl border border-slate-200/80 p-6 shadow-sm flex flex-col justify-between"
                  }
                >
                  <div>
                    <div className="flex items-center justify-between mb-3">
                      <h3 className="text-lg font-extrabold text-slate-900">
                        {plan.name}
                      </h3>
                      {plan.highlighted && (
                        <span className="px-2.5 py-0.5 rounded-full bg-indigo-50 text-[#5B45FF] text-[10px] font-bold uppercase">
                          Recommended
                        </span>
                      )}
                    </div>
                    <div className="flex items-baseline gap-1 mb-5">
                      <span className="text-3xl font-extrabold text-slate-900 whitespace-nowrap">
                        {plan.price}
                      </span>
                      <span className="text-xs text-slate-500">
                        {plan.period}
                      </span>
                    </div>
                    <ul className="space-y-2.5 mb-6">
                      {plan.features.map((f) => (
                        <li
                          key={f}
                          className="flex items-center gap-2 text-xs text-slate-600 font-medium"
                        >
                          <Check className="w-4 h-4 text-[#5B45FF] shrink-0" />
                          {f}
                        </li>
                      ))}
                    </ul>
                  </div>
                  <button
                    type="button"
                    onClick={() => router.push(`/login?plan=${plan.id}`)}
                    className={
                      plan.highlighted
                        ? "w-full py-2.5 rounded-xl bg-[#5B45FF] hover:bg-[#4A35E0] text-white text-xs font-bold tracking-wide transition-colors"
                        : "w-full py-2.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-bold tracking-wide transition-colors"
                    }
                  >
                    {plan.cta}
                  </button>
                </div>
              ))}
            </div>
          </section>
        )}

        {/* Secondary Demo Tabs */}
        {(activeTab === "inventory" ||
          activeTab === "alerts" ||
          activeTab === "marketing" ||
          activeTab === "qr") && (
          <section className="bg-white rounded-3xl border border-slate-200/70 shadow-sm p-8 flex flex-col items-center text-center gap-4">
            <div className="w-14 h-14 rounded-2xl bg-indigo-50 text-[#5B45FF] flex items-center justify-center">
              {activeTab === "inventory" && <ScanLine className="w-7 h-7" />}
              {activeTab === "alerts" && <Bell className="w-7 h-7" />}
              {activeTab === "marketing" && <Sparkles className="w-7 h-7" />}
              {activeTab === "qr" && <QrCode className="w-7 h-7" />}
            </div>
            <h2 className="text-xl font-extrabold text-slate-900">
              Sign in to unlock live store automation
            </h2>
            <p className="text-sm text-slate-500 max-w-md">
              Connect your real Kirana shop on DukaanMitra to sync WhatsApp bills, automated udhaar alerts, and UPI QR assets directly to your unified ledger.
            </p>
            <button
              type="button"
              onClick={() => router.push("/login")}
              className="px-6 py-2.5 rounded-xl bg-[#5B45FF] hover:bg-[#4A35E0] text-white text-xs font-bold uppercase tracking-wider"
            >
              Sign In to Your Shop
            </button>
          </section>
        )}
      </main>
    </div>
  );
}
