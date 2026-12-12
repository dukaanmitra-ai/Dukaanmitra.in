import crypto from "crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { VercelRequest, VercelResponse } from "@vercel/node";
import { verifyRazorpaySignature } from "./verifyRazorpaySignature";
import verifyPaymentHandler from "../api/verify-payment";

function sign(orderId: string, paymentId: string, secret: string): string {
  return crypto
    .createHmac("sha256", secret)
    .update(`${orderId}|${paymentId}`)
    .digest("hex");
}

function createMockResponse() {
  const json = vi.fn();
  const status = vi.fn().mockReturnValue({ json });
  return {
    res: { status, json } as unknown as VercelResponse,
    status,
    json,
  };
}

describe("verifyRazorpaySignature", () => {
  const secret = "rzp_test_secret_1234567890";
  const orderId = "order_test_1";
  const paymentId = "pay_test_1";

  it("returns 500 when secret is unset, empty, or whitespace-only (even with empty-key forged HMAC)", () => {
    const forgedSignature = sign(orderId, paymentId, "");
    const payload = {
      razorpay_order_id: orderId,
      razorpay_payment_id: paymentId,
      razorpay_signature: forgedSignature,
    };

    for (const missingSecret of [undefined, "", "   \t\n  "]) {
      expect(verifyRazorpaySignature(payload, missingSecret)).toEqual({
        ok: false,
        status: 500,
        error: "Payment verification is not configured",
      });
    }
  });

  it("returns 200 when secret is configured and signature is valid", () => {
    const validSignature = sign(orderId, paymentId, secret);

    expect(
      verifyRazorpaySignature(
        {
          razorpay_order_id: orderId,
          razorpay_payment_id: paymentId,
          razorpay_signature: validSignature,
        },
        secret
      )
    ).toEqual({
      ok: true,
      status: 200,
      message: "Payment verified successfully",
    });
  });

  it("returns 400 for an invalid signature of the same length", () => {
    const validSignature = sign(orderId, paymentId, secret);
    const tamperedSignature =
      (validSignature[0] === "a" ? "b" : "a") + validSignature.slice(1);

    expect(
      verifyRazorpaySignature(
        {
          razorpay_order_id: orderId,
          razorpay_payment_id: paymentId,
          razorpay_signature: tamperedSignature,
        },
        secret
      )
    ).toEqual({
      ok: false,
      status: 400,
      error: "Invalid signature",
    });
  });

  it("returns 400 for wrong-length or multi-byte signatures without throwing RangeError", () => {
    const validSignature = sign(orderId, paymentId, secret);
    const multiByteSameCharLength = "é".repeat(validSignature.length);

    for (const badSig of ["short", `${validSignature}00`, multiByteSameCharLength]) {
      expect(
        verifyRazorpaySignature(
          {
            razorpay_order_id: orderId,
            razorpay_payment_id: paymentId,
            razorpay_signature: badSig,
          },
          secret
        )
      ).toEqual({
        ok: false,
        status: 400,
        error: "Invalid signature",
      });
    }
  });

  it("returns 400 for non-string or missing fields", () => {
    const validSignature = sign(orderId, paymentId, secret);

    const invalidPayloads: unknown[] = [
      null,
      undefined,
      "not-an-object",
      {},
      {
        razorpay_order_id: 12345,
        razorpay_payment_id: paymentId,
        razorpay_signature: validSignature,
      },
      {
        razorpay_order_id: orderId,
        razorpay_payment_id: { id: paymentId },
        razorpay_signature: validSignature,
      },
      {
        razorpay_order_id: orderId,
        razorpay_payment_id: paymentId,
        razorpay_signature: [validSignature],
      },
      {
        razorpay_order_id: "   ",
        razorpay_payment_id: paymentId,
        razorpay_signature: validSignature,
      },
    ];

    for (const payload of invalidPayloads) {
      expect(verifyRazorpaySignature(payload, secret)).toEqual({
        ok: false,
        status: 400,
        error: "Missing required fields",
      });
    }
  });
});

describe("api/verify-payment handler", () => {
  const originalSecret = process.env.RAZORPAY_KEY_SECRET;
  const orderId = "order_test_1";
  const paymentId = "pay_test_1";

  afterEach(() => {
    if (originalSecret === undefined) {
      delete process.env.RAZORPAY_KEY_SECRET;
    } else {
      process.env.RAZORPAY_KEY_SECRET = originalSecret;
    }
  });

  it("returns 405 for non-POST requests", () => {
    const { res, status, json } = createMockResponse();
    verifyPaymentHandler({ method: "GET" } as VercelRequest, res);

    expect(status).toHaveBeenCalledWith(405);
    expect(json).toHaveBeenCalledWith({ error: "Method not allowed" });
  });

  it("returns 500 when RAZORPAY_KEY_SECRET is unset", () => {
    delete process.env.RAZORPAY_KEY_SECRET;
    const { res, status, json } = createMockResponse();

    verifyPaymentHandler(
      {
        method: "POST",
        body: {
          razorpay_order_id: orderId,
          razorpay_payment_id: paymentId,
          razorpay_signature: sign(orderId, paymentId, ""),
        },
      } as VercelRequest,
      res
    );

    expect(status).toHaveBeenCalledWith(500);
    expect(json).toHaveBeenCalledWith({
      success: false,
      error: "Payment verification is not configured",
    });
  });

  it("returns 400 for invalid signature", () => {
    process.env.RAZORPAY_KEY_SECRET = "configured_secret";
    const { res, status, json } = createMockResponse();

    verifyPaymentHandler(
      {
        method: "POST",
        body: {
          razorpay_order_id: orderId,
          razorpay_payment_id: paymentId,
          razorpay_signature: "wrong_length_sig",
        },
      } as VercelRequest,
      res
    );

    expect(status).toHaveBeenCalledWith(400);
    expect(json).toHaveBeenCalledWith({
      success: false,
      error: "Invalid signature",
    });
  });

  it("returns 400 for non-string body fields", () => {
    process.env.RAZORPAY_KEY_SECRET = "configured_secret";
    const { res, status, json } = createMockResponse();

    verifyPaymentHandler(
      {
        method: "POST",
        body: {
          razorpay_order_id: { toString: () => orderId },
          razorpay_payment_id: paymentId,
          razorpay_signature: sign(orderId, paymentId, "configured_secret"),
        },
      } as VercelRequest,
      res
    );

    expect(status).toHaveBeenCalledWith(400);
    expect(json).toHaveBeenCalledWith({
      success: false,
      error: "Missing required fields",
    });
  });

  it("returns 200 for a valid signature when secret is configured", () => {
    process.env.RAZORPAY_KEY_SECRET = "configured_secret";
    const { res, status, json } = createMockResponse();

    verifyPaymentHandler(
      {
        method: "POST",
        body: {
          razorpay_order_id: orderId,
          razorpay_payment_id: paymentId,
          razorpay_signature: sign(orderId, paymentId, "configured_secret"),
        },
      } as VercelRequest,
      res
    );

    expect(status).toHaveBeenCalledWith(200);
    expect(json).toHaveBeenCalledWith({
      success: true,
      message: "Payment verified successfully",
    });
  });
});
