import React, { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { AlertCircle, ArrowRight, CheckCircle2, Loader2 } from "lucide-react";
import { auth } from "../firebase";
import { useAnalyticsEvent } from "../hooks/useAnalyticsEvent";
import { formatPlanExpiry, getPlanById, type PaidPlanId } from "../lib/plans";

export interface CheckoutActivationResult {
  orderId: string;
  planId: PaidPlanId;
  planName: string;
  paidTill: string;
  receipt: string;
  storeId?: string;
}

interface RazorpayCheckoutButtonProps {
  planId: PaidPlanId;
  storeId?: string;
  storeName?: string;
  contactPhone?: string;
  label?: string;
  className?: string;
  disabled?: boolean;
  onActivated?: (result: CheckoutActivationResult) => void;
  onError?: (message: string) => void;
}

declare global {
  interface Window {
    Razorpay?: new (options: Record<string, unknown>) => {
      open: () => void;
      on: (event: string, handler: (response: any) => void) => void;
    };
  }
}

export const RazorpayCheckoutButton: React.FC<RazorpayCheckoutButtonProps> = ({
  planId,
  storeId,
  storeName,
  contactPhone,
  label,
  className,
  disabled = false,
  onActivated,
  onError,
}) => {
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [inlineActivation, setInlineActivation] =
    useState<CheckoutActivationResult | null>(null);
  const { trackEvent } = useAnalyticsEvent();
  const navigate = useNavigate();

  const plan = getPlanById(planId);
  const razorpayKeyId = (import.meta.env.VITE_RAZORPAY_KEY_ID || "").trim();
  const isGatewayConfigured = razorpayKeyId.length > 0;

  const reportError = (msg: string) => {
    setErrorMsg(msg);
    if (onError) onError(msg);
  };

  const handlePayment = async () => {
    setErrorMsg(null);

    const currentUser = auth.currentUser;
    if (!currentUser) {
      navigate(
        `/login?plan=${encodeURIComponent(planId)}&redirect=${encodeURIComponent(`/pricing?plan=${planId}`)}`
      );
      return;
    }

    if (!isGatewayConfigured) {
      reportError(
        "Razorpay checkout is unavailable: VITE_RAZORPAY_KEY_ID is not configured."
      );
      return;
    }

    if (typeof window === "undefined" || !window.Razorpay) {
      reportError(
        "Razorpay checkout script failed to load. Please refresh and try again."
      );
      return;
    }

    setLoading(true);
    trackEvent("payment_initiated", {
      plan_id: plan.id,
      plan_name: plan.name,
      amount: plan.monthlyPriceInr,
    });

    try {
      const idToken = await currentUser.getIdToken();

      // 1. Create order on backend (server computes amount strictly from canonical catalog)
      const res = await fetch("/api/create-order", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({
          planId: plan.id,
          ...(storeId ? { storeId } : {}),
        }),
      });

      const order = await res.json();

      if (!res.ok) {
        throw new Error(order.error || "Order creation failed");
      }

      if (!order || !order.order_id) {
        throw new Error("Order creation failed: missing order_id");
      }

      // 2. Open Razorpay checkout modal with authenticated merchant prefill
      const options = {
        key: razorpayKeyId,
        amount: order.amount,
        currency: order.currency || "INR",
        name: "DukaanMitra",
        description: `${plan.name} Subscription (${plan.priceDisplay}${plan.periodDisplay})`,
        order_id: order.order_id,
        handler: async function (response: {
          razorpay_payment_id: string;
          razorpay_order_id: string;
          razorpay_signature: string;
        }) {
          try {
            const freshToken = await currentUser.getIdToken();
            const verifyRes = await fetch("/api/verify-payment", {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                Authorization: `Bearer ${freshToken}`,
              },
              body: JSON.stringify({
                razorpay_payment_id: response.razorpay_payment_id,
                razorpay_order_id: response.razorpay_order_id,
                razorpay_signature: response.razorpay_signature,
              }),
            });

            const verifyData = await verifyRes.json();

            if (verifyRes.ok && verifyData.success) {
              trackEvent("payment_success", {
                plan_id: plan.id,
                plan_name: plan.name,
                amount: plan.monthlyPriceInr,
                order_id: response.razorpay_order_id,
                payment_id: response.razorpay_payment_id,
              });
              const activation: CheckoutActivationResult = {
                orderId: response.razorpay_order_id,
                planId: plan.id as PaidPlanId,
                planName: verifyData.planName || plan.name,
                paidTill: verifyData.paid_till,
                receipt: verifyData.receipt || order.receipt || response.razorpay_order_id,
                storeId: verifyData.storeId || storeId,
              };
              setInlineActivation(activation);
              if (onActivated) {
                onActivated(activation);
              }
            } else {
              const errMsg = verifyData.error || "Payment verification failed";
              trackEvent("payment_verification_failed", {
                plan_id: plan.id,
                plan_name: plan.name,
                amount: plan.monthlyPriceInr,
                error: errMsg,
              });
              reportError(`Payment verification failed: ${errMsg}`);
            }
          } catch (e: any) {
            trackEvent("payment_verification_error", {
              plan_id: plan.id,
              plan_name: plan.name,
              amount: plan.monthlyPriceInr,
              error: e?.message || "Verification error",
            });
            reportError(
              `Could not verify payment: ${e?.message || "Please refresh your dashboard."}`
            );
          }
        },
        prefill: {
          name: currentUser.displayName || storeName || "",
          email: currentUser.email || "",
          contact: contactPhone || currentUser.phoneNumber || "",
        },
        notes: {
          planId: plan.id,
          ...(storeId ? { storeId } : {}),
        },
        theme: {
          color: "#4f46e5",
        },
      };

      const rzp = new window.Razorpay(options);
      rzp.on("payment.failed", function (response: any) {
        const desc =
          response?.error?.description || "Payment was declined or cancelled.";
        trackEvent("payment_failed", {
          plan_id: plan.id,
          plan_name: plan.name,
          amount: plan.monthlyPriceInr,
          error_code: response?.error?.code,
          error_description: desc,
        });
        reportError(`Payment failed: ${desc}`);
      });
      rzp.open();
    } catch (error: any) {
      console.error(error);
      const message =
        error?.message || "Something went wrong during payment initialization.";
      trackEvent("payment_initialization_error", {
        plan_id: plan.id,
        plan_name: plan.name,
        amount: plan.monthlyPriceInr,
        error: message,
      });
      reportError(message);
    } finally {
      setLoading(false);
    }
  };

  const buttonDisabled = disabled || loading || (!isGatewayConfigured && Boolean(auth.currentUser));

  return (
    <div className="space-y-2.5 w-full">
      <button
        type="button"
        onClick={handlePayment}
        disabled={buttonDisabled}
        className={className}
      >
        {loading ? (
          <span className="inline-flex items-center justify-center gap-2">
            <Loader2 className="w-4 h-4 animate-spin" />
            <span>Processing...</span>
          </span>
        ) : (
          label || plan.ctaLabel
        )}
      </button>

      {!isGatewayConfigured && (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-lg border border-amber-300/80 bg-amber-50 px-3 py-2 text-xs text-amber-900 text-left"
        >
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-amber-700" />
          <span>
            Checkout disabled: missing <code>VITE_RAZORPAY_KEY_ID</code> configuration.
          </span>
        </div>
      )}

      {errorMsg && (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-lg border border-red-300/80 bg-red-50 px-3 py-2 text-xs text-red-900 text-left"
        >
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-red-700" />
          <span>{errorMsg}</span>
        </div>
      )}

      {inlineActivation && !onActivated && (
        <div
          role="status"
          className="rounded-xl border border-emerald-400/70 bg-emerald-50 p-3.5 text-left text-emerald-950 space-y-2"
        >
          <div className="flex items-center gap-2 font-semibold text-sm">
            <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" />
            <span>{inlineActivation.planName} Activated</span>
          </div>
          <p className="text-xs text-emerald-800">
            Active until {formatPlanExpiry(inlineActivation.paidTill) || "30 days"} · Receipt #{inlineActivation.receipt}
          </p>
          <Link
            to="/dashboard"
            className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-800 hover:text-emerald-950 underline"
          >
            <span>Open Dashboard</span>
            <ArrowRight className="w-3.5 h-3.5" />
          </Link>
        </div>
      )}
    </div>
  );
};
