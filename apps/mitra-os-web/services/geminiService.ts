
import { GoogleGenAI, Type } from "@google/genai";
import { collection, getDocs, limit, orderBy, query } from "firebase/firestore";
import { db } from "../firebase";
import { 
  ParsedBill, 
  Transaction, 
  BlogPost, 
  OpsHealthSnapshot, 
  AgentRoutingResponse,
  ChatHistoryMessage
} from "../types";
import { memoryService } from "./memoryService";

export interface TemporalMrrSnapshot {
  periodKey: string;
  mrr: number;
  forecastedMrr?: number;
  varianceAmount?: number;
  variancePct?: number;
  capturedAtMs?: number;
}

export interface TemporalForecastResult {
  predicted_revenue: number[];
  confidence_interval: string;
  growth_strategy: string;
  variance_summary: string;
  snapshots_used: number;
}

const MAX_MRR_SNAPSHOTS_FOR_FORECAST = 6;

const DUKAAN_MITRA_v2_SYSTEM_PROMPT = `
Role: DukaanMitra v2.0 "Bharat OS" AI Orchestrator.
System: WhatsApp-Native CRM for Kirana stores.
Capabilities:
1. Mem0g: Graph-based memory for customer preferences.
2. Swarm Architecture: Specialized agents (Sales, Udhaar, Inventory).
3. Hybrid Guardrails: Deterministic pricing (strictly forbid hallucinations).

Tone: Helpful "Digital Dost" (Hinglish/English).
`;

const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

// Agent Swarm: Triage logic
export const routeMessage = async (text: string, _storeId: string): Promise<AgentRoutingResponse> => {
  const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
  const model = ai.models.get("gemini-1.5-flash");
  
  const response = await model.generateContent({
    contents: [{ role: 'user', parts: [{ text: `Triage this user message from a shopkeeper or customer: "${text}"` }] }],
    config: {
      systemInstruction: "Classify into ORDER, CREDIT, INVENTORY, or GENERAL. Return JSON. Reasoning must be short.",
      responseMimeType: "application/json",
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          intent: { type: Type.STRING, enum: ['ORDER', 'CREDIT', 'INVENTORY', 'GENERAL', 'CLARIFICATION'] },
          confidence: { type: Type.NUMBER },
          reasoning: { type: Type.STRING },
          suggestedAgent: { type: Type.STRING }
        },
        required: ["intent", "confidence", "reasoning", "suggestedAgent"]
      }
    }
  });
  
  return JSON.parse(response.text || '{}');
};

// Main Chat with Memory Context
export const generateV2Response = async (
  prompt: string, 
  storeId: string, 
  customerName?: string, 
  history: ChatHistoryMessage[] = []
): Promise<string> => {
  const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
  const model = ai.models.get("gemini-1.5-flash");

  // 1. Retrieve Memory Context (Mem0g)
  let memoryContext = "";
  if (customerName) {
    const context = await memoryService.getContext(storeId, customerName);
    if (context.length > 0) {
      memoryContext = `\n[LONG_TERM_MEMORY]: ${context.join(", ")}`;
    }
  }

  // 2. Deterministic Pricing Check (Placeholder for real DB call)
  const hybridGuardrail = "\n[GUARDRAIL]: If query is about price, ONLY use prices provided in context. Never guess.";

  const response = await model.generateContent({
    contents: [
      { role: 'user', parts: [{ text: DUKAAN_MITRA_v2_SYSTEM_PROMPT + memoryContext + hybridGuardrail }] },
      ...history.map(m => ({ 
        role: m.role || (m.sender === 'bot' ? 'model' : 'user'), 
        parts: [{ text: m.text }] 
      })),
      { role: 'user', parts: [{ text: prompt }] }
    ],
    config: { temperature: 0.2 } // High deterministic focus
  });

  // 3. Post-processing: Extract new memories
  if (customerName && response.text) {
     // Trigger background memory extraction (async)
     extractMemories(storeId, customerName, prompt, response.text);
  }

  return response.text || "Munim focus kar raha hai...";
};

