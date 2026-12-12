import type { VercelRequest, VercelResponse } from "@vercel/node";
import { recordVerifiedPaymentOnLead } from "../lib/leads-service";
import { verifyRazorpaySignature } from "../lib/verifyRazorpaySignature";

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
      lead_id,
      plan_name,
      amount,
    } = req.body as Record<string, unknown>;

    if (typeof lead_id === "string" && lead_id.trim()) {
      await recordVerifiedPaymentOnLead({
        leadId: lead_id.trim(),
        orderId: String(razorpay_order_id),
        paymentId: String(razorpay_payment_id),
        planName: typeof plan_name === "string" ? plan_name : undefined,
        amount: typeof amount === "number" ? amount : undefined,
      });
    }

    return res.status(result.status).json({ success: true, message: result.message });
  } catch (error) {
    console.error("Razorpay verify-payment error:", error);
    return res.status(500).json({ success: false, error: "Verification failed" });
  }
}
