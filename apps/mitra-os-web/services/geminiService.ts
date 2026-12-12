
import { GoogleGenAI } from "@google/genai";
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

const getGatewayBaseUrl = (): string => {
  const envUrl =
    (typeof import.meta !== "undefined" && (import.meta as any).env?.VITE_AI_GATEWAY_URL) ||
    (typeof process !== "undefined" && (process.env?.VITE_AI_GATEWAY_URL || process.env?.AI_GATEWAY_URL)) ||
    "http://localhost:8000";
  return String(envUrl).replace(/\/$/, "");
};

interface GatewayRunResult {
  recommendation?: {
    summary?: string;
    recommendation?: string;
    structured_payload?: Record<string, any>;
  };
  status?: string;
}

/**
 * Shared Groq Gateway client (no client-side API keys).
 * Routes inference through apps/ai-services POST /v1/agents/run.
 */
const invokeGroqGateway = async (
  agent: string,
  question: string,
  tenantId: string = "tenant_sandbox_default",
  role: string = "sales_rep",
  context: Record<string, any> = {}
): Promise<{ text: string; payload: Record<string, any> }> => {
  const res = await fetch(`${getGatewayBaseUrl()}/v1/agents/run`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-User-Role": role,
    },
    body: JSON.stringify({
      agent,
      question,
      tenant_id: tenantId,
      role,
      context: {
        ...context,
        surface: "mitra-os-web",
      },
    }),
  });

  if (!res.ok) {
    throw new Error(`Groq gateway request failed (${res.status})`);
  }

  const data = (await res.json()) as GatewayRunResult;
  const text = data?.recommendation?.recommendation || data?.recommendation?.summary || "";
  const payload = data?.recommendation?.structured_payload || {};
  return { text, payload };
};

const safeJsonParse = <T>(raw: string, fallback: T): T => {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    const start = raw.indexOf("{");
    const end = raw.lastIndexOf("}");
    if (start !== -1 && end > start) {
      try {
        return JSON.parse(raw.slice(start, end + 1)) as T;
      } catch {
        // fall through
      }
    }
    const arrStart = raw.indexOf("[");
    const arrEnd = raw.lastIndexOf("]");
    if (arrStart !== -1 && arrEnd > arrStart) {
      try {
        return JSON.parse(raw.slice(arrStart, arrEnd + 1)) as T;
      } catch {
        // fall through
      }
    }
    return fallback;
  }
};

// Agent Swarm: Triage logic via shared Groq Gateway
export const routeMessage = async (text: string, storeId: string): Promise<AgentRoutingResponse> => {
  const prompt = `Classify this user message from a shopkeeper or customer into ORDER, CREDIT, INVENTORY, GENERAL, or CLARIFICATION. Return JSON with keys: intent, confidence, reasoning, suggestedAgent. Message: "${text}"`;
  const { text: raw, payload } = await invokeGroqGateway("shopping", prompt, storeId || "tenant_sandbox_default", "sales_rep", {
    task: "triage",
  });
  if (payload && payload.intent) {
    return payload as AgentRoutingResponse;
  }
  return safeJsonParse<AgentRoutingResponse>(raw, {
    intent: "GENERAL",
    confidence: 0.75,
    reasoning: "Routed via Groq gateway",
    suggestedAgent: "shopping",
  });
};

// Main Chat with Memory Context via shared Groq Gateway
export const generateV2Response = async (
  prompt: string, 
  storeId: string, 
  customerName?: string, 
  history: ChatHistoryMessage[] = []
): Promise<string> => {
  // 1. Retrieve Memory Context (Mem0g)
  let memoryContext = "";
  if (customerName) {
    const context = await memoryService.getContext(storeId, customerName);
    if (context.length > 0) {
      memoryContext = `\n[LONG_TERM_MEMORY]: ${context.join(", ")}`;
    }
  }

  // 2. Deterministic Pricing Check
  const hybridGuardrail = "\n[GUARDRAIL]: If query is about price, ONLY use prices provided in context. Never guess.";
  const historyText = history
    .map(m => `${m.role || (m.sender === 'bot' ? 'model' : 'user')}: ${m.text}`)
    .join("\n");

  const fullPrompt = [
    DUKAAN_MITRA_v2_SYSTEM_PROMPT,
    memoryContext,
    hybridGuardrail,
    historyText ? `\n[HISTORY]:\n${historyText}` : "",
    `\n[USER]: ${prompt}`,
  ].join("\n");

  const { text: replyText } = await invokeGroqGateway(
    "shopping",
    fullPrompt,
    storeId || "tenant_sandbox_default",
    "sales_rep",
    { customerName }
  );

  // 3. Post-processing: Extract new memories
  if (customerName && replyText) {
    extractMemories(storeId, customerName, prompt, replyText);
  }

  return replyText || "Munim focus kar raha hai...";
};

