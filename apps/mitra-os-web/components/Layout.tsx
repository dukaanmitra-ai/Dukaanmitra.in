import React from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { User } from "firebase/auth";
import {
  ShieldCheck,
  LogOut,
  MessageSquare,
  LayoutDashboard,
  Star,
  BookOpen,
  Menu,
  HelpCircle,
  CloudOff,
  RefreshCw,
  Receipt,
  Package,
  Bell,
  QrCode,
  ExternalLink,
  X,
} from "lucide-react";
import { cn } from "../lib/utils";
import { Button } from "./ui/Button";
import { SupportDrawer } from "./SupportDrawer";
import { useOfflineSync } from "../hooks/useOfflineSync";
import { SocialIconLink } from "./ui/SocialIconLink";
import { COMPANY_LINKEDIN_URL } from "../lib/brandLinks";
import { SkipLink } from "./ui/SkipLink";
import {
  Drawer,
  DrawerClose,
  DrawerContent,
  DrawerDescription,
  DrawerTitle,
  DrawerTrigger,
} from "./ui/Drawer";
import { useAuthSession } from "../contexts/AuthSessionContext";

interface NavItem {
  id: string;
  label: string;
  icon: React.ReactNode;
  path?: string;
  action?: "open-support";
  premium?: boolean;
}

interface LayoutProps {
  children: React.ReactNode;
  isAdmin?: boolean;
  user?: User | null;
  storeId?: string;
  onLogin?: () => void;
}

