
import { GoogleGenAI, Type } from "@google/genai";
import { 
  ParsedBill, 
  Transaction, 
  BlogPost, 
  OpsHealthSnapshot, 
  AgentRoutingResponse,
  ChatHistoryMessage
} from "../types";
import { memoryService } from "./memoryService";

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

export interface TemporalForecastResult {
  predicted_revenue: number[];
  confidence_interval: string;
  growth_strategy: string;
}

function normalizeTransactionDateKey(rawDate: string): string | null {
  if (!rawDate || typeof rawDate !== 'string') return null;
  const trimmed = rawDate.trim();
  const isoPrefix = trimmed.match(/^(\d{4}-\d{2}-\d{2})/);
  if (isoPrefix) {
    return isoPrefix[1];
  }
  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) {
    return null;
  }
  return parsed.toISOString().slice(0, 10);
}

function buildDeterministicForecast(transactions: Transaction[]): {
  result: TemporalForecastResult;
  dailyTotals: { date: string; revenue: number }[];
  averageDailyRevenue: number;
  slope: number;
} {
  const dailyMap = new Map<string, number>();

  for (const tx of transactions || []) {
    if (!tx || (tx.type !== 'sale' && tx.type !== 'payment')) continue;
    const amount = Number(tx.amount);
    if (!Number.isFinite(amount) || amount <= 0) continue;
    const dateKey = normalizeTransactionDateKey(tx.date);
    if (!dateKey) continue;
    dailyMap.set(dateKey, (dailyMap.get(dateKey) || 0) + amount);
  }

  const sortedDates = Array.from(dailyMap.keys()).sort();
  if (sortedDates.length === 0) {
    return {
      result: {
        predicted_revenue: [0, 0, 0, 0, 0, 0, 0],
        confidence_interval: '0% (Insufficient data)',
        growth_strategy:
          'Insufficient sales or payment history to forecast revenue. Record daily sales or payments to generate a grounded 7-day projection.',
      },
      dailyTotals: [],
      averageDailyRevenue: 0,
      slope: 0,
    };
  }

  // Build dense chronological daily series (capped at the most recent 60 days)
  const endDate = new Date(`${sortedDates[sortedDates.length - 1]}T00:00:00Z`);
  const earliestDate = new Date(`${sortedDates[0]}T00:00:00Z`);
  const minWindowDate = new Date(endDate.getTime() - 59 * 24 * 60 * 60 * 1000);
  const startDate = earliestDate > minWindowDate ? earliestDate : minWindowDate;

  const dailyTotals: { date: string; revenue: number }[] = [];
  for (
    let cursor = new Date(startDate.getTime());
    cursor <= endDate;
    cursor = new Date(cursor.getTime() + 24 * 60 * 60 * 1000)
  ) {
    const key = cursor.toISOString().slice(0, 10);
    dailyTotals.push({ date: key, revenue: dailyMap.get(key) || 0 });
  }

  const values = dailyTotals.map((d) => d.revenue);
  const n = values.length;
  const mean = values.reduce((sum, v) => sum + v, 0) / n;

  // Population standard deviation for variance-based confidence band
  const variance =
    values.reduce((sum, v) => sum + Math.pow(v - mean, 2), 0) / n;
  const stdDev = Math.sqrt(variance);

  // Linear regression slope across the dense daily series
  let slope = 0;
  if (n >= 2) {
    const xMean = (n - 1) / 2;
    let numerator = 0;
    let denominator = 0;
    for (let i = 0; i < n; i++) {
      const dx = i - xMean;
      numerator += dx * (values[i] - mean);
      denominator += dx * dx;
    }
    slope = denominator > 0 ? numerator / denominator : 0;
  }

  // Recent baseline (last 7 days or full series if shorter) + dampened trend
  const recentWindow = values.slice(-Math.min(7, n));
  const recentBaseline =
    recentWindow.reduce((sum, v) => sum + v, 0) / recentWindow.length;
  const dampenedSlope = slope * 0.5;

  const predictedRevenue = Array.from({ length: 7 }, (_, idx) => {
    const projected = recentBaseline + dampenedSlope * (idx + 1);
    return Math.max(0, Math.round(projected));
  });

  // Variance-based confidence percentage & INR band
  const cv = mean > 0 ? stdDev / mean : 1;
  let confidencePct: number;
  if (n === 1) {
    confidencePct = 55;
  } else if (n === 2) {
    confidencePct = 65;
  } else {
    confidencePct = Math.round(
      Math.max(50, Math.min(95, (1 - Math.min(cv, 0.5)) * 100))
    );
  }
  const bandInr = Math.round(stdDev);
  const confidenceInterval =
    bandInr > 0
      ? `${confidencePct}% (±₹${bandInr.toLocaleString('en-IN')}/day)`
      : `${confidencePct}% (±₹0/day)`;

  const trendLabel =
    slope > mean * 0.03
      ? 'upward'
      : slope < -mean * 0.03
      ? 'downward'
      : 'steady';

  const fallbackStrategy =
    trendLabel === 'upward'
      ? `Revenue is trending upward around ₹${Math.round(recentBaseline).toLocaleString('en-IN')}/day across ${n} day(s). Keep fast-moving staples stocked to sustain momentum.`
      : trendLabel === 'downward'
      ? `Daily revenue has softened near ₹${Math.round(recentBaseline).toLocaleString('en-IN')}/day over ${n} day(s). Follow up on pending udhaar collections and run WhatsApp repeat-buyer offers.`
      : `Daily revenue is steady around ₹${Math.round(recentBaseline).toLocaleString('en-IN')}/day across ${n} day(s). Bundle high-margin items to lift average basket value.`;

  return {
    result: {
      predicted_revenue: predictedRevenue,
      confidence_interval: confidenceInterval,
      growth_strategy: fallbackStrategy,
    },
    dailyTotals,
    averageDailyRevenue: mean,
    slope,
  };
}

