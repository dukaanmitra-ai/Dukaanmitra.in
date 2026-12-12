import { GoogleGenAI, Type } from "@google/genai";
import { z } from "zod";
import type { AgentRoutingResponse, ParsedTransaction } from "../types";

export const MAX_HISTORY_TURNS = 12;

export const chatHistoryPartSchema = z.object({
  text: z.string().trim().min(1).max(4000),
});

export const chatHistoryMessageSchema = z.object({
  role: z.enum(["user", "model"]),
  parts: z.array(chatHistoryPartSchema).min(1).max(8),
});

export const munimChatRequestSchema = z.object({
  message: z.string().trim().min(1, "Message is required").max(2000),
  storeId: z.string().trim().min(1).max(128).default("demo-mode"),
  customerName: z.string().trim().max(120).optional(),
  history: z.array(chatHistoryMessageSchema).max(50).default([]),
});

export type MunimChatRequest = z.infer<typeof munimChatRequestSchema>;

const parsedTransactionSchema = z.object({
  type: z.enum(["sale", "udhaar", "payment"]),
  amount: z.number().positive(),
  customerName: z.string().trim().optional(),
  items: z.string().trim().optional(),
  description: z.string().trim().optional(),
});

const triageSchema = z.object({
  intent: z.enum(["ORDER", "CREDIT", "INVENTORY", "GENERAL", "CLARIFICATION"]),
  confidence: z.number().min(0).max(1),
  reasoning: z.string().trim().min(1),
  suggestedAgent: z.string().trim().min(1),
});

const modelOutputSchema = z.object({
  reply: z.string().trim().min(1),
  triage: triageSchema,
  parsedTransaction: parsedTransactionSchema.nullable().optional(),
});

export interface MunimChatResponse {
  reply: string;
  triage: AgentRoutingResponse;
  parsedTransaction?: ParsedTransaction;
}

export interface MunimGenAIClient {
  models: {
    generateContent: (params: Record<string, unknown>) => Promise<{ text?: string }>;
  };
}

const MUNIM_SYSTEM_INSTRUCTION = `
You are Munim AI ("Digital Dost"), the WhatsApp-native Kirana store ledger assistant for DukaanMitra OS.
Speak naturally in concise, friendly Hinglish or English matching the merchant's language.

Your job on every merchant message:
1. Classify the intent into ORDER, CREDIT, INVENTORY, GENERAL, or CLARIFICATION with a short reasoning and suggestedAgent.
2. Reply helpfully. If the merchant logs a sale, udhaar (credit), or payment received, ask them to confirm the extracted ledger entry.
3. Extract "parsedTransaction" ONLY when the message clearly describes a sale, udhaar (credit), or payment with a positive numeric amount:
   - type: "sale" (cash/regular sale), "udhaar" (credit given to customer), or "payment" (customer paid back udhaar/bill)
   - amount: positive number in INR
   - customerName: customer's name if mentioned (for udhaar/payment, infer from context/history if possible)
   - items: concise item summary (e.g., "2L Milk", "2kg Sugar")
   - description: optional short note
4. If the message is a general question, greeting, or lacks a clear positive amount, omit parsedTransaction (or set it to null).
5. Never hallucinate prices or balances that were not provided in the conversation.

Return STRICT JSON matching the response schema.
`.trim();

export function normalizeParsedTransaction(
  raw: z.infer<typeof parsedTransactionSchema> | null | undefined,
): ParsedTransaction | undefined {
  if (!raw || !Number.isFinite(raw.amount) || raw.amount <= 0) {
    return undefined;
  }

  const amount = Math.round(raw.amount * 100) / 100;
  const customerName = raw.customerName?.trim() || undefined;
  const items = raw.items?.trim() || undefined;
  const description = raw.description?.trim() || items || undefined;

  if (raw.type === "sale") {
    return {
      type: "sale",
      amount,
      ...(customerName ? { customerName } : {}),
      ...(items ? { items } : {}),
      ...(description ? { description } : {}),
    };
  }

  const resolvedCustomer = customerName || "Walk-in Customer";
  if (raw.type === "udhaar") {
    return {
      type: "udhaar",
      amount,
      customerName: resolvedCustomer,
      ...(items ? { items } : {}),
      ...(description ? { description } : {}),
    };
  }

  return {
    type: "payment",
    amount,
    customerName: resolvedCustomer,
    ...(description ? { description } : {}),
  };
}

