import React, { useState } from "react";
import { useAnalyticsEvent } from "../hooks/useAnalyticsEvent";

interface RazorpayCheckoutButtonProps {
  amount: number; // in INR
  planName: string;
  className?: string;
}

interface CreateOrderResponse {
  order_id?: string;
  amount: number;
  currency: string;
  error?: string;
}

interface VerifyPaymentResponse {
  success?: boolean;
  error?: string;
}

interface RazorpayPaymentResponse {
  razorpay_payment_id: string;
  razorpay_order_id: string;
  razorpay_signature: string;
}

interface RazorpayFailureResponse {
  error: {
    code?: string;
    description?: string;
  };
}

interface RazorpayOptions {
  key: string;
  amount: number;
  currency: string;
  name: string;
  description: string;
  order_id: string;
  handler: (response: RazorpayPaymentResponse) => Promise<void>;
  prefill: {
    name: string;
    email: string;
    contact: string;
  };
  theme: {
    color: string;
  };
}

interface RazorpayInstance {
  on: (event: 'payment.failed', callback: (response: RazorpayFailureResponse) => void) => void;
  open: () => void;
}

interface WindowWithRazorpay extends Window {
  Razorpay?: new (options: RazorpayOptions) => RazorpayInstance;
}

function getErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message) {
    return error.message;
  }
  return fallback;
}

export const RazorpayCheckoutButton: React.FC<RazorpayCheckoutButtonProps> = ({
  amount,
  planName,
  className,
}) => {
  const [loading, setLoading] = useState(false);
  const { trackEvent } = useAnalyticsEvent();

  const handlePayment = async () => {
    setLoading(true);
    trackEvent("payment_initiated", { plan_name: planName, amount });
    try {
      // 1. Create order on backend
      const res = await fetch("/api/create-order", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          amount: amount * 100, // convert to paise
          currency: "INR",
          receipt: `rcpt_${Date.now()}`,
        }),
      });

      const order = (await res.json()) as CreateOrderResponse;

      if (!res.ok) {
        throw new Error(order.error || "Order creation failed");
      }

      if (!order || !order.order_id) {
        throw new Error("Order creation failed: missing order_id");
      }

      // 2. Open Razorpay checkout modal
      const options: RazorpayOptions = {
        key: import.meta.env.VITE_RAZORPAY_KEY_ID || "rzp_test_dummy", // Enter the Key ID generated from the Dashboard
        amount: order.amount,
        currency: order.currency,
        name: "DukaanMitra",
        description: `Subscription for ${planName}`,
        order_id: order.order_id,
        handler: async function (response: RazorpayPaymentResponse) {
          // 3. Verify signature on backend
          try {
            const verifyRes = await fetch("/api/verify-payment", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                razorpay_payment_id: response.razorpay_payment_id,
                razorpay_order_id: response.razorpay_order_id,
                razorpay_signature: response.razorpay_signature,
              }),
            });

            const verifyData = (await verifyRes.json()) as VerifyPaymentResponse;

            if (verifyData.success) {
              trackEvent("payment_success", {
                plan_name: planName,
                amount,
                order_id: response.razorpay_order_id,
                payment_id: response.razorpay_payment_id,
              });
              alert("Payment successful!");
            } else {
              const errMsg = verifyData.error || "Unknown error";
              trackEvent("payment_verification_failed", {
                plan_name: planName,
                amount,
                error: errMsg,
              });
              alert("Payment verification failed: " + errMsg);
            }
          } catch (e: unknown) {
            const errMsg = getErrorMessage(e, "Verification error");
            trackEvent("payment_verification_error", {
              plan_name: planName,
              amount,
              error: errMsg,
            });
            alert("Error during verification: " + errMsg);
          }
        },
        prefill: {
          name: "Demo Merchant",
          email: "merchant@example.com",
          contact: "9999999999",
        },
        theme: {
          color: "#4f46e5", // indigo-600
        },
      };

      const RazorpayConstructor = (window as WindowWithRazorpay).Razorpay;
      if (!RazorpayConstructor) {
        throw new Error("Razorpay checkout SDK failed to load.");
      }

      const rzp = new RazorpayConstructor(options);
      rzp.on("payment.failed", function (response: RazorpayFailureResponse) {
        trackEvent("payment_failed", {
          plan_name: planName,
          amount,
          error_code: response.error.code,
          error_description: response.error.description,
        });
        alert(`Payment Failed: ${response.error.description || "Unknown error"}`);
      });
      rzp.open();
    } catch (error: unknown) {
      const errMsg = getErrorMessage(error, "Something went wrong during payment initialization.");
      console.error(error);
      trackEvent("payment_initialization_error", {
        plan_name: planName,
        amount,
        error: errMsg,
      });
      alert(errMsg);
    } finally {
      setLoading(false);
    }
  };

  return (
    <button onClick={handlePayment} disabled={loading} className={className}>
      {loading ? "Processing..." : `Pay ₹${amount}`}
    </button>
  );
};
