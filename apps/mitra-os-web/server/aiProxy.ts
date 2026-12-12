import crypto from "crypto";
import express, { Request, Response, NextFunction, Router } from "express";
import { GoogleGenAI, Type } from "@google/genai";
import firebaseConfig from "../firebase-applet-config.json";

const GOOGLE_CERTS_URL =
  "https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com";

const DUKAAN_MITRA_v2_SYSTEM_PROMPT = `
Role: DukaanMitra v2.0 "Bharat OS" AI Orchestrator.
System: WhatsApp-Native CRM for Kirana stores.
Capabilities:
1. Mem0g: Graph-based memory for customer preferences.
2. Swarm Architecture: Specialized agents (Sales, Udhaar, Inventory).
3. Hybrid Guardrails: Deterministic pricing (strictly forbid hallucinations).

Tone: Helpful "Digital Dost" (Hinglish/English).
`;

export interface VerifiedFirebaseUser {
  uid: string;
  email?: string;
  email_verified?: boolean;
}

export interface AiProxyOptions {
  apiKey?: string;
  projectId?: string;
  verifyToken?: (token: string) => Promise<VerifiedFirebaseUser>;
  aiClient?: GoogleGenAI;
  rateLimitMax?: number;
  rateLimitWindowMs?: number;
  payloadLimit?: string;
}

interface AuthedRequest extends Request {
  firebaseUser?: VerifiedFirebaseUser;
}

let cachedCerts: { certs: Record<string, string>; expiresAt: number } | null = null;

async function fetchGooglePublicCerts(): Promise<Record<string, string>> {
  const now = Date.now();
  if (cachedCerts && cachedCerts.expiresAt > now) {
    return cachedCerts.certs;
  }

  const response = await fetch(GOOGLE_CERTS_URL);
  if (!response.ok) {
    throw new Error(`Failed to fetch Firebase public keys (${response.status})`);
  }

  const certs = (await response.json()) as Record<string, string>;
  const cacheControl = response.headers.get("cache-control") || "";
  const maxAgeMatch = cacheControl.match(/max-age=(\d+)/i);
  const maxAgeMs = maxAgeMatch ? Number(maxAgeMatch[1]) * 1000 : 3600 * 1000;

  cachedCerts = {
    certs,
    expiresAt: now + maxAgeMs,
  };
  return certs;
}

function base64UrlDecode(segment: string): Buffer {
  const normalized = segment.replace(/-/g, "+").replace(/_/g, "/");
  const pad = normalized.length % 4;
  const padded = pad ? normalized + "=".repeat(4 - pad) : normalized;
  return Buffer.from(padded, "base64");
}

export async function verifyFirebaseIdToken(
  token: string,
  projectId = process.env.FIREBASE_PROJECT_ID || firebaseConfig.projectId
): Promise<VerifiedFirebaseUser> {
  const parts = token.split(".");
  if (parts.length !== 3) {
    throw new Error("Malformed JWT");
  }

  const [headerB64, payloadB64, signatureB64] = parts;
  const header = JSON.parse(base64UrlDecode(headerB64).toString("utf8")) as {
    alg?: string;
    kid?: string;
  };
  const payload = JSON.parse(base64UrlDecode(payloadB64).toString("utf8")) as {
    aud?: string;
    iss?: string;
    sub?: string;
    exp?: number;
    iat?: number;
    email?: string;
    email_verified?: boolean;
  };

  if (header.alg !== "RS256" || !header.kid) {
    throw new Error("Unsupported token algorithm or missing key ID");
  }

  const nowSec = Math.floor(Date.now() / 1000);
  if (!payload.exp || payload.exp <= nowSec) {
    throw new Error("Token expired");
  }
  if (!payload.iat || payload.iat > nowSec + 300) {
    throw new Error("Invalid token issued-at timestamp");
  }
  if (payload.aud !== projectId) {
    throw new Error("Invalid token audience");
  }
  if (payload.iss !== `https://securetoken.google.com/${projectId}`) {
    throw new Error("Invalid token issuer");
  }
  if (!payload.sub || typeof payload.sub !== "string" || payload.sub.length > 128) {
    throw new Error("Invalid token subject");
  }

  const certs = await fetchGooglePublicCerts();
  const cert = certs[header.kid];
  if (!cert) {
    throw new Error("Unknown token signing key");
  }

  const verifier = crypto.createVerify("RSA-SHA256");
  verifier.update(`${headerB64}.${payloadB64}`);
  verifier.end();

  const signature = base64UrlDecode(signatureB64);
  if (!verifier.verify(cert, signature)) {
    throw new Error("Invalid token signature");
  }

  return {
    uid: payload.sub,
    email: payload.email,
    email_verified: payload.email_verified,
  };
}

