import type { LeadSubmissionResponse } from "./lead-schema";

export const WHATSAPP_CHANNEL_URL =
  "https://whatsapp.com/channel/0029VbBxi9eJZg4DGvYpBx0U";

export interface UtmParams {
  utm_source?: string;
  utm_medium?: string;
  utm_campaign?: string;
  utm_term?: string;
  utm_content?: string;
}

export interface SubmitLeadInput {
  name: string;
  phone: string;
  email?: string;
  businessName?: string;
  planInterest?: string;
  message?: string;
  sourceRoute: string;
  ctaAction?: string;
  website?: string;
  utm?: UtmParams;
}

export class LeadSubmissionError extends Error {
  statusCode: number;
  fieldErrors?: Record<string, string>;

  constructor(
    message: string,
    statusCode: number,
    fieldErrors?: Record<string, string>
  ) {
    super(message);
    this.name = "LeadSubmissionError";
    this.statusCode = statusCode;
    this.fieldErrors = fieldErrors;
  }
}

export function extractUtmParams(search?: string): UtmParams {
  const query =
    search !== undefined
      ? search
      : typeof window !== "undefined"
        ? window.location.search
        : "";

  if (!query) return {};

  const params = new URLSearchParams(query);
  const utm: UtmParams = {};
  const keys: (keyof UtmParams)[] = [
    "utm_source",
    "utm_medium",
    "utm_campaign",
    "utm_term",
    "utm_content",
  ];

  for (const key of keys) {
    const val = params.get(key)?.trim();
    if (val) {
      utm[key] = val;
    }
  }

  return utm;
}

export async function submitLead(
  input: SubmitLeadInput
): Promise<LeadSubmissionResponse> {
  const utm = input.utm ?? extractUtmParams();

  let response: Response;
  try {
    response = await fetch("/api/leads", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ...input,
        utm: Object.keys(utm).length > 0 ? utm : undefined,
      }),
    });
  } catch {
    throw new LeadSubmissionError(
      "Network error while submitting your request. Please check your connection and try again.",
      0
    );
  }

  let data: Record<string, unknown> = {};
  try {
    data = (await response.json()) as Record<string, unknown>;
  } catch {
    // Non-JSON response
  }

  if (response.status !== 201 || !data.success || typeof data.leadId !== "string") {
    const errorMsg =
      typeof data.error === "string"
        ? data.error
        : "We could not save your request right now. Please try again.";
    const fieldErrors =
      data.fieldErrors && typeof data.fieldErrors === "object"
        ? (data.fieldErrors as Record<string, string>)
        : undefined;
    throw new LeadSubmissionError(errorMsg, response.status, fieldErrors);
  }

  return data as unknown as LeadSubmissionResponse;
}
