export interface ReminderMessageParams {
  customerName: string;
  storeName: string;
  balance: number;
  upiVpa: string;
}

export interface DispatchReminderParams {
  phone: string;
  message: string;
  openWaBaseUrl?: string;
  openWaActive?: boolean;
  session?: string;
}

export interface DispatchReminderResult {
  channel: "openwa" | "wa.me";
  url?: string;
  success: boolean;
}

/**
 * Normalizes an Indian mobile number to digits-only format with 91 country code.
 * e.g. "9876543210" -> "919876543210", "+91 98765-43210" -> "919876543210"
 */
export function normalizeIndianPhone(phone: string): string {
  const digits = (phone || "").replace(/\D/g, "");
  if (digits.length === 10) {
    return `91${digits}`;
  }
  if (digits.length === 11 && digits.startsWith("0")) {
    return `91${digits.slice(1)}`;
  }
  return digits;
}

/**
 * Builds a standard UPI deep-link for instant Udhaar repayment.
 */
export function buildUpiPaymentLink(
  upiVpa: string,
  storeName: string,
  amount: number,
): string {
  const cleanVpa = (upiVpa || "shop@upi").trim();
  const cleanAmount = Math.max(0, Number(amount) || 0);
  const cleanStore = (storeName || "DukaanMitra Store")
    .replace(/\s*\(Live Demo\)\s*/i, "")
    .trim();
  return `upi://pay?pa=${encodeURIComponent(cleanVpa)}&pn=${encodeURIComponent(cleanStore)}&am=${cleanAmount}&cu=INR`;
}

/**
 * Formats a respectful Hinglish Udhaar payment reminder with unpaid balance and UPI link.
 */
export function buildHinglishReminderMessage({
  customerName,
  storeName,
  balance,
  upiVpa,
}: ReminderMessageParams): string {
  const cleanStore = (storeName || "DukaanMitra Store")
    .replace(/\s*\(Live Demo\)\s*/i, "")
    .trim();
  const formattedBalance = Math.max(0, Number(balance) || 0).toLocaleString(
    "en-IN",
  );
  const upiLink = buildUpiPaymentLink(upiVpa, cleanStore, balance);
  return `Namaste ${customerName} ji! ${cleanStore} par aapka ₹${formattedBalance} ka udhaar baaki hai. Neeche diye UPI link se turant bhugtan karein: ${upiLink}`;
}

/**
 * Builds a zero-cost wa.me deep-link prefilled with the reminder message.
 */
export function buildWaMeLink(phone: string, message: string): string {
  const normalized = normalizeIndianPhone(phone);
  return `https://wa.me/${normalized}?text=${encodeURIComponent(message)}`;
}

/**
 * Checks whether the OpenWA gateway session is currently CONNECTED.
 */
export async function checkOpenWaActive(
  openWaBaseUrl?: string,
  session = "default",
): Promise<boolean> {
  if (!openWaBaseUrl) return false;
  try {
    const base = openWaBaseUrl.replace(/\/+$/, "");
    const res = await fetch(
      `${base}/whatsapp/openwa/status?session=${encodeURIComponent(session)}`,
    );
    if (!res.ok) return false;
    const data = await res.json();
    return data?.status === "CONNECTED" && !data?.mock;
  } catch {
    return false;
  }
}

/**
 * Dispatches a WhatsApp reminder either via OpenWA (when active) or via wa.me deep-link.
 */
export async function dispatchWhatsAppReminder({
  phone,
  message,
  openWaBaseUrl,
  openWaActive = false,
  session = "default",
}: DispatchReminderParams): Promise<DispatchReminderResult> {
  const normalizedPhone = normalizeIndianPhone(phone);

  if (openWaActive && openWaBaseUrl) {
    try {
      const base = openWaBaseUrl.replace(/\/+$/, "");
      const res = await fetch(`${base}/whatsapp/openwa/send`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          to: normalizedPhone,
          message,
          session,
        }),
      });
      if (res.ok) {
        const data = await res.json();
        if (data?.success) {
          return { channel: "openwa", success: true };
        }
      }
    } catch {
      // Fall back to wa.me deep-link if OpenWA dispatch fails
    }
  }

  const url = buildWaMeLink(normalizedPhone, message);
  if (typeof window !== "undefined" && typeof window.open === "function") {
    window.open(url, "_blank", "noopener,noreferrer");
  }
  return { channel: "wa.me", url, success: true };
}