const extractMemories = async (storeId: string, customer: string, input: string, output: string) => {
  const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
  const model = ai.models.get("gemini-1.5-flash");
  try {
    const res = await model.generateContent({
      contents: [{ role: 'user', parts: [{ text: `Extract customer preferences or debts from this chat:\nUser: ${input}\nAI: ${output}` }] }],
      config: {
        systemInstruction: "Return JSON array of {relationship: string, target: string, type: string}. Example: {relationship: 'prefers', target: 'Amul Milk', type: 'preference'}",
        responseMimeType: "application/json"
      }
    });
    const memories = JSON.parse(res.text || '[]');
    for (const m of memories) {
      await memoryService.remember(storeId, customer, m.type, m.relationship, m.target);
    }
  } catch (e) {
    console.warn("Memory extraction failed", e);
  }
};

export const parseMessage = async (text: string, context?: string, retries = 2): Promise<ParsedBill & { logic_trace: string[] }> => {
  const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
  try {
    const response = await ai.models.generateContent({
      model: "gemini-3-pro-preview",
      contents: [{ parts: [{ text: `[STATE]: ${context || 'Initial'}\n[INGRESS]: ${text}` }] }],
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
            logic_trace: { type: Type.ARRAY, items: { type: Type.STRING } }
          },
          required: ["action", "confidence", "user_message", "strategic_intent", "logic_trace"]
        }
      }
    });
    return JSON.parse(response.text || '{}');
  } catch {
    if (retries > 0) { await delay(1000); return parseMessage(text, context, retries - 1); }
    return { action: 'clarification_required', user_message: "Error.", confidence: 0.1, strategic_intent: "Fail.", logic_trace: ["FAIL"] };
  }
};

export const getSmartSuggestions = async (transactions: Transaction[]): Promise<string[]> => {
  const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
  try {
    const response = await ai.models.generateContent({
      model: "gemini-3-flash-preview",
      contents: `Suggest 3 short WhatsApp commands. Data: ${JSON.stringify(transactions.slice(-5))}`,
      config: { responseMimeType: "application/json", responseSchema: { type: Type.ARRAY, items: { type: Type.STRING } } }
    });
    return JSON.parse(response.text || '[]');
  } catch { return ["Rahul 500", "Aman 200", "Summary"]; }
};

function normalizeGeminiError(error: unknown, fallbackMessage: string): Error {
  if (error instanceof Error) {
    const raw = error.message?.trim();
    if (!raw) {
      return new Error(fallbackMessage);
    }
    if (/api.?key|unauthorized|401|403/i.test(raw)) {
      return new Error("AI service credentials are unavailable. Please check your configuration and try again.");
    }
    if (/quota|429|rate.?limit/i.test(raw)) {
      return new Error("AI service is temporarily busy. Please wait a moment and try again.");
    }
    if (/network|fetch|timeout|econn|offline/i.test(raw)) {
      return new Error("Network error while contacting AI service. Please check your connection and try again.");
    }
    return new Error(raw);
  }
  if (typeof error === "string" && error.trim()) {
    return new Error(error.trim());
  }
  return new Error(fallbackMessage);
}

export const generateMarketingContent = async (type: string, details: string): Promise<string> => {
  try {
    const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
    const response = await ai.models.generateContent({
      model: "gemini-3-flash-preview",
      contents: `Generate catchy message for ${type}: ${details}.`,
    });
    const text = response.text?.replace(/^"|"$/g, "").trim() || "";
    if (!text) {
      throw new Error("AI returned an empty marketing message. Please try again.");
    }
    return text;
  } catch (error) {
    throw normalizeGeminiError(
      error,
      "Unable to generate marketing copy right now. Please try again.",
    );
  }
};

export const generateMarketingPoster = async (prompt: string): Promise<string> => {
  try {
    const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
    const response = await ai.models.generateContent({
      model: "gemini-2.5-flash-image",
      contents: { parts: [{ text: `Indian retail poster: ${prompt}. 4K.` }] },
      config: { imageConfig: { aspectRatio: "1:1" } },
    });
    const parts = response.candidates?.[0]?.content?.parts || [];
    for (const part of parts) {
      if (part.inlineData?.data) {
        return `data:image/png;base64,${part.inlineData.data}`;
      }
    }
    throw new Error("AI could not render a poster image for this prompt. Please try again.");
  } catch (error) {
    throw normalizeGeminiError(
      error,
      "Unable to generate promotional poster right now. Please try again.",
    );
  }
};

