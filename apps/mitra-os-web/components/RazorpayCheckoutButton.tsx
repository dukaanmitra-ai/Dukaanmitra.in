import React, { useState } from "react";
import { auth } from "../firebase";
import { useAnalyticsEvent } from "../hooks/useAnalyticsEvent";
import { LeadCaptureModal, type CapturedLead } from "./LeadCaptureModal";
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
    return Promise.reject(new Error("Razorpay checkout requires a browser environment."));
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
  planId: string;
  amount: number; // display amount in INR (server verifies authoritative price by planId)
  planName: string;
  sourceRoute?: string;
  className?: string;
  merchantName?: string;
  merchantEmail?: string;
  merchantPhone?: string;
}

interface RazorpaySuccessResponse {
  razorpay_payment_id: string;
  razorpay_order_id: string;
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

type CheckoutStatus = {
  type: "success" | "error" | "info";
  message: string;
} | null;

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

export const RazorpayCheckoutButton: React.FC<RazorpayCheckoutButtonProps> = ({
  planId,
  amount,
  planName,
  sourceRoute = "/pricing",
  className,
  merchantName,
  merchantEmail,
  merchantPhone,
}) => {
  const [loading, setLoading] = useState(false);
  const [modalOpen, setModalOpen] = useState(false);
  const [status, setStatus] = useState<CheckoutStatus>(null);
  const { trackEvent } = useAnalyticsEvent();
  const { toast } = useToast();

  const reportError = (title: string, message: string) => {
    setStatus({ type: "error", message });
    toast({
      variant: "error",
      title,
      description: message,
    });
  };

  const reportSuccess = (title: string, message: string) => {
    setStatus({ type: "success", message });
    toast({
      variant: "success",
      title,
      description: message,
    });
  };

  const buildPrefill = (lead?: CapturedLead): Record<string, string> | undefined => {
    const currentUser = auth?.currentUser;
    const name = (lead?.name ?? merchantName ?? currentUser?.displayName ?? "").trim();
    const email = (lead?.email ?? merchantEmail ?? currentUser?.email ?? "").trim();
    const contact = (lead?.phone ?? merchantPhone ?? currentUser?.phoneNumber ?? "").trim();

    const prefill: Record<string, string> = {};
    if (name) prefill.name = name;
    if (email) prefill.email = email;
    if (contact) prefill.contact = contact;

    return Object.keys(prefill).length > 0 ? prefill : undefined;
  };

  const handleOpenCheckout = () => {
    setStatus(null);
    const razorpayKey = import.meta.env.VITE_RAZORPAY_KEY_ID?.trim();
    if (!razorpayKey) {
      const msg =
        "Payment gateway is not configured yet. Please contact support to complete your subscription.";
      trackEvent("payment_initialization_error", {
        plan_name: planName,
        amount,
        error: "missing_razorpay_key",
      });
      reportError("Checkout unavailable", msg);
      return;
    }
    setModalOpen(true);
  };

  const launchRazorpayCheckout = async (lead: CapturedLead) => {
    setModalOpen(false);
    setStatus(null);

    const razorpayKey = import.meta.env.VITE_RAZORPAY_KEY_ID?.trim();
    if (!razorpayKey) {
      const msg =
        "Payment gateway is not configured yet. Please contact support to complete your subscription.";
      trackEvent("payment_initialization_error", {
        plan_name: planName,
        amount,
        lead_id: lead.leadId,
        error: "missing_razorpay_key",
      });
      reportError("Checkout unavailable", msg);
      return;
    }

    setLoading(true);
    setStatus({ type: "info", message: "Initializing secure checkout..." });
    trackEvent("payment_initiated", {
      plan_id: planId,
      plan_name: planName,
      amount,
      lead_id: lead.leadId,
      source_route: sourceRoute,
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
          "Payment SDK is still loading or blocked. Please refresh the page and try again.";
        trackEvent("payment_initialization_error", {
          plan_id: planId,
          plan_name: planName,
          amount,
          error: "razorpay_sdk_unavailable",
        });
        reportError("Payment SDK unavailable", msg);
        return;
      }

      // 1. Create order on backend using authoritative catalog lookup by planId
      const res = await fetch("/api/create-order", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          planId,
          receipt: lead.leadId || `rcpt_${planId}_${Date.now()}`,
        }),
      });

      const order = await parseJsonSafely<{
        order_id?: string;
        amount?: number;
        currency?: string;
        error?: string;
      }>(res);

      if (!res.ok) {
        const errMsg =
          order?.error ||
          `Order creation failed (HTTP ${res.status}). Please try again.`;
        throw new Error(errMsg);
      }

      if (!order || !order.order_id) {
        throw new Error(
          "Order creation failed: invalid response from payment server.",
        );
      }

