import type { VercelRequest, VercelResponse } from "@vercel/node";
import { recordVerifiedPaymentOnLead } from "../lib/leads-service";
import { verifyRazorpaySignature } from "../lib/verifyRazorpaySignature";

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  try {
    const body = req.body && typeof req.body === "object" ? req.body : {};
    const {
      storeId,
      planKey,
      razorpay_subscription_id,
      razorpay_payment_id,
      razorpay_signature,
    } = body;

    const coreEngineUrl = process.env.CORE_ENGINE_URL;
    if (
      coreEngineUrl &&
      typeof storeId === "string" &&
      storeId.trim() &&
      typeof razorpay_subscription_id === "string" &&
      razorpay_subscription_id.trim() &&
      typeof razorpay_payment_id === "string" &&
      razorpay_payment_id.trim() &&
      typeof razorpay_signature === "string" &&
      razorpay_signature.trim()
    ) {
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

    const result = verifyRazorpaySignature(req.body, process.env.RAZORPAY_KEY_SECRET);

    if ("error" in result) {
      return res.status(result.status).json({ success: false, error: result.error });
    }

    const {
      razorpay_order_id,
      lead_id,
      plan_name,
      amount,
    } = body as Record<string, unknown>;

    if (typeof lead_id === "string" && lead_id.trim()) {
      await recordVerifiedPaymentOnLead({
        leadId: lead_id.trim(),
        orderId: String(razorpay_order_id || razorpay_subscription_id || ""),
        paymentId: String(razorpay_payment_id || ""),
        planName: typeof plan_name === "string" ? plan_name : undefined,
        amount: typeof amount === "number" ? amount : undefined,
      });
    }

    return res.status(result.status).json({
      success: true,
      message: result.message,
      ...(result.subscription_id ? { subscription_id: result.subscription_id } : {}),
    });
  } catch (error) {
    console.error("Razorpay verify-payment error:", error);
    return res.status(500).json({ success: false, error: "Verification failed" });
  }
}