export const generateAlertAction = async (title: string, desc: string): Promise<string> => {
  try {
    const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
    const response = await ai.models.generateContent({
      model: "gemini-3-flash-preview",
      contents: `WhatsApp nudge for ${title}: ${desc}.`,
    });
    const text = response.text?.replace(/^"|"$/g, "").trim() || "";
    if (!text) {
      throw new Error("AI returned an empty reminder nudge. Please try again.");
    }
    return text;
  } catch (error) {
    throw normalizeGeminiError(
      error,
      "Unable to generate WhatsApp nudge right now. Please try again.",
    );
  }
};

export const generateDailyBlogs = async (): Promise<BlogPost[]> => {
  const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
  try {
    const response = await ai.models.generateContent({ 
      model: "gemini-3-flash-preview", 
      contents: "Generate 3 retail insight blogs for Indian kirana stores. JSON.", 
      config: { 
        responseMimeType: "application/json",
        responseSchema: { type: Type.ARRAY, items: { type: Type.OBJECT, properties: { id: { type: Type.STRING }, title: { type: Type.STRING }, excerpt: { type: Type.STRING }, content: { type: Type.STRING }, tag: { type: Type.STRING }, date: { type: Type.STRING } } } }
      } 
    });
    return JSON.parse(response.text || '[]');
  } catch { return []; }
};

export const generateSEOContent = async (keyword: string): Promise<{ title: string, content: string, meta: string }> => {
  const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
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
            meta: { type: Type.STRING }
          },
          required: ["title", "content", "meta"]
        }
      }
    });
    return JSON.parse(response.text || '{}');
  } catch (error) {
    console.error("SEO generation error:", error);
    return { title: "Error", content: "Could not generate content.", meta: "" };
  }
};

export const searchGroundingQuery = async (query: string): Promise<{ text: string, links: { uri: string, title: string }[] }> => {
  const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
  const response = await ai.models.generateContent({ model: "gemini-3-pro-preview", contents: query, config: { tools: [{ googleSearch: {} }] } });
  const links = response.candidates?.[0]?.groundingMetadata?.groundingChunks?.map((chunk: { web?: { uri?: string, title?: string } }) => ({ uri: chunk.web?.uri || "", title: chunk.web?.title || "Result" })) || [];
  return { text: response.text || "", links };
};

export const generateLandingPage = async (params: {
  product: string;
  tagline: string;
  audience: string;
  painPoint: string;
  benefit: string;
  pricing: string;
  style: 'dark-saas' | 'clean-minimal' | 'bold-startup' | 'enterprise';
  framework: 'PAS' | 'AIDA' | 'BAB' | '4PS';
}): Promise<string> => {
  const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
  const prompt = `
Generate a high-converting React landing page component for the following product using professional copywriting frameworks and SEO best practices.

Product: ${params.product}
Tagline: ${params.tagline}
Target audience: ${params.audience}
Key pain point: ${params.painPoint}
Key benefit: ${params.benefit}
Pricing tiers: ${params.pricing}
Design style: ${params.style}
Copy framework: ${params.framework}

STRICT CONVERSION & SEO ARCHITECTURE:
1. ABOVE-THE-FOLD (The 5-Second Test):
   - Headline: Use a benefit-driven formula (e.g., "Get [Result] Without [Objection]"). Must be H1 and include primary keyword.
   - Subheadline: Add specificity and social proof.
   - Hero Layout: Pattern 1 (Left Copy + Right Image/Screenshot) for Tech, or Pattern 2 (Centered) for Brand.
   - Trust Signal: Include a "Logo Bar" (Trusted by...) immediately below the hero with at least 5 logos.

2. COPYWRITING FRAMEWORK (${params.framework}):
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
   - 100% Tailwind CSS. Use the ${params.style} palette.
   - Icons: 'lucide-react'.
   - Animations: 'motion/react' (staggered entry).
   - Images: Use 'https://images.unsplash.com/...' placeholders.
   - Return ONLY valid TSX code for a single file. No markdown block.
`;

  const response = await ai.models.generateContent({
    model: "gemini-1.5-pro",
    contents: prompt
  });
  return response.text || "";
};

