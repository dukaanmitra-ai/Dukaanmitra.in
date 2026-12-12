import React, { useState } from "react";
import { Link, useInRouterContext, useNavigate } from "react-router-dom";
import { AlertCircle, ArrowRight, CheckCircle2, Loader2 } from "lucide-react";
import { auth } from "../firebase";
import { useAnalyticsEvent } from "../hooks/useAnalyticsEvent";
import { formatPlanExpiry, getPlanById, type PaidPlanId } from "../lib/plans";
import { useToast } from "./ui/ToastProvider";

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
    return Promise.reject(
      new Error("Razorpay checkout requires a browser environment."),
    );
  }

  if ((window as WindowWithRazorpay).Razorpay) {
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
      if ((window as WindowWithRazorpay).Razorpay) {
        settled = true;
        cleanup();
        resolve();
      } else {
        fail("Razorpay checkout SDK failed to initialize.");
      }
    };

    const handleError = () => {
      fail(
        "Failed to load Razorpay checkout script. Please check your connection and try again.",
      );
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
  sourceRoute?: string;
  className?: string;
  disabled?: boolean;
  merchantName?: string;
  merchantEmail?: string;
  merchantPhone?: string;
  onActivated?: (result: CheckoutActivationResult) => void;
  onError?: (message: string) => void;
}

interface RazorpaySuccessResponse {
  razorpay_payment_id: string;
  razorpay_subscription_id?: string;
  razorpay_order_id?: string;
  razorpay_signature: string;
}

interface RazorpayFailedResponse {
  error?: {
    code?: string;
    description?: string;
  };
}

interface RazorpayInstance {
  on: (
    event: "payment.failed",
    handler: (response: RazorpayFailedResponse) => void,
  ) => void;
  open: () => void;
}

interface WindowWithRazorpay extends Window {
  Razorpay?: new (options: Record<string, unknown>) => RazorpayInstance;
}