export function extractHistoryContents(
  history: MunimChatRequest["history"],
): { role: "user" | "model"; parts: { text: string }[] }[] {
  return history
    .slice(-MAX_HISTORY_TURNS)
    .map((turn) => {
      const text = turn.parts
        .map((part) => part.text.trim())
        .filter(Boolean)
        .join("\n");
      return {
        role: turn.role,
        parts: [{ text }],
      };
    })
    .filter((turn) => turn.parts[0].text.length > 0);
}

export async function processMunimChat(
  input: unknown,
  options?: {
    apiKey?: string;
    model?: string;
    aiClient?: MunimGenAIClient;
  },
): Promise<{ status: number; body: MunimChatResponse | { error: string; code: string; details?: unknown } }> {
  const parsedRequest = munimChatRequestSchema.safeParse(input);
  if (!parsedRequest.success) {
    return {
      status: 400,
      body: {
        error: "Invalid request payload.",
        code: "VALIDATION_ERROR",
        details: parsedRequest.error.flatten(),
      },
    };
  }

  const { message, storeId, customerName, history } = parsedRequest.data;
  const apiKey = options?.apiKey ?? process.env.GEMINI_API_KEY;
  const model = options?.model ?? process.env.GEMINI_MODEL ?? "gemini-2.5-flash";

  if (!options?.aiClient && !apiKey) {
    return {
      status: 503,
      body: {
        error: "Munim AI service is not configured on the server.",
        code: "AI_NOT_CONFIGURED",
      },
    };
  }

  const ai: MunimGenAIClient =
    options?.aiClient ?? (new GoogleGenAI({ apiKey }) as unknown as MunimGenAIClient);

  const historyContents = extractHistoryContents(history);
  const contextHeader = customerName
    ? `[Store: ${storeId} | Active Customer: ${customerName}]`
    : `[Store: ${storeId}]`;

  try {
    const response = await ai.models.generateContent({
      model,
      contents: [
        ...historyContents,
        {
          role: "user",
          parts: [{ text: `${contextHeader}\n${message}` }],
        },
      ],
      config: {
        systemInstruction: MUNIM_SYSTEM_INSTRUCTION,
        temperature: 0.2,
        responseMimeType: "application/json",
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            reply: { type: Type.STRING },
            triage: {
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
            parsedTransaction: {
              type: Type.OBJECT,
              nullable: true,
              properties: {
                type: { type: Type.STRING, enum: ["sale", "udhaar", "payment"] },
                amount: { type: Type.NUMBER },
                customerName: { type: Type.STRING },
                items: { type: Type.STRING },
                description: { type: Type.STRING },
              },
              required: ["type", "amount"],
            },
          },
          required: ["reply", "triage"],
        },
      },
    });

    const rawText = response.text?.trim();
    if (!rawText) {
      return {
        status: 502,
        body: {
          error: "Munim AI returned an empty response. Please retry.",
          code: "EMPTY_AI_RESPONSE",
        },
      };
    }

    let json: unknown;
    try {
      json = JSON.parse(rawText);
    } catch {
      return {
        status: 502,
        body: {
          error: "Munim AI returned an unreadable response. Please retry.",
          code: "INVALID_AI_JSON",
        },
      };
    }

    const validatedOutput = modelOutputSchema.safeParse(json);
    if (!validatedOutput.success) {
      return {
        status: 502,
        body: {
          error: "Munim AI response failed schema validation. Please retry.",
          code: "INVALID_AI_SCHEMA",
        },
      };
    }

    const parsedTransaction = normalizeParsedTransaction(
      validatedOutput.data.parsedTransaction,
    );

    const result: MunimChatResponse = {
      reply: validatedOutput.data.reply,
      triage: validatedOutput.data.triage,
      ...(parsedTransaction ? { parsedTransaction } : {}),
    };

    return { status: 200, body: result };
  } catch (error) {
    console.error("Munim AI chat error:", error);
    return {
      status: 502,
      body: {
        error: "Munim AI could not process your request right now. Please retry.",
        code: "AI_UPSTREAM_ERROR",
      },
    };
  }
}
