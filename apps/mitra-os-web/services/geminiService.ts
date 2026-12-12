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

    // If authenticated and we have snapshots, enrich strategy explanation via the server-side AI proxy
    if (auth.currentUser) {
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
  }

  const { result, dailyTotals, averageDailyRevenue, slope } =
    buildDeterministicForecast(transactions);

  if (dailyTotals.length === 0 || !auth.currentUser) {
    return result;
  }

  try {
    const parsed = await callAiProxy<{ growth_strategy?: string }>("temporal-forecast", {
      averageDailyRevenue,
      slope,
      predictedRevenue: result.predicted_revenue,
    });
    const note = typeof parsed.growth_strategy === "string" ? parsed.growth_strategy.trim() : "";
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
