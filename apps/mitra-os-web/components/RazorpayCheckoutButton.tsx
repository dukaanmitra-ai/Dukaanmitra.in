import React, { useState } from "react";
import { useAnalyticsEvent } from "../hooks/useAnalyticsEvent";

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
  amount: number; // in INR
  planName: string;
  planKey?: "merchant_pro" | "growth_supply";
  storeId?: string;
  className?: string;
  label?: string;
  onSuccess?: (data: any) => void;
}

const CORE_ENGINE_URL =
  (import.meta as any).env?.VITE_CORE_ENGINE_URL || "";

export const RazorpayCheckoutButton: React.FC<RazorpayCheckoutButtonProps> = ({
  amount,
  planName,
  planKey,
  storeId = "default-store",
  className,
  label,
  onSuccess,
}) => {
  const [loading, setLoading] = useState(false);
  const { trackEvent } = useAnalyticsEvent();

  const resolvedPlanKey =
    planKey || (amount >= 800 ? "growth_supply" : "merchant_pro");

  const handlePayment = async () => {
    setLoading(true);
    trackEvent("subscription_initiated", {
      plan_name: planName,
      plan_key: resolvedPlanKey,
      amount,
    });
    try {
      // 0. Load Razorpay checkout script on demand
      await loadRazorpayScript();

      // 1. Create recurring Razorpay Subscription via core-engine (or local proxy)
      const checkoutUrl = CORE_ENGINE_URL
        ? `${CORE_ENGINE_URL}/api/stores/${encodeURIComponent(storeId)}/subscription/checkout`
        : `/api/create-subscription`;

      const res = await fetch(checkoutUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          storeId,
          planKey: resolvedPlanKey,
          planName,
          amount: amount * 100,
          currency: "INR",
        }),
      });

      const subscription = await res.json();

      if (!res.ok) {
        throw new Error(subscription.error || "Subscription creation failed");
      }

      const subscriptionId =
        subscription.subscription_id || subscription.razorpay_subscription_id;
      if (!subscriptionId) {
        throw new Error("Subscription creation failed: missing subscription_id");
      }

      // 2. Open Razorpay Subscriptions checkout modal
      const options = {
        key:
          subscription.key_id ||
          import.meta.env.VITE_RAZORPAY_KEY_ID ||
          "rzp_test_dummy",
        subscription_id: subscriptionId,
        name: "DukaanMitra",
        description: `${planName} Monthly Subscription (₹${amount}/mo)`,
        handler: async function (response: any) {
          // 3. Verify subscription HMAC signature on backend and activate immediately
          try {
            const verifyUrl = CORE_ENGINE_URL
              ? `${CORE_ENGINE_URL}/api/stores/${encodeURIComponent(storeId)}/subscription/verify`
              : `/api/verify-payment`;

            const verifyRes = await fetch(verifyUrl, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                storeId,
                planKey: resolvedPlanKey,
                razorpay_payment_id: response.razorpay_payment_id,
                razorpay_subscription_id:
                  response.razorpay_subscription_id || subscriptionId,
                razorpay_signature: response.razorpay_signature,
              }),
            });

            const verifyData = await verifyRes.json();

            if (verifyData.success) {
              trackEvent("subscription_activated", {
                plan_name: planName,
                plan_key: resolvedPlanKey,
                amount,
                subscription_id:
                  response.razorpay_subscription_id || subscriptionId,
                payment_id: response.razorpay_payment_id,
              });
              onSuccess?.(verifyData);
              alert(`${planName} subscription activated!`);
            } else {
              const errMsg = verifyData.error || "Unknown error";
              trackEvent("subscription_verification_failed", {
                plan_name: planName,
                amount,
                error: errMsg,
              });
              alert("Subscription verification failed: " + errMsg);
            }
          } catch (e: any) {
            trackEvent("subscription_verification_error", {
              plan_name: planName,
              amount,
              error: e.message,
            });
            alert("Error during subscription verification: " + e.message);
          }
        },
        prefill: {
          name: "Demo Merchant",
          email: "merchant@example.com",
          contact: "9999999999",
        },
        theme: {
          color: "#4f46e5",
        },
      };

      const rzp = new (window as any).Razorpay(options);
      rzp.on("payment.failed", function (response: any) {
        trackEvent("subscription_payment_failed", {
          plan_name: planName,
          amount,
          error_code: response.error.code,
          error_description: response.error.description,
        });
        alert(`Payment Failed: ${response.error.description}`);
      });
      rzp.open();
    } catch (error: any) {
      console.error(error);
      trackEvent("subscription_initialization_error", {
        plan_name: planName,
        amount,
        error: error.message,
      });
      alert(
        error.message ||
          "Something went wrong during subscription initialization."
      );
    } finally {
      setLoading(false);
    }
  };

  return (
    <button onClick={handlePayment} disabled={loading} className={className}>
      {loading ? "Processing..." : label || `Subscribe ₹${amount}/mo`}
    </button>
  );
};
