import React, { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { auth } from "../../firebase";
import {
  ConfirmationResult,
  createUserWithEmailAndPassword,
  GoogleAuthProvider,
  RecaptchaVerifier,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  signInWithPhoneNumber,
  signInWithPopup,
  updateProfile,
} from "firebase/auth";
import {
  AlertCircle,
  ArrowLeft,
  CheckCircle,
  Lock,
  Mail,
  RefreshCw,
  User,
  X,
} from "lucide-react";
import { Button } from "./Button";
import { Input } from "./Input";
import {
  clearRecaptchaVerifier,
  createInvisibleRecaptcha,
  formatIndianPhoneDisplay,
  getFirebaseAuthErrorMessage,
  isValidIndianPhone,
  normalizeIndianPhone,
  savePendingOnboarding,
  toE164IndianPhone,
} from "../../lib/phoneAuth";

interface AuthModalProps {
  isOpen: boolean;
  onClose: () => void;
}

type ModalTab = "mobile" | "email";
type EmailMode = "login" | "signup" | "forgot";

const MODAL_RECAPTCHA_ID = "auth-modal-recaptcha-container";

export const AuthModal: React.FC<AuthModalProps> = ({ isOpen, onClose }) => {
  const navigate = useNavigate();
  const [activeTab, setActiveTab] = useState<ModalTab>("mobile");
  const [emailMode, setEmailMode] = useState<EmailMode>("login");

  // Phone OTP state
  const [phoneNumber, setPhoneNumber] = useState("");
  const [otpCode, setOtpCode] = useState("");
  const [otpSent, setOtpSent] = useState(false);
  const [confirmationResult, setConfirmationResult] =
    useState<ConfirmationResult | null>(null);
  const [resendCooldown, setResendCooldown] = useState(0);
  const recaptchaRef = useRef<RecaptchaVerifier | null>(null);

  // Email state
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [fullName, setFullName] = useState("");

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isOpen, onClose]);

  useEffect(() => {
    if (resendCooldown <= 0) return;
    const timer = window.setInterval(() => {
      setResendCooldown((prev) => (prev > 1 ? prev - 1 : 0));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [resendCooldown]);

  useEffect(() => {
    if (!isOpen) {
      clearRecaptchaVerifier(recaptchaRef.current);
      recaptchaRef.current = null;
    }
  }, [isOpen]);

  if (!isOpen) return null;

  const clearDemoSession = () => {
    try {
      localStorage.removeItem("dm_demo_auth");
    } catch {
      // Ignore
    }
  };

  const resetState = () => {
    setPhoneNumber("");
    setOtpCode("");
    setOtpSent(false);
    setConfirmationResult(null);
    setEmail("");
    setPassword("");
    setFullName("");
    setError(null);
    setSuccessMessage(null);
    clearRecaptchaVerifier(recaptchaRef.current);
    recaptchaRef.current = null;
  };

  const handleClose = () => {
    resetState();
    onClose();
  };

  const handleSendOtp = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const cleanPhone = normalizeIndianPhone(phoneNumber);
    if (!isValidIndianPhone(cleanPhone)) {
      setError(
        "Please enter a valid 10-digit Indian mobile number (starting with 6–9).",
      );
      return;
    }

    setLoading(true);
    setError(null);
    setSuccessMessage(null);

    try {
      clearRecaptchaVerifier(recaptchaRef.current);
      recaptchaRef.current = createInvisibleRecaptcha(auth, MODAL_RECAPTCHA_ID);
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
      setSuccessMessage(
        `6-digit OTP sent to ${formatIndianPhoneDisplay(cleanPhone)}.`,
      );
    } catch (err: any) {
      clearRecaptchaVerifier(recaptchaRef.current);
      recaptchaRef.current = null;
      setError(getFirebaseAuthErrorMessage(err));
    } finally {
      setLoading(false);
    }
  };

  const handleVerifyOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanOtp = otpCode.replace(/\D/g, "");
    if (cleanOtp.length !== 6) {
      setError("Please enter the 6-digit OTP sent to your mobile.");
      return;
    }
    if (!confirmationResult) {
      setError("OTP session expired. Please request a new OTP.");
      setOtpSent(false);
      return;
    }

    setLoading(true);
    setError(null);
    setSuccessMessage(null);

    try {
      clearDemoSession();
      await confirmationResult.confirm(cleanOtp);
      handleClose();
      navigate("/dashboard");
    } catch (err: any) {
      setError(getFirebaseAuthErrorMessage(err));
    } finally {
      setLoading(false);
    }
  };

  const handleGooglePopup = async () => {
    setLoading(true);
    setError(null);
    const provider = new GoogleAuthProvider();
    provider.setCustomParameters({ prompt: "select_account" });
    try {
      clearDemoSession();
      await signInWithPopup(auth, provider);
      handleClose();
      navigate("/dashboard");
    } catch (err: any) {
      setError(getFirebaseAuthErrorMessage(err));
    } finally {
      setLoading(false);
    }
  };

  const handleEmailAuth = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!email.trim()) {
      setError("Please enter your email address.");
      return;
    }

    if (emailMode === "forgot") {
      setLoading(true);
      setError(null);
      setSuccessMessage(null);
      try {
        await sendPasswordResetEmail(auth, email.trim());
        setSuccessMessage("Password reset email sent! Check your inbox.");
      } catch (err: any) {
        setError(getFirebaseAuthErrorMessage(err));
      } finally {
        setLoading(false);
      }
      return;
    }

    if (!password) {
      setError("Please enter your password.");
      return;
    }
    if (emailMode === "signup" && !fullName.trim()) {
      setError("Please enter your name.");
      return;
    }

    setLoading(true);
    setError(null);
    setSuccessMessage(null);

    try {
      clearDemoSession();
      if (emailMode === "login") {
        await signInWithEmailAndPassword(auth, email.trim(), password);
      } else {
        const userCredential = await createUserWithEmailAndPassword(
          auth,
          email.trim(),
          password,
        );
        if (userCredential.user) {
          await updateProfile(userCredential.user, {
            displayName: fullName.trim(),
          });
        }
        savePendingOnboarding({ name: fullName.trim() });
      }
      handleClose();
      navigate("/dashboard");
    } catch (err: any) {
      setError(getFirebaseAuthErrorMessage(err));
    } finally {
      setLoading(false);
    }
  };

  const handleTryDemoStore = () => {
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
      }),
    );
    handleClose();
    navigate("/dashboard");
  };

  return (
    <div
      className="fixed inset-0 z-[300] flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="auth-modal-title"
    >
      <div id={MODAL_RECAPTCHA_ID} />

      {/* Backdrop */}
      <div
        className="absolute inset-0 bg-slate-950/80 backdrop-blur-md"
        onClick={handleClose}
      />

      {/* Modal Card */}
      <div className="relative w-full max-w-md bg-[#0D1326] text-slate-100 rounded-2xl border border-slate-800 shadow-2xl overflow-hidden z-10">
        {/* Header */}
        <div className="px-6 pt-6 pb-4 flex justify-between items-center border-b border-slate-800">
          <div>
            <span className="text-[10px] font-bold uppercase tracking-widest text-indigo-400">
              DukaanMitra Auth
            </span>
            <h3
              id="auth-modal-title"
              className="text-lg font-black text-white uppercase tracking-tight mt-0.5"
            >
              Sign In or Create Shop
            </h3>
          </div>
          <button
            type="button"
            onClick={handleClose}
            aria-label="Close authentication modal"
            className="p-2 bg-slate-800/80 hover:bg-slate-700 text-slate-300 hover:text-white rounded-xl transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400"
          >
            <X size={18} />
          </button>
        </div>

        <div className="max-h-[78vh] overflow-y-auto p-6 space-y-4">
          {/* Tab Switcher */}
          <div
            role="tablist"
            aria-label="Authentication method"
            className="grid grid-cols-2 gap-1.5 bg-[#070B19] p-1 rounded-xl border border-slate-800"
          >
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "mobile"}
              onClick={() => {
                setActiveTab("mobile");
                setError(null);
                setSuccessMessage(null);
              }}
              className={`py-2 px-3 rounded-lg text-xs font-bold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400 ${
                activeTab === "mobile"
                  ? "bg-[#5046E5] text-white"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              Mobile OTP
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "email"}
              onClick={() => {
                setActiveTab("email");
                setError(null);
                setSuccessMessage(null);
              }}
              className={`py-2 px-3 rounded-lg text-xs font-bold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400 ${
                activeTab === "email"
                  ? "bg-[#5046E5] text-white"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              Email
            </button>
          </div>

          {error && (
            <div
              role="alert"
              className="flex gap-2.5 bg-rose-950/60 border border-rose-800/70 p-3 rounded-xl text-rose-200 text-xs"
            >
              <AlertCircle size={16} className="shrink-0 text-rose-400 mt-0.5" />
              <p>{error}</p>
            </div>
          )}

          {successMessage && (
            <div
              role="status"
              className="flex gap-2.5 bg-emerald-950/60 border border-emerald-800/70 p-3 rounded-xl text-emerald-200 text-xs items-center"
            >
              <CheckCircle size={16} className="shrink-0 text-emerald-400" />
              <p>{successMessage}</p>
            </div>
          )}

          {/* Mobile OTP Flow */}
          {activeTab === "mobile" && (
            <>
              {!otpSent ? (
                <form
                  onSubmit={handleSendOtp}
                  className="space-y-3.5"
                  noValidate
                >
                  <div>
                    <label
                      htmlFor="modal-mobile-number"
                      className="block text-xs font-semibold text-slate-300 mb-1.5"
                    >
                      Mobile Number
                    </label>
                    <div className="flex items-center rounded-xl bg-[#070B19] border border-slate-700/80 focus-within:border-indigo-500 focus-within:ring-2 focus-within:ring-indigo-500 overflow-hidden">
                      <span className="px-3.5 py-3 text-sm font-bold text-slate-300 bg-slate-800/60 border-r border-slate-700/80 select-none">
                        +91
                      </span>
                      <input
                        id="modal-mobile-number"
                        type="tel"
                        inputMode="numeric"
                        maxLength={10}
                        value={phoneNumber}
                        onChange={(e) => {
                          setPhoneNumber(normalizeIndianPhone(e.target.value));
                          if (error) setError(null);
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
                    className="w-full py-3 px-4 rounded-xl bg-[#5B45FF] hover:bg-indigo-500 disabled:opacity-60 text-white text-sm font-bold transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400"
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
                      Sent to{" "}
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
                      }}
                      className="text-indigo-400 hover:text-indigo-300 font-semibold inline-flex items-center gap-1"
                    >
                      <ArrowLeft className="w-3 h-3" /> Change
                    </button>
                  </div>
                  <div>
                    <label
                      htmlFor="modal-otp-code"
                      className="block text-xs font-semibold text-slate-300 mb-1.5"
                    >
                      Enter 6-Digit OTP
                    </label>
                    <input
                      id="modal-otp-code"
                      type="text"
                      inputMode="numeric"
                      autoComplete="one-time-code"
                      maxLength={6}
                      value={otpCode}
                      onChange={(e) =>
                        setOtpCode(
                          e.target.value.replace(/\D/g, "").slice(0, 6),
                        )
                      }
                      placeholder="123456"
                      required
                      className="w-full rounded-xl bg-[#070B19] border border-slate-700/80 px-4 py-3 text-center text-lg tracking-[0.4em] font-bold text-white placeholder-slate-600 focus:border-indigo-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={loading}
                    className="w-full py-3 px-4 rounded-xl bg-[#5B45FF] hover:bg-indigo-500 disabled:opacity-60 text-white text-sm font-bold transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400"
                  >
                    {loading ? "Verifying..." : "Verify & Continue"}
                  </button>
                  <div className="flex items-center justify-between text-xs text-slate-400">
                    <span>Didn&apos;t get the SMS?</span>
                    <button
                      type="button"
                      disabled={loading || resendCooldown > 0}
                      onClick={() => handleSendOtp()}
                      className="text-indigo-400 hover:text-indigo-300 disabled:text-slate-600 font-semibold inline-flex items-center gap-1"
                    >
                      <RefreshCw className="w-3 h-3" />
                      {resendCooldown > 0
                        ? `Resend in ${resendCooldown}s`
                        : "Resend OTP"}
                    </button>
                  </div>
                </form>
              )}
            </>
          )}

          {/* Email Flow */}
          {activeTab === "email" && (
            <div className="space-y-3.5">
              <div className="flex items-center justify-between text-[11px] font-semibold">
                <div className="flex gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      setEmailMode("login");
                      setError(null);
                    }}
                    className={`px-2.5 py-1 rounded-lg ${
                      emailMode === "login"
                        ? "bg-indigo-500/20 text-indigo-300 border border-indigo-400/40"
                        : "text-slate-400 hover:text-slate-200"
                    }`}
                  >
                    Sign In
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setEmailMode("signup");
                      setError(null);
                    }}
                    className={`px-2.5 py-1 rounded-lg ${
                      emailMode === "signup"
                        ? "bg-indigo-500/20 text-indigo-300 border border-indigo-400/40"
                        : "text-slate-400 hover:text-slate-200"
                    }`}
                  >
                    Create Account
                  </button>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setEmailMode("forgot");
                    setError(null);
                  }}
                  className="text-slate-400 hover:text-indigo-300"
                >
                  Forgot Password?
                </button>
              </div>

              <form onSubmit={handleEmailAuth} className="space-y-3" noValidate>
                {emailMode === "signup" && (
                  <Input
                    label="Full Name"
                    placeholder="e.g. Ramesh Kumar"
                    value={fullName}
                    onChange={(e) => setFullName(e.target.value)}
                    disabled={loading}
                    leftIcon={<User size={16} />}
                    required
                  />
                )}
                <Input
                  label="Email Address"
                  type="email"
                  placeholder="shop@gmail.com"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  disabled={loading}
                  leftIcon={<Mail size={16} />}
                  required
                />
                {emailMode !== "forgot" && (
                  <Input
                    label="Password"
                    type="password"
                    placeholder="••••••••"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    disabled={loading}
                    leftIcon={<Lock size={16} />}
                    required
                  />
                )}
                <Button type="submit" className="w-full" isLoading={loading}>
                  {emailMode === "login" && "Sign In with Email"}
                  {emailMode === "signup" && "Create Account"}
                  {emailMode === "forgot" && "Send Reset Link"}
                </Button>
              </form>
            </div>
          )}

          {/* Divider */}
          <div className="relative flex items-center my-2">
            <div className="flex-grow border-t border-slate-800" />
            <span className="shrink mx-3 text-[11px] font-medium text-slate-500 uppercase">
              Or
            </span>
            <div className="flex-grow border-t border-slate-800" />
          </div>

          {/* Google Sign-In */}
          <button
            type="button"
            onClick={handleGooglePopup}
            disabled={loading}
            className="w-full py-2.5 px-4 rounded-xl bg-white hover:bg-slate-100 disabled:opacity-60 text-slate-900 text-sm font-bold flex items-center justify-center gap-2.5 shadow-sm transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400"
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

          {/* Secondary Demo Store option */}
          <div className="pt-2 text-center">
            <p className="text-xs text-slate-400">
              Want to explore first?{" "}
              <button
                type="button"
                onClick={handleTryDemoStore}
                className="text-indigo-400 hover:text-indigo-300 font-semibold underline underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400 rounded"
              >
                Try Demo Store
              </button>
            </p>
          </div>
        </div>
      </div>
    </div>
  );
};
