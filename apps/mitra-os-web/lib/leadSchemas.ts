import { z } from "zod";

const INDIAN_PHONE_REGEX = /^(?:\+?91[\s-]?)?[6-9]\d{9}$/;

export function normalizePhone(raw: string): string {
  const digits = raw.replace(/\D/g, "");
  if (digits.length === 10) {
    return `+91${digits}`;
  }
  if (digits.length === 12 && digits.startsWith("91")) {
    return `+${digits}`;
  }
  return raw.trim();
}

export const waitlistLeadSchema = z.object({
  fullName: z
    .string()
    .trim()
    .min(2, "Please enter your full name (at least 2 characters).")
    .max(100, "Full name must be under 100 characters."),
  phone: z
    .string()
    .trim()
    .refine((val) => INDIAN_PHONE_REGEX.test(val.replace(/\s+/g, "")), {
      message: "Please enter a valid 10-digit WhatsApp mobile number.",
    }),
  shopName: z
    .string()
    .trim()
    .min(2, "Please enter your shop name (at least 2 characters).")
    .max(120, "Shop name must be under 120 characters."),
});

export type WaitlistLeadInput = z.infer<typeof waitlistLeadSchema>;

export const contactInquirySchema = z.object({
  name: z
    .string()
    .trim()
    .min(2, "Please enter your name or shop name.")
    .max(120, "Name must be under 120 characters."),
  phone: z
    .string()
    .trim()
    .refine((val) => INDIAN_PHONE_REGEX.test(val.replace(/\s+/g, "")), {
      message: "Please enter a valid 10-digit WhatsApp mobile number.",
    }),
  message: z
    .string()
    .trim()
    .max(2000, "Message must be under 2000 characters.")
    .optional()
    .default(""),
});

export type ContactInquiryInput = z.infer<typeof contactInquirySchema>;

export const standeeOrderSchema = z.object({
  shopName: z
    .string()
    .trim()
    .min(2, "Shop display name is required.")
    .max(120, "Shop display name must be under 120 characters."),
  upiId: z
    .string()
    .trim()
    .min(3, "Please enter a valid UPI ID (e.g. shop@upi).")
    .max(100, "UPI ID must be under 100 characters.")
    .refine((val) => val.includes("@"), {
      message: "UPI ID must include '@' (e.g. shop@upi).",
    }),
  phone: z
    .string()
    .trim()
    .refine((val) => INDIAN_PHONE_REGEX.test(val.replace(/\s+/g, "")), {
      message: "Please enter a valid 10-digit WhatsApp number for delivery.",
    }),
  storeId: z.string().trim().max(128).optional().default("demo-mode"),
});

export type StandeeOrderInput = z.infer<typeof standeeOrderSchema>;
