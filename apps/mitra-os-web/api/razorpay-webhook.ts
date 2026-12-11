import type { VercelRequest, VercelResponse } from "@vercel/node";
import { handleRazorpayWebhook } from "../lib/server/billingService";

export const config = {
  api: {
    bodyParser: false,
  },
};

async function readRawBody(req: VercelRequest): Promise<string> {
  if (typeof req.body === "string") return req.body;
  if (Buffer.isBuffer(req.body)) return req.body.toString("utf8");
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  const rawBody = await readRawBody(req);
  const result = await handleRazorpayWebhook({
    rawBody,
    signatureHeader: req.headers["x-razorpay-signature"],
  });

  return res.status(result.status).json(result.body);
}
