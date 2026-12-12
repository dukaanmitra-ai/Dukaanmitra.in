import React, { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { onAuthStateChanged, User } from "firebase/auth";
import { doc, getDoc, onSnapshot } from "firebase/firestore";
import { auth, db } from "../firebase";
import { useAnalyticsEvent } from "../hooks/useAnalyticsEvent";
import { PlanId, StoreSubscription } from "../types";

const RAZORPAY_SCRIPT_URL = "https://checkout.razorpay.com/v1/checkout.js";
const RAZORPAY_LOAD_TIMEOUT_MS = 15000;

let razorpayScriptPromise: Promise<void> | null = null;

export function resetRazorpayScriptLoader(): void {
  razorpayScriptPromise = null;
}

export function loadRazorpayScript(
  timeoutMs: number = RAZORPAY_LOAD_TIMEOUT_MS,
): Promise<void> {
  if (typeof window === "undefined" || typeof document === "undefined") {
    return Promise.reject(new Error("Razorpay checkout requires a browser environment."));
  }

  if ((window as any).Razorpay) {
    return Promise.resolve();
  }

  if (razorpayScriptPromise) {
    return razorpayScriptPromise;
  }

  razorpayScriptPromise = new Promise<void>((resolve, reject) => {
    const existingScript = document.querySelector<HTMLScriptElement>(
      `script[src="${RAZORPAY_SCRIPT_URL}"]`,
    );
    const script = existingScript ?? document.createElement("script");
    let settled = false;

    const cleanup = () => {
      window.clearTimeout(timerId);
      script.removeEventListener("load", handleLoad);
      script.removeEventListener("error", handleError);
    };

    const fail = (message: string) => {
      if (settled) return;
      settled = true;
      cleanup();
      razorpayScriptPromise = null;
      if (!existingScript && script.parentNode) {
        script.parentNode.removeChild(script);
      }
      reject(new Error(message));
    };

    const handleLoad = () => {
      if (settled) return;
      if ((window as any).Razorpay) {
        settled = true;
        cleanup();
        resolve();
      } else {
        fail("Razorpay checkout SDK failed to initialize.");
      }
    };

    const handleError = () => {
      fail("Failed to load Razorpay checkout script. Please check your connection and try again.");
    };

    const timerId = window.setTimeout(() => {
      fail("Timed out while loading Razorpay checkout script. Please try again.");
    }, timeoutMs);

    script.addEventListener("load", handleLoad);
    script.addEventListener("error", handleError);

    if (!existingScript) {
      script.src = RAZORPAY_SCRIPT_URL;
      script.async = true;
      document.head.appendChild(script);
    }
  });

  return razorpayScriptPromise;
}

interface RazorpayCheckoutButtonProps {
  planId: PlanId;
  amount: number; // in INR (display only; server enforces authoritative price)
  planName: string;
  className?: string;
}

interface StatusBanner {
  type: "success" | "error" | "info";
  message: string;
}

export const RazorpayCheckoutButton: React.FC<RazorpayCheckoutButtonProps> = ({
  planId,
  amount,
  planName,
  className,
}) => {
  const [loading, setLoading] = useState(false);
  const [user, setUser] = useState<User | null>(auth.currentUser);
  const [subscription, setSubscription] = useState<StoreSubscription | null>(null);
  const [statusBanner, setStatusBanner] = useState<StatusBanner | null>(null);
  const { trackEvent } = useAnalyticsEvent();

  useEffect(() => {
    const unsubscribeAuth = onAuthStateChanged(auth, (currentUser) => {
      setUser(currentUser);
      if (!currentUser) {
        setSubscription(null);
      }
    });
    return () => unsubscribeAuth();
  }, []);

  useEffect(() => {
    if (!user) return;
    let unsubscribeStore: (() => void) | undefined;
    let cancelled = false;

    const subscribeToStorePlan = async () => {
      try {
        const merchantSnap = await getDoc(doc(db, "merchants", user.uid));
        if (cancelled || !merchantSnap.exists()) return;
        const storeId = merchantSnap.data()?.storeId;
        if (!storeId || typeof storeId !== "string") return;

        unsubscribeStore = onSnapshot(doc(db, "stores", storeId), (storeSnap) => {
          if (storeSnap.exists()) {
            const sub = storeSnap.data()?.subscription as StoreSubscription | undefined;
            setSubscription(sub || null);
          }
        });
      } catch (err) {
        console.error("Failed to read merchant subscription state:", err);
      }
    };

    subscribeToStorePlan();
    return () => {
      cancelled = true;
      if (unsubscribeStore) {
        unsubscribeStore();
      }
    };
  }, [user]);

  const isCurrentPlanActive =
    subscription?.status === "active" && subscription.planId === planId;

  const handlePayment = async () => {
    setStatusBanner(null);

    const currentUser = auth.currentUser;
    if (!currentUser) {
      setStatusBanner({
        type: "info",
        message: "Please sign in to your merchant account before upgrading.",
      });
      return;
    }

    setLoading(true);
    trackEvent("payment_initiated", { plan_id: planId, plan_name: planName, amount });

    try {
      // 0. Load Razorpay checkout script on demand
      await loadRazorpayScript();

      const idToken = await currentUser.getIdToken();

      // 1. Create order on backend (server derives authoritative plan price)
      const res = await fetch("/api/create-order", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({ planId }),
      });

      const order = await res.json();

      if (!res.ok) {
        throw new Error(order.error || "Order creation failed");
      }

      if (!order || !order.order_id) {
        throw new Error("Order creation failed: missing order_id");
      }

      const razorpayKeyId = order.key_id || import.meta.env.VITE_RAZORPAY_KEY_ID;
      if (!razorpayKeyId) {
        throw new Error("Razorpay checkout key is not configured.");
      }

      const RazorpayCtor = (window as unknown as { Razorpay?: new (opts: any) => any }).Razorpay;
      if (!RazorpayCtor) {
        throw new Error("Razorpay checkout script is unavailable. Please refresh and try again.");
      }

      const prefill: Record<string, string> = {};
      if (currentUser.displayName) prefill.name = currentUser.displayName;
      if (currentUser.email) prefill.email = currentUser.email;
      if (currentUser.phoneNumber) prefill.contact = currentUser.phoneNumber;

      // 2. Open Razorpay checkout modal
      const options = {
        key: razorpayKeyId,
        amount: order.amount,
        currency: order.currency,
        name: "DukaanMitra",
        description: `Subscription for ${order.planName || planName}`,
        order_id: order.order_id,
        handler: async function (response: {
          razorpay_payment_id: string;
          razorpay_order_id: string;
          razorpay_signature: string;
        }) {
          // 3. Verify signature and activate subscription on backend
          try {
            const freshToken = await currentUser.getIdToken();
            const verifyRes = await fetch("/api/verify-payment", {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                Authorization: `Bearer ${freshToken}`,
              },
              body: JSON.stringify({
                planId,
                razorpay_payment_id: response.razorpay_payment_id,
                razorpay_order_id: response.razorpay_order_id,
                razorpay_signature: response.razorpay_signature,
              }),
            });

            const verifyData = await verifyRes.json();

            if (verifyRes.ok && verifyData.success) {
              trackEvent("payment_success", {
                plan_id: planId,
                plan_name: planName,
                amount,
                order_id: response.razorpay_order_id,
                payment_id: response.razorpay_payment_id,
              });
              if (verifyData.subscription) {
                setSubscription(verifyData.subscription as StoreSubscription);
              }
              setStatusBanner({
                type: "success",
                message: `${planName} subscription is now active on your store.`,
              });
            } else {
              const errMsg = verifyData.error || "Verification failed";
              trackEvent("payment_verification_failed", {
                plan_id: planId,
                plan_name: planName,
                amount,
                error: errMsg,
              });
              setStatusBanner({
                type: "error",
                message: `Payment verification failed: ${errMsg}`,
              });
            }
          } catch (e: any) {
            trackEvent("payment_verification_error", {
              plan_id: planId,
              plan_name: planName,
              amount,
              error: e?.message || "Unknown verification error",
            });
            setStatusBanner({
              type: "error",
              message: `Error verifying payment: ${e?.message || "Please check your dashboard shortly."}`,
            });
          }
        },
        prefill,
        theme: {
          color: "#4f46e5",
        },
      };

      const rzp = new RazorpayCtor(options);
      rzp.on("payment.failed", function (response: any) {
        const desc = response?.error?.description || "Payment was declined.";
        trackEvent("payment_failed", {
          plan_id: planId,
          plan_name: planName,
          amount,
          error_code: response?.error?.code,
          error_description: desc,
        });
        setStatusBanner({
          type: "error",
          message: `Payment failed: ${desc}`,
        });
      });
      rzp.open();
    } catch (error: any) {
      console.error(error);
      trackEvent("payment_initialization_error", {
        plan_id: planId,
        plan_name: planName,
        amount,
        error: error?.message || "Unknown error",
      });
      setStatusBanner({
        type: "error",
        message: error?.message || "Something went wrong while starting checkout.",
      });
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="space-y-3">
      {isCurrentPlanActive ? (
        <div
          role="status"
          className="w-full py-4 px-4 rounded-2xl bg-emerald-500/15 border border-emerald-400/40 text-emerald-100 text-center font-bold text-xs uppercase tracking-wider"
        >
          <span className="text-emerald-300">✓ Active Plan: {subscription.planName}</span>
          {subscription.currentPeriodEnd && (
            <p className="mt-1 text-[10px] opacity-80 normal-case">
              Renews{" "}
              {new Date(subscription.currentPeriodEnd).toLocaleDateString("en-IN", {
                day: "numeric",
                month: "short",
                year: "numeric",
              })}
            </p>
          )}
        </div>
      ) : (
        <button
          type="button"
          onClick={handlePayment}
          disabled={loading}
          className={className}
        >
          {loading ? "Processing..." : `Pay ₹${amount}`}
        </button>
      )}

      {statusBanner && (
        <div
          role="alert"
          className={`rounded-xl px-4 py-3 text-xs font-semibold leading-snug ${
            statusBanner.type === "success"
              ? "bg-emerald-50 text-emerald-800 border border-emerald-200"
              : statusBanner.type === "info"
                ? "bg-amber-50 text-amber-900 border border-amber-200"
                : "bg-rose-50 text-rose-800 border border-rose-200"
          }`}
        >
          <p>{statusBanner.message}</p>
          {statusBanner.type === "info" && !user && (
            <Link
              to="/login"
              className="inline-block mt-1.5 underline font-bold text-indigo-700"
            >
              Sign in to continue →
            </Link>
          )}
        </div>
      )}
    </div>
  );
};