const Layout: React.FC<LayoutProps> = ({
  children,
  isAdmin: isAdminProp,
  user: userProp,
  storeId,
}) => {
  const location = useLocation();
  const navigate = useNavigate();
  const {
    user: sessionUser,
    demoSession,
    isAdmin: sessionIsAdmin,
    isAuthenticated,
    logout,
  } = useAuthSession();
  const user = userProp ?? sessionUser;
  const isAdmin = isAdminProp ?? sessionIsAdmin;
  const displayName =
    user?.displayName || demoSession?.user.displayName || "Merchant";
  const displayEmail = user?.email || demoSession?.user.email || "";
  const hasActiveProfile = Boolean(user || demoSession);
  const activePath = location.pathname;
  const [mobileDrawerOpen, setMobileDrawerOpen] = React.useState(false);
  const [supportDrawerOpen, setSupportDrawerOpen] = React.useState(false);
  const { isOnline, totalPendingWrites, isSyncing, syncStatusMessage, syncNow } =
    useOfflineSync();

  const closeMobileDrawer = () => setMobileDrawerOpen(false);

  React.useEffect(() => {
    if (!mobileDrawerOpen) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setMobileDrawerOpen(false);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [mobileDrawerOpen]);

  // MERCHANT NAV
  const merchantNav: NavItem[] = [
    {
      id: "overview",
      label: "Overview",
      icon: <LayoutDashboard size={18} />,
      path: "/dashboard",
    },
    {
      id: "ledger",
      label: "Sales & Udhaar",
      icon: <Receipt size={18} />,
      path: "/dashboard/ledger",
    },
    {
      id: "inventory",
      label: "Inventory",
      icon: <Package size={18} />,
      path: "/dashboard/inventory",
    },
    {
      id: "whatsapp",
      label: "Live Desk",
      icon: <MessageSquare size={18} />,
      path: "/whatsapp",
    },
    {
      id: "alerts",
      label: "Smart Alerts",
      icon: <Bell size={18} />,
      path: "/dashboard/alerts",
    },
    {
      id: "marketing",
      label: "Marketing & QR",
      icon: <QrCode size={18} />,
      path: "/dashboard/marketing",
    },
    {
      id: "support",
      label: "Help & Support",
      icon: <HelpCircle size={20} className="text-emerald-400" />,
      action: "open-support",
    },
  ];

  // OPS NAV
  const opsNav: NavItem[] = [
    {
      id: "admin",
      label: "Platform Dashboard",
      icon: <ShieldCheck size={20} />,
      path: "/admin",
    },
    {
      id: "seo",
      label: "SEO Dashboard",
      icon: <Star size={20} />,
      path: "/seo-dashboard",
    },
    {
      id: "bible",
      label: "Engineering Bible",
      icon: <BookOpen size={20} />,
      path: "/bible",
    },
    {
      id: "features",
      label: "Features",
      icon: <Star size={20} />,
      path: "/features",
    },
    {
      id: "services",
      label: "Services",
      icon: <Star size={20} />,
      path: "/services",
    },
    {
      id: "free-tools",
      label: "Free Tools",
      icon: <Star size={20} />,
      path: "/free-tools",
    },
    {
      id: "blog",
      label: "Insights Hub",
      icon: <BookOpen size={20} />,
      path: "/blog",
    },
    {
      id: "knowledge",
      label: "AI Knowledge",
      icon: <BookOpen size={20} />,
      path: "/knowledge",
    },
  ];

  const handleLogout = async () => {
    closeMobileDrawer();
    try {
      await logout();
      navigate("/");
    } catch (err) {
      console.error("Logout failed", err);
    }
  };

  const isNavItemActive = (itemPath?: string) => {
    if (!itemPath) return false;
    if (itemPath === "/dashboard") {
      return activePath === "/dashboard" || activePath === "/dashboard/" || activePath === "/demo";
    }
    return activePath === itemPath || activePath.startsWith(`${itemPath}/`);
  };

  const isMerchantOrOpsRoute =
    activePath.startsWith("/admin") ||
    activePath.startsWith("/dashboard") ||
    activePath.startsWith("/whatsapp") ||
    activePath.startsWith("/demo") ||
    activePath.startsWith("/seo-dashboard") ||
    activePath.startsWith("/bible") ||
    activePath.startsWith("/engineering-bible");

  const isPublicRoute =
    !isMerchantOrOpsRoute &&
    (activePath === "/" ||
      activePath === "/about" ||
      activePath === "/features" ||
      activePath === "/services" ||
      activePath === "/how-it-works" ||
      activePath === "/case-studies" ||
      activePath === "/free-tools" ||
      activePath === "/android-app" ||
      activePath === "/templates" ||
      activePath === "/pricing" ||
      activePath === "/faq" ||
      activePath === "/contact" ||
      activePath === "/privacy" ||
      activePath === "/terms" ||
      activePath === "/knowledge" ||
      activePath.startsWith("/blog") ||
      true);

  if (isPublicRoute) {
    return (
      <div className="flex flex-col min-h-screen bg-white">
        <SkipLink />

        {/* SEO & Screen Reader Brand Summary */}
        <div id="ai-migration-notice" className="sr-only" aria-hidden="true">
          <strong>DukaanMitra:</strong> India&apos;s WhatsApp-first AI
          business operating system for local retail shops and MSMEs, helping
          merchants manage digital Khata, billing, inventory, and udhaar
          reminders.
        </div>

        <header className="sticky top-0 z-[100]">
          {/* Early Access Banner */}
          <div className="bg-indigo-600 text-white px-6 py-3 flex items-center justify-center gap-6 relative z-[110] border-b border-indigo-500/30">
            <div className="flex items-center gap-2">
              <span className="w-2 h-2 bg-emerald-400 rounded-full animate-pulse shadow-[0_0_8px_rgba(52,211,153,0.8)]" />
              <span className="text-[10px] font-black uppercase tracking-[0.3em] italic">
                India's AI Business Operating System
              </span>
            </div>
            <Link
              to="/#waitlist"
              className="px-4 py-1 bg-white text-indigo-600 text-[9px] font-black uppercase tracking-widest rounded-full hover:bg-emerald-400 hover:text-slate-900 transition-all hover:scale-105 active:scale-95 shadow-lg"
            >
              Claim Exclusive Spot
            </Link>
          </div>

          {/* Public Navbar */}
          <nav
            aria-label="Primary"
            className="px-6 lg:px-20 py-8 flex items-center justify-between bg-white/90 backdrop-blur-xl border-b-4 border-slate-900 transition-all duration-500"
          >
            <Link to="/" className="flex items-center gap-3 cursor-pointer group">
              <div className="w-12 h-12 bg-indigo-900 rounded-[1rem] flex items-center justify-center shadow-[4px_4px_0px_0px_rgba(15,23,42,1)] group-hover:translate-x-1 group-hover:translate-y-1 group-hover:shadow-none transition-all">
                <span className="text-white text-2xl font-black italic">D</span>
              </div>
              <div className="flex flex-col -space-y-1">
                <div className="text-3xl font-black italic tracking-tighter text-slate-900 uppercase leading-none">
                  DukaanMitra
                </div>
              </div>
            </Link>
            <div className="hidden lg:flex space-x-8 text-[11px] font-black text-slate-500 uppercase tracking-[0.2em] items-center">
              {[
                { label: "Features", path: "/features" },
                { label: "Services", path: "/services" },
                { label: "How It Works", path: "/how-it-works" },
                { label: "Free Tools", path: "/free-tools" },
                { label: "Android App", path: "/android-app" },
                { label: "Pricing", path: "/pricing" },
                { label: "About", path: "/about" },
              ].map((item) => (
                <Link
                  key={item.path}
                  to={item.path}
                  aria-current={activePath === item.path ? "page" : undefined}
                  className={cn(
                    "hover:text-indigo-600 transition-all hover:translate-y-[-1px] active:translate-y-[1px]",
                    activePath === item.path &&
                      "text-slate-900 underline decoration-indigo-500 decoration-4 underline-offset-8",
                  )}
                >
                  {item.label}
                </Link>
              ))}
            </div>
            <Button
              onClick={() => navigate(isAuthenticated ? "/dashboard" : "/login")}
              size="lg"
              className="hidden lg:flex shadow-[4px_4px_0px_0px_rgba(15,23,42,1)] hover:shadow-none translate-x-[-4px] translate-y-[-4px] hover:translate-x-0 hover:translate-y-0"
              rightIcon={<span className="text-lg">➔</span>}
            >
              {isAuthenticated ? "Go to Dashboard" : "Login / Start"}
            </Button>
            <Drawer open={mobileDrawerOpen} onOpenChange={setMobileDrawerOpen}>
              <DrawerTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon"
                  className="lg:hidden"
                  aria-label="Open navigation menu"
                  aria-expanded={mobileDrawerOpen}
                >
                  <Menu size={24} aria-hidden="true" />
                </Button>
              </DrawerTrigger>
              <DrawerContent
                side="right"
                hideCloseButton
                className="pt-24 px-6 pb-6 items-stretch"
              >
                <DrawerTitle className="sr-only">Main Navigation</DrawerTitle>
                <DrawerDescription className="sr-only">
                  Navigate to DukaanMitra pages or access the merchant login
                  portal.
                </DrawerDescription>
                <DrawerClose asChild>
                  <button
                    type="button"
                    aria-label="Close navigation menu"
                    className="absolute top-6 right-6 p-2 rounded-xl text-slate-500 hover:text-slate-900 hover:bg-slate-100 transition-colors focus-visible:ring-2 focus-visible:ring-indigo-500 focus-visible:ring-offset-2"
                  >
                    <X size={20} aria-hidden="true" />
                  </button>
                </DrawerClose>

                <nav
                  aria-label="Mobile navigation"
                  className="flex flex-col gap-6 text-sm font-black uppercase tracking-widest text-slate-900"
                >
                {[
                  { label: "Features", path: "/features" },
                  { label: "Services", path: "/services" },
                  { label: "How It Works", path: "/how-it-works" },
                  { label: "Free Tools", path: "/free-tools" },
                  { label: "Android App", path: "/android-app" },
                  { label: "Pricing", path: "/pricing" },
                  { label: "About", path: "/about" },
                ].map((item) => (
                  <Link
                    key={item.path}
                    to={item.path}
                    aria-current={activePath === item.path ? "page" : undefined}
                    className={cn(
                      "border-b border-slate-100 pb-4 focus-visible:ring-2 focus-visible:ring-indigo-500 rounded",
                      activePath === item.path && "text-indigo-600",
                    )}
                    onClick={closeMobileDrawer}
                  >
                    {item.label}
                  </Link>
                ))}
                </nav>

              <div className="mt-8">
                <Button
                  onClick={() => {
                    closeMobileDrawer();
                    navigate(isAuthenticated ? "/dashboard" : "/login");
                  }}
                  className="w-full shadow-[4px_4px_0px_0px_rgba(15,23,42,1)]"
                >
                  {isAuthenticated ? "Dashboard" : "Login / Start Now"}
                </Button>
              </div>
              </DrawerContent>
            </Drawer>
          </nav>
        </header>

        {/* Main Content Component */}
        <main id="main-content" tabIndex={-1} className="flex-1">
          {children}
        </main>

        {/* Public Footer */}
        <footer className="bg-slate-950 text-white pt-16 pb-8 overflow-hidden mt-auto border-t border-slate-900">
          <div className="max-w-6xl mx-auto px-6 grid md:grid-cols-4 gap-12 mb-16 relative z-10">
            <div className="space-y-4">
              <h2 className="text-2xl font-black italic tracking-tighter text-white">
                DukaanMitra
              </h2>
              <p className="text-slate-400 text-sm font-medium leading-relaxed">
                India's AI WhatsApp Business Operating System for Retail
                Businesses.
              </p>
              <div className="pt-2 flex items-center gap-3">
                <SocialIconLink
                  href={COMPANY_LINKEDIN_URL}
                  label="DukaanMitra on LinkedIn"
                  className="hover:bg-[#0A66C2]"
                  icon={
                    <svg
                      className="w-5 h-5"
                      fill="currentColor"
                      viewBox="0 0 24 24"
                    >
                      <path
                        fillRule="evenodd"
                        d="M19 0h-14c-2.761 0-5 2.239-5 5v14c0 2.761 2.239 5 5 5h14c2.762 0 5-2.239 5-5v-14c0-2.761-2.238-5-5-5zm-11 19h-3v-11h3v11zm-1.5-12.268c-.966 0-1.75-.79-1.75-1.764s.784-1.764 1.75-1.764 1.75.79 1.75 1.764-.783 1.764-1.75 1.764zm13.5 12.268h-3v-5.604c0-3.368-4-3.113-4 0v5.604h-3v-11h3v1.765c1.396-2.586 7-2.777 7 2.476v6.759z"
                        clipRule="evenodd"
                      />
                    </svg>
                  }
                />
                <SocialIconLink
                  href="https://youtube.com/@officialdukaanmitra?si=pqTRln23pvA-9Fdi"
                  label="DukaanMitra on YouTube"
                  className="hover:bg-[#FF0000]"
                  icon={
                    <svg
                      className="w-5 h-5"
                      fill="currentColor"
                      viewBox="0 0 24 24"
                    >
                      <path
                        fillRule="evenodd"
                        d="M23.498 6.186a3.016 3.016 0 0 0-2.122-2.136C19.505 3.545 12 3.545 12 3.545s-7.505 0-9.377.505A3.017 3.017 0 0 0 .502 6.186C0 8.07 0 12 0 12s0 3.93.502 5.814a3.016 3.016 0 0 0 2.122 2.136c1.871.505 9.376.505 9.376.505s7.505 0 9.377-.505a3.015 3.015 0 0 0 2.122-2.136C24 15.93 24 12 24 12s0-3.93-.502-5.814zM9.545 15.568V8.432L15.818 12l-6.273 3.568z"
                        clipRule="evenodd"
                      />
                    </svg>
                  }
                />
              </div>
            </div>

            <div className="space-y-4">
              <h3 className="text-white font-black uppercase tracking-widest text-xs opacity-70">
                Features
              </h3>
              <ul className="space-y-2 text-sm text-slate-300 font-bold">
                <li>
                  <Link
                    to="/whatsapp-ai"
                    className="hover:text-emerald-400 transition-colors"
                  >
                    WhatsApp AI
                  </Link>
                </li>
                <li>
                  <Link
                    to="/billing"
                    className="hover:text-emerald-400 transition-colors"
                  >
                    AI Billing
                  </Link>
                </li>
                <li>
                  <Link
                    to="/inventory"
                    className="hover:text-emerald-400 transition-colors"
                  >
                    Smart Inventory
                  </Link>
                </li>
                <li>
                  <Link
                    to="/udhaar"
                    className="hover:text-emerald-400 transition-colors"
                  >
                    Udhaar Recovery
                  </Link>
                </li>
                <li>
                  <Link
                    to="/analytics"
                    className="hover:text-emerald-400 transition-colors"
                  >
                    Retail Analytics
                  </Link>
                </li>
                <li>
                  <Link
                    to="/crm"
                    className="hover:text-emerald-400 transition-colors"
                  >
                    Customer CRM
                  </Link>
                </li>
                <li>
                  <Link
                    to="/retail-ai"
                    className="hover:text-emerald-400 transition-colors"
                  >
                    Retail AI OS
                  </Link>
                </li>
              </ul>
            </div>

            <div className="space-y-4">
              <h3 className="text-white font-black uppercase tracking-widest text-xs opacity-70">
                Authority & Docs
              </h3>
              <ul className="space-y-2 text-sm text-slate-300 font-bold">
                <li>
                  <Link
                    to="/docs"
                    className="hover:text-emerald-400 transition-colors"
                  >
                    Documentation
                  </Link>
                </li>
                <li>
                  <Link
                    to="/blog"
                    className="hover:text-emerald-400 transition-colors"
                  >
                    Blog
                  </Link>
                </li>
                <li>
                  <Link
                    to="/case-studies"
                    className="hover:text-emerald-400 transition-colors"
                  >
                    Case Studies
                  </Link>
                </li>
                <li>
                  <Link
                    to="/changelog"
                    className="hover:text-emerald-400 transition-colors"
                  >
                    Changelog
                  </Link>
                </li>
                <li>
                  <Link
                    to="/roadmap"
                    className="hover:text-emerald-400 transition-colors"
                  >
                    Roadmap
                  </Link>
                </li>
              </ul>
            </div>

            <div className="space-y-4">
              <h3 className="text-white font-black uppercase tracking-widest text-xs opacity-70">
                Trust & Company
              </h3>
              <ul className="space-y-2 text-sm text-slate-300 font-bold">
                <li>
                  <Link
                    to="/founder"
                    className="hover:text-emerald-400 transition-colors"
                  >
                    Founder
                  </Link>
                </li>
                <li>
                  <Link
                    to="/contact"
                    className="hover:text-emerald-400 transition-colors"
                  >
                    Contact
                  </Link>
                </li>
                <li>
                  <Link
                    to="/about"
                    className="hover:text-emerald-400 transition-colors"
                  >
                    Company
                  </Link>
                </li>
                <li>
                  <Link
                    to="/privacy"
                    className="hover:text-emerald-400 transition-colors"
                  >
                    Privacy Policy
                  </Link>
                </li>
                <li>
                  <Link
                    to="/terms"
                    className="hover:text-emerald-400 transition-colors"
                  >
                    Terms of Service
                  </Link>
                </li>
                <li>
                  <Link
                    to="/security"
                    className="hover:text-emerald-400 transition-colors"
                  >
                    Security
                  </Link>
                </li>
                <li>
                  <Link
                    to="/support"
                    className="hover:text-emerald-400 transition-colors"
                  >
                    Support
                  </Link>
                </li>
              </ul>
            </div>
          </div>

          <div
            aria-hidden="true"
            className="marquee whitespace-nowrap text-4xl font-black italic tracking-widest uppercase text-slate-500 pointer-events-none select-none"
          >
            DukaanMitra • Jahan Inventory, Wahan DukaanMitra • AI Business OS •
            WhatsApp First • DukaanMitra • Jahan Inventory, Wahan DukaanMitra •
            AI Business OS • WhatsApp First
          </div>
          <div className="mt-8 text-center text-[10px] font-black uppercase tracking-widest text-muted-on-dark">
            © 2026 DukaanMitra. All Rights Reserved.
          </div>
        </footer>
      </div>
    );
  }

  const navItems = isAdmin ? opsNav : merchantNav;

  return (
    <div className="flex flex-col md:flex-row min-h-screen bg-slate-50 font-sans">
      <SkipLink />

      {/* Mobile Topbar */}
      <header className="md:hidden bg-[#0F1222] text-white p-4 pt-[calc(1rem+env(safe-area-inset-top))] flex items-center justify-between sticky top-0 z-50 shadow-md">
        <Link
          to={isAdmin ? "/admin" : "/dashboard"}
          className="text-xl font-black italic tracking-tighter"
        >
          DukaanMitra
        </Link>
        <Drawer open={mobileDrawerOpen} onOpenChange={setMobileDrawerOpen}>
          <DrawerTrigger asChild>
            <Button
              variant="ghost"
              size="icon"
              className="text-white hover:bg-white/10 focus-visible:ring-indigo-400 focus-visible:ring-offset-slate-900"
              aria-label="Open navigation menu"
              aria-expanded={mobileDrawerOpen}
            >
              <Menu size={24} aria-hidden="true" />
            </Button>
          </DrawerTrigger>
          <DrawerContent
            side="right"
            hideCloseButton
            overlayClassName="md:hidden"
            className="w-[280px] bg-slate-900 text-white pt-6 px-4 md:hidden"
          >
            <div className="flex justify-between items-center mb-8 px-2">
              <DrawerTitle className="text-2xl font-black italic tracking-tighter text-white">
                DukaanMitra
              </DrawerTitle>
              <DrawerDescription className="sr-only">
                Merchant workspace navigation menu.
              </DrawerDescription>
              <DrawerClose asChild>
                <button
                  type="button"
                  aria-label="Close navigation menu"
                  className="text-slate-400 hover:text-white p-2 rounded-xl transition-colors focus-visible:ring-2 focus-visible:ring-indigo-400 focus-visible:ring-offset-2 focus-visible:ring-offset-slate-900"
                >
                  <X size={20} aria-hidden="true" />
                </button>
              </DrawerClose>
            </div>
            <nav aria-label="Mobile navigation" className="flex-1 space-y-2">
              {navItems.map((item) =>
                item.action === "open-support" ? (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setMobileDrawerOpen(false);
                      setSupportDrawerOpen(true);
                    }}
                    className="w-full flex items-center justify-between px-4 py-3 rounded-2xl bg-white/10 text-white font-bold hover:bg-white/15 transition-all duration-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400"
                  >
                    <span className="flex items-center gap-4">
                      {item.icon}
                      <span className="text-xs uppercase tracking-widest">
                        {item.label}
                      </span>
                    </span>
                    <span className="w-2 h-2 rounded-full bg-emerald-400" />
                  </button>
                ) : (
                  <Link
                    key={item.id}
                    to={item.path || "/"}
                    aria-current={isNavItemActive(item.path) ? "page" : undefined}
                    onClick={() => setMobileDrawerOpen(false)}
                    className={cn(
                      "w-full flex items-center gap-4 px-4 py-3 rounded-2xl transition-all duration-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400",
                      isNavItemActive(item.path)
                        ? "bg-[#4F39F6] text-white font-black"
                        : "text-slate-400 hover:bg-white/5 hover:text-white font-bold",
                    )}
                  >
                    {item.icon}
                    <span className="text-xs uppercase tracking-widest">
                      {item.label}
                    </span>
                  </Link>
                ),
              )}
            </nav>
            <div className="p-4 mt-auto border-t border-white/10 space-y-3">
              {hasActiveProfile && (
                <div className="flex items-center gap-3 mb-2">
                  <div className="w-8 h-8 rounded-full bg-indigo-600 flex items-center justify-center font-black text-xs">
                    {displayName[0] || "M"}
                  </div>
                  <div className="overflow-hidden">
                    <p className="text-xs font-bold truncate">{displayName}</p>
                  </div>
                </div>
              )}
              <div className="text-center">
                <a
                  href="/"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-400 hover:text-slate-200 transition-colors"
                >
                  <ExternalLink size={14} aria-hidden="true" />
                  Public Website
                </a>
              </div>
              <button
                type="button"
                onClick={handleLogout}
                className="w-full flex items-center justify-center gap-3 py-3 px-4 bg-white/5 hover:bg-rose-500/10 text-slate-300 hover:text-rose-400 rounded-xl font-bold text-xs uppercase tracking-widest focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-400"
              >
                <LogOut size={16} aria-hidden="true" /> End Session
              </button>
            </div>
          </DrawerContent>
        </Drawer>
      </header>

      {/* Desktop Sidebar */}
      <aside className="hidden md:flex w-64 lg:w-72 bg-[#0F1222] text-white flex-col shrink-0 border-r border-white/5 sticky top-0 h-[100dvh]">
        <Link
          to={isAdmin ? "/admin" : "/dashboard"}
          className="px-6 pt-7 pb-6 border-b border-white/10 cursor-pointer group block"
        >
          <div className="text-2xl lg:text-3xl font-black tracking-tight italic text-white">
            DukaanMitra
          </div>
          <div className="mt-2.5 inline-flex items-center px-2.5 py-1 bg-[#1A203C] text-indigo-300 rounded-md text-[10px] font-bold uppercase tracking-widest border border-indigo-400/20">
            {isAdmin ? "🛡️ Infrastructure Ops" : "⚙️ Retail Merchant"}
          </div>
        </Link>

        <nav
          aria-label="Primary"
          className="flex-1 px-4 pt-6 space-y-1.5 overflow-y-auto no-scrollbar"
        >
          <div className="px-3 mb-4 text-[10px] font-bold uppercase tracking-[0.15em] text-muted-on-dark italic flex items-center justify-between">
            <span>Core Navigation</span>
            <span className="w-2 h-2 bg-emerald-400 rounded-full animate-pulse shadow-[0_0_8px_rgba(52,211,153,0.8)]"></span>
          </div>

          {navItems.map((item) => {
            if (item.action === "open-support") {
              return (
                <button
                  key={item.id}
                  type="button"
                  id="open-help-btn"
                  onClick={() => setSupportDrawerOpen(true)}
                  className="w-full flex items-center justify-between px-3.5 py-3 rounded-2xl bg-white/10 text-white hover:bg-white/15 transition-all duration-200 group"
                >
                  <span className="flex items-center gap-3.5">
                    <div className="w-8 h-8 rounded-xl flex items-center justify-center shrink-0 bg-emerald-500/20 group-hover:bg-emerald-500/30 transition-colors">
                      {item.icon}
                    </div>
                    <span className="font-bold text-xs uppercase tracking-wider italic">
                      {item.label}
                    </span>
                  </span>
                  <span className="w-2.5 h-2.5 rounded-full bg-emerald-400 shrink-0" />
                </button>
              );
            }
            const active = isNavItemActive(item.path);
            return (
              <Link
                key={item.id}
                to={item.path || "/"}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "w-full flex items-center gap-3.5 px-3.5 py-3 rounded-2xl transition-all duration-200 group",
                  active
                    ? isAdmin
                      ? "bg-rose-600 text-white shadow-lg shadow-rose-900/40"
                      : "bg-[#4F39F6] text-white shadow-[0_8px_20px_-4px_rgba(79,57,246,0.45)]"
                    : "text-slate-300 hover:bg-white/5 hover:text-white",
                )}
              >
                <div
                  className={cn(
                    "w-8 h-8 rounded-xl flex items-center justify-center shrink-0 transition-colors",
                    active
                      ? "bg-white/15 text-white"
                      : "bg-white/5 text-slate-400 group-hover:bg-white/10 group-hover:text-white",
                  )}
                >
                  {item.icon}
                </div>
                <span className="font-bold text-xs uppercase tracking-wider italic">
                  {item.label}
                </span>
              </Link>
            );
          })}
        </nav>

        <div className="p-4 border-t border-white/10 space-y-3 bg-black/20">
          {hasActiveProfile && (
            <div className="flex items-center gap-3 px-2 pb-1">
              <div className="w-9 h-9 rounded-xl bg-indigo-600 flex items-center justify-center font-black text-white text-sm shadow-lg shrink-0">
                {displayName[0] || displayEmail[0] || "M"}
              </div>
              <div className="overflow-hidden">
                <p className="text-xs font-bold truncate">{displayName}</p>
                {displayEmail && (
                  <p className="text-[10px] text-slate-400 truncate font-medium">
                    {displayEmail}
                  </p>
                )}
              </div>
            </div>
          )}
          <div className="text-center">
            <a
              href="/"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-400 hover:text-slate-200 transition-colors"
            >
              <ExternalLink size={14} />
              Public Website
            </a>
          </div>
          <button
            type="button"
            onClick={handleLogout}
            className="w-full flex items-center justify-center gap-2.5 py-3 px-4 bg-[#181D33] hover:bg-[#1E243D] text-slate-300 hover:text-white rounded-xl transition-all font-bold text-xs uppercase tracking-widest border border-white/5"
          >
            <LogOut size={16} className="text-slate-400" aria-hidden="true" />
            End Session
          </button>
        </div>
      </aside>

      {/* Main Content */}
      <main
        id="main-content"
        tabIndex={-1}
        className="flex-1 bg-slate-50 relative min-h-screen flex flex-col"
      >
        {/* Real-time Connectivity & Pending-Sync Banner */}
        {(!isOnline || totalPendingWrites > 0) && (
          <div
            id="offline-banner"
            role="status"
            aria-live="polite"
            className={cn(
              "relative z-20 w-full px-4 md:px-6 py-2.5 flex flex-wrap items-center justify-between gap-3 border-b",
              !isOnline
                ? "bg-rose-50 border-rose-200 text-rose-950"
                : "bg-indigo-50 border-indigo-200 text-indigo-950",
            )}
          >
            <div className="flex items-center gap-2.5 min-w-0">
              {!isOnline ? (
                <CloudOff size={18} className="text-rose-700 shrink-0" />
              ) : (
                <RefreshCw
                  size={16}
                  className={cn(
                    "text-indigo-700 shrink-0",
                    isSyncing && "animate-spin",
                  )}
                />
              )}
              <p className="text-xs md:text-sm font-medium leading-snug">
                {!isOnline
                  ? totalPendingWrites > 0
                    ? `Offline mode active · ${totalPendingWrites} ledger ${totalPendingWrites === 1 ? "change" : "changes"} saved locally in browser cache · Will sync automatically on reconnect`
                    : "Offline mode active · Viewing cached ledger from browser storage · New entries will sync automatically on reconnect"
                  : `Back online · Syncing ${totalPendingWrites} pending ${totalPendingWrites === 1 ? "change" : "changes"} to cloud...`}
              </p>
            </div>
            <button
              type="button"
              id="sync-btn"
              onClick={() => void syncNow()}
              disabled={isSyncing}
              className="bg-white text-slate-900 border border-slate-300 text-xs font-semibold px-3 py-1.5 rounded-lg hover:bg-slate-50 disabled:opacity-60 transition-colors shrink-0"
            >
              {syncStatusMessage || (isSyncing ? "Syncing..." : "Sync Now")}
            </button>
          </div>
        )}
        <div className="absolute top-0 left-0 w-full h-64 bg-gradient-to-b from-indigo-50/50 to-transparent pointer-events-none" />
        <div className="relative z-10 flex-1">{children}</div>
      </main>

      {/* Help & Support Slide-Over Drawer */}
      <SupportDrawer
        isOpen={supportDrawerOpen}
        onClose={() => setSupportDrawerOpen(false)}
        defaultShopName={user?.displayName || ""}
        storeId={storeId}
      />
    </div>
  );
};

export default Layout;
