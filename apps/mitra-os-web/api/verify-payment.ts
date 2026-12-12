import crypto from "crypto";
import type { VercelRequest, VercelResponse } from "@vercel/node";

const CORE_BRAIN_BASE_URL =
  process.env.CORE_BRAIN_API_URL ||
  process.env.API_BASE_URL ||
  "https://api.dukaanmitra.in";

function verifyRazorpaySignature(
  orderId: string,
  paymentId: string,
  signature: string,
  secret: string,
): boolean {
  if (!secret || !signature) return false;
  const generated = crypto
    .createHmac("sha256", secret)
    .update(`${orderId}|${paymentId}`)
    .digest("hex");
  const genBuf = Buffer.from(generated, "utf8");
  const sigBuf = Buffer.from(signature, "utf8");
  if (genBuf.length !== sigBuf.length) return false;
  return crypto.timingSafeEqual(genBuf, sigBuf);
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  try {
    const {
      razorpay_order_id,
      razorpay_payment_id,
      razorpay_signature,
      business_id,
      plan_tier,
      amount_inr,
    } = req.body || {};

    if (
      !razorpay_order_id ||
      !razorpay_payment_id ||
      !razorpay_signature ||
      !business_id ||
      !plan_tier
    ) {
      return res.status(400).json({
        success: false,
        error:
          "Missing required fields: razorpay_order_id, razorpay_payment_id, razorpay_signature, business_id, plan_tier",
      });
    }

    const secret = process.env.RAZORPAY_KEY_SECRET || "";
    if (!secret) {
      return res
        .status(500)
        .json({ success: false, error: "RAZORPAY_KEY_SECRET is not configured" });
    }

    if (
      !verifyRazorpaySignature(
        razorpay_order_id,
        razorpay_payment_id,
        razorpay_signature,
        secret,
      )
    ) {
      return res.status(400).json({ success: false, error: "Invalid signature" });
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
