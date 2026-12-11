import React, { useState } from "react";
import { useNavigate, Link } from "react-router-dom";
import { Helmet } from "react-helmet-async";
import {
  Sparkles,
  ShieldCheck,
  ArrowRight,
  Store,
  CheckCircle2,
  AlertCircle,
} from "lucide-react";
import { Card } from "./ui/Card";
import { Button } from "./ui/Button";
import { auth } from "../firebase";
import { signInWithPopup, GoogleAuthProvider, signInWithEmailAndPassword } from "firebase/auth";
import { useCatalog } from "../hooks/useCatalog";

interface LoginPageProps {
  onLoginSuccess?: (role: "merchant" | "superadmin", storeId?: string) => void;
}

export const LoginPage: React.FC<LoginPageProps> = ({ onLoginSuccess }) => {
  const navigate = useNavigate();
  const { plans, brand, copy, locale, setLocale } = useCatalog();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const handleInstantDemoLogin = () => {
    localStorage.setItem(
      "dm_demo_auth",
      JSON.stringify({
        authenticated: true,
        role: "merchant",
        storeId: "sharma-kirana-demo",
        user: {
          displayName: "Sharma Ji (Kirana Store)",
          email: "sharma.kirana@dukaanmitra.in",
          uid: "usr_demo_merchant_1",
        },
      })
    );

    if (onLoginSuccess) {
      onLoginSuccess("merchant", "sharma-kirana-demo");
    }

    navigate("/dashboard");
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
        setErrorMsg("Domain authentication pending in Firebase console. Please use 1-Click Instant Demo Login above.");
      } else {
        setErrorMsg(err.message || "Sign-in failed. Please use 1-Click Instant Demo Login.");
      }
    } finally {
      setLoading(false);
    }
  };

  const handleEmailLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!email || !password) {
      setErrorMsg("Please enter email and password.");
      return;
    }
    setLoading(true);
    setErrorMsg(null);
    try {
      await signInWithEmailAndPassword(auth, email, password);
      navigate("/dashboard");
    } catch (err: any) {
      setErrorMsg(err.message || "Invalid credentials. Use 1-Click Demo Login to preview.");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#050814] text-slate-100 pt-8 pb-14 px-4 flex flex-col items-center font-sans">
      <Helmet>
        <title>{copy.login.title} | {brand.wordmark} AI Business OS</title>
        <meta
          name="description"
          content="Login to your DukaanMitra merchant console, access your AI Munim dashboard, or launch a live 1-click demo."
        />
      </Helmet>

      <div className="w-full max-w-md space-y-6">
        {/* Top Utility Bar: English | Hinglish + Live INR Pricing */}
        <div className="w-full bg-[#0c1222]/90 border border-[#1a243d] rounded-xl px-4 py-2 flex items-center justify-between text-xs">
          <div className="flex items-center gap-1.5" role="group" aria-label="Language switcher">
            <button
              type="button"
              onClick={() => setLocale("en")}
              className={`px-2.5 py-1 rounded-md transition-colors ${
                locale === "en"
                  ? "bg-[#4f3dff]/20 text-indigo-300 font-semibold border border-[#4f3dff]/40"
                  : "text-slate-400 hover:text-slate-200 font-medium"
              }`}
            >
              English
            </button>
            <span className="text-slate-600">|</span>
            <button
              type="button"
              onClick={() => setLocale("hinglish")}
              className={`px-2.5 py-1 rounded-md transition-colors ${
                locale === "hinglish"
                  ? "bg-[#4f3dff]/20 text-indigo-300 font-semibold border border-[#4f3dff]/40"
                  : "text-slate-400 hover:text-slate-200 font-medium"
              }`}
            >
              Hinglish
            </button>
          </div>
          <div className="flex items-center gap-1.5 text-emerald-400 font-medium">
            <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
            <span>{copy.login.liveInrBadge}</span>
          </div>
        </div>

        {/* Branding Header */}
        <div className="text-center pt-1 pb-2 flex flex-col items-center">
          <div className="w-14 h-14 rounded-2xl bg-gradient-to-br from-[#5b47ff] to-[#3f2bff] flex items-center justify-center font-black text-2xl italic text-white shadow-[0_8px_25px_-4px_rgba(79,61,255,0.55)] mb-4">
            {brand.monogram}
          </div>
          <h1 className="text-2xl sm:text-3xl font-extrabold uppercase tracking-tight text-white mb-1.5">
            {copy.login.title}
          </h1>
          <p className="text-xs sm:text-sm text-slate-400 font-medium">
            {copy.login.subtitle} <span className="mx-1 text-slate-600">•</span>{" "}
            <span className="text-indigo-400">{brand.domain}</span>
          </p>
        </div>

        {/* Instant 1-Click Demo Access Card (Merchant Demo Only) */}
        <section className="bg-[#0c1222] border border-[#4f3dff]/40 rounded-2xl p-6 space-y-4 shadow-[0_0_40px_-10px_rgba(79,61,255,0.25)]">
          <div className="flex items-center gap-2 text-indigo-300">
            <Sparkles className="w-4 h-4 text-indigo-400" />
            <h2 className="text-xs font-bold uppercase tracking-widest text-indigo-300">
              {copy.login.demoTitle}
            </h2>
          </div>
          <p className="text-xs text-slate-300 leading-relaxed">
            {copy.login.demoDescription}
          </p>
          <button
            type="button"
            onClick={handleInstantDemoLogin}
            className="w-full py-3.5 px-4 rounded-xl bg-[#4f3dff] hover:bg-[#4332e6] text-white font-bold text-xs uppercase tracking-wider flex items-center justify-center gap-2.5 shadow-lg shadow-[#4f3dff]/25 transition-all"
          >
            <Store className="w-4 h-4" />
            <span>{copy.login.demoCta}</span>
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
        </section>

        {/* Merchant Account Login Card */}
        <Card className="bg-[#0c1222] border border-[#1a243d] p-6 space-y-4 rounded-2xl">
          <div className="flex items-center justify-between border-b border-[#1a243d] pb-3.5">
            <h2 className="text-xs font-bold uppercase tracking-widest text-slate-200">
              {copy.login.accountLoginTitle}
            </h2>
            <ShieldCheck className="w-4 h-4 text-emerald-400" />
          </div>

          {errorMsg && (
            <div className="p-3 bg-red-950/50 border border-red-900/50 rounded-xl text-xs text-red-300 flex items-start gap-2">
              <AlertCircle className="w-4 h-4 text-red-400 flex-shrink-0 mt-0.5" />
              <span>{errorMsg}</span>
            </div>
          )}

          <form onSubmit={handleEmailLogin} className="space-y-4">
            <div className="space-y-1.5">
              <label className="block text-xs font-medium text-slate-300" htmlFor="mobile-email">
                {copy.login.mobileEmailLabel}
              </label>
              <input
                id="mobile-email"
                type="text"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder={copy.login.mobileEmailPlaceholder}
                className="w-full bg-[#070b17] border border-[#1a243d] rounded-xl px-3.5 py-2.5 text-sm text-white placeholder-slate-500 focus:outline-none focus:border-[#4f3dff]"
              />
            </div>

            <div className="space-y-1.5">
              <label className="block text-xs font-medium text-slate-300" htmlFor="pin-password">
                {copy.login.pinPasswordLabel}
              </label>
              <input
                id="pin-password"
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="••••••"
                className="w-full bg-[#070b17] border border-[#1a243d] rounded-xl px-3.5 py-2.5 text-sm text-white placeholder-slate-500 focus:outline-none focus:border-[#4f3dff]"
              />
            </div>

            <Button
              type="submit"
              disabled={loading}
              className="w-full py-3 bg-slate-800 hover:bg-[#4f3dff] text-white font-bold text-xs uppercase tracking-wider rounded-xl border border-slate-700 hover:border-[#4f3dff] transition-all"
            >
              {loading ? "Authenticating..." : copy.login.signInCta}
            </Button>
          </form>

          <div className="relative flex py-0.5 items-center">
            <div className="flex-grow border-t border-[#1a243d]"></div>
            <span className="flex-shrink mx-3 text-slate-500 text-[10px] font-bold uppercase tracking-wider">Or</span>
            <div className="flex-grow border-t border-[#1a243d]"></div>
          </div>

          <button
            type="button"
            onClick={handleGoogleLogin}
            disabled={loading}
            className="w-full py-2.5 px-4 rounded-xl bg-white hover:bg-slate-100 text-slate-900 font-bold text-xs flex items-center justify-center gap-2.5 transition-all shadow-sm"
          >
            <svg className="w-4 h-4" viewBox="0 0 24 24">
              <path
                fill="#4285F4"
                d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"
              />
              <path
                fill="#34A853"
                d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
              />
              <path
                fill="#FBBC05"
                d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.06H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.94l2.85-2.22.81-.63z"
              />
              <path
                fill="#EA4335"
                d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.06l3.66 2.84c.87-2.6 3.3-4.52 6.16-4.52z"
              />
            </svg>
            <span>{copy.login.googleCta}</span>
          </button>
        </Card>

        {/* Three-Column Current Plans Strip (Live from Runtime Catalog) */}
        <section
          aria-label="Current Plans"
          className="w-full bg-[#0c1222]/80 border border-[#1a243d] rounded-2xl p-4"
        >
          <div className="flex items-center justify-between mb-3">
            <h3 className="text-[11px] font-bold tracking-widest uppercase text-slate-400">
              {copy.login.currentPlansHeading}
            </h3>
            <Link
              to="/pricing"
              className="text-[11px] font-medium text-indigo-400 hover:text-indigo-300 transition-colors"
            >
              {copy.login.viewFullPlansCta}
            </Link>
          </div>
          <div className="grid grid-cols-3 gap-2.5">
            {plans.slice(0, 3).map((plan) => (
              <div
                key={plan.id}
                className={`bg-[#070b17] rounded-xl p-2.5 text-center border ${
                  plan.isPopular ? "border-[#4f3dff]/40" : "border-[#1a243d]"
                }`}
              >
                <div className="text-[11px] font-semibold text-slate-200 truncate">
                  {plan.name}
                </div>
                <div
                  className={`text-xs font-bold mt-0.5 ${
                    plan.isFree
                      ? "text-emerald-400"
                      : plan.isPopular
                        ? "text-indigo-300"
                        : "text-slate-300"
                  }`}
                >
                  {plan.shortLabel}
                </div>
              </div>
            ))}
          </div>
        </section>
      </div>
    </div>
  );
};

export default LoginPage;
