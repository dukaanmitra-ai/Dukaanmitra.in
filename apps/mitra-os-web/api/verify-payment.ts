import type { VercelRequest, VercelResponse } from "@vercel/node";
import { recordVerifiedPaymentOnLead } from "../lib/leads-service";
import {
  handleRazorpayWebhook,
  verifyAndProvisionPayment,
} from "../lib/server/billingService";

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  const webhookSignature = req.headers?.["x-razorpay-signature"];
  if (webhookSignature) {
    const rawBody =
      typeof req.body === "string"
        ? req.body
        : Buffer.isBuffer(req.body)
          ? req.body.toString("utf8")
          : JSON.stringify(req.body || {});
    const webhookResult = await handleRazorpayWebhook({
      rawBody,
      signatureHeader: webhookSignature,
    });
    return res.status(webhookResult.status).json(webhookResult.body);
  }

  const body = (req.body && typeof req.body === "object" ? req.body : {}) as Record<string, unknown>;
  const coreEngineUrl = process.env.CORE_ENGINE_URL;
  if (
    coreEngineUrl &&
    typeof body.storeId === "string" &&
    body.storeId.trim() &&
    typeof body.razorpay_subscription_id === "string" &&
    body.razorpay_subscription_id.trim() &&
    typeof body.razorpay_payment_id === "string" &&
    body.razorpay_payment_id.trim() &&
    typeof body.razorpay_signature === "string" &&
    body.razorpay_signature.trim()
  ) {
    try {
      const upstream = await fetch(
        `${coreEngineUrl}/api/stores/${encodeURIComponent(body.storeId)}/subscription/verify`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            planKey: body.planKey,
            razorpay_subscription_id: body.razorpay_subscription_id,
            razorpay_payment_id: body.razorpay_payment_id,
            razorpay_signature: body.razorpay_signature,
          }),
        }
      );
      const data = await upstream.json();
      return res.status(upstream.status).json(data);
    } catch (error) {
      console.error("Core engine subscription verify error:", error);
      return res.status(502).json({ success: false, error: "Upstream verification failed" });
    }
  }

  const result = await verifyAndProvisionPayment({
    authorizationHeader: req.headers?.authorization,
    body,
  });

  if (result.status === 200 && typeof body.lead_id === "string" && body.lead_id.trim()) {
    try {
      await recordVerifiedPaymentOnLead({
        leadId: body.lead_id.trim(),
        orderId: String(body.razorpay_order_id || ""),
        paymentId: String(body.razorpay_payment_id || ""),
        planName:
          typeof result.body.planName === "string"
            ? result.body.planName
            : typeof body.plan_name === "string"
              ? body.plan_name
              : undefined,
        amount: typeof body.amount === "number" ? body.amount : undefined,
      });
    } catch (err) {
      console.warn("Could not record verified payment on lead:", err);
    }
  }

  return res.status(result.status).json(result.body);
}
