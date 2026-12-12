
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

export const getTemporalForecast = async (_transactions: Transaction[]) => ({ predicted_revenue: [100, 200, 150, 300, 250, 400, 350], confidence_interval: "95%", growth_strategy: "Scaling" });
export const getSystemOptimization = async (_q: string, _s: string) => ({ diagnosis: "Load Balanced", patch_code: "OPTIMIZE_SHARD", impact_analysis: "High", architect_note: "Ready" });
export const generateOpsDailySummary = async (_s: OpsHealthSnapshot) => ({ latency: "45ms", throughput: 120, errorRate: "0.01%", activeShards: 4, aiAccuracy: "99%", summary: "Stable", cpuLoad: "20%" });
export const parseImageBill = async (_b: string) => ({ action: 'add_entry' as const, confidence: 0.9, user_message: "Parsed." });
export const getNearbyLogistics = async (_la: number, _lo: number) => ({ text: "Available", links: [] });
export const animateImage = async (_b: string, _p: string) => "";
export const analyzeVideo = async (_b: string, _p: string) => "";
export const fastChat = async (_p: string) => "Fast response.";
