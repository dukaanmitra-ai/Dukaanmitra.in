import { describe, expect, it } from "vitest";
import {
  buildPdfFromJpegBytes,
  buildUpiPaymentUri,
  generateUpiQrDataUrl,
  isValidUpiId,
} from "../../lib/upiQr";

describe("UPI QR encoder and PDF standee helper", () => {
  it("validates UPI identifiers accurately", () => {
    expect(isValidUpiId("sharma.kirana@okaxis")).toBe(true);
    expect(isValidUpiId("shop@upi")).toBe(true);
    expect(isValidUpiId("not-a-upi-id")).toBe(false);
    expect(isValidUpiId("")).toBe(false);
    expect(isValidUpiId("bad@123")).toBe(false);
  });

  it("builds standard UPI intent URI with encoded parameters", () => {
    const uri = buildUpiPaymentUri("sharma@upi", "Sharma Kirana & Store");
    expect(uri).toBe("upi://pay?pa=sharma%40upi&pn=Sharma%20Kirana%20%26%20Store&cu=INR");
  });

  it("generates a real PNG data URL QR code for a valid UPI ID", async () => {
    const dataUrl = await generateUpiQrDataUrl("sharma@upi", "Sharma Kirana");
    expect(dataUrl.startsWith("data:image/png;base64,")).toBe(true);
    expect(dataUrl.length).toBeGreaterThan(200);
  });

  it("rejects invalid UPI ID when generating QR", async () => {
    await expect(generateUpiQrDataUrl("invalid", "Shop")).rejects.toThrow(/valid UPI ID/i);
  });

  it("builds a valid single-page PDF header and trailer around JPEG bytes", () => {
    const fakeJpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
    const pdfBytes = buildPdfFromJpegBytes(fakeJpeg, 900, 1260);
    const text = new TextDecoder().decode(pdfBytes);
    expect(text.startsWith("%PDF-1.4\n")).toBe(true);
    expect(text).toContain("/Subtype /Image");
    expect(text).toContain("/Filter /DCTDecode");
    expect(text.trimEnd().endsWith("%%EOF")).toBe(true);
  });
});
