import type { VercelRequest, VercelResponse } from "@vercel/node";
import { createAuthenticatedOrder } from "../lib/server/billingService";

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  const result = await createAuthenticatedOrder({
    authorizationHeader: req.headers.authorization,
    body: req.body || {},
  });

  return res.status(result.status).json(result.body);
}
