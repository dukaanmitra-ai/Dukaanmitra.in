import { Auth, RecaptchaVerifier } from "firebase/auth";

export interface PendingOnboardingData {
  name?: string;
  phone?: string;
  shopName?: string;
}

const PENDING_ONBOARDING_KEY = "dm_pending_onboarding";

/**
 * Normalizes user input into a 10-digit Indian mobile number string (digits only).
 * Strips leading +91, 91 (when 12 digits), leading 0 (when 11 digits), spaces, and punctuation.
 */
export function normalizeIndianPhone(raw: string): string {
  const digits = raw.replace(/\D/g, "");
  if (digits.length === 12 && digits.startsWith("91")) {
    return digits.slice(2);
  }
  if (digits.length === 11 && digits.startsWith("0")) {
    return digits.slice(1);
  }
  return digits.slice(0, 10);
}

/**
 * Validates a 10-digit Indian mobile number (starts with 6-9).
 */
export function isValidIndianPhone(raw: string): boolean {
  const normalized = normalizeIndianPhone(raw);
  return /^[6-9]\d{9}$/.test(normalized);
}

/**
 * Converts a valid 10-digit Indian mobile number to E.164 format (+91XXXXXXXXXX).
 */
export function toE164IndianPhone(raw: string): string {
  const normalized = normalizeIndianPhone(raw);
  return `+91${normalized}`;
}

/**
 * Formats a 10-digit Indian phone number for display (e.g. "+91 98290 12345").
 */
export function formatIndianPhoneDisplay(raw: string): string {
  const normalized = normalizeIndianPhone(raw);
  if (normalized.length <= 5) {
    return `+91 ${normalized}`;
  }
  return `+91 ${normalized.slice(0, 5)} ${normalized.slice(5)}`;
}

/**
 * Maps Firebase Auth error codes to clear, actionable recovery messages.
 */
export function getFirebaseAuthErrorMessage(err: any): string {
  const code: string = err?.code || "";
  switch (code) {
    case "auth/invalid-phone-number":
      return "Please enter a valid 10-digit Indian mobile number (starting with 6–9).";
    case "auth/missing-phone-number":
      return "Please enter your 10-digit mobile number to receive an OTP.";
    case "auth/invalid-verification-code":
      return "Incorrect 6-digit OTP. Please check the SMS and try again.";
    case "auth/code-expired":
      return "This OTP has expired. Please tap 'Resend OTP' to get a new code.";
    case "auth/too-many-requests":
      return "Too many OTP attempts. Please wait a few minutes or sign in with Email or Google.";
    case "auth/quota-exceeded":
      return "SMS quota temporarily reached. Please try again shortly or sign in with Email or Google.";
    case "auth/captcha-check-failed":
      return "Verification check failed. Please refresh and try sending the OTP again.";
    case "auth/unauthorized-domain":
      return `This domain (${typeof window !== "undefined" ? window.location.hostname : "current host"}) is not authorized in Firebase. Use Try Demo Store or authorize the domain in Firebase Console.`;
    case "auth/popup-closed-by-user":
      return "Sign-in popup was closed before completing. Please try again.";
    case "auth/invalid-credential":
    case "auth/wrong-password":
    case "auth/user-not-found":
      return "Invalid email or password. Please check your credentials or use Forgot Password.";
    case "auth/email-already-in-use":
      return "An account with this email already exists. Switch to Sign In instead.";
    case "auth/weak-password":
      return "Password must be at least 6 characters long.";
    case "auth/invalid-email":
      return "Please enter a valid email address.";
    case "auth/operation-not-allowed":
      return "This sign-in method is currently disabled in Firebase. Please try another tab or contact support.";
    case "auth/network-request-failed":
      return "Network error. Please check your internet connection and try again.";
    default:
      return err?.message || "Authentication failed. Please try again.";
  }
}

/**
 * Safely clears an existing RecaptchaVerifier instance.
 */
export function clearRecaptchaVerifier(verifier: RecaptchaVerifier | null | undefined): void {
  if (!verifier) return;
  try {
    verifier.clear();
  } catch {
    // Ignore cleanup errors if container was already unmounted
  }
}

/**
 * Creates a fresh invisible RecaptchaVerifier attached to the given DOM container id.
 */
export function createInvisibleRecaptcha(auth: Auth, containerId: string): RecaptchaVerifier {
  return new RecaptchaVerifier(auth, containerId, {
    size: "invisible",
  });
}

/**
 * Persists pending onboarding fields from landing quick-start form through auth into ShopSetupWizard.
 */
export function savePendingOnboarding(data: PendingOnboardingData): void {
  if (typeof window === "undefined") return;
  try {
    const existing = loadPendingOnboarding();
    const merged: PendingOnboardingData = {
      name: data.name?.trim() || existing.name,
      phone: data.phone ? normalizeIndianPhone(data.phone) : existing.phone,
      shopName: data.shopName?.trim() || existing.shopName,
    };
    window.sessionStorage.setItem(PENDING_ONBOARDING_KEY, JSON.stringify(merged));
  } catch {
    // Ignore storage errors in restricted environments
  }
}

export function loadPendingOnboarding(): PendingOnboardingData {
  if (typeof window === "undefined") return {};
  try {
    const raw = window.sessionStorage.getItem(PENDING_ONBOARDING_KEY);
    if (!raw) return {};
    return JSON.parse(raw) as PendingOnboardingData;
  } catch {
    return {};
  }
}

export function clearPendingOnboarding(): void {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.removeItem(PENDING_ONBOARDING_KEY);
  } catch {
    // Ignore
  }
}
