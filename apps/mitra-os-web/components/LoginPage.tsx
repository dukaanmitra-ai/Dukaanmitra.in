import React, { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Helmet } from "react-helmet-async";
import { Sparkles, ShieldCheck, ArrowRight, AlertCircle, MailCheck } from "lucide-react";
import {
  GoogleAuthProvider,
  sendEmailVerification,
  signInWithEmailAndPassword,
  signInWithPopup,
  User,
} from "firebase/auth";
import {
  BRAND,
  PLAN_CATALOG,
  MERCHANT_COPY,
  formatPlanSummaryLine,
} from "@dukaanmitra/brand-catalog";
import { auth } from "../firebase";
import { useAuthSession } from "../contexts/AuthSessionContext";

function getMerchantFriendlyAuthError(
  error: unknown,
  method: "google" | "email"
): string {
  const code =
    typeof error === "object" && error !== null && "code" in error
      ? String((error as { code?: unknown }).code ?? "")
      : "";

  if (code === "auth/popup-closed-by-user") {
    return "Google sign-in was cancelled. Please try again or launch the live Kirana demo.";
  }

  if (
    code === "auth/popup-blocked" ||
    code === "auth/unauthorized-domain" ||
    code === "auth/operation-not-allowed"
  ) {
    return "Google sign-in is currently unavailable in this browser. Please sign in with your email and password or launch the live Kirana demo.";
  }

  if (
    code === "auth/invalid-credential" ||
    code === "auth/wrong-password" ||
    code === "auth/user-not-found" ||
    code === "auth/invalid-email"
  ) {
    return "We couldn't match that email and password. Please double-check your details or try the live Kirana demo.";
  }

  if (code === "auth/too-many-requests") {
    return "Too many sign-in attempts. Please wait a few minutes before trying again, or explore the live Kirana demo.";
  }

  if (code === "auth/network-request-failed") {
    return "Network connection looks unstable. Please check your internet and try again.";
  }

  if (method === "google") {
    return "We couldn't complete Google sign-in right now. Please try again or launch the live Kirana demo.";
  }

  return "We couldn't sign you in right now. Please check your email and password or try the live Kirana demo.";
}

