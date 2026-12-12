"use client";

import type { Auth } from "firebase/auth";

export type CheckoutPlanId =
  | "mitra"
  | "vyapari_pro"
  | "merchant_pro"
  | "growth"
  | "basic"
  | "pro";

declare global {
  interface Window {
    Razorpay: any;
  }
}

export function loadRazorpayScript(): Promise<boolean> {
  if (typeof window === "undefined") {
    return Promise.resolve(false);
  }
  if (window.Razorpay) {
    return Promise.resolve(true);
  }
  return new Promise((resolve) => {
    const existing = document.querySelector<HTMLScriptElement>(
      'script[src="https://checkout.razorpay.com/v1/checkout.js"]'
    );
    if (existing) {
      existing.addEventListener("load", () => resolve(true));
      existing.addEventListener("error", () => resolve(false));
      return;
    }
    const script = document.createElement("script");
    script.src = "https://checkout.razorpay.com/v1/checkout.js";
    script.async = true;
    script.onload = () => resolve(true);
    script.onerror = () => resolve(false);
    document.body.appendChild(script);
  });
}

export interface StartRazorpayCheckoutParams {
  auth: Auth | null;
  shopId: string;
  shopName?: string;
  ownerName?: string;
  phone?: string;
  plan: CheckoutPlanId;
  planLabel: string;
  onSuccess?: () => void;
}

export async function startRazorpayCheckout({
  auth,
  shopId,
  shopName,
  ownerName,
  phone,
  plan,
  planLabel,
  onSuccess,
}: StartRazorpayCheckoutParams): Promise<void> {
  const hasLoaded = await loadRazorpayScript();
  if (!hasLoaded) {
    throw new Error(
      "Could not load payment gateway. Please check your connection."
    );
  }

  const idToken = await auth?.currentUser?.getIdToken();
  if (!idToken) {
    throw new Error("Please sign in to activate a paid plan.");
  }

  const response = await fetch("/api/create-order", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${idToken}`,
    },
    body: JSON.stringify({ shopId, plan }),
  });

  if (!response.ok) {
    const errorData = await response.json().catch(() => ({}));
    throw new Error(errorData.message || "Failed to create payment order.");
  }

  const order = await response.json();

  const options = {
    key: process.env.NEXT_PUBLIC_RAZORPAY_KEY_ID,
    amount: order.amount,
    currency: order.currency,
    name: "DukaanMitra",
    description: `${planLabel} for ${shopName || "Your Shop"}`,
    order_id: order.id,
    handler: function () {
      if (onSuccess) {
        onSuccess();
      } else if (typeof window !== "undefined") {
        window.location.reload();
      }
    },
    prefill: {
      name: ownerName || auth?.currentUser?.displayName || "",
      email: auth?.currentUser?.email || "",
      contact: phone || "",
    },
    notes: {
      shopId,
      userId: auth?.currentUser?.uid,
      plan,
    },
    theme: {
      color: "#5B45FF",
    },
  };

  const rzp = new window.Razorpay(options);
  rzp.open();
}
