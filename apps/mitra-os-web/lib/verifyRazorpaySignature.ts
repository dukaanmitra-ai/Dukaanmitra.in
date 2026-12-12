import crypto from "crypto";

export interface RazorpayVerificationPayload {
  razorpay_order_id?: unknown;
  razorpay_payment_id?: unknown;
  razorpay_signature?: unknown;
}

export type RazorpayVerificationResult =
  | {
      ok: true;
      status: 200;
      message: "Payment verified successfully";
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

  const { razorpay_order_id, razorpay_payment_id, razorpay_signature } =
    payload as RazorpayVerificationPayload;

  if (
    !isNonEmptyString(razorpay_order_id) ||
    !isNonEmptyString(razorpay_payment_id) ||
    !isNonEmptyString(razorpay_signature)
  ) {
    return {
      ok: false,
      status: 400,
      error: "Missing required fields",
    };
  }

  const expectedSignature = crypto
    .createHmac("sha256", trimmedSecret)
    .update(`${razorpay_order_id}|${razorpay_payment_id}`)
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

  return {
    ok: true,
    status: 200,
    message: "Payment verified successfully",
  };
}