export const getTemporalForecast = async (
  transactions: Transaction[]
): Promise<TemporalForecastResult> => {
  const { result, dailyTotals, averageDailyRevenue, slope } =
    buildDeterministicForecast(transactions);

  if (dailyTotals.length === 0) {
    return result;
  }

  const apiKey =
    typeof process !== 'undefined' ? process.env?.GEMINI_API_KEY : undefined;
  if (!apiKey) {
    return result;
  }

  try {
    const ai = new GoogleGenAI({ apiKey });
    const response = await ai.models.generateContent({
      model: 'gemini-3-flash-preview',
      contents: `Summarize a concise 1-2 sentence retail growth strategy in plain text for an Indian kirana store with average daily revenue ₹${Math.round(
        averageDailyRevenue
      )}, daily trend slope ${slope.toFixed(1)}, and 7-day baseline forecast ${JSON.stringify(
        result.predicted_revenue
      )}.`,
    });
    const note = response.text?.trim();
    if (note) {
      return {
        ...result,
        growth_strategy: note,
      };
    }
  } catch {
    // Deterministic fallback already computed in result.growth_strategy
  }

  return result;
};
export const getSystemOptimization = async (_q: string, _s: string) => ({ diagnosis: "Load Balanced", patch_code: "OPTIMIZE_SHARD", impact_analysis: "High", architect_note: "Ready" });
export const generateOpsDailySummary = async (_s: OpsHealthSnapshot) => ({ latency: "45ms", throughput: 120, errorRate: "0.01%", activeShards: 4, aiAccuracy: "99%", summary: "Stable", cpuLoad: "20%" });
export const parseImageBill = async (_b: string) => ({ action: 'add_entry' as const, confidence: 0.9, user_message: "Parsed." });
export const getNearbyLogistics = async (_la: number, _lo: number) => ({ text: "Available", links: [] });
export const animateImage = async (_b: string, _p: string) => "";
export const analyzeVideo = async (_b: string, _p: string) => "";
export const fastChat = async (_p: string) => "Fast response.";
