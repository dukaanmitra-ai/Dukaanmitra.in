import crypto from "crypto";

export interface RazorpayVerificationPayload {
  razorpay_order_id?: unknown;
  razorpay_subscription_id?: unknown;
  razorpay_payment_id?: unknown;
  razorpay_signature?: unknown;
}

export type RazorpayVerificationResult =
  | {
      ok: true;
      status: 200;
      message: "Payment verified successfully" | "Subscription verified successfully";
      subscription_id?: string;
    }
  | {
      ok: false;
      status: 400 | 500;
      error: string;
    };

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

export function verifyRazorpaySignature(
  payload: unknown,
  secret: string | undefined
): RazorpayVerificationResult {
  const trimmedSecret = typeof secret === "string" ? secret.trim() : "";
  if (trimmedSecret.length === 0) {
    return {
      ok: false,
      status: 500,
      error: "Payment verification is not configured",
    };
  }

  if (!payload || typeof payload !== "object") {
    return {
      ok: false,
      status: 400,
      error: "Missing required fields",
    };
  }

  const {
    razorpay_order_id,
    razorpay_subscription_id,
    razorpay_payment_id,
    razorpay_signature,
  } = payload as RazorpayVerificationPayload;

  const hasSubId = razorpay_subscription_id !== undefined;
  const validSubId = isNonEmptyString(razorpay_subscription_id);
  const validOrderId = isNonEmptyString(razorpay_order_id);

  if (
    !isNonEmptyString(razorpay_payment_id) ||
    !isNonEmptyString(razorpay_signature) ||
    (hasSubId ? !validSubId : !validOrderId)
  ) {
    return {
      ok: false,
      status: 400,
      error: "Missing required fields",
    };
  }

  const signingPayload = validSubId
    ? `${razorpay_payment_id}|${razorpay_subscription_id}`
    : `${razorpay_order_id}|${razorpay_payment_id}`;

  const expectedSignature = crypto
    .createHmac("sha256", trimmedSecret)
    .update(signingPayload)
    .digest("hex");

  const expectedByteLength = Buffer.byteLength(expectedSignature, "utf8");
  const providedByteLength = Buffer.byteLength(razorpay_signature, "utf8");

  if (expectedByteLength !== providedByteLength) {
    return {
      ok: false,
      status: 400,
      error: "Invalid signature",
    };
  }

  const expectedBuffer = Buffer.from(expectedSignature, "utf8");
  const providedBuffer = Buffer.from(razorpay_signature, "utf8");

  if (!crypto.timingSafeEqual(expectedBuffer, providedBuffer)) {
    return {
      ok: false,
      status: 400,
      error: "Invalid signature",
    };
  }

  if (validSubId) {
    return {
      ok: true,
      status: 200,
      message: "Subscription verified successfully",
      subscription_id: razorpay_subscription_id,
    };
  }

  return {
    ok: true,
    status: 200,
    message: "Payment verified successfully",
  };
}
