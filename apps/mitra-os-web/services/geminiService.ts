import { collection, getDocs, limit, orderBy, query } from "firebase/firestore";
import { db } from "../firebase";
import {
  ParsedBill,
  Transaction,
  BlogPost,
  OpsHealthSnapshot,
  AgentRoutingResponse,
  ChatHistoryMessage,
  MunimChatResponse,
} from "../types";

export type MunimChatErrorKind = "network" | "timeout" | "server";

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

export class MunimChatError extends Error {
  readonly kind: MunimChatErrorKind;
  readonly status?: number;
  readonly code?: string;

  constructor(
    message: string,
    kind: MunimChatErrorKind,
    options?: { status?: number; code?: string },
  ) {
    super(message);
    this.name = "MunimChatError";
    this.kind = kind;
    this.status = options?.status;
    this.code = options?.code;
  }
}

export interface SendMunimChatParams {
  message: string;
  storeId: string;
  customerName?: string;
  history?: ChatHistoryMessage[];
  timeoutMs?: number;
  signal?: AbortSignal;
}

const DEFAULT_CHAT_TIMEOUT_MS = 25_000;
const MAX_CLIENT_HISTORY_TURNS = 12;

export function normalizeChatHistory(
  history: ChatHistoryMessage[] = [],
): ChatHistoryMessage[] {
  return history
    .slice(-MAX_CLIENT_HISTORY_TURNS)
    .map((turn) => {
      const cleanedParts = (turn.parts || [])
        .map((part) => ({ text: (part?.text || "").trim() }))
        .filter((part) => part.text.length > 0);
      return {
        role: turn.role,
        parts: cleanedParts,
      };
    })
    .filter((turn) => turn.parts.length > 0);
}

export async function sendMunimChat({
  message,
  storeId,
  customerName,
  history = [],
  timeoutMs = DEFAULT_CHAT_TIMEOUT_MS,
  signal,
}: SendMunimChatParams): Promise<MunimChatResponse> {
  const controller = new AbortController();
  let timedOut = false;

  const onExternalAbort = () => controller.abort();
  if (signal) {
    if (signal.aborted) {
      controller.abort();
    } else {
      signal.addEventListener("abort", onExternalAbort, { once: true });
    }
  }

  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  try {
    const response = await fetch("/api/munim/chat", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        message: message.trim(),
        storeId: storeId || "demo-mode",
        ...(customerName ? { customerName } : {}),
        history: normalizeChatHistory(history),
      }),
      signal: controller.signal,
    });

    const contentType = response.headers.get("content-type") || "";
    const payload = contentType.includes("application/json")
      ? await response.json().catch(() => null)
      : null;

    if (!response.ok) {
      if (response.status === 408 || response.status === 504) {
        throw new MunimChatError(
          "Request timed out: Munim AI took too long to respond. Please retry.",
          "timeout",
          { status: response.status, code: payload?.code },
        );
      }

      const serverMsg =
        typeof payload?.error === "string" && payload.error.trim().length > 0
          ? payload.error
          : `Server error (${response.status}): Munim AI could not process your request. Please retry.`;
      throw new MunimChatError(serverMsg, "server", {
        status: response.status,
        code: payload?.code,
      });
    }

    if (!payload || typeof payload.reply !== "string" || !payload.triage) {
      throw new MunimChatError(
        "Server error: Munim AI returned an unexpected response. Please retry.",
        "server",
        { status: response.status, code: "MALFORMED_RESPONSE" },
      );
    }

    return payload as MunimChatResponse;
  } catch (error) {
    if (error instanceof MunimChatError) {
      throw error;
    }

    if (timedOut || (error instanceof DOMException && error.name === "AbortError")) {
      throw new MunimChatError(
        "Request timed out: Munim AI took too long to respond. Please retry.",
        "timeout",
      );
    }

    throw new MunimChatError(
      "Network error: Could not reach Munim AI. Check your connection and retry.",
      "network",
    );
  } finally {
    clearTimeout(timer);
    if (signal) {
      signal.removeEventListener("abort", onExternalAbort);
    }
  }
}

// Agent Swarm: Triage via server endpoint
export const routeMessage = async (
  text: string,
  storeId: string,
): Promise<AgentRoutingResponse> => {
  const result = await sendMunimChat({ message: text, storeId });
  return result.triage;
};

// Main Chat with full conversation history via server endpoint
export const generateV2Response = async (
  prompt: string,
  storeId: string,
  customerName?: string,
  history: ChatHistoryMessage[] = [],
): Promise<string> => {
  const result = await sendMunimChat({
    message: prompt,
    storeId,
    customerName,
    history,
  });
  return result.reply;
};