async function loadRecentMrrSnapshots(maxSnapshots = MAX_MRR_SNAPSHOTS_FOR_FORECAST): Promise<TemporalMrrSnapshot[]> {
  try {
    const snapshotsRef = collection(db, "metrics", "global", "mrr_snapshots");
    const q = query(snapshotsRef, orderBy("capturedAtMs", "desc"), limit(maxSnapshots));
    const snap = await getDocs(q);
    return snap.docs
      .map((d) => {
        const data = d.data() || {};
        return {
          periodKey: String(data.periodKey || d.id),
          mrr: typeof data.mrr === "number" && Number.isFinite(data.mrr) ? data.mrr : 0,
          forecastedMrr:
            typeof data.forecastedMrr === "number" && Number.isFinite(data.forecastedMrr)
              ? data.forecastedMrr
              : undefined,
          varianceAmount:
            typeof data.varianceAmount === "number" && Number.isFinite(data.varianceAmount)
              ? data.varianceAmount
              : undefined,
          variancePct:
            typeof data.variancePct === "number" && Number.isFinite(data.variancePct)
              ? data.variancePct
              : undefined,
          capturedAtMs:
            typeof data.capturedAtMs === "number" && Number.isFinite(data.capturedAtMs)
              ? data.capturedAtMs
              : 0,
        };
      })
      .reverse();
  } catch (err) {
    console.warn("[getTemporalForecast] Unable to read metrics/global/mrr_snapshots:", err);
    return [];
  }
}

export function computeVarianceAdjustedForecast(
  snapshots: TemporalMrrSnapshot[],
  transactions: Transaction[] = [],
  horizon = 7
): TemporalForecastResult {
  const bounded = snapshots.slice(-MAX_MRR_SNAPSHOTS_FOR_FORECAST);

  if (bounded.length > 0) {
    const latest = bounded[bounded.length - 1];
    const variances = bounded
      .map((s) => (typeof s.varianceAmount === "number" ? s.varianceAmount : 0))
      .filter((v) => Number.isFinite(v));
    const avgVariance =
      variances.length > 0
        ? variances.reduce((sum, v) => sum + v, 0) / variances.length
        : 0;

    let avgStep = 0;
    if (bounded.length >= 2) {
      let totalDelta = 0;
      for (let i = 1; i < bounded.length; i++) {
        totalDelta += bounded[i].mrr - bounded[i - 1].mrr;
      }
      avgStep = totalDelta / (bounded.length - 1);
    }

    // Apply variance-error correction factor (dampened to avoid oscillation)
    const adjustedStep = avgStep + avgVariance * 0.25;
    const predicted_revenue: number[] = [];
    for (let i = 1; i <= horizon; i++) {
      predicted_revenue.push(Math.max(0, Math.round(latest.mrr + adjustedStep * i)));
    }

    const absVariancePcts = bounded
      .map((s) => Math.abs(s.variancePct ?? 0))
      .filter((v) => Number.isFinite(v));
    const meanAbsErrPct =
      absVariancePcts.length > 0
        ? absVariancePcts.reduce((a, b) => a + b, 0) / absVariancePcts.length
        : 5;
    const confidencePct = Math.max(60, Math.min(98, Math.round(100 - meanAbsErrPct)));

    const varianceDirection = avgVariance >= 0 ? "above" : "below";
    const growth_strategy =
      adjustedStep >= 0
        ? `MRR trending up (${Math.round(adjustedStep)}/period after variance adjustment); focus on trial-to-paid retention.`
        : `MRR decelerating (${Math.round(adjustedStep)}/period after variance adjustment); prioritize churn recovery and udhaar follow-ups.`;

    return {
      predicted_revenue,
      confidence_interval: `${confidencePct}%`,
      growth_strategy,
      variance_summary: `Computed from ${bounded.length} MRR snapshots; average actuals ran ₹${Math.abs(Math.round(avgVariance))} ${varianceDirection} prior forecasts (MAPE ${meanAbsErrPct.toFixed(1)}%).`,
      snapshots_used: bounded.length,
    };
  }

  // Fallback when no MRR snapshots exist yet: derive from live transactions (never static stub)
  const txAmounts = (transactions || [])
    .map((t) => Number((t as any).amount || 0))
    .filter((a) => Number.isFinite(a) && a > 0);
  const baseDaily =
    txAmounts.length > 0
      ? txAmounts.reduce((sum, a) => sum + a, 0) / Math.max(1, Math.min(txAmounts.length, 7))
      : 0;
  const predicted_revenue = Array.from({ length: horizon }, (_, idx) =>
    Math.round(baseDaily * (1 + idx * 0.03))
  );

  return {
    predicted_revenue,
    confidence_interval: txAmounts.length > 0 ? "75%" : "50%",
    growth_strategy:
      txAmounts.length > 0
        ? "Baseline derived from live transactions; run metricsAggregatorFlow to unlock variance-calibrated MRR forecasts."
        : "Insufficient MRR snapshot history; capture at least two MRR snapshots to calibrate forecast variance.",
    variance_summary: "No historical MRR snapshots available yet.",
    snapshots_used: 0,
  };
}