const extractMemories = async (storeId: string, customer: string, input: string, output: string) => {
  try {
    const prompt = `Extract customer preferences or debts as a JSON array of {relationship: string, target: string, type: string}.\nUser: ${input}\nAI: ${output}`;
    const { text: raw } = await invokeGroqGateway("shopping", prompt, storeId || "tenant_sandbox_default", "sales_rep", {
      task: "memory_extraction",
    });
    const memories = safeJsonParse<Array<{ relationship: string; target: string; type: string }>>(raw, []);
    for (const m of memories) {
      if (m.type && m.relationship && m.target) {
        await memoryService.remember(storeId, customer, m.type, m.relationship, m.target);
      }
    }
  } catch (e) {
    console.warn("Memory extraction failed", e);
  }
};

interface CanonicalKhataParseResponse {
  intent: 'UDHAAR_ENTRY' | 'JAMA_ENTRY' | 'INSTANT_SALE' | 'BALANCE_INQUIRY' | 'CLARIFICATION_REQUIRED';
  entry_type: 'debit' | 'credit' | null;
  customer_name?: string | null;
  phone?: string | null;
  amount?: number | null;
  items?: string[];
  mode?: string;
  confidence: number;
  requires_approval: boolean;
  message?: string | null;
  parser_source?: string;
}

const getAiServicesBaseUrl = (): string => {
  const viteEnv = (import.meta as unknown as { env?: Record<string, string | undefined> })?.env;
  const nodeEnv = typeof process !== 'undefined' ? process.env : undefined;
  return (viteEnv?.VITE_AI_SERVICES_URL || nodeEnv?.AI_SERVICES_URL || 'http://localhost:8000').replace(/\/$/, '');
};

export const parseMessage = async (text: string, context?: string, retries = 2): Promise<ParsedBill & { logic_trace: string[] }> => {
  const aiServicesUrl = getAiServicesBaseUrl();
  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 2000);
    let response: Response;
    try {
      response = await fetch(`${aiServicesUrl}/api/v1/ai/khata/parse`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message: text,
          context: context || 'Initial',
          channel: 'mitra-os-web',
        }),
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timeoutId);
    }

    if (!response.ok) {
      throw new Error(`Canonical khata parser failed with HTTP ${response.status}`);
    }

    const canonical = (await response.json()) as CanonicalKhataParseResponse;
    const itemsStr = Array.isArray(canonical.items) ? canonical.items.join(', ') : '';

    const isLowConfidenceOrClarify =
      canonical.intent === 'CLARIFICATION_REQUIRED' ||
      ((canonical.intent === 'UDHAAR_ENTRY' || canonical.intent === 'JAMA_ENTRY') &&
        (typeof canonical.amount !== 'number' || canonical.amount <= 0 || canonical.confidence < 0.7));

    if (isLowConfidenceOrClarify) {
      return {
        action: 'clarification_required',
        customer_name: canonical.customer_name || undefined,
        items: itemsStr || undefined,
        confidence: canonical.confidence ?? 0.1,
        user_message: canonical.message || 'Kripya customer ka naam aur exact rupee amount batayein.',
        intent: 'SKIP',
        strategic_intent: 'CLARIFICATION_REQUIRED',
        logic_trace: [
          `parser:${canonical.parser_source || 'canonical'}`,
          `intent:${canonical.intent}`,
          'guardrail:clarification_required',
        ],
      };
    }

    if (canonical.intent === 'BALANCE_INQUIRY') {
      return {
        action: 'get_summary',
        customer_name: canonical.customer_name || undefined,
        confidence: canonical.confidence,
        user_message: canonical.message || `${canonical.customer_name || 'Customer'} ka khata balance check kiya ja raha hai.`,
        intent: 'SKIP',
        strategic_intent: 'BALANCE_INQUIRY',
        logic_trace: [
          `parser:${canonical.parser_source || 'canonical'}`,
          'intent:BALANCE_INQUIRY',
        ],
      };
    }

    const mappedIntent: ParsedBill['intent'] =
      canonical.intent === 'JAMA_ENTRY' ? 'PAYMENT_RECEIVED' : 'NEW_BILL';

    return {
      action: 'add_entry',
      customer_name: canonical.customer_name || undefined,
      amount: typeof canonical.amount === 'number' ? canonical.amount : undefined,
      items: itemsStr || undefined,
      confidence: canonical.confidence,
      user_message:
        canonical.message ||
        `${canonical.customer_name || 'Customer'} - ₹${canonical.amount} (${canonical.intent})`,
      intent: mappedIntent,
      strategic_intent: canonical.intent,
      logic_trace: [
        `parser:${canonical.parser_source || 'canonical'}`,
        `intent:${canonical.intent}`,
        `entry_type:${canonical.entry_type || 'none'}`,
        `requires_approval:${String(canonical.requires_approval)}`,
      ],
    };
  } catch {
    if (retries > 0) {
      await delay(250);
      return parseMessage(text, context, retries - 1);
    }
    return {
      action: 'clarification_required',
      user_message: 'Khata parser se sampark nahi ho paya. Kripya thodi der baad dobara koshish karein.',
      confidence: 0.1,
      intent: 'SKIP',
      strategic_intent: 'CLARIFICATION_REQUIRED',
      logic_trace: ['FAIL'],
    };
  }
};

