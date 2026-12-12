import type { VercelRequest, VercelResponse } from "@vercel/node";
import { extractClientIp, handleLeadSubmission } from "../lib/leads-service";

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  const clientIp = extractClientIp(
    req.headers as Record<string, string | string[] | undefined>,
    req.socket?.remoteAddress
  );

  const result = await handleLeadSubmission(req.body, clientIp);

  if (result.headers) {
    for (const [key, value] of Object.entries(result.headers)) {
      res.setHeader(key, value);
    }
  }

  return res.status(result.statusCode).json(result.body);
}