export const getTemporalForecast = async (
  transactions: Transaction[],
  options?: { snapshots?: TemporalMrrSnapshot[] }
): Promise<TemporalForecastResult> => {
  const snapshots = (
    options?.snapshots ?? (await loadRecentMrrSnapshots(MAX_MRR_SNAPSHOTS_FOR_FORECAST))
  ).slice(-MAX_MRR_SNAPSHOTS_FOR_FORECAST);

  const baseline = computeVarianceAdjustedForecast(snapshots, transactions);

  // If GEMINI_API_KEY is configured and we have snapshots, enrich strategy explanation via Gemini
  if (typeof process !== "undefined" && process.env?.GEMINI_API_KEY && snapshots.length > 0) {
    try {
      const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
      const snapshotContext = snapshots
        .map(
          (s) =>
            `${s.periodKey}: actual_mrr=${s.mrr}, forecasted_mrr=${s.forecastedMrr ?? s.mrr}, variance=${s.varianceAmount ?? 0} (${s.variancePct ?? 0}%)`
        )
        .join("\n");

      const response = await ai.models.generateContent({
        model: "gemini-1.5-flash",
        contents: `You are a SaaS finance analyst for DukaanMitra.
Recent MRR snapshots and forecast variance deltas:
${snapshotContext}

Deterministic variance-adjusted 7-period projection: ${JSON.stringify(baseline.predicted_revenue)}
Variance summary: ${baseline.variance_summary}

Return JSON with keys: predicted_revenue (array of 7 integers), confidence_interval (string like "88%"), growth_strategy (concise actionable advice referencing the variance), variance_summary (short explanation of prior prediction error).`,
        config: {
          responseMimeType: "application/json",
        },
      });

      const parsed = JSON.parse(response.text || "{}");
      if (Array.isArray(parsed.predicted_revenue) && parsed.predicted_revenue.length > 0) {
        return {
          predicted_revenue: parsed.predicted_revenue.map((n: unknown) => Math.max(0, Math.round(Number(n) || 0))),
          confidence_interval: String(parsed.confidence_interval || baseline.confidence_interval),
          growth_strategy: String(parsed.growth_strategy || baseline.growth_strategy),
          variance_summary: String(parsed.variance_summary || baseline.variance_summary),
          snapshots_used: snapshots.length,
        };
      }
    } catch (err) {
      console.warn("[getTemporalForecast] Falling back to deterministic variance-adjusted forecast:", err);
    }
  }

  return baseline;
};
export const getSystemOptimization = async (_q: string, _s: string) => ({ diagnosis: "Load Balanced", patch_code: "OPTIMIZE_SHARD", impact_analysis: "High", architect_note: "Ready" });
export const generateOpsDailySummary = async (_s: OpsHealthSnapshot) => ({ latency: "45ms", throughput: 120, errorRate: "0.01%", activeShards: 4, aiAccuracy: "99%", summary: "Stable", cpuLoad: "20%" });
export const parseImageBill = async (_b: string) => ({ action: 'add_entry' as const, confidence: 0.9, user_message: "Parsed." });
export const getNearbyLogistics = async (_la: number, _lo: number) => ({ text: "Available", links: [] });
export const animateImage = async (_b: string, _p: string) => "";
export const analyzeVideo = async (_b: string, _p: string) => "";
export const fastChat = async (_p: string) => "Fast response.";