async function parseJsonSafely<T = Record<string, unknown>>(
  res: Response,
): Promise<T | null> {
  const contentType = res.headers?.get?.("content-type") || "";
  if (contentType && !contentType.toLowerCase().includes("application/json")) {
    return null;
  }
  try {
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

function useOptionalNavigate() {
  const inRouter = useInRouterContext();
  // Always call hooks in deterministic order only when inside a router context;
  // fallback to window.location navigation if rendered outside a Router.
  return inRouter ? useNavigate() : (to: string) => {
    if (typeof window !== "undefined") {
      window.location.assign(to);
    }
  };
}

export const RazorpayCheckoutButton: React.FC<RazorpayCheckoutButtonProps> = ({
  planId,
  storeId,
  storeName,
  contactPhone,
  label,
  sourceRoute,
  className,
  disabled = false,
  merchantName,
  merchantEmail,
  merchantPhone,
  onActivated,
  onError,
}) => {
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [inlineActivation, setInlineActivation] =
    useState<CheckoutActivationResult | null>(null);
  const { trackEvent } = useAnalyticsEvent();
  const { toast } = useToast();
  const inRouter = useInRouterContext();
  const navigate = useOptionalNavigate();

  const plan = getPlanById(planId);
  const razorpayKeyId = (import.meta.env.VITE_RAZORPAY_KEY_ID || "").trim();
  const isGatewayConfigured = razorpayKeyId.length > 0;

  const reportError = (title: string, msg: string) => {
    setErrorMsg(msg);
    toast({
      variant: "error",
      title,
      description: msg,
    });
    if (onError) onError(msg);
  };

  const buildPrefill = (): Record<string, string> | undefined => {
    const currentUser = auth?.currentUser;
    const name = (merchantName ?? currentUser?.displayName ?? storeName ?? "").trim();
    const email = (merchantEmail ?? currentUser?.email ?? "").trim();
    const contact = (
      merchantPhone ??
      contactPhone ??
      currentUser?.phoneNumber ??
      ""
    ).trim();

    const prefill: Record<string, string> = {};
    if (name) prefill.name = name;
    if (email) prefill.email = email;
    if (contact) prefill.contact = contact;

    return Object.keys(prefill).length > 0 ? prefill : undefined;
  };

  const handlePayment = async () => {
    setErrorMsg(null);

    const currentUser = auth?.currentUser;
    if (!currentUser) {
      navigate(
        `/login?plan=${encodeURIComponent(planId)}&redirect=${encodeURIComponent(`/pricing?plan=${planId}`)}`,
      );
      return;
    }

    if (!isGatewayConfigured) {
      const msg =
        "Razorpay checkout is unavailable: VITE_RAZORPAY_KEY_ID is not configured.";
      trackEvent("payment_initialization_error", {
        plan_id: plan.id,
        plan_name: plan.name,
        amount: plan.monthlyPriceInr,
        error: "missing_razorpay_key",
      });
      reportError("Checkout unavailable", msg);
      return;
    }

    setLoading(true);
    trackEvent("payment_initiated", {
      plan_id: plan.id,
      plan_name: plan.name,
      amount: plan.monthlyPriceInr,
      ...(sourceRoute ? { source_route: sourceRoute } : {}),
    });
    try {
      // 0. Load Razorpay checkout script on demand
      await loadRazorpayScript();

      const RazorpayConstructor =
        typeof window !== "undefined"
          ? (window as WindowWithRazorpay).Razorpay
          : undefined;
      if (typeof RazorpayConstructor !== "function") {
        const msg =
          "Razorpay checkout script failed to load. Please refresh and try again.";
        trackEvent("payment_initialization_error", {
          plan_id: plan.id,
          plan_name: plan.name,
          amount: plan.monthlyPriceInr,
          error: "razorpay_sdk_unavailable",
        });
        reportError("Payment SDK unavailable", msg);
        return;
      }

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

      const order = await parseJsonSafely<{
        order_id?: string;
        amount?: number;
        currency?: string;
        receipt?: string;
        error?: string;
      }>(res);

      if (!res.ok) {
        const errMsg =
          order?.error ||
          `Order creation failed (HTTP ${res.status}). Please try again.`;
        throw new Error(errMsg);
      }

      if (!order?.order_id) {
        throw new Error(
          "Order creation failed: invalid response from payment server.",
        );
      }

      // 2. Open Razorpay checkout modal with authenticated merchant prefill
      const prefill = buildPrefill();
      const options: Record<string, unknown> = {
        key: razorpayKeyId,
        amount: order.amount,
        currency: order.currency || "INR",
        name: "DukaanMitra",
        description: `${plan.name} Subscription (${plan.priceDisplay}${plan.periodDisplay})`,
        order_id: order.order_id,
        handler: async function (response: RazorpaySuccessResponse) {
          try {
            const freshToken = await currentUser.getIdToken();
            const verifyRes = await fetch("/api/verify-payment", {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                Authorization: `Bearer ${freshToken}`,
              },
              body: JSON.stringify({
                razorpay_order_id: response.razorpay_order_id || order.order_id,
                razorpay_payment_id: response.razorpay_payment_id,
                razorpay_signature: response.razorpay_signature,
              }),
            });

            const verifyData = await parseJsonSafely<{
              success?: boolean;
              planName?: string;
              paid_till?: string;
              receipt?: string;
              storeId?: string;
              error?: string;
            }>(verifyRes);

            const verifiedOrderId =
              response.razorpay_order_id || order.order_id || "";

            if (verifyRes.ok && verifyData?.success) {
              trackEvent("payment_success", {
                plan_id: plan.id,
                plan_name: plan.name,
                amount: plan.monthlyPriceInr,
                order_id: verifiedOrderId,
                payment_id: response.razorpay_payment_id,
              });
              const activation: CheckoutActivationResult = {
                orderId: verifiedOrderId,
                planId: plan.id as PaidPlanId,
                planName: verifyData.planName || plan.name,
                paidTill: verifyData.paid_till || "",
                receipt:
                  verifyData.receipt ||
                  order.receipt ||
                  verifiedOrderId,
                storeId: verifyData.storeId || storeId,
              };
              setInlineActivation(activation);
              toast({
                variant: "success",
                title: "Payment successful",
                description: `Your ${activation.planName} subscription is now active.`,
              });
              if (onActivated) {
                onActivated(activation);
              }
            } else {
              const errMsg =
                verifyData?.error ||
                `Payment verification failed (HTTP ${verifyRes.status}).`;
              trackEvent("payment_verification_failed", {
                plan_id: plan.id,
                plan_name: plan.name,
                amount: plan.monthlyPriceInr,
                error: errMsg,
              });
              reportError(
                "Payment verification failed",
                `Payment verification failed: ${errMsg}`,
              );
            }
          } catch (e: unknown) {
            const message =
              e instanceof Error
                ? e.message
                : "Please refresh your dashboard.";
            trackEvent("payment_verification_error", {
              plan_id: plan.id,
              plan_name: plan.name,
              amount: plan.monthlyPriceInr,
              error: message,
            });
            reportError("Verification error", `Could not verify payment: ${message}`);
          }
        },
        ...(prefill ? { prefill } : {}),
        notes: {
          planId: plan.id,
          ...(storeId ? { storeId } : {}),
        },
        theme: {
          color: "#4f46e5",
        },
      };

      const rzp = new RazorpayConstructor(options);
      rzp.on("payment.failed", function (response: RazorpayFailedResponse) {
        const desc =
          response?.error?.description || "Payment was declined or cancelled.";
        trackEvent("payment_failed", {
          plan_id: plan.id,
          plan_name: plan.name,
          amount: plan.monthlyPriceInr,
          error_code: response?.error?.code,
          error_description: desc,
        });
        reportError("Payment failed", `Payment failed: ${desc}`);
      });
      rzp.open();
    } catch (error: unknown) {
      console.error(error);
      const message =
        error instanceof Error && error.message
          ? error.message
          : "Something went wrong during payment initialization.";
      trackEvent("payment_initialization_error", {
        plan_id: plan.id,
        plan_name: plan.name,
        amount: plan.monthlyPriceInr,
        error: message,
      });
      reportError("Checkout failed", message);
    } finally {
      setLoading(false);
    }
  };

  const buttonDisabled =
    disabled || loading || (!isGatewayConfigured && Boolean(auth?.currentUser));

  return (
    <div className="space-y-2.5 w-full">
      <button
        type="button"
        onClick={handlePayment}
        disabled={buttonDisabled}
        aria-busy={loading}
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
            Checkout disabled: missing <code>VITE_RAZORPAY_KEY_ID</code>{" "}
            configuration.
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
            Active until{" "}
            {formatPlanExpiry(inlineActivation.paidTill) || "30 days"} · Receipt
            #{inlineActivation.receipt}
          </p>
          {inRouter ? (
            <Link
              to="/dashboard"
              className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-800 hover:text-emerald-950 underline"
            >
              <span>Open Dashboard</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </Link>
          ) : (
            <a
              href="/dashboard"
              className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-800 hover:text-emerald-950 underline"
            >
              <span>Open Dashboard</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </a>
          )}
        </div>
      )}
    </div>
  );
};
