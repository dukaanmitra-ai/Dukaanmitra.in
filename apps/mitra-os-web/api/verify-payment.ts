import crypto from "crypto";
import type { VercelRequest, VercelResponse } from "@vercel/node";

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  try {
    const {
      storeId,
      planKey,
      razorpay_subscription_id,
      razorpay_order_id,
      razorpay_payment_id,
      razorpay_signature,
    } = req.body;

    if (
      !razorpay_payment_id ||
      !razorpay_signature ||
      (!razorpay_subscription_id && !razorpay_order_id)
    ) {
      return res.status(400).json({ error: "Missing required fields" });
    }

    const coreEngineUrl = process.env.CORE_ENGINE_URL;
    if (coreEngineUrl && storeId && razorpay_subscription_id) {
      const upstream = await fetch(
        `${coreEngineUrl}/api/stores/${encodeURIComponent(storeId)}/subscription/verify`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            planKey,
            razorpay_subscription_id,
            razorpay_payment_id,
            razorpay_signature,
          }),
        }
      );
      const data = await upstream.json();
      return res.status(upstream.status).json(data);
    }

    const secret = process.env.RAZORPAY_KEY_SECRET || "";
    const signingPayload = razorpay_subscription_id
      ? `${razorpay_payment_id}|${razorpay_subscription_id}`
      : `${razorpay_order_id}|${razorpay_payment_id}`;

    const generatedSignature = crypto
      .createHmac("sha256", secret)
      .update(signingPayload)
      .digest("hex");

    const sigBuf = Buffer.from(razorpay_signature, "utf8");
    const genBuf = Buffer.from(generatedSignature, "utf8");
    const isValid =
      sigBuf.length === genBuf.length && crypto.timingSafeEqual(sigBuf, genBuf);

    if (isValid) {
      return res.status(200).json({
        success: true,
        message: razorpay_subscription_id
          ? "Subscription verified successfully"
          : "Payment verified successfully",
        subscription_id: razorpay_subscription_id,
      });
    } else {
      return res.status(400).json({ success: false, error: "Invalid signature" });
    }
  } catch (error) {
    console.error("Razorpay verify-payment error:", error);
    return res.status(500).json({ error: "Verification failed" });
  }
}
