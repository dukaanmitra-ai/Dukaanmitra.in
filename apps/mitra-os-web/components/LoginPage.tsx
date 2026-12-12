import React, { useEffect, useRef, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { Helmet } from "react-helmet-async";
import {
  AlertCircle,
  ArrowLeft,
  CheckCircle2,
  MailCheck,
  RefreshCw,
} from "lucide-react";
import {
  ConfirmationResult,
  createUserWithEmailAndPassword,
  GoogleAuthProvider,
  RecaptchaVerifier,
  sendEmailVerification,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  signInWithPhoneNumber,
  signInWithPopup,
  updateProfile,
  User,
} from "firebase/auth";
import { auth } from "../firebase";
import { useAuthSession } from "../contexts/AuthSessionContext";
import { clearDemoSession } from "../lib/demoSessionStorage";
import {
  clearRecaptchaVerifier,
  createInvisibleRecaptcha,
  formatIndianPhoneDisplay,
  getFirebaseAuthErrorMessage,
  isValidIndianPhone,
  loadPendingOnboarding,
  normalizeIndianPhone,
  savePendingOnboarding,
  toE164IndianPhone,
} from "../lib/phoneAuth";
import { useAnalyticsEvent } from "../hooks/useAnalyticsEvent";

function getFirebaseErrorCode(error: unknown): string {
  if (typeof error === "object" && error !== null && "code" in error) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === "string" && code.length > 0) {
      return code;
    }
  }
  return "unknown";
}

type AuthTab = "mobile" | "email";
type EmailSubMode = "signin" | "signup" | "forgot";

const RECAPTCHA_CONTAINER_ID = "login-page-recaptcha-container";