export const LoginPage: React.FC = () => {
  const navigate = useNavigate();
  const { startDemoSession } = useAuthSession();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [verificationNotice, setVerificationNotice] = useState<string | null>(null);
  const [unverifiedUser, setUnverifiedUser] = useState<User | null>(null);
  const [resendingVerification, setResendingVerification] = useState(false);

  const handleLaunchMerchantDemo = () => {
    setErrorMsg(null);
    setVerificationNotice(null);
    startDemoSession();
    navigate("/dashboard");
  };

  const handleGoogleLogin = async () => {
    setLoading(true);
    setErrorMsg(null);
    setVerificationNotice(null);
    try {
      const provider = new GoogleAuthProvider();
      await signInWithPopup(auth, provider);
      navigate("/dashboard");
    } catch (err: unknown) {
      setErrorMsg(getMerchantFriendlyAuthError(err, "google"));
    } finally {
      setLoading(false);
    }
  };

  const handleEmailLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!email.trim() || !password) {
      setErrorMsg("Please enter your email address and password.");
      return;
    }
    setLoading(true);
    setErrorMsg(null);
    setVerificationNotice(null);
    setUnverifiedUser(null);
    try {
      const userCredential = await signInWithEmailAndPassword(
        auth,
        email.trim(),
        password
      );
      if (userCredential?.user && !userCredential.user.emailVerified) {
        setUnverifiedUser(userCredential.user);
        setVerificationNotice(
          "Please verify your email address before creating a store. Check your inbox for the verification link."
        );
        return;
      }
      navigate("/dashboard");
    } catch (err: unknown) {
      setErrorMsg(getMerchantFriendlyAuthError(err, "email"));
    } finally {
      setLoading(false);
    }
  };

  const handleResendVerification = async () => {
    const targetUser = unverifiedUser ?? auth.currentUser;
    if (!targetUser) return;
    setResendingVerification(true);
    setErrorMsg(null);
    try {
      await sendEmailVerification(targetUser);
      setVerificationNotice(
        "Verification email sent! Please check your inbox and spam folder."
      );
    } catch (err: unknown) {
      setErrorMsg(getMerchantFriendlyAuthError(err, "email"));
    } finally {
      setResendingVerification(false);
    }
  };

  return (
    <div className="min-h-[calc(100vh-140px)] bg-[#050714] text-slate-100 flex flex-col items-center justify-center px-6 py-10 lg:py-14 font-sans">
      <Helmet>
        <title>
          {BRAND.displayName} Merchant Portal — Login
        </title>
        <meta
          name="description"
          content="Sign in to your DukaanMitra merchant account or try the live Sharma Kirana Store demo with digital Khata and WhatsApp Munim."
        />
      </Helmet>

      <div className="w-full max-w-6xl mx-auto grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
        {/* Left Column: Portal Intro, Live Kirana Demo & Account Login */}
        <section
          className="lg:col-span-7 flex flex-col gap-5 text-left"
          aria-labelledby="merchant-portal-heading"
        >
          <div className="flex items-center gap-4">
            <div className="w-12 h-12 rounded-2xl bg-[#5235F5] flex items-center justify-center shadow-lg shadow-indigo-500/30 shrink-0">
              <span className="text-white font-extrabold italic text-2xl leading-none">
                {BRAND.monogram}
              </span>
            </div>
            <div>
              <h1
                id="merchant-portal-heading"
                className="text-2xl sm:text-3xl font-extrabold tracking-tight text-white leading-tight"
              >
                {BRAND.displayName} Merchant Portal
              </h1>
              <p className="mt-0.5 text-xs sm:text-sm text-slate-400 font-medium">
                {BRAND.tagline} •{" "}
                <span className="text-indigo-400 font-medium">
                  {BRAND.domain}
                </span>
              </p>
            </div>
          </div>

          <div
            className="w-full rounded-2xl border border-indigo-500/40 p-5 sm:p-6"
            style={{
              background:
                "linear-gradient(180deg, rgba(24, 24, 58, 0.72) 0%, rgba(13, 15, 36, 0.9) 100%)",
              boxShadow: "0 0 40px -12px rgba(79, 53, 243, 0.28)",
            }}
          >
            <div className="flex items-center gap-2.5 mb-2">
              <Sparkles
                className="w-4 h-4 text-indigo-400 shrink-0"
                aria-hidden="true"
              />
              <h2 className="text-xs sm:text-sm font-extrabold tracking-wide uppercase text-white">
                Try Live Kirana Demo
              </h2>
            </div>

            <p className="text-xs sm:text-sm text-slate-300 leading-relaxed mb-4">
              Explore Sharma Kirana Store, digital Khata, and WhatsApp Munim
              with no signup.
            </p>

            <button
              type="button"
              id="launch-demo-btn"
              onClick={handleLaunchMerchantDemo}
              className="w-full bg-[#5235F5] hover:bg-[#4629EB] text-white text-sm font-bold py-3.5 px-5 rounded-xl shadow-lg shadow-indigo-600/25 transition-all flex items-center justify-center gap-2.5 cursor-pointer"
            >
              <span>Launch Demo Merchant Dashboard</span>
              <ArrowRight className="w-4 h-4 shrink-0" aria-hidden="true" />
            </button>
          </div>

          <div
            className="w-full rounded-2xl border border-slate-800/90 p-6 sm:p-7"
            style={{
              background:
                "linear-gradient(180deg, rgba(19, 23, 44, 0.95) 0%, rgba(13, 16, 33, 0.98) 100%)",
              boxShadow: "0 24px 48px -12px rgba(0, 0, 0, 0.65)",
            }}
          >
            <div className="flex items-center justify-between pb-4 mb-5 border-b border-slate-800">
              <h2
                id="merchant-login-heading"
                className="text-xs font-extrabold tracking-[0.14em] uppercase text-slate-200"
              >
                Merchant Account Login
              </h2>
              <ShieldCheck
                className="w-5 h-5 text-emerald-400 shrink-0"
                aria-label="Secure Login"
              />
            </div>

            {errorMsg && (
              <div
                role="alert"
                className="mb-5 p-3.5 bg-red-950/60 border border-red-900/60 rounded-xl text-xs text-red-200 flex items-start gap-2.5 leading-relaxed"
              >
                <AlertCircle
                  className="w-4 h-4 text-red-400 shrink-0 mt-0.5"
                  aria-hidden="true"
                />
                <span>{errorMsg}</span>
              </div>
            )}

            {verificationNotice && (
              <div
                role="status"
                className="mb-5 p-3.5 bg-amber-950/60 border border-amber-800/60 rounded-xl text-xs text-amber-100 flex flex-col gap-2.5 leading-relaxed"
              >
                <div className="flex items-start gap-2.5">
                  <MailCheck
                    className="w-4 h-4 text-amber-400 shrink-0 mt-0.5"
                    aria-hidden="true"
                  />
                  <span>{verificationNotice}</span>
                </div>
                {unverifiedUser && (
                  <button
                    type="button"
                    onClick={handleResendVerification}
                    disabled={resendingVerification}
                    className="self-start text-xs font-bold text-amber-300 hover:text-amber-200 underline underline-offset-2 disabled:opacity-60 cursor-pointer"
                  >
                    {resendingVerification
                      ? "Sending Verification Email..."
                      : "Resend Verification Email"}
                  </button>
                )}
              </div>
            )}

            <form
              id="merchant-login-form"
              onSubmit={handleEmailLogin}
              className="space-y-4"
            >
              <div>
                <label
                  htmlFor="email"
                  className="block text-xs font-semibold text-slate-300 mb-1.5"
                >
                  Email Address
                </label>
                <input
                  id="email"
                  name="email"
                  type="email"
                  autoComplete="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="merchant@sharmakirana.in"
                  required
                  className="w-full rounded-xl bg-[#0A0D1E] border border-slate-700/80 text-sm text-white placeholder-slate-500 px-4 py-3 focus:outline-none focus:border-[#5235F5] focus:ring-1 focus:ring-[#5235F5] transition-colors"
                />
              </div>

              <div>
                <label
                  htmlFor="password"
                  className="block text-xs font-semibold text-slate-300 mb-1.5"
                >
                  Password
                </label>
                <input
                  id="password"
                  name="password"
                  type="password"
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="••••••••"
                  required
                  className="w-full rounded-xl bg-[#0A0D1E] border border-slate-700/80 text-sm text-white placeholder-slate-500 px-4 py-3 focus:outline-none focus:border-[#5235F5] focus:ring-1 focus:ring-[#5235F5] transition-colors"
                />
              </div>

              <button
                type="submit"
                disabled={loading}
                className="w-full bg-[#5235F5] hover:bg-[#4629EB] disabled:opacity-60 text-white text-sm font-bold py-3.5 px-5 rounded-xl shadow-lg shadow-indigo-600/20 transition-all mt-2 cursor-pointer"
              >
                {loading ? "Signing In..." : "Sign In to Store"}
              </button>
            </form>

            <div className="relative my-5 flex items-center justify-center">
              <div className="w-full border-t border-slate-800" />
              <span className="bg-[#0F1326] px-3 text-xs font-medium text-muted-on-dark uppercase tracking-wider">
                Or
              </span>
              <div className="w-full border-t border-slate-800" />
            </div>

            <button
              type="button"
              id="google-signin-btn"
              onClick={handleGoogleLogin}
              disabled={loading}
              className="w-full bg-white hover:bg-slate-100 disabled:opacity-60 text-slate-900 text-sm font-bold py-3 px-5 rounded-xl transition-colors flex items-center justify-center gap-3 shadow-sm cursor-pointer"
            >
              <svg
                aria-hidden="true"
                className="w-4 h-4 shrink-0"
                viewBox="0 0 24 24"
              >
                <path
                  fill="#4285F4"
                  d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.665-5.17 3.665-9.17z"
                />
                <path
                  fill="#34A853"
                  d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.88-3.05c-1.08.72-2.45 1.16-4.05 1.16-3.12 0-5.77-2.11-6.72-4.96H1.29v3.14C3.26 21.3 7.31 24 12 24z"
                />
                <path
                  fill="#FBBC05"
                  d="M5.28 14.24c-.24-.72-.38-1.49-.38-2.24s.14-1.52.38-2.24V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.99-3.14z"
                />
                <path
                  fill="#EA4335"
                  d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.99 3.14c.95-2.85 3.6-4.96 6.72-4.96z"
                />
              </svg>
              <span>Continue with Google</span>
            </button>
          </div>
        </section>

        {/* Right Column: Canonical Transparent Plans */}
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

      {/* Compact Footer Links */}
      <footer className="mt-8 pt-4 text-center">
        <nav
          aria-label="Portal Footer Links"
          className="flex flex-wrap items-center justify-center gap-x-6 gap-y-2 text-xs text-slate-400"
        >
          <Link to="/pricing" className="hover:text-white transition-colors">
            {formatPlanSummaryLine()}
          </Link>
          <span aria-hidden="true" className="text-slate-700">
            •
          </span>
          <Link to="/terms" className="hover:text-white transition-colors">
            Terms of Service
          </Link>
          <span aria-hidden="true" className="text-slate-700">
            •
          </span>
          <Link to="/privacy" className="hover:text-white transition-colors">
            Privacy Policy
          </Link>
        </nav>
      </footer>
    </div>
  );
};

export default LoginPage;
