import Razorpay from "razorpay";
import type { VercelRequest, VercelResponse } from "@vercel/node";
import { getServerPlanCharge, isPaidPlanId } from "@dukaanmitra/brand-catalog";

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  try {
    const { planId, receipt } = req.body ?? {};

    if (typeof planId !== "string" || !isPaidPlanId(planId)) {
      return res.status(400).json({ error: "Invalid or non-billable planId" });
    }

    const charge = getServerPlanCharge(planId);

    const instance = new Razorpay({
      key_id: process.env.RAZORPAY_KEY_ID || "",
      key_secret: process.env.RAZORPAY_KEY_SECRET || "",
    });

    const options = {
      amount: charge.amountInPaise,
      currency: charge.currency,
      receipt: receipt || `receipt_${Date.now()}`,
      notes: { planId: charge.planId, planName: charge.name },
    };

    const order = await instance.orders.create(options);
    
    return res.status(200).json({
      order_id: order.id,
      amount: order.amount,
      currency: order.currency,
      planId: charge.planId,
    });
  } catch (error) {
    console.error("Razorpay create-order error:", error);
    return res.status(500).json({ error: "Failed to create order" });
  }
}