export const parseMessage = async (
  text: string,
  _context?: string,
): Promise<ParsedBill & { logic_trace: string[] }> => {
  try {
    const result = await sendMunimChat({ message: text, storeId: "demo-mode" });
    const parsed = result.parsedTransaction;
    return {
      action: parsed ? "add_entry" : "clarification_required",
      customer_name: parsed?.customerName,
      amount: parsed?.amount,
      items: parsed && "items" in parsed ? parsed.items : parsed?.description,
      confidence: result.triage.confidence,
      user_message: result.reply,
      strategic_intent: result.triage.intent,
      logic_trace: [result.triage.suggestedAgent, result.triage.reasoning],
    };
  } catch {
    return {
      action: "clarification_required",
      user_message: "Error processing message. Please retry.",
      confidence: 0.1,
      strategic_intent: "Fail.",
      logic_trace: ["FAIL"],
    };
  }
};

export const getSmartSuggestions = async (
  _transactions: Transaction[],
): Promise<string[]> => {
  return ["Sent 2L milk to Ramesh for 120", "Udhaar 500 to Suresh", "Summary"];
};

export const generateMarketingContent = async (
  type: string,
  details: string,
): Promise<string> => {
  try {
    const result = await sendMunimChat({
      message: `Write a short catchy WhatsApp ${type} message for my store: ${details}`,
      storeId: "demo-mode",
    });
    return result.reply.replace(/^"|"$/g, "");
  } catch {
    return `Special ${type} offer at our store! ${details}`.trim();
  }
};

export const generateMarketingPoster = async (
  _prompt: string,
): Promise<string> => {
  return "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCA4MDAgMTIwMCI+PHJlY3Qgd2lkdGg9IjEwMCUiIGhlaWdodD0iMTAwJSIgZmlsbD0iI2ZmZiIvPjxwYXRoIGQ9Ik00MDAgMzAwQTEwMCAxMDAgMCAwIDEgNTAwIDQwMEExMDAgMTAwIDAgMCAxIDQwMCA1MDBBMTAwIDEwMCAwIDAgMSA1MDAgMzAwWiIgZmlsbD0iI2U1ZTdlYiIvPjx0ZXh0IHg9IjUwJSIgeT0iNTAlIiBkeT0iLjNlbSIgZmlsbD0iIzZiNzI4MCIgZm9udC1mYW1pbHk9IkFyaWFsIiBmb250LXNpemU9IjYwIiB0ZXh0LWFuY2hvcj0ibWlkZGxlIj5Qcm9tb3Rpb25hbCBQb3N0ZXI8L3RleHQ+PC9zdmc+";
};

export const generateAlertAction = async (
  title: string,
  desc: string,
): Promise<string> => {
  try {
    const result = await sendMunimChat({
      message: `Write a polite WhatsApp reminder for ${title}: ${desc}`,
      storeId: "demo-mode",
    });
    return result.reply.replace(/^"|"$/g, "");
  } catch {
    return `Namaste! Gentle reminder regarding ${title}. ${desc}`.trim();
  }
};

export const generateDailyBlogs = async (): Promise<BlogPost[]> => {
  return [];
};

export const generateSEOContent = async (
  keyword: string,
): Promise<{ title: string; content: string; meta: string }> => {
  return {
    title: `${keyword} | DukaanMitra OS`,
    content: `<p>Guide to ${keyword} for Indian retail stores.</p>`,
    meta: `Learn how ${keyword} helps Kirana stores grow with DukaanMitra OS.`,
  };
};

export const searchGroundingQuery = async (
  _query: string,
): Promise<{ text: string; links: { uri: string; title: string }[] }> => {
  return { text: "", links: [] };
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
  return `export default function GeneratedLanding() { return <main><h1>${params.product}</h1><p>${params.tagline}</p></main>; }`;
};

function normalizeTransactionDateKey(rawDate: string): string | null {
  if (!rawDate || typeof rawDate !== "string") return null;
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
  horizon = 7,
): {
  result: TemporalForecastResult;
  dailyTotals: { date: string; revenue: number }[];
  averageDailyRevenue: number;
  slope: number;
} {
  const dailyMap = new Map<string, number>();

  for (const tx of transactions || []) {
    if (!tx || (tx.type !== "sale" && tx.type !== "payment")) continue;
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
        confidence_interval: "0% (Insufficient data)",
        growth_strategy:
          "Insufficient sales or payment history to forecast revenue. Record daily sales or payments to generate a grounded 7-day projection.",
        variance_summary: "No historical MRR snapshots available yet.",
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
      Math.max(50, Math.min(95, (1 - Math.min(cv, 0.5)) * 100)),
    );
  }
  const bandInr = Math.round(stdDev);
  const confidenceInterval =
    bandInr > 0
      ? `${confidencePct}% (±₹${bandInr.toLocaleString("en-IN")}/day)`
      : `${confidencePct}% (±₹0/day)`;

  const trendLabel =
    slope > mean * 0.03
      ? "upward"
      : slope < -mean * 0.03
        ? "downward"
        : "steady";

  const fallbackStrategy =
    trendLabel === "upward"
      ? `Revenue is trending upward around ₹${Math.round(recentBaseline).toLocaleString("en-IN")}/day across ${n} day(s). Keep fast-moving staples stocked to sustain momentum.`
      : trendLabel === "downward"
        ? `Daily revenue has softened near ₹${Math.round(recentBaseline).toLocaleString("en-IN")}/day over ${n} day(s). Follow up on pending udhaar collections and run WhatsApp repeat-buyer offers.`
        : `Daily revenue is steady around ₹${Math.round(recentBaseline).toLocaleString("en-IN")}/day across ${n} day(s). Bundle high-margin items to lift average basket value.`;

  return {
    result: {
      predicted_revenue: predictedRevenue,
      confidence_interval: confidenceInterval,
      growth_strategy: fallbackStrategy,
      variance_summary: "No historical MRR snapshots available yet.",
      snapshots_used: 0,
    },
    dailyTotals,
    averageDailyRevenue: mean,
    slope,
  };
}

