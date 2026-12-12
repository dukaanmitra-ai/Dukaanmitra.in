import type { VercelRequest, VercelResponse } from "@vercel/node";
import { handleVerifyPayment } from "../server/razorpayPayments";

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  const result = await handleVerifyPayment({
    authorization: req.headers?.authorization,
    body: (req.body as Record<string, unknown>) || {},
  });

  return res.status(result.status).json(result.body);
}
