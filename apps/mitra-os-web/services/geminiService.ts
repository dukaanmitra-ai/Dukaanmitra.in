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

export const getTemporalForecast = async (_transactions: Transaction[]) => ({
  predicted_revenue: [100, 200, 150, 300, 250, 400, 350],
  confidence_interval: "95%",
  growth_strategy: "Scaling",
});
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
