import React, { useState } from "react";
import { useNavigate } from "react-router-dom";
import { Helmet } from "react-helmet-async";
import {
  Sparkles,
  ShieldCheck,
  Store,
  AlertCircle,
} from "lucide-react";
import { Card } from "./ui/Card";
import { Button } from "./ui/Button";
import { auth } from "../firebase";
import {
  signInWithPopup,
  GoogleAuthProvider,
  signInWithEmailAndPassword,
} from "firebase/auth";
import {
  BRAND,
  PLAN_CATALOG,
  MERCHANT_COPY,
  formatPlanSummaryLine,
} from "@dukaanmitra/brand-catalog";

interface LoginPageProps {
  onLoginSuccess?: (role: "merchant" | "superadmin", storeId?: string) => void;
}

export const LoginPage: React.FC<LoginPageProps> = ({ onLoginSuccess }) => {
  const navigate = useNavigate();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const handleInstantDemoLogin = (roleType: "merchant" | "superadmin") => {
    localStorage.setItem(
      "dm_demo_auth",
      JSON.stringify({
        authenticated: true,
        role: roleType,
        storeId: "sharma-kirana-demo",
        user: {
          displayName:
            roleType === "merchant"
              ? "Sharma Ji (Kirana Store)"
              : "DukaanMitra Admin",
          email:
            roleType === "merchant"
              ? "sharma.kirana@dukaanmitra.in"
              : "admin@dukaanmitra.in",
          uid:
            roleType === "merchant" ? "usr_demo_merchant_1" : "usr_demo_admin_1",
        },
      }),
    );

    if (onLoginSuccess) {
      onLoginSuccess(roleType, "sharma-kirana-demo");
    }

    if (roleType === "superadmin") {
      navigate("/bible");
    } else {
      navigate("/dashboard");
    }
  };

  const handleGoogleLogin = async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const provider = new GoogleAuthProvider();
      await signInWithPopup(auth, provider);
      navigate("/dashboard");
    } catch (err: any) {
      console.warn("Google sign in notice:", err);
      if (err.code === "auth/unauthorized-domain") {
        setErrorMsg(
          "Domain authentication pending in Firebase console. Please use 1-Click Instant Demo Login above.",
        );
      } else {
        setErrorMsg(
          err.message ||
            "Sign-in failed. Please use 1-Click Instant Demo Login.",
        );
      }
    } finally {
      setLoading(false);
    }
  };

  const handleEmailLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!email || !password) {
      setErrorMsg("Please enter mobile/email and PIN/password.");
      return;
    }
    setLoading(true);
    setErrorMsg(null);
    try {
      await signInWithEmailAndPassword(auth, email, password);
      navigate("/dashboard");
    } catch (err: any) {
      setErrorMsg(
        err.message ||
          "Invalid credentials. Use 1-Click Demo Login to preview.",
      );
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-[calc(100vh-140px)] bg-[#060918] text-slate-100 py-10 lg:py-14 px-6 flex flex-col items-center justify-center font-sans">
      <Helmet>
        <title>
          {BRAND.displayName} Login — {BRAND.tagline}
        </title>
        <meta
          name="description"
          content="Login to your DukaanMitra merchant console, access your digital Khata dashboard, or launch a live 1-click demo."
        />
      </Helmet>

      <div className="w-full max-w-6xl mx-auto grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
        {/* Left Login Column */}
        <section
          aria-labelledby="login-heading"
          className="lg:col-span-7 flex flex-col gap-5"
        >
          {/* Brand Monogram & Heading */}
          <div className="flex items-center gap-4">
            <div className="w-12 h-12 rounded-2xl bg-gradient-to-br from-indigo-500 to-violet-600 flex items-center justify-center shadow-lg shadow-indigo-500/25 shrink-0">
              <span className="font-black text-2xl text-white italic">
                {BRAND.monogram}
              </span>
            </div>
            <div>
              <h1
                id="login-heading"
                className="text-2xl sm:text-3xl font-extrabold tracking-tight text-white"
              >
                {BRAND.displayName} Login
              </h1>
              <p className="text-xs sm:text-sm text-slate-400 mt-0.5">
                {BRAND.tagline} •{" "}
                <span className="text-indigo-400 font-medium">
                  {BRAND.domain}
                </span>
              </p>
            </div>
          </div>

          {/* Instant 1-Click Demo Access Card */}
          <div className="rounded-2xl bg-gradient-to-b from-[#131936] to-[#0d1226] border border-indigo-500/30 p-5 sm:p-6 shadow-xl">
            <div className="flex items-center gap-2 text-indigo-300 mb-2">
              <Sparkles className="w-4 h-4 shrink-0" />
              <h2 className="text-xs font-extrabold tracking-[0.12em] uppercase text-white">
                Instant 1-Click Demo Access
              </h2>
            </div>
            <p className="text-xs sm:text-sm text-slate-300 leading-relaxed mb-4">
              No signup or password required! Explore the full production
              merchant console, inventory insights, and digital Khata instantly:
            </p>
            <button
              type="button"
              onClick={() => handleInstantDemoLogin("merchant")}
              className="w-full inline-flex items-center justify-center gap-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 px-5 py-3 text-xs sm:text-sm font-bold tracking-wide text-white shadow-lg shadow-indigo-600/25 transition-all"
            >
              <Store className="w-4 h-4" />
              <span>Launch Demo Merchant Dashboard</span>
            </button>
          </div>

          {/* Merchant Account Login Card */}
          <Card className="rounded-2xl bg-[#0c1124] border border-[#1b2342] p-5 sm:p-6 shadow-xl">
            <div className="flex items-center justify-between pb-3.5 mb-4 border-b border-slate-800/80">
              <h2 className="text-xs font-extrabold tracking-[0.12em] uppercase text-slate-200">
                Merchant Account Login
              </h2>
              <ShieldCheck className="w-4 h-4 text-emerald-400" />
            </div>

            {errorMsg && (
              <div className="mb-4 p-3 bg-red-950/50 border border-red-900/50 rounded-xl text-xs text-red-300 flex items-start gap-2">
                <AlertCircle className="w-4 h-4 text-red-400 flex-shrink-0 mt-0.5" />
                <span>{errorMsg}</span>
              </div>
            )}

            <form onSubmit={handleEmailLogin} className="space-y-4">
              <div>
                <label
                  htmlFor="mobile-email"
                  className="block text-xs font-semibold text-slate-300 mb-1.5"
                >
                  Mobile / Email
                </label>
                <input
                  id="mobile-email"
                  type="text"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="e.g. 9876543210 or shop@dukaanmitra.in"
                  className="w-full rounded-xl bg-[#070b19] border border-slate-700/80 px-3.5 py-2.5 text-sm text-white placeholder-slate-500 focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500 outline-none transition-colors"
                />
              </div>

              <div>
                <label
                  htmlFor="pin-password"
                  className="block text-xs font-semibold text-slate-300 mb-1.5"
                >
                  PIN / Password
                </label>
                <input
                  id="pin-password"
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Enter 4-digit PIN or password"
                  className="w-full rounded-xl bg-[#070b19] border border-slate-700/80 px-3.5 py-2.5 text-sm text-white placeholder-slate-500 focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500 outline-none transition-colors"
                />
              </div>

              <div className="pt-1 flex flex-col sm:flex-row gap-3">
                <Button
                  type="submit"
                  disabled={loading}
                  className="flex-1 inline-flex items-center justify-center rounded-xl bg-indigo-600 hover:bg-indigo-500 px-4 py-2.5 text-sm font-bold text-white shadow-md shadow-indigo-600/20 transition-all"
                >
                  {loading ? "Authenticating..." : "Sign In to Store"}
                </Button>
                <button
                  type="button"
                  onClick={handleGoogleLogin}
                  disabled={loading}
                  className="flex-1 inline-flex items-center justify-center gap-2 rounded-xl bg-slate-800/80 hover:bg-slate-800 border border-slate-700 px-4 py-2.5 text-sm font-semibold text-slate-200 transition-all"
                >
                  <svg className="w-4 h-4" viewBox="0 0 24 24" aria-hidden="true">
                    <path
                      fill="#EA4335"
                      d="M12 5c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 1.09 14.97 0 12 0 7.31 0 3.26 2.69 1.27 6.61l3.66 2.84C5.8 6.86 8.65 5 12 5z"
                    />
                    <path
                      fill="#4285F4"
                      d="M23.49 12.27c0-.79-.07-1.54-.19-2.27H12v4.51h6.47c-.29 1.48-1.14 2.73-2.4 3.58l3.7 2.87c2.16-1.99 3.72-4.93 3.72-8.69z"
                    />
                    <path
                      fill="#FBBC05"
                      d="M4.93 14.55A7.02 7.02 0 014.56 12c0-.89.15-1.75.37-2.55L1.27 6.61A11.96 11.96 0 000 12c0 1.94.46 3.77 1.27 5.39l3.66-2.84z"
                    />
                    <path
                      fill="#34A853"
                      d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.7-2.87c-1.08.72-2.45 1.16-4.23 1.16-3.35 0-6.2-1.86-7.07-4.45l-3.66 2.84C3.26 21.31 7.31 24 12 24z"
                    />
                  </svg>
                  <span>Continue with Google</span>
                </button>
              </div>
            </form>
          </Card>
        </section>

        {/* Right Plans Column */}
        <aside aria-labelledby="plans-heading" className="lg:col-span-5">
          <div className="rounded-2xl bg-[#0e1428] border border-slate-800 p-6 shadow-2xl">
            <div className="mb-5">
              <h2
                id="plans-heading"
                className="text-xl font-extrabold text-white tracking-tight"
              >
                {MERCHANT_COPY.login.transparentPlansTitle}
              </h2>
              <p className="text-xs text-slate-400 mt-1">
                {MERCHANT_COPY.login.transparentPlansSubtitle}
              </p>
            </div>

            <div className="space-y-3.5">
              {PLAN_CATALOG.map((plan) => (
                <div
                  key={plan.id}
                  className={
                    plan.popular
                      ? "rounded-xl bg-indigo-950/40 border border-indigo-500/50 p-4 shadow-md shadow-indigo-950/30"
                      : "rounded-xl bg-[#141c36]/70 border border-slate-800 p-4 hover:border-slate-700 transition-colors"
                  }
                >
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="text-sm font-bold text-white">
                      {plan.name} —{" "}
                      <span
                        className={
                          plan.isFree
                            ? "text-emerald-400"
                            : plan.popular
                              ? "text-indigo-300"
                              : "text-slate-200"
                        }
                      >
                        {plan.priceDisplay}
                      </span>
                    </h3>
                    {plan.popular && (
                      <span className="inline-flex items-center rounded-full bg-indigo-500/20 border border-indigo-400/30 px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wider text-indigo-300">
                        Popular
                      </span>
                    )}
                  </div>
                  <p
                    className={
                      plan.popular
                        ? "text-xs text-slate-300 mt-1.5"
                        : "text-xs text-slate-400 mt-1.5"
                    }
                  >
                    {plan.summary}
                  </p>
                </div>
              ))}
            </div>

            <p className="mt-5 pt-4 border-t border-slate-800/80 text-center text-xs text-slate-400">
              {MERCHANT_COPY.login.transparentPlansCaption}
            </p>
          </div>
        </aside>
      </div>

      {/* Plan Feature Summary Footer */}
      <div className="mt-8 text-center text-[11px] text-slate-500 space-y-1">
        <p>{BRAND.displayName} Secure Auth Gateway • End-to-end encrypted</p>
        <div className="flex justify-center gap-4 text-slate-400">
          <a href="/pricing" className="hover:text-indigo-400">
            {formatPlanSummaryLine()}
          </a>
          <span>•</span>
          <a href="/terms" className="hover:text-indigo-400">
            Terms of Service
          </a>
          <span>•</span>
          <a href="/privacy" className="hover:text-indigo-400">
            Privacy Policy
          </a>
        </div>
      </div>
    </div>
  );
};

export default LoginPage;
