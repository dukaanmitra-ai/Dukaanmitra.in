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

  const body = (req.body || {}) as Record<string, unknown>;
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
