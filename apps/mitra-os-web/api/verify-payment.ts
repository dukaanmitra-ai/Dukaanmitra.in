import crypto from "crypto";
import type { VercelRequest, VercelResponse } from "@vercel/node";
import { recordVerifiedPaymentOnLead } from "../lib/leads-service";

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  try {
    const {
      razorpay_order_id,
      razorpay_payment_id,
      razorpay_signature,
      lead_id,
      plan_name,
      amount,
    } = req.body;

    if (!razorpay_order_id || !razorpay_payment_id || !razorpay_signature) {
      return res.status(400).json({ error: "Missing required fields" });
    }

    const secret = process.env.RAZORPAY_KEY_SECRET || "";
    
    const generated_signature = crypto
      .createHmac("sha256", secret)
      .update(razorpay_order_id + "|" + razorpay_payment_id)
      .digest("hex");

    if (generated_signature === razorpay_signature) {
      if (typeof lead_id === "string" && lead_id.trim()) {
        await recordVerifiedPaymentOnLead({
          leadId: lead_id.trim(),
          orderId: razorpay_order_id,
          paymentId: razorpay_payment_id,
          planName: typeof plan_name === "string" ? plan_name : undefined,
          amount: typeof amount === "number" ? amount : undefined,
        });
      }
      return res.status(200).json({ success: true, message: "Payment verified successfully" });
    } else {
      return res.status(400).json({ success: false, error: "Invalid signature" });
    }
  } catch (error) {
    console.error("Razorpay verify-payment error:", error);
    return res.status(500).json({ error: "Verification failed" });
  }
}
