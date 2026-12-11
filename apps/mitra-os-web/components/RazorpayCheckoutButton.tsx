import React, { useState } from "react";
import { useAnalyticsEvent } from "../hooks/useAnalyticsEvent";
import { LeadCaptureModal, type CapturedLead } from "./LeadCaptureModal";

interface RazorpayCheckoutButtonProps {
  amount: number; // in INR
  planName: string;
  sourceRoute?: string;
  className?: string;
}

interface PaymentStatusBanner {
  type: "success" | "error";
  message: string;
}

export const RazorpayCheckoutButton: React.FC<RazorpayCheckoutButtonProps> = ({
  amount,
  planName,
  sourceRoute = "/pricing",
  className,
}) => {
  const [loading, setLoading] = useState(false);
  const [modalOpen, setModalOpen] = useState(false);
  const [statusBanner, setStatusBanner] = useState<PaymentStatusBanner | null>(
    null
  );
  const { trackEvent } = useAnalyticsEvent();

  const launchRazorpayCheckout = async (lead: CapturedLead) => {
    setModalOpen(false);
    setLoading(true);
    setStatusBanner(null);
    trackEvent("payment_initiated", {
      plan_name: planName,
      amount,
      lead_id: lead.leadId,
      source_route: sourceRoute,
    });

    try {
      // 1. Create order on backend
      const res = await fetch("/api/create-order", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          amount: amount * 100, // convert to paise
          currency: "INR",
          receipt: lead.leadId,
        }),
      });

      const order = await res.json();

      if (!res.ok) {
        throw new Error(order.error || "Order creation failed");
      }

      if (!order || !order.order_id) {
        throw new Error("Order creation failed: missing order_id");
      }

      const RazorpayCtor = (window as unknown as { Razorpay?: new (opts: Record<string, unknown>) => { on: (evt: string, cb: (r: any) => void) => void; open: () => void } }).Razorpay;
      if (!RazorpayCtor) {
        throw new Error(
          "Payment gateway is still loading. Please try again in a moment."
        );
      }

      const prefill: Record<string, string> = {
        name: lead.name,
        contact: lead.phone,
      };
      if (lead.email) {
        prefill.email = lead.email;
      }

      // 2. Open Razorpay checkout modal with real captured buyer details
      const options = {
        key: import.meta.env.VITE_RAZORPAY_KEY_ID || "",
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
        handler: async function (response: {
          razorpay_payment_id: string;
          razorpay_order_id: string;
          razorpay_signature: string;
        }) {
          // 3. Verify signature on backend and record against lead
          try {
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

            const verifyData = await verifyRes.json();

            if (verifyRes.ok && verifyData.success) {
              trackEvent("payment_success", {
                plan_name: planName,
                amount,
                lead_id: lead.leadId,
                order_id: response.razorpay_order_id,
                payment_id: response.razorpay_payment_id,
              });
              setStatusBanner({
                type: "success",
                message: `Payment verified for ${planName}! Reference: ${lead.leadId}`,
              });
            } else {
              const errMsg = verifyData.error || "Unknown error";
              trackEvent("payment_verification_failed", {
                plan_name: planName,
                amount,
                lead_id: lead.leadId,
                error: errMsg,
              });
              setStatusBanner({
                type: "error",
                message: `Payment verification failed: ${errMsg}. Reference: ${lead.leadId}`,
              });
            }
          } catch (e: unknown) {
            const errMsg = e instanceof Error ? e.message : "Network error";
            trackEvent("payment_verification_error", {
              plan_name: planName,
              amount,
              lead_id: lead.leadId,
              error: errMsg,
            });
            setStatusBanner({
              type: "error",
              message: `Error during verification: ${errMsg}. Reference: ${lead.leadId}`,
            });
          }
        },
        prefill,
        theme: {
          color: "#4f46e5", // indigo-600
        },
      };

      const rzp = new RazorpayCtor(options);
      rzp.on("payment.failed", function (response: any) {
        trackEvent("payment_failed", {
          plan_name: planName,
          amount,
          lead_id: lead.leadId,
          error_code: response?.error?.code,
          error_description: response?.error?.description,
        });
        setStatusBanner({
          type: "error",
          message: `Payment failed: ${response?.error?.description || "Please try again."}`,
        });
      });
      rzp.open();
    } catch (error: unknown) {
      console.error(error);
      const errMsg =
        error instanceof Error
          ? error.message
          : "Something went wrong during payment initialization.";
      trackEvent("payment_initialization_error", {
        plan_name: planName,
        amount,
        lead_id: lead.leadId,
        error: errMsg,
      });
      setStatusBanner({
        type: "error",
        message: errMsg,
      });
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="space-y-3">
      <button
        type="button"
        onClick={() => {
          setStatusBanner(null);
          setModalOpen(true);
        }}
        disabled={loading}
        className={className}
      >
        {loading ? "Processing..." : `Pay ₹${amount}`}
      </button>

      {statusBanner && (
        <div
          role="status"
          className={`p-3 rounded-xl text-xs font-bold text-center border ${
            statusBanner.type === "success"
              ? "bg-emerald-500/15 border-emerald-400/40 text-emerald-200"
              : "bg-rose-500/15 border-rose-400/40 text-rose-200"
          }`}
        >
          {statusBanner.message}
        </div>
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