export const LoginPage: React.FC = () => {
  const navigate = useNavigate();
  const location = useLocation();
  const { trackEvent } = useAnalyticsEvent();
  const { startDemoSession } = useAuthSession();

  const searchParams = new URLSearchParams(location.search);
  const queryMode = searchParams.get("mode");
  const queryPhone = searchParams.get("phone") || "";
  const queryShopName = searchParams.get("shopName") || "";
  const queryName = searchParams.get("name") || "";

  const pending = loadPendingOnboarding();
  const initialPhone = normalizeIndianPhone(queryPhone || pending.phone || "");
  const initialName = queryName || pending.name || "";
  const initialShopName = queryShopName || pending.shopName || "";

  const [activeTab, setActiveTab] = useState<AuthTab>("mobile");
  const [emailSubMode, setEmailSubMode] = useState<EmailSubMode>(
    queryMode === "signup" ? "signup" : "signin",
  );

  // Phone OTP state
  const [phoneNumber, setPhoneNumber] = useState(initialPhone);
  const [otpCode, setOtpCode] = useState("");
  const [otpSent, setOtpSent] = useState(false);
  const [confirmationResult, setConfirmationResult] =
    useState<ConfirmationResult | null>(null);
  const [resendCooldown, setResendCooldown] = useState(0);
  const recaptchaRef = useRef<RecaptchaVerifier | null>(null);

  // Email state
  const [fullName, setFullName] = useState(initialName);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");

  // Shared UI state
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [verificationNotice, setVerificationNotice] = useState<string | null>(
    null,
  );
  const [unverifiedUser, setUnverifiedUser] = useState<User | null>(null);
  const [resendingVerification, setResendingVerification] = useState(false);

  // Persist any query param prefill so ShopSetupWizard can use it after OTP/Google/Email auth
  useEffect(() => {
    if (queryPhone || queryShopName || queryName) {
      savePendingOnboarding({
        phone: queryPhone || undefined,
        shopName: queryShopName || undefined,
        name: queryName || undefined,
      });
    }
  }, [queryPhone, queryShopName, queryName]);

  // Resend OTP countdown timer
  useEffect(() => {
    if (resendCooldown <= 0) return;
    const timer = window.setInterval(() => {
      setResendCooldown((prev) => (prev > 1 ? prev - 1 : 0));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [resendCooldown]);

  // Cleanup reCAPTCHA verifier on unmount
  useEffect(() => {
    return () => {
      clearRecaptchaVerifier(recaptchaRef.current);
      recaptchaRef.current = null;
    };
  }, []);

  const handleLaunchMerchantDemo = () => {
    setErrorMsg(null);
    setSuccessMsg(null);
    setVerificationNotice(null);
    setUnverifiedUser(null);
    trackEvent("demo_login", { role: "merchant", source: "login_page" });
    startDemoSession();
    navigate("/dashboard");
  };

  const handleSendOtp = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const cleanPhone = normalizeIndianPhone(phoneNumber);
    if (!isValidIndianPhone(cleanPhone)) {
      setErrorMsg(
        "Please enter a valid 10-digit Indian mobile number (starting with 6–9).",
      );
      return;
    }

    setLoading(true);
    setErrorMsg(null);
    setSuccessMsg(null);

    try {
      clearRecaptchaVerifier(recaptchaRef.current);
      recaptchaRef.current = createInvisibleRecaptcha(
        auth,
        RECAPTCHA_CONTAINER_ID,
      );

      savePendingOnboarding({ phone: cleanPhone });
      const result = await signInWithPhoneNumber(
        auth,
        toE164IndianPhone(cleanPhone),
        recaptchaRef.current,
      );
      setConfirmationResult(result);
      setOtpSent(true);
      setOtpCode("");
      setResendCooldown(30);
      setSuccessMsg(
        `6-digit OTP sent to ${formatIndianPhoneDisplay(cleanPhone)}.`,
      );
    } catch (err: unknown) {
      clearRecaptchaVerifier(recaptchaRef.current);
      recaptchaRef.current = null;
      setErrorMsg(getFirebaseAuthErrorMessage(err));
    } finally {
      setLoading(false);
    }
  };

  const handleVerifyOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanOtp = otpCode.replace(/\D/g, "");
    if (cleanOtp.length !== 6) {
      setErrorMsg("Please enter the 6-digit OTP sent to your mobile.");
      return;
    }
    if (!confirmationResult) {
      setErrorMsg("OTP session expired. Please request a new 6-digit OTP.");
      setOtpSent(false);
      return;
    }

    setLoading(true);
    setErrorMsg(null);
    setSuccessMsg(null);

    try {
      clearDemoSession();
      await confirmationResult.confirm(cleanOtp);
      trackEvent("auth_login", { method: "phone_otp", source: "login_page" });
      navigate("/dashboard");
    } catch (err: unknown) {
      trackEvent("auth_error", {
        method: "phone_otp",
        source: "login_page",
        error_code: getFirebaseErrorCode(err),
      });
      setErrorMsg(getFirebaseAuthErrorMessage(err));
    } finally {
      setLoading(false);
    }
  };

  const handleEmailSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedEmail = email.trim();

    if (!trimmedEmail) {
      setErrorMsg("Please enter your email address.");
      return;
    }

    if (emailSubMode === "forgot") {
      setLoading(true);
      setErrorMsg(null);
      setSuccessMsg(null);
      try {
        await sendPasswordResetEmail(auth, trimmedEmail);
        setSuccessMsg(
          "Password reset link sent! Check your inbox and spam folder.",
        );
      } catch (err: unknown) {
        setErrorMsg(getFirebaseAuthErrorMessage(err));
      } finally {
        setLoading(false);
      }
      return;
    }

    if (!password) {
      setErrorMsg("Please enter your password.");
      return;
    }
    if (emailSubMode === "signup" && !fullName.trim()) {
      setErrorMsg("Please enter your name.");
      return;
    }

    setLoading(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    setVerificationNotice(null);
    setUnverifiedUser(null);

    try {
      clearDemoSession();
      if (emailSubMode === "signin") {
        const userCredential = await signInWithEmailAndPassword(
          auth,
          trimmedEmail,
          password,
        );
        if (userCredential?.user && userCredential.user.emailVerified === false) {
          setUnverifiedUser(userCredential.user);
          setVerificationNotice(
            "Please verify your email address before creating a store. Check your inbox for the verification link.",
          );
          return;
        }
      } else {
        const cred = await createUserWithEmailAndPassword(
          auth,
          trimmedEmail,
          password,
        );
        if (cred.user && fullName.trim()) {
          await updateProfile(cred.user, { displayName: fullName.trim() });
        }
        savePendingOnboarding({ name: fullName.trim() });
      }
      trackEvent("auth_login", {
        method: emailSubMode === "signup" ? "email_signup" : "email",
        source: "login_page",
      });
      navigate("/dashboard");
    } catch (err: unknown) {
      trackEvent("auth_error", {
        method: emailSubMode === "signup" ? "email_signup" : "email",
        source: "login_page",
        error_code: getFirebaseErrorCode(err),
      });
      setErrorMsg(getFirebaseAuthErrorMessage(err));
    } finally {
      setLoading(false);
    }
  };

  const handleGoogleLogin = async () => {
    setLoading(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    setVerificationNotice(null);
    setUnverifiedUser(null);
    try {
      clearDemoSession();
      const provider = new GoogleAuthProvider();
      provider.setCustomParameters({ prompt: "select_account" });
      await signInWithPopup(auth, provider);
      trackEvent("auth_login", { method: "google_popup", source: "login_page" });
      navigate("/dashboard");
    } catch (err: unknown) {
      trackEvent("auth_error", {
        method: "google_popup",
        source: "login_page",
        error_code: getFirebaseErrorCode(err),
      });
      setErrorMsg(getFirebaseAuthErrorMessage(err));
    } finally {
      setLoading(false);
    }
  };

  const switchTab = (tab: AuthTab) => {
    setActiveTab(tab);
    setErrorMsg(null);
    setSuccessMsg(null);
    setVerificationNotice(null);
    setUnverifiedUser(null);
  };

  const switchEmailSubMode = (mode: EmailSubMode) => {
    setEmailSubMode(mode);
    setErrorMsg(null);
    setSuccessMsg(null);
    setVerificationNotice(null);
    setUnverifiedUser(null);
  };

  const handleResendVerification = async () => {
    const targetUser = unverifiedUser ?? auth.currentUser;
    if (!targetUser) return;
    setResendingVerification(true);
    setErrorMsg(null);
    try {
      await sendEmailVerification(targetUser);
      setVerificationNotice(
        "Verification email sent! Please check your inbox and spam folder.",
      );
    } catch (err: unknown) {
      setErrorMsg(getFirebaseAuthErrorMessage(err));
    } finally {
      setResendingVerification(false);
    }
  };

  return (
    <div className="min-h-[calc(100vh-140px)] bg-[#070B19] text-slate-100 pt-6 pb-10 px-4 flex flex-col items-center justify-start font-sans">
      <Helmet>
        <title>Sign In or Create Shop | DukaanMitra AI Business OS</title>
        <meta
          name="description"
          content="Sign in or create your DukaanMitra shop with Mobile OTP, Email, or Google. Launch your AI Munim dashboard in under 2 minutes."
        />
      </Helmet>

      {/* Invisible reCAPTCHA anchor for Phone Auth */}
      <div id={RECAPTCHA_CONTAINER_ID} />

      <div className="w-full max-w-md space-y-5">
        {/* Hero Header */}
        <section className="flex flex-col items-center text-center">
          <div className="w-12 h-12 rounded-2xl bg-[#5B45FF] flex items-center justify-center shadow-lg shadow-indigo-500/25 mb-3.5">
            <span className="text-white font-black italic text-2xl leading-none">
              D
            </span>
          </div>
          <h1 className="text-xl sm:text-2xl font-black tracking-tight text-white uppercase mb-1.5">
            Sign In or Create Shop
          </h1>
          <p className="text-xs text-slate-400 leading-relaxed">
            Universal AI Business OS for Bharat MSMEs •{" "}
            <span className="text-indigo-400 font-medium">dukaanmitra.in</span>
          </p>
          {initialShopName && (
            <p className="mt-2 inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-indigo-500/15 border border-indigo-400/30 text-[11px] font-semibold text-indigo-300">
              Setting up: {initialShopName}
            </p>
          )}
        </section>

        {/* Primary Merchant Auth Card (above the fold) */}
        <section
          id="auth-card"
          aria-label="Merchant authentication"
          className="w-full bg-[#0D1326] border border-slate-800/90 rounded-2xl p-5 shadow-xl"
        >
          {/* Two-tab switcher */}
          <div
            role="tablist"
            aria-label="Authentication method"
            className="grid grid-cols-2 gap-1.5 bg-[#070B19] p-1 rounded-xl border border-slate-800/80 mb-4"
          >
            <button
              id="tab-mobile"
              type="button"
              role="tab"
              aria-selected={activeTab === "mobile"}
              aria-controls="panel-mobile"
              onClick={() => switchTab("mobile")}
              className={`py-2 px-3 rounded-lg text-xs font-bold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400 ${
                activeTab === "mobile"
                  ? "bg-[#5046E5] text-white shadow-sm"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              Mobile OTP
            </button>
            <button
              id="tab-email"
              type="button"
              role="tab"
              aria-selected={activeTab === "email"}
              aria-controls="panel-email"
              onClick={() => switchTab("email")}
              className={`py-2 px-3 rounded-lg text-xs font-bold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400 ${
                activeTab === "email"
                  ? "bg-[#5046E5] text-white shadow-sm"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              Email
            </button>
          </div>

          {/* Compact two-step onboarding progress bar */}
          <div
            className="flex items-center justify-between text-[11px] font-semibold mb-4 px-0.5"
            aria-label="Onboarding steps"
          >
            <div className="flex items-center gap-1.5 text-indigo-400">
              <span
                aria-hidden="true"
                className="w-2 h-2 rounded-full bg-indigo-400"
              />
              <span>
                {activeTab === "mobile"
                  ? "1. Verify Mobile"
                  : "1. Sign In / Create Account"}
              </span>
            </div>
            <div className="h-px flex-1 bg-slate-800 mx-3" />
            <div className="flex items-center gap-1.5 text-slate-500">
              <span
                aria-hidden="true"
                className="w-2 h-2 rounded-full bg-slate-700"
              />
              <span>2. Pick Shop Type</span>
            </div>
          </div>

          {/* Alerts */}
          {errorMsg && (
            <div
              role="alert"
              className="mb-4 p-3 bg-rose-950/60 border border-rose-800/70 rounded-xl text-xs text-rose-200 flex items-start gap-2"
            >
              <AlertCircle
                className="w-4 h-4 text-rose-400 shrink-0 mt-0.5"
                aria-hidden="true"
              />
              <span>{errorMsg}</span>
            </div>
          )}

          {successMsg && (
            <div
              role="status"
              className="mb-4 p-3 bg-emerald-950/60 border border-emerald-800/70 rounded-xl text-xs text-emerald-200 flex items-start gap-2"
            >
              <CheckCircle2
                className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5"
                aria-hidden="true"
              />
              <span>{successMsg}</span>
            </div>
          )}

          {verificationNotice && (
            <div
              role="status"
              className="mb-4 p-3 bg-amber-950/60 border border-amber-800/70 rounded-xl text-xs text-amber-100 flex flex-col gap-2 leading-relaxed"
            >
              <div className="flex items-start gap-2">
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

          {/* Mobile OTP Tab Panel */}
          {activeTab === "mobile" && (
            <div
              id="panel-mobile"
              role="tabpanel"
              aria-labelledby="tab-mobile"
            >
              {!otpSent ? (
                <form
                  onSubmit={handleSendOtp}
                  className="space-y-3.5"
                  noValidate
                >
                  <div>
                    <label
                      htmlFor="mobile-number"
                      className="block text-xs font-semibold text-slate-300 mb-1.5"
                    >
                      Mobile Number
                    </label>
                    <div className="flex items-center rounded-xl bg-[#070B19] border border-slate-700/80 focus-within:border-indigo-500 focus-within:ring-2 focus-within:ring-indigo-500 overflow-hidden">
                      <span className="px-3.5 py-3 text-sm font-bold text-slate-300 bg-slate-800/60 border-r border-slate-700/80 select-none">
                        +91
                      </span>
                      <input
                        id="mobile-number"
                        name="mobile-number"
                        type="tel"
                        inputMode="numeric"
                        autoComplete="tel-national"
                        maxLength={10}
                        value={phoneNumber}
                        onChange={(e) => {
                          setPhoneNumber(normalizeIndianPhone(e.target.value));
                          if (errorMsg) setErrorMsg(null);
                        }}
                        placeholder="98290 12345"
                        required
                        className="w-full bg-transparent border-0 px-3.5 py-3 text-sm text-white placeholder-slate-500 focus:outline-none"
                      />
                    </div>
                  </div>

                  <button
                    type="submit"
                    disabled={loading}
                    className="w-full py-3 px-4 rounded-xl bg-[#5B45FF] hover:bg-indigo-500 active:scale-[0.99] disabled:opacity-60 text-white text-sm font-bold shadow-lg shadow-indigo-600/25 transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400 focus-visible:ring-offset-2 focus-visible:ring-offset-[#0D1326]"
                  >
                    {loading ? "Sending OTP..." : "Send 6-Digit OTP"}
                  </button>
                </form>
              ) : (
                <form
                  onSubmit={handleVerifyOtp}
                  className="space-y-3.5"
                  noValidate
                >
                  <div className="flex items-center justify-between text-xs text-slate-300 bg-[#070B19] border border-slate-800 rounded-xl px-3.5 py-2.5">
                    <span>
                      Code sent to{" "}
                      <strong className="text-white">
                        {formatIndianPhoneDisplay(phoneNumber)}
                      </strong>
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        setOtpSent(false);
                        setOtpCode("");
                        setConfirmationResult(null);
                        setErrorMsg(null);
                        setSuccessMsg(null);
                      }}
                      className="text-indigo-400 hover:text-indigo-300 font-semibold inline-flex items-center gap-1 focus-visible:outline-none focus-visible:underline"
                    >
                      <ArrowLeft className="w-3 h-3" aria-hidden="true" />
                      Change
                    </button>
                  </div>

                  <div>
                    <label
                      htmlFor="otp-code"
                      className="block text-xs font-semibold text-slate-300 mb-1.5"
                    >
                      Enter 6-Digit OTP
                    </label>
                    <input
                      id="otp-code"
                      name="otp-code"
                      type="text"
                      inputMode="numeric"
                      autoComplete="one-time-code"
                      maxLength={6}
                      value={otpCode}
                      onChange={(e) => {
                        setOtpCode(
                          e.target.value.replace(/\D/g, "").slice(0, 6),
                        );
                        if (errorMsg) setErrorMsg(null);
                      }}
                      placeholder="123456"
                      required
                      className="w-full rounded-xl bg-[#070B19] border border-slate-700/80 px-4 py-3 text-center text-lg tracking-[0.4em] font-bold text-white placeholder-slate-600 focus:border-indigo-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
                    />
                  </div>

                  <button
                    type="submit"
                    disabled={loading}
                    className="w-full py-3 px-4 rounded-xl bg-[#5B45FF] hover:bg-indigo-500 active:scale-[0.99] disabled:opacity-60 text-white text-sm font-bold shadow-lg shadow-indigo-600/25 transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400 focus-visible:ring-offset-2 focus-visible:ring-offset-[#0D1326]"
                  >
                    {loading ? "Verifying OTP..." : "Verify & Continue"}
                  </button>

                  <div className="flex items-center justify-between text-xs text-slate-400 pt-1">
                    <span>Didn&apos;t receive SMS?</span>
                    <button
                      type="button"
                      disabled={loading || resendCooldown > 0}
                      onClick={() => handleSendOtp()}
                      className="text-indigo-400 hover:text-indigo-300 disabled:text-slate-600 font-semibold inline-flex items-center gap-1 focus-visible:outline-none focus-visible:underline"
                    >
                      <RefreshCw className="w-3 h-3" aria-hidden="true" />
                      {resendCooldown > 0
                        ? `Resend OTP in ${resendCooldown}s`
                        : "Resend OTP"}
                    </button>
                  </div>
                </form>
              )}
            </div>
          )}

          {/* Email Tab Panel */}
          {activeTab === "email" && (
            <div id="panel-email" role="tabpanel" aria-labelledby="tab-email">
              {/* Sub-mode pills: Sign In / Create Account / Forgot Password */}
              <div className="flex items-center justify-between gap-2 mb-3.5 text-[11px] font-semibold">
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => switchEmailSubMode("signin")}
                    className={`px-2.5 py-1 rounded-lg transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400 ${
                      emailSubMode === "signin"
                        ? "bg-indigo-500/20 text-indigo-300 border border-indigo-400/40"
                        : "text-slate-400 hover:text-slate-200"
                    }`}
                  >
                    Sign In
                  </button>
                  <button
                    type="button"
                    onClick={() => switchEmailSubMode("signup")}
                    className={`px-2.5 py-1 rounded-lg transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400 ${
                      emailSubMode === "signup"
                        ? "bg-indigo-500/20 text-indigo-300 border border-indigo-400/40"
                        : "text-slate-400 hover:text-slate-200"
                    }`}
                  >
                    Create Account
                  </button>
                </div>
                <button
                  type="button"
                  onClick={() => switchEmailSubMode("forgot")}
                  className={`transition-colors focus-visible:outline-none focus-visible:underline ${
                    emailSubMode === "forgot"
                      ? "text-indigo-300 underline"
                      : "text-slate-400 hover:text-indigo-300"
                  }`}
                >
                  Forgot Password?
                </button>
              </div>

              <form
                onSubmit={handleEmailSubmit}
                className="space-y-3.5"
                noValidate
              >
                {emailSubMode === "signup" && (
                  <div>
                    <label
                      htmlFor="email-full-name"
                      className="block text-xs font-semibold text-slate-300 mb-1.5"
                    >
                      Full Name
                    </label>
                    <input
                      id="email-full-name"
                      type="text"
                      value={fullName}
                      onChange={(e) => {
                        setFullName(e.target.value);
                        if (errorMsg) setErrorMsg(null);
                      }}
                      placeholder="e.g. Ramesh Kumar"
                      required
                      className="w-full rounded-xl bg-[#070B19] border border-slate-700/80 px-3.5 py-3 text-sm text-white placeholder-slate-500 focus:border-indigo-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
                    />
                  </div>
                )}

                <div>
                  <label
                    htmlFor="email-address"
                    className="block text-xs font-semibold text-slate-300 mb-1.5"
                  >
                    Email Address
                  </label>
                  <input
                    id="email-address"
                    type="email"
                    autoComplete="email"
                    value={email}
                    onChange={(e) => {
                      setEmail(e.target.value);
                      if (errorMsg) setErrorMsg(null);
                    }}
                    placeholder="shop@gmail.com"
                    required
                    className="w-full rounded-xl bg-[#070B19] border border-slate-700/80 px-3.5 py-3 text-sm text-white placeholder-slate-500 focus:border-indigo-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
                  />
                </div>

                {emailSubMode !== "forgot" && (
                  <div>
                    <label
                      htmlFor="email-password"
                      className="block text-xs font-semibold text-slate-300 mb-1.5"
                    >
                      Password
                    </label>
                    <input
                      id="email-password"
                      type="password"
                      autoComplete={
                        emailSubMode === "signup"
                          ? "new-password"
                          : "current-password"
                      }
                      value={password}
                      onChange={(e) => {
                        setPassword(e.target.value);
                        if (errorMsg) setErrorMsg(null);
                      }}
                      placeholder="••••••••"
                      required
                      className="w-full rounded-xl bg-[#070B19] border border-slate-700/80 px-3.5 py-3 text-sm text-white placeholder-slate-500 focus:border-indigo-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
                    />
                  </div>
                )}

                <button
                  type="submit"
                  disabled={loading}
                  className="w-full py-3 px-4 rounded-xl bg-[#5B45FF] hover:bg-indigo-500 active:scale-[0.99] disabled:opacity-60 text-white text-sm font-bold shadow-lg shadow-indigo-600/25 transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400 focus-visible:ring-offset-2 focus-visible:ring-offset-[#0D1326]"
                >
                  {loading
                    ? "Please wait..."
                    : emailSubMode === "signin"
                      ? "Sign In with Email"
                      : emailSubMode === "signup"
                        ? "Create Account"
                        : "Send Reset Link"}
                </button>
              </form>
            </div>
          )}

          {/* Divider */}
          <div className="relative flex items-center my-4">
            <div className="flex-grow border-t border-slate-800" />
            <span className="shrink mx-3 text-[11px] font-medium text-slate-500 uppercase tracking-wider">
              Or
            </span>
            <div className="flex-grow border-t border-slate-800" />
          </div>

          {/* Continue with Google button */}
          <button
            type="button"
            id="google-signin-btn"
            onClick={handleGoogleLogin}
            disabled={loading}
            className="w-full py-2.5 px-4 rounded-xl bg-white hover:bg-slate-100 active:scale-[0.99] disabled:opacity-60 text-slate-900 text-sm font-bold flex items-center justify-center gap-2.5 shadow-sm transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400 focus-visible:ring-offset-2 focus-visible:ring-offset-[#0D1326]"
          >
            <svg aria-hidden="true" className="w-4 h-4" viewBox="0 0 24 24">
              <path
                d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.665-5.17 3.665-9.17Z"
                fill="#4285F4"
              />
              <path
                d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.88-3.05c-1.08.72-2.45 1.16-4.05 1.16-3.12 0-5.77-2.11-6.72-4.96H1.29v3.14C3.26 21.3 7.31 24 12 24Z"
                fill="#34A853"
              />
              <path
                d="M5.28 14.24c-.24-.72-.38-1.49-.38-2.24s.14-1.52.38-2.24V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.99-3.14Z"
                fill="#FBBC05"
              />
              <path
                d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.99 3.14c.95-2.85 3.6-4.96 6.72-4.96Z"
                fill="#EA4335"
              />
            </svg>
            <span>Continue with Google</span>
          </button>
        </section>

        {/* Secondary Demo Store Link (isolated from real merchant accounts) */}
        <div className="text-center space-y-2">
          <p className="text-xs text-slate-400">
            Want to explore first?{" "}
            <button
              type="button"
              id="launch-demo-btn"
              onClick={handleLaunchMerchantDemo}
              className="text-indigo-400 hover:text-indigo-300 font-semibold underline underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400 rounded"
            >
              Try Demo Store
            </button>
          </p>
        </div>
      </div>

      {/* Compact Footer Links */}
      <footer className="mt-8 pt-4 text-center">
        <nav
          aria-label="Portal Footer Links"
          className="flex flex-wrap items-center justify-center gap-x-6 gap-y-2 text-xs text-slate-400"
        >
          <Link to="/pricing" className="hover:text-white transition-colors">
            Plans (₹0 / ₹299 / ₹899)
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