export function createAiProxyRouter(options: AiProxyOptions = {}): Router {
  const router = Router();
  const projectId =
    options.projectId || process.env.FIREBASE_PROJECT_ID || firebaseConfig.projectId;
  const verifyToken =
    options.verifyToken || ((token: string) => verifyFirebaseIdToken(token, projectId));
  const rateLimitMax = options.rateLimitMax ?? 30;
  const rateLimitWindowMs = options.rateLimitWindowMs ?? 60_000;
  const payloadLimit = options.payloadLimit ?? "256kb";

  const rateLimitBuckets = new Map<string, { count: number; resetAt: number }>();

  const getAiClient = (): GoogleGenAI | null => {
    if (options.aiClient) return options.aiClient;
    const apiKey = options.apiKey ?? process.env.GEMINI_API_KEY;
    if (!apiKey) return null;
    return new GoogleGenAI({ apiKey });
  };

  // Enforce strict payload size limit for AI endpoints
  router.use(express.json({ limit: payloadLimit }));
  router.use((err: any, _req: Request, res: Response, next: NextFunction) => {
    if (err?.type === "entity.too.large" || err?.status === 413) {
      return res.status(413).json({ error: "Payload too large for AI endpoint." });
    }
    return next(err);
  });

  // Require valid Firebase ID token on all /api/ai/* routes
  router.use(async (req: AuthedRequest, res: Response, next: NextFunction) => {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      return res.status(401).json({ error: "Unauthorized: Missing Bearer token." });
    }
    const token = authHeader.slice("Bearer ".length).trim();
    if (!token) {
      return res.status(401).json({ error: "Unauthorized: Empty Bearer token." });
    }
    try {
      req.firebaseUser = await verifyToken(token);
      return next();
    } catch {
      return res.status(401).json({ error: "Unauthorized: Invalid or expired token." });
    }
  });

  // Enforce per-user rate limiting to protect Gemini quotas
  router.use((req: AuthedRequest, res: Response, next: NextFunction) => {
    const key = req.firebaseUser?.uid || req.ip || "unknown";
    const now = Date.now();
    const bucket = rateLimitBuckets.get(key);

    if (!bucket || bucket.resetAt <= now) {
      rateLimitBuckets.set(key, { count: 1, resetAt: now + rateLimitWindowMs });
      return next();
    }

    if (bucket.count >= rateLimitMax) {
      const retryAfterSec = Math.max(1, Math.ceil((bucket.resetAt - now) / 1000));
      res.setHeader("Retry-After", String(retryAfterSec));
      return res.status(429).json({
        error: "Rate limit exceeded for AI endpoints. Please try again later.",
      });
    }

    bucket.count += 1;
    return next();
  });

  const requireAi = (res: Response): GoogleGenAI | null => {
    const ai = getAiClient();
    if (!ai) {
      res.status(503).json({ error: "AI service is not configured on the server." });
      return null;
    }
    return ai;
  };

  router.post("/route-message", async (req: AuthedRequest, res: Response) => {
    const ai = requireAi(res);
    if (!ai) return;
    const { text } = req.body || {};
    if (typeof text !== "string" || !text.trim()) {
      return res.status(400).json({ error: "Field 'text' is required." });
    }
    try {
      const response = await ai.models.generateContent({
        model: "gemini-1.5-flash",
        contents: [
          {
            role: "user",
            parts: [{ text: `Triage this user message from a shopkeeper or customer: "${text}"` }],
          },
        ],
        config: {
          systemInstruction:
            "Classify into ORDER, CREDIT, INVENTORY, or GENERAL. Return JSON. Reasoning must be short.",
          responseMimeType: "application/json",
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              intent: {
                type: Type.STRING,
                enum: ["ORDER", "CREDIT", "INVENTORY", "GENERAL", "CLARIFICATION"],
              },
              confidence: { type: Type.NUMBER },
              reasoning: { type: Type.STRING },
              suggestedAgent: { type: Type.STRING },
            },
            required: ["intent", "confidence", "reasoning", "suggestedAgent"],
          },
        },
      });
      return res.json(JSON.parse(response.text || "{}"));
    } catch (error) {
      console.error("[AI Proxy] /route-message error:", error);
      return res.status(500).json({ error: "Failed to route message." });
    }
  });

  router.post("/chat-v2", async (req: AuthedRequest, res: Response) => {
    const ai = requireAi(res);
    if (!ai) return;
    const { prompt, memoryContext = "", history = [] } = req.body || {};
    if (typeof prompt !== "string" || !prompt.trim()) {
      return res.status(400).json({ error: "Field 'prompt' is required." });
    }
    try {
      const hybridGuardrail =
        "\n[GUARDRAIL]: If query is about price, ONLY use prices provided in context. Never guess.";
      const safeHistory = Array.isArray(history) ? history.slice(-20) : [];

      const response = await ai.models.generateContent({
        model: "gemini-1.5-flash",
        contents: [
          {
            role: "user",
            parts: [{ text: DUKAAN_MITRA_v2_SYSTEM_PROMPT + memoryContext + hybridGuardrail }],
          },
          ...safeHistory.map((m: any) => ({
            role: m.role || (m.sender === "bot" ? "model" : "user"),
            parts: [{ text: String(m.text || "") }],
          })),
          { role: "user", parts: [{ text: prompt }] },
        ],
        config: { temperature: 0.2 },
      });

      return res.json({ text: response.text || "Munim focus kar raha hai..." });
    } catch (error) {
      console.error("[AI Proxy] /chat-v2 error:", error);
      return res.status(500).json({ error: "Failed to generate response." });
    }
  });

  router.post("/extract-memories", async (req: AuthedRequest, res: Response) => {
    const ai = requireAi(res);
    if (!ai) return;
    const { input, output } = req.body || {};
    if (typeof input !== "string" || typeof output !== "string") {
      return res.status(400).json({ error: "Fields 'input' and 'output' are required." });
    }
    try {
      const response = await ai.models.generateContent({
        model: "gemini-1.5-flash",
        contents: [
          {
            role: "user",
            parts: [
              {
                text: `Extract customer preferences or debts from this chat:\nUser: ${input}\nAI: ${output}`,
              },
            ],
          },
        ],
        config: {
          systemInstruction:
            "Return JSON array of {relationship: string, target: string, type: string}. Example: {relationship: 'prefers', target: 'Amul Milk', type: 'preference'}",
          responseMimeType: "application/json",
        },
      });
      return res.json({ memories: JSON.parse(response.text || "[]") });
    } catch (error) {
      console.error("[AI Proxy] /extract-memories error:", error);
      return res.status(500).json({ error: "Failed to extract memories." });
    }
  });

  router.post("/parse-message", async (req: AuthedRequest, res: Response) => {
    const ai = requireAi(res);
    if (!ai) return;
    const { text, context } = req.body || {};
    if (typeof text !== "string" || !text.trim()) {
      return res.status(400).json({ error: "Field 'text' is required." });
    }
    try {
      const response = await ai.models.generateContent({
        model: "gemini-3-pro-preview",
        contents: [{ parts: [{ text: `[STATE]: ${context || "Initial"}\n[INGRESS]: ${text}` }] }],
        config: {
          systemInstruction: "[SYSTEM_PROTOCOL: MUNIM_INTELLIGENCE_v1M] STRICT JSON OUTPUT.",
          responseMimeType: "application/json",
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              action: { type: Type.STRING },
              customer_name: { type: Type.STRING },
              amount: { type: Type.NUMBER },
              items: { type: Type.STRING },
              confidence: { type: Type.NUMBER },
              user_message: { type: Type.STRING },
              strategic_intent: { type: Type.STRING },
              logic_trace: { type: Type.ARRAY, items: { type: Type.STRING } },
            },
            required: ["action", "confidence", "user_message", "strategic_intent", "logic_trace"],
          },
        },
      });
      return res.json(JSON.parse(response.text || "{}"));
    } catch (error) {
      console.error("[AI Proxy] /parse-message error:", error);
      return res.status(500).json({ error: "Failed to parse message." });
    }
  });

  router.post("/smart-suggestions", async (req: AuthedRequest, res: Response) => {
    const ai = requireAi(res);
    if (!ai) return;
    const { transactions = [] } = req.body || {};
    try {
      const recent = Array.isArray(transactions) ? transactions.slice(-5) : [];
      const response = await ai.models.generateContent({
        model: "gemini-3-flash-preview",
        contents: `Suggest 3 short WhatsApp commands. Data: ${JSON.stringify(recent)}`,
        config: {
          responseMimeType: "application/json",
          responseSchema: { type: Type.ARRAY, items: { type: Type.STRING } },
        },
      });
      return res.json({ suggestions: JSON.parse(response.text || "[]") });
    } catch (error) {
      console.error("[AI Proxy] /smart-suggestions error:", error);
      return res.status(500).json({ error: "Failed to generate suggestions." });
    }
  });

  router.post("/marketing-content", async (req: AuthedRequest, res: Response) => {
    const ai = requireAi(res);
    if (!ai) return;
    const { type, details } = req.body || {};
    if (typeof type !== "string" || typeof details !== "string") {
      return res.status(400).json({ error: "Fields 'type' and 'details' are required." });
    }
    try {
      const response = await ai.models.generateContent({
        model: "gemini-3-flash-preview",
        contents: `Generate catchy message for ${type}: ${details}.`,
      });
      return res.json({ text: response.text?.replace(/^"|"$/g, "") || "" });
    } catch (error) {
      console.error("[AI Proxy] /marketing-content error:", error);
      return res.status(500).json({ error: "Failed to generate marketing content." });
    }
  });

  router.post("/marketing-poster", async (req: AuthedRequest, res: Response) => {
    const ai = requireAi(res);
    if (!ai) return;
    const { prompt } = req.body || {};
    if (typeof prompt !== "string" || !prompt.trim()) {
      return res.status(400).json({ error: "Field 'prompt' is required." });
    }
    try {
      const response = await ai.models.generateContent({
        model: "gemini-2.5-flash-image",
        contents: { parts: [{ text: `Indian retail poster: ${prompt}. 4K.` }] },
        config: { imageConfig: { aspectRatio: "1:1" } },
      });
      const parts = response.candidates?.[0]?.content?.parts || [];
      for (const part of parts) {
        if (part.inlineData) {
          return res.json({ imageDataUrl: `data:image/png;base64,${part.inlineData.data}` });
        }
      }
      return res.json({ imageDataUrl: "" });
    } catch (error) {
      console.error("[AI Proxy] /marketing-poster error:", error);
      return res.status(500).json({ error: "Failed to generate marketing poster." });
    }
  });

  router.post("/alert-action", async (req: AuthedRequest, res: Response) => {
    const ai = requireAi(res);
    if (!ai) return;
    const { title, desc } = req.body || {};
    if (typeof title !== "string" || typeof desc !== "string") {
      return res.status(400).json({ error: "Fields 'title' and 'desc' are required." });
    }
    try {
      const response = await ai.models.generateContent({
        model: "gemini-3-flash-preview",
        contents: `WhatsApp nudge for ${title}: ${desc}.`,
      });
      return res.json({ text: response.text?.replace(/^"|"$/g, "") || "" });
    } catch (error) {
      console.error("[AI Proxy] /alert-action error:", error);
      return res.status(500).json({ error: "Failed to generate alert action." });
    }
  });

  router.post("/daily-blogs", async (_req: AuthedRequest, res: Response) => {
    const ai = requireAi(res);
    if (!ai) return;
    try {
      const response = await ai.models.generateContent({
        model: "gemini-3-flash-preview",
        contents: "Generate 3 retail insight blogs for Indian kirana stores. JSON.",
        config: {
          responseMimeType: "application/json",
          responseSchema: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                id: { type: Type.STRING },
                title: { type: Type.STRING },
                excerpt: { type: Type.STRING },
                content: { type: Type.STRING },
                tag: { type: Type.STRING },
                date: { type: Type.STRING },
              },
            },
          },
        },
      });
      return res.json({ blogs: JSON.parse(response.text || "[]") });
    } catch (error) {
      console.error("[AI Proxy] /daily-blogs error:", error);
      return res.status(500).json({ error: "Failed to generate daily blogs." });
    }
  });

  router.post("/seo-content", async (req: AuthedRequest, res: Response) => {
    const ai = requireAi(res);
    if (!ai) return;
    const { keyword } = req.body || {};
    if (typeof keyword !== "string" || !keyword.trim()) {
      return res.status(400).json({ error: "Field 'keyword' is required." });
    }
    try {
      const response = await ai.models.generateContent({
        model: "gemini-3-pro-preview",
        contents: `Generate a high-ranking SEO blog post for the keyword: "${keyword}". Target audience: Indian kirana store owners. Include a catchy title, 800+ words of content in HTML format, and a meta description.`,
        config: {
          responseMimeType: "application/json",
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              title: { type: Type.STRING },
              content: { type: Type.STRING },
              meta: { type: Type.STRING },
            },
            required: ["title", "content", "meta"],
          },
        },
      });
      return res.json(JSON.parse(response.text || "{}"));
    } catch (error) {
      console.error("[AI Proxy] /seo-content error:", error);
      return res.status(500).json({ error: "Failed to generate SEO content." });
    }
  });

  router.post("/search-grounding", async (req: AuthedRequest, res: Response) => {
    const ai = requireAi(res);
    if (!ai) return;
    const { query } = req.body || {};
    if (typeof query !== "string" || !query.trim()) {
      return res.status(400).json({ error: "Field 'query' is required." });
    }
    try {
      const response = await ai.models.generateContent({
        model: "gemini-3-pro-preview",
        contents: query,
        config: { tools: [{ googleSearch: {} }] },
      });
      const links =
        response.candidates?.[0]?.groundingMetadata?.groundingChunks?.map(
          (chunk: { web?: { uri?: string; title?: string } }) => ({
            uri: chunk.web?.uri || "",
            title: chunk.web?.title || "Result",
          })
        ) || [];
      return res.json({ text: response.text || "", links });
    } catch (error) {
      console.error("[AI Proxy] /search-grounding error:", error);
      return res.status(500).json({ error: "Failed to execute search grounding query." });
    }
  });

  router.post("/landing-page", async (req: AuthedRequest, res: Response) => {
    const ai = requireAi(res);
    if (!ai) return;
    const params = req.body || {};
    if (typeof params.product !== "string" || !params.product.trim()) {
      return res.status(400).json({ error: "Field 'product' is required." });
    }
    try {
      const prompt = `
Generate a high-converting React landing page component for the following product using professional copywriting frameworks and SEO best practices.

Product: ${params.product}
Tagline: ${params.tagline || ""}
Target audience: ${params.audience || ""}
Key pain point: ${params.painPoint || ""}
Key benefit: ${params.benefit || ""}
Pricing tiers: ${params.pricing || ""}
Design style: ${params.style || "dark-saas"}
Copy framework: ${params.framework || "PAS"}

STRICT CONVERSION & SEO ARCHITECTURE:
1. ABOVE-THE-FOLD (The 5-Second Test):
   - Headline: Use a benefit-driven formula (e.g., "Get [Result] Without [Objection]"). Must be H1 and include primary keyword.
   - Subheadline: Add specificity and social proof.
   - Hero Layout: Pattern 1 (Left Copy + Right Image/Screenshot) for Tech, or Pattern 2 (Centered) for Brand.
   - Trust Signal: Include a "Logo Bar" (Trusted by...) immediately below the hero with at least 5 logos.

2. COPYWRITING FRAMEWORK (${params.framework || "PAS"}):
   - PAS: Problem (Name exact scenario), Agitate (Quantify cost/hours lost), Solution (Lead with user action).
   - AIDA: Attention (Bold headline), Interest (Back with data/scenarios), Desire (Stack measurable outcomes), Action (Single clear CTA).
   - BAB: Before (Describe lived moment), After (Transformed version), Bridge (Name product + mechanism).
   - 4PS: Promise (Believable outcome), Picture (Visualize success), Proof (Evidence), Push (Compelling reason to act).

3. SEO CHECKLIST:
   - Title Tag: < 60 chars, [Keyword] | [Brand].
   - Meta Description: 150-160 chars, include CTA.
   - Semantic HTML: Use H1, H2, H3 appropriately.
   - Image Alt Text: Descriptive and keyword-rich for all <img> tags.
   - Performance: Target LCP < 1s. Use 'priority' for hero images.

4. SOCIAL PROOF & TRUST:
   - Include a "Testimonial Grid" with at least 3 cards (Photo + Name + Specific ROI Quote).
   - Add security badges (SOC2, GDPR) and a "30-Day Money-Back Guarantee" seal.

5. PRICING & CTA:
   - 3-tier "Good/Better/Best" table. Highlight the "Pro" plan.
   - Use pricing psychology ($49, $99). Mention "Save 20% with Annual".
   - CTA Language: First-person ("Start My Trial") and specific. Use thumb-friendly sizing (>44px).

6. TECH STACK:
   - 100% Tailwind CSS. Use the ${params.style || "dark-saas"} palette.
   - Icons: 'lucide-react'.
   - Animations: 'motion/react' (staggered entry).
   - Images: Use 'https://images.unsplash.com/...' placeholders.
   - Return ONLY valid TSX code for a single file. No markdown block.
`;

      const response = await ai.models.generateContent({
        model: "gemini-1.5-pro",
        contents: prompt,
      });
      return res.json({ code: response.text || "" });
    } catch (error) {
      console.error("[AI Proxy] /landing-page error:", error);
      return res.status(500).json({ error: "Failed to generate landing page." });
    }
  });

  router.post("/temporal-forecast", async (req: Request, res: Response) => {
    const ai = requireAi(res);
    if (!ai) return;
    const snapshots = Array.isArray(req.body?.snapshots) ? req.body.snapshots.slice(-6) : [];
    const baseline = req.body?.baseline || {};
    const averageDailyRevenue =
      typeof req.body?.averageDailyRevenue === "number" && Number.isFinite(req.body.averageDailyRevenue)
        ? req.body.averageDailyRevenue
        : null;
    const slope =
      typeof req.body?.slope === "number" && Number.isFinite(req.body.slope)
        ? req.body.slope
        : null;
    const predictedRevenue = Array.isArray(req.body?.predictedRevenue)
      ? req.body.predictedRevenue
      : null;

    if (snapshots.length === 0 && (averageDailyRevenue === null || slope === null || !predictedRevenue)) {
      return res.status(400).json({
        error: "Either non-empty 'snapshots' array or deterministic forecast metrics are required.",
      });
    }
    try {
      if (snapshots.length === 0) {
        const response = await ai.models.generateContent({
          model: "gemini-3-flash-preview",
          contents: `Summarize a concise 1-2 sentence retail growth strategy in plain text for an Indian kirana store with average daily revenue ₹${Math.round(
            averageDailyRevenue as number
          )}, daily trend slope ${(slope as number).toFixed(1)}, and 7-day baseline forecast ${JSON.stringify(
            predictedRevenue
          )}.`,
        });
        return res.json({ growth_strategy: response.text?.trim() || "" });
      }

      const snapshotContext = snapshots
        .map(
          (s: {
            periodKey?: string;
            mrr?: number;
            forecastedMrr?: number;
            varianceAmount?: number;
            variancePct?: number;
          }) =>
            `${s.periodKey ?? "unknown"}: actual_mrr=${s.mrr ?? 0}, forecasted_mrr=${s.forecastedMrr ?? s.mrr ?? 0}, variance=${s.varianceAmount ?? 0} (${s.variancePct ?? 0}%)`
        )
        .join("\n");

      const response = await ai.models.generateContent({
        model: "gemini-1.5-flash",
        contents: `You are a SaaS finance analyst for DukaanMitra.
Recent MRR snapshots and forecast variance deltas:
${snapshotContext}

Deterministic variance-adjusted 7-period projection: ${JSON.stringify(baseline.predicted_revenue ?? [])}
Variance summary: ${String(baseline.variance_summary ?? "")}

Return JSON with keys: predicted_revenue (array of 7 integers), confidence_interval (string like "88%"), growth_strategy (concise actionable advice referencing the variance), variance_summary (short explanation of prior prediction error).`,
        config: {
          responseMimeType: "application/json",
        },
      });

      const parsed = JSON.parse(response.text || "{}");
      return res.json(parsed);
    } catch (error) {
      console.error("[AI Proxy] /temporal-forecast error:", error);
      return res.status(500).json({ error: "Failed to enrich temporal forecast." });
    }
  });

  return router;
}
