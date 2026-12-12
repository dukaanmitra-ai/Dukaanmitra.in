import type { VercelRequest, VercelResponse } from "@vercel/node";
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

  const result = await verifyAndProvisionPayment({
    authorizationHeader: req.headers?.authorization,
    body: req.body || {},
  });

  return res.status(result.status).json(result.body);
}
