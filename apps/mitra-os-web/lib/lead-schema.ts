import { z } from "zod";

const INDIAN_PHONE_REGEX = /^(?:\+?91[\s-]?)?0?([6-9]\d{9})$/;

export function normalizeIndianPhone(raw: string): string | null {
  const cleaned = raw.trim().replace(/[\s()-]+/g, "");
  const match = cleaned.match(INDIAN_PHONE_REGEX);
  if (!match) return null;
  return `+91${match[1]}`;
}

export const utmSchema = z
  .object({
    utm_source: z.string().trim().max(150).optional(),
    utm_medium: z.string().trim().max(150).optional(),
    utm_campaign: z.string().trim().max(150).optional(),
    utm_term: z.string().trim().max(150).optional(),
    utm_content: z.string().trim().max(150).optional(),
  })
  .optional();

export const leadPayloadSchema = z.object({
  name: z
    .string()
    .trim()
    .min(2, "Please enter your name (at least 2 characters).")
    .max(120, "Name must be 120 characters or fewer."),
  phone: z
    .string()
    .trim()
    .refine((val) => normalizeIndianPhone(val) !== null, {
      message: "Please enter a valid 10-digit Indian WhatsApp or mobile number.",
    })
    .transform((val) => normalizeIndianPhone(val) as string),
  email: z
    .string()
    .trim()
    .max(160, "Email must be 160 characters or fewer.")
    .optional()
    .transform((val) => (val === "" ? undefined : val))
    .refine((val) => val === undefined || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(val), {
      message: "Please enter a valid email address.",
    }),
  businessName: z
    .string()
    .trim()
    .max(160, "Business name must be 160 characters or fewer.")
    .optional()
    .transform((val) => (val === "" ? undefined : val)),
  planInterest: z
    .string()
    .trim()
    .max(100, "Plan interest must be 100 characters or fewer.")
    .optional()
    .transform((val) => (val === "" ? undefined : val)),
  message: z
    .string()
    .trim()
    .max(2000, "Message must be 2000 characters or fewer.")
    .optional()
    .transform((val) => (val === "" ? undefined : val)),
  sourceRoute: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .default("/contact"),
  ctaAction: z
    .string()
    .trim()
    .max(80)
    .optional()
    .default("contact_form"),
  utm: utmSchema,
  /** Hidden honeypot field — must remain empty for legitimate submissions */
  website: z.string().optional(),
});

export type LeadInput = z.input<typeof leadPayloadSchema>;
export type ValidatedLead = z.output<typeof leadPayloadSchema>;

export type WebhookStatus = "pending" | "delivered" | "pending_retry";

export interface LeadRecord {
  leadId: string;
  name: string;
  phone: string;
  email: string | null;
  businessName: string | null;
  planInterest: string | null;
  message: string | null;
  sourceRoute: string;
  ctaAction: string;
  utm: Record<string, string>;
  webhook_status: WebhookStatus;
  webhook_attempts: number;
  webhook_delivered_at: string | null;
  webhook_last_error: string | null;
  payment_status: "none" | "verified";
  createdAt: string;
  updatedAt: string;
}

export interface LeadSubmissionResponse {
  success: true;
  leadId: string;
  referenceId: string;
  webhookStatus: WebhookStatus;
  message: string;
}