async function loadRecentMrrSnapshots(
  maxSnapshots = MAX_MRR_SNAPSHOTS_FOR_FORECAST,
): Promise<TemporalMrrSnapshot[]> {
  try {
    const snapshotsRef = collection(db, "metrics", "global", "mrr_snapshots");
    const q = query(
      snapshotsRef,
      orderBy("capturedAtMs", "desc"),
      limit(maxSnapshots),
    );
    const snap = await getDocs(q);
    return snap.docs
      .map((d) => {
        const data = d.data() || {};
        return {
          periodKey: String(data.periodKey || d.id),
          mrr:
            typeof data.mrr === "number" && Number.isFinite(data.mrr)
              ? data.mrr
              : 0,
          forecastedMrr:
            typeof data.forecastedMrr === "number" &&
            Number.isFinite(data.forecastedMrr)
              ? data.forecastedMrr
              : undefined,
          varianceAmount:
            typeof data.varianceAmount === "number" &&
            Number.isFinite(data.varianceAmount)
              ? data.varianceAmount
              : undefined,
          variancePct:
            typeof data.variancePct === "number" &&
            Number.isFinite(data.variancePct)
              ? data.variancePct
              : undefined,
          capturedAtMs:
            typeof data.capturedAtMs === "number" &&
            Number.isFinite(data.capturedAtMs)
              ? data.capturedAtMs
              : 0,
        };
      })
      .reverse();
  } catch (err) {
    console.warn(
      "[getTemporalForecast] Unable to read metrics/global/mrr_snapshots:",
      err,
    );
    return [];
  }
}

export function computeVarianceAdjustedForecast(
  snapshots: TemporalMrrSnapshot[],
  transactions: Transaction[] = [],
  horizon = 7,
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
      predicted_revenue.push(
        Math.max(0, Math.round(latest.mrr + adjustedStep * i)),
      );
    }

    const absVariancePcts = bounded
      .map((s) => Math.abs(s.variancePct ?? 0))
      .filter((v) => Number.isFinite(v));
    const meanAbsErrPct =
      absVariancePcts.length > 0
        ? absVariancePcts.reduce((a, b) => a + b, 0) / absVariancePcts.length
        : 5;
    const confidencePct = Math.max(
      60,
      Math.min(98, Math.round(100 - meanAbsErrPct)),
    );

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
  options?: { snapshots?: TemporalMrrSnapshot[] },
): Promise<TemporalForecastResult> => {
  const snapshots = (
    options?.snapshots ??
    (await loadRecentMrrSnapshots(MAX_MRR_SNAPSHOTS_FOR_FORECAST))
  ).slice(-MAX_MRR_SNAPSHOTS_FOR_FORECAST);

  return computeVarianceAdjustedForecast(snapshots, transactions);
};
export const getSystemOptimization = async (_q: string, _s: string) => ({
  diagnosis: "Load Balanced",
  patch_code: "OPTIMIZE_SHARD",
  impact_analysis: "High",
  architect_note: "Ready",
});
export const generateOpsDailySummary = async (_s: OpsHealthSnapshot) => ({
  latency: "45ms",
  throughput: 120,
  errorRate: "0.01%",
  activeShards: 4,
  aiAccuracy: "99%",
  summary: "Stable",
  cpuLoad: "20%",
});
export const parseImageBill = async (_b: string) => ({
  action: "add_entry" as const,
  confidence: 0.9,
  user_message: "Parsed.",
});
export const getNearbyLogistics = async (_la: number, _lo: number) => ({
  text: "Available",
  links: [],
});
export const animateImage = async (_b: string, _p: string) => "";
export const analyzeVideo = async (_b: string, _p: string) => "";
export const fastChat = async (_p: string) => "Fast response.";