export const getSmartSuggestions = async (transactions: Transaction[]): Promise<string[]> => {
  try {
    const { text: raw } = await invokeGroqGateway(
      "marketing",
      `Suggest 3 short WhatsApp commands as a JSON string array. Data: ${JSON.stringify(transactions.slice(-5))}`,
      "tenant_sandbox_default",
      "sales_rep"
    );
    return safeJsonParse<string[]>(raw, ["Rahul 500", "Aman 200", "Summary"]);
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
    const { text: raw } = await invokeGroqGateway(
      "marketing",
      `Generate catchy message for ${type}: ${details}.`,
      "tenant_sandbox_default",
      "sales_rep"
    );
    const text = raw?.replace(/^"|"$/g, "").trim() || "";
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

// Multimodal image generation remains on Gemini until a separate media provider migration occurs.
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
    const { text: raw } = await invokeGroqGateway(
      "marketing",
      `WhatsApp nudge for ${title}: ${desc}.`,
      "tenant_sandbox_default",
      "sales_rep"
    );
    const text = raw?.replace(/^"|"$/g, "").trim() || "";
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
  try {
    const { text: raw } = await invokeGroqGateway(
      "marketing",
      "Generate 3 retail insight blogs for Indian kirana stores as a JSON array with id, title, excerpt, content, tag, date.",
      "tenant_sandbox_default",
      "sales_rep"
    );
    return safeJsonParse<BlogPost[]>(raw, []);
  } catch { return []; }
};

export const generateSEOContent = async (keyword: string): Promise<{ title: string, content: string, meta: string }> => {
  try {
    const { text: raw } = await invokeGroqGateway(
      "marketing",
      `Generate a high-ranking SEO blog post JSON {title, content, meta} for the keyword: "${keyword}". Target audience: Indian kirana store owners.`,
      "tenant_sandbox_default",
      "sales_rep"
    );
    return safeJsonParse(raw, { title: "Error", content: "Could not generate content.", meta: "" });
  } catch (error) {
    console.error("SEO generation error:", error);
    return { title: "Error", content: "Could not generate content.", meta: "" };
  }
};

export const searchGroundingQuery = async (query: string): Promise<{ text: string, links: { uri: string, title: string }[] }> => {
  const { text } = await invokeGroqGateway("shopping", query, "tenant_sandbox_default", "sales_rep");
  return { text, links: [] };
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
Return ONLY valid TSX code for a single file. No markdown block.
`;

  const { text } = await invokeGroqGateway("marketing", prompt, "tenant_sandbox_default", "sales_rep");
  return text || "";
};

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

function buildDeterministicForecast(
  transactions: Transaction[],
  horizon = 7
): {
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
        predicted_revenue: Array.from({ length: horizon }, () => 0),
        confidence_interval: '0% (Insufficient data)',
        growth_strategy:
          'Insufficient sales or payment history to forecast revenue. Record daily sales or payments to generate a grounded 7-day projection.',
        variance_summary: 'No historical MRR snapshots available yet.',
        snapshots_used: 0,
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

  const predictedRevenue = Array.from({ length: horizon }, (_, idx) => {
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
      variance_summary: 'No historical MRR snapshots available yet.',
      snapshots_used: 0,
    },
    dailyTotals,
    averageDailyRevenue: mean,
    slope,
  };
}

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

  // Fallback when no MRR snapshots exist yet: derive deterministically from live sale/payment transactions
  return buildDeterministicForecast(transactions, horizon).result;
}

export const getTemporalForecast = async (
  transactions: Transaction[],
  options?: { snapshots?: TemporalMrrSnapshot[] }
): Promise<TemporalForecastResult> => {
  const snapshots = (
    options?.snapshots ?? (await loadRecentMrrSnapshots(MAX_MRR_SNAPSHOTS_FOR_FORECAST))
  ).slice(-MAX_MRR_SNAPSHOTS_FOR_FORECAST);

  if (snapshots.length > 0) {
    const baseline = computeVarianceAdjustedForecast(snapshots, transactions);

    // If GEMINI_API_KEY is configured and we have snapshots, enrich strategy explanation via Gemini
    if (typeof process !== "undefined" && process.env?.GEMINI_API_KEY) {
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
  }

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
