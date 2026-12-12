import type { VercelRequest, VercelResponse } from "@vercel/node";
import { verifyRazorpaySignature } from "../lib/verifyRazorpaySignature";

export default function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  try {
    const result = verifyRazorpaySignature(req.body, process.env.RAZORPAY_KEY_SECRET);

    if ("error" in result) {
      return res.status(result.status).json({ success: false, error: result.error });
    }

    return res.status(result.status).json({ success: true, message: result.message });
  } catch (error) {
    console.error("Razorpay verify-payment error:", error);
    return res.status(500).json({ success: false, error: "Verification failed" });
  }
}
