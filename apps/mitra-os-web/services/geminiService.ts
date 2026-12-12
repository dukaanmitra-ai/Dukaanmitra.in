import { collection, getDocs, limit, orderBy, query } from "firebase/firestore";
import {
  ParsedBill,
  Transaction,
  BlogPost,
  OpsHealthSnapshot,
  AgentRoutingResponse,
  ChatHistoryMessage
} from "../types";
import { auth, db } from "../firebase";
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
const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

async function callAiProxy<T>(endpoint: string, payload: Record<string, unknown> = {}): Promise<T> {
  const idToken = await auth.currentUser?.getIdToken();
  if (!idToken) {
    throw new Error("Authentication required to use AI features.");
  }

  const response = await fetch(`/api/ai/${endpoint}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${idToken}`,
    },
    body: JSON.stringify(payload),
  });

  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(data.error || `AI proxy request failed (${response.status})`);
  }

  return data as T;
}

// Agent Swarm: Triage logic
export const routeMessage = async (text: string, _storeId: string): Promise<AgentRoutingResponse> => {
  return callAiProxy<AgentRoutingResponse>("route-message", { text });
};

// Main Chat with Memory Context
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

  const response = await callAiProxy<{ text: string }>("chat-v2", {
    prompt,
    memoryContext,
    history,
  });

  // 2. Post-processing: Extract new memories
  if (customerName && response.text) {
    extractMemories(storeId, customerName, prompt, response.text);
  }

  return response.text || "Munim focus kar raha hai...";
};

export const extractMemories = async (
  storeId: string,
  customer: string,
  input: string,
  output: string
) => {
  try {
    const res = await callAiProxy<{ memories: Array<{ type: string; relationship: string; target: string }> }>(
      "extract-memories",
      { input, output }
    );
    const memories = Array.isArray(res.memories) ? res.memories : [];
    for (const m of memories) {
      if (m.type && m.relationship && m.target) {
        await memoryService.remember(storeId, customer, m.type, m.relationship, m.target);
      }
    }
  } catch (e) {
    console.warn("Memory extraction failed", e);
  }
};

export const parseMessage = async (
  text: string,
  context?: string,
  retries = 2
): Promise<ParsedBill & { logic_trace: string[] }> => {
  try {
    return await callAiProxy<ParsedBill & { logic_trace: string[] }>("parse-message", {
      text,
      context,
    });
  } catch {
    if (retries > 0) {
      await delay(1000);
      return parseMessage(text, context, retries - 1);
    }
    return {
      action: "clarification_required",
      user_message: "Error.",
      confidence: 0.1,
      strategic_intent: "Fail.",
      logic_trace: ["FAIL"],
    };
  }
};

export const getSmartSuggestions = async (transactions: Transaction[]): Promise<string[]> => {
  try {
    const res = await callAiProxy<{ suggestions: string[] }>("smart-suggestions", {
      transactions: transactions.slice(-5),
    });
    return Array.isArray(res.suggestions) ? res.suggestions : [];
  } catch {
    return ["Rahul 500", "Aman 200", "Summary"];
  }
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
    const res = await callAiProxy<{ text: string }>("marketing-content", { type, details });
    const text = res.text?.replace(/^"|"$/g, "").trim() || "";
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
    const res = await callAiProxy<{ imageDataUrl: string }>("marketing-poster", { prompt });
    if (res.imageDataUrl) {
      return res.imageDataUrl;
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
    const res = await callAiProxy<{ text: string }>("alert-action", { title, desc });
    const text = res.text?.replace(/^"|"$/g, "").trim() || "";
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
    const res = await callAiProxy<{ blogs: BlogPost[] }>("daily-blogs");
    return Array.isArray(res.blogs) ? res.blogs : [];
  } catch {
    return [];
  }
};

export const generateSEOContent = async (
  keyword: string
): Promise<{ title: string; content: string; meta: string }> => {
  try {
    return await callAiProxy<{ title: string; content: string; meta: string }>("seo-content", {
      keyword,
    });
  } catch (error) {
    console.error("SEO generation error:", error);
    return { title: "Error", content: "Could not generate content.", meta: "" };
  }
};

export const searchGroundingQuery = async (
  query: string
): Promise<{ text: string; links: { uri: string; title: string }[] }> => {
  return callAiProxy<{ text: string; links: { uri: string; title: string }[] }>(
    "search-grounding",
    { query }
  );
};

export const generateLandingPage = async (params: {
  product: string;
  tagline: string;
  audience: string;
  painPoint: string;
  benefit: string;
  pricing: string;
  style: "dark-saas" | "clean-minimal" | "bold-startup" | "enterprise";
  framework: "PAS" | "AIDA" | "BAB" | "4PS";
}): Promise<string> => {
  const res = await callAiProxy<{ code: string }>("landing-page", params);
  return res.code || "";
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
    .map((t) => Number((t as { amount?: unknown }).amount || 0))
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

  // If authenticated and we have snapshots, enrich strategy explanation via the server-side AI proxy
  if (auth.currentUser && snapshots.length > 0) {
    try {
      const parsed = await callAiProxy<Partial<TemporalForecastResult>>("temporal-forecast", {
        snapshots,
        baseline,
      });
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
