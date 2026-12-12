import type { VercelRequest, VercelResponse } from "@vercel/node";
import { verifyRazorpaySignature } from "../lib/verifyRazorpaySignature";

const CORE_BRAIN_BASE_URL =
  process.env.CORE_BRAIN_API_URL ||
  process.env.API_BASE_URL ||
  "https://api.dukaanmitra.in";

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  try {
    const result = verifyRazorpaySignature(req.body, process.env.RAZORPAY_KEY_SECRET);

    if ("error" in result) {
      return res.status(result.status).json({ success: false, error: result.error });
    }

    const {
      razorpay_order_id,
      razorpay_payment_id,
      razorpay_signature,
      business_id,
      plan_tier,
      amount_inr,
    } = (req.body || {}) as Record<string, unknown>;

    if (!business_id && !plan_tier) {
      return res.status(result.status).json({ success: true, message: result.message });
    }

    if (!business_id || !plan_tier) {
      return res.status(400).json({
        success: false,
        error: "Missing required fields: business_id and plan_tier must both be provided",
      });
    }

    const headers: Record<string, string> = {
      "Content-Type": "application/json",
    };
    if (process.env.CRON_SECRET) {
      headers.Authorization = `Bearer ${process.env.CRON_SECRET}`;
    }

    const persistRes = await fetch(
      `${CORE_BRAIN_BASE_URL.replace(/\/$/, "")}/api/v1/core-brain/payments/verify-and-persist`,
      {
        method: "POST",
        headers,
        body: JSON.stringify({
          business_id,
          plan_tier,
          razorpay_order_id,
          razorpay_payment_id,
          razorpay_signature,
          amount_inr,
        }),
      },
    );

    const persistData = await persistRes.json().catch(() => ({}));
    if (!persistRes.ok) {
      return res.status(persistRes.status >= 400 ? persistRes.status : 502).json({
        success: false,
        error: persistData.detail || persistData.error || "Failed to persist subscription",
      });
    }

    return res.status(200).json({
      success: true,
      message: persistData.idempotent_replay
        ? "Payment already verified and recorded"
        : "Payment verified and subscription activated",
      idempotent_replay: Boolean(persistData.idempotent_replay),
      subscription: persistData.subscription,
      payment_id: persistData.payment_id,
    });
  } catch (error) {
    console.error("Razorpay verify-payment error:", error);
    return res.status(500).json({ success: false, error: "Verification failed" });
  }
}