      // 2. Open Razorpay checkout modal with real captured buyer details
      const prefill = buildPrefill(lead);
      const options: Record<string, unknown> = {
        key: razorpayKey,
        amount: order.amount,
        currency: order.currency,
        name: "DukaanMitra",
        description: `Subscription for ${planName}`,
        order_id: order.order_id,
        notes: {
          lead_id: lead.leadId,
          plan_name: planName,
          ...(lead.businessName ? { business_name: lead.businessName } : {}),
        },
        handler: async function (response: RazorpaySuccessResponse) {
          // 3. Verify signature on backend and record against lead
          try {
            setStatus({
              type: "info",
              message: "Verifying your payment...",
            });
            const verifyRes = await fetch("/api/verify-payment", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                razorpay_payment_id: response.razorpay_payment_id,
                razorpay_order_id: response.razorpay_order_id,
                razorpay_signature: response.razorpay_signature,
                lead_id: lead.leadId,
                plan_name: planName,
                amount,
              }),
            });

            const verifyData = await parseJsonSafely<{
              success?: boolean;
              error?: string;
            }>(verifyRes);

            if (!verifyRes.ok) {
              const errMsg =
                verifyData?.error ||
                `Payment verification failed (HTTP ${verifyRes.status}).`;
              trackEvent("payment_verification_failed", {
                plan_name: planName,
                amount,
                lead_id: lead.leadId,
                error: errMsg,
              });
              reportError("Payment verification failed", errMsg);
              return;
            }

            if (verifyData?.success) {
              trackEvent("payment_success", {
                plan_name: planName,
                amount,
                lead_id: lead.leadId,
                order_id: response.razorpay_order_id,
                payment_id: response.razorpay_payment_id,
              });
              reportSuccess(
                "Payment successful",
                `Your ${planName} subscription is now active. Reference: ${lead.leadId}`,
              );
            } else {
              const errMsg =
                verifyData?.error ||
                "Unable to confirm payment signature. Please contact support.";
              trackEvent("payment_verification_failed", {
                plan_name: planName,
                amount,
                lead_id: lead.leadId,
                error: errMsg,
              });
              reportError(
                "Payment verification failed",
                `${errMsg} Reference: ${lead.leadId}`,
              );
            }
          } catch (e: unknown) {
            const errMsg =
              e instanceof Error
                ? e.message
                : "Unexpected error during payment verification.";
            trackEvent("payment_verification_error", {
              plan_name: planName,
              amount,
              lead_id: lead.leadId,
              error: errMsg,
            });
            reportError(
              "Verification error",
              `${errMsg} Reference: ${lead.leadId}`,
            );
          }
        },
        ...(prefill ? { prefill } : {}),
        theme: {
          color: "#4f46e5", // indigo-600
        },
      };

      const rzp = new RazorpayConstructor(options);
      rzp.on("payment.failed", function (response: RazorpayFailedResponse) {
        const description =
          response?.error?.description ||
          "Your payment could not be completed. Please try again.";
        trackEvent("payment_failed", {
          plan_name: planName,
          amount,
          lead_id: lead.leadId,
          error_code: response?.error?.code,
          error_description: description,
        });
        reportError("Payment failed", description);
      });
      setStatus(null);
      rzp.open();
    } catch (error: unknown) {
      console.error(error);
      const errMsg =
        error instanceof Error && error.message
          ? error.message
          : "Something went wrong during payment initialization.";
      trackEvent("payment_initialization_error", {
        plan_name: planName,
        amount,
        lead_id: lead.leadId,
        error: errMsg,
      });
      reportError("Checkout failed", errMsg);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="w-full space-y-2">
      <button
        type="button"
        onClick={handleOpenCheckout}
        disabled={loading}
        aria-busy={loading}
        className={className}
      >
        {loading ? "Processing..." : `Pay ₹${amount}`}
      </button>
      {status && (
        <p
          role={status.type === "error" ? "alert" : "status"}
          className={`text-xs font-semibold text-center leading-snug rounded-xl px-3 py-2 border ${
            status.type === "error"
              ? "bg-rose-50 text-rose-700 border-rose-200"
              : status.type === "success"
                ? "bg-emerald-50 text-emerald-700 border-emerald-200"
                : "bg-slate-50 text-slate-700 border-slate-200"
          }`}
        >
          {status.message}
        </p>
      )}
      <LeadCaptureModal
        isOpen={modalOpen}
        onClose={() => setModalOpen(false)}
        planName={planName}
        sourceRoute={sourceRoute}
        ctaAction="razorpay_checkout"
        title={`Subscribe to ${planName}`}
        subtitle={`Enter your details to proceed to ₹${amount}/mo Razorpay checkout.`}
        submitLabel={`Continue to Pay ₹${amount}`}
        onLeadCaptured={launchRazorpayCheckout}
      />
    </div>
  );
};
