import QRCode from "qrcode";

const UPI_ID_REGEX = /^[a-zA-Z0-9._-]{2,256}@[a-zA-Z]{2,64}$/;

export function isValidUpiId(upiId: string): boolean {
  return UPI_ID_REGEX.test(upiId.trim());
}

export function buildUpiPaymentUri(upiId: string, shopName: string): string {
  const cleanUpi = upiId.trim();
  const cleanName = shopName.trim() || "DukaanMitra Merchant";
  return `upi://pay?pa=${encodeURIComponent(cleanUpi)}&pn=${encodeURIComponent(cleanName)}&cu=INR`;
}

export async function generateUpiQrDataUrl(
  upiId: string,
  shopName: string,
  width = 320,
): Promise<string> {
  if (!isValidUpiId(upiId)) {
    throw new Error("Please enter a valid UPI ID (e.g. yourshop@upi)");
  }
  const uri = buildUpiPaymentUri(upiId, shopName);
  return QRCode.toDataURL(uri, {
    width,
    margin: 2,
    errorCorrectionLevel: "M",
    color: {
      dark: "#0f172a",
      light: "#ffffff",
    },
  });
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = (err) => reject(err);
    img.src = src;
  });
}

/**
 * Renders a printable standee card onto an HTMLCanvasElement.
 */
export async function renderStandeeCanvas(
  upiId: string,
  shopName: string,
): Promise<HTMLCanvasElement> {
  const qrDataUrl = await generateUpiQrDataUrl(upiId, shopName, 440);
  const qrImage = await loadImage(qrDataUrl);

  const width = 900;
  const height = 1260;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;

  const ctx = canvas.getContext("2d");
  if (!ctx) {
    throw new Error("Unable to initialize 2D canvas context");
  }

  // Outer frame
  ctx.fillStyle = "#0f172a";
  ctx.fillRect(0, 0, width, height);

  // Inner indigo card
  ctx.fillStyle = "#4f46e5";
  ctx.fillRect(36, 36, width - 72, height - 72);

  // Header
  ctx.fillStyle = "#ffffff";
  ctx.textAlign = "center";
  ctx.font = "bold 64px sans-serif";
  ctx.fillText("DukaanMitra", width / 2, 155);

  ctx.fillStyle = "rgba(255, 255, 255, 0.85)";
  ctx.font = "bold 22px sans-serif";
  ctx.fillText("AAPKA DIGITAL MUNIM  •  SCAN & PAY WITH UPI", width / 2, 205);

  // White QR Container
  const qrBoxSize = 520;
  const qrBoxX = (width - qrBoxSize) / 2;
  const qrBoxY = 270;
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(qrBoxX, qrBoxY, qrBoxSize, qrBoxSize);

  ctx.drawImage(qrImage, qrBoxX + 40, qrBoxY + 40, qrBoxSize - 80, qrBoxSize - 80);

  // Shop name
  ctx.fillStyle = "#ffffff";
  ctx.font = "bold 46px sans-serif";
  const displayShop = (shopName.trim() || "DukaanMitra Merchant").slice(0, 32);
  ctx.fillText(displayShop, width / 2, 885);

  // UPI ID pill
  ctx.fillStyle = "rgba(30, 27, 75, 0.65)";
  ctx.fillRect(150, 930, width - 300, 76);

  ctx.fillStyle = "#ffffff";
  ctx.font = "bold 30px monospace";
  ctx.fillText(upiId.trim(), width / 2, 978);

  // Footer
  ctx.fillStyle = "rgba(255, 255, 255, 0.8)";
  ctx.font = "600 24px sans-serif";
  ctx.fillText("Works with GPay • PhonePe • Paytm • BHIM UPI", width / 2, 1110);

  return canvas;
}

/**
 * Wraps a JPEG byte array into a valid, self-contained single-page PDF document.
 */
export function buildPdfFromJpegBytes(
  jpegBytes: Uint8Array,
  imageWidth: number,
  imageHeight: number,
): Uint8Array {
  const pageWidth = 595; // A4 width in pt
  const pageHeight = 842; // A4 height in pt
  const margin = 36;
  const maxW = pageWidth - margin * 2;
  const maxH = pageHeight - margin * 2;
  const scale = Math.min(maxW / imageWidth, maxH / imageHeight);
  const drawW = Math.round(imageWidth * scale);
  const drawH = Math.round(imageHeight * scale);
  const drawX = Math.round((pageWidth - drawW) / 2);
  const drawY = Math.round((pageHeight - drawH) / 2);

  const encoder = new TextEncoder();
  const chunks: Uint8Array[] = [];
  const offsets: number[] = [];
  let length = 0;

  const pushStr = (str: string) => {
    const bytes = encoder.encode(str);
    chunks.push(bytes);
    length += bytes.length;
  };

  const pushBytes = (bytes: Uint8Array) => {
    chunks.push(bytes);
    length += bytes.length;
  };

  const startObj = (id: number) => {
    offsets[id] = length;
    pushStr(`${id} 0 obj\n`);
  };

  pushStr("%PDF-1.4\n");

  // 1: Catalog
  startObj(1);
  pushStr("<< /Type /Catalog /Pages 2 0 R >>\nendobj\n");

  // 2: Pages
  startObj(2);
  pushStr("<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n");

  // 3: Page
  startObj(3);
  pushStr(
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pageWidth} ${pageHeight}] /Resources << /XObject << /Im0 4 0 R >> >> /Contents 5 0 R >>\nendobj\n`,
  );

  // 4: Image XObject
  startObj(4);
  pushStr(
    `<< /Type /XObject /Subtype /Image /Width ${imageWidth} /Height ${imageHeight} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpegBytes.length} >>\nstream\n`,
  );
  pushBytes(jpegBytes);
  pushStr("\nendstream\nendobj\n");

  // 5: Content stream
  const contentStream = `q\n${drawW} 0 0 ${drawH} ${drawX} ${drawY} cm\n/Im0 Do\nQ\n`;
  startObj(5);
  pushStr(`<< /Length ${contentStream.length} >>\nstream\n${contentStream}endstream\nendobj\n`);

  // xref
  const xrefOffset = length;
  pushStr("xref\n0 6\n0000000000 65535 f \n");
  for (let i = 1; i <= 5; i++) {
    pushStr(`${String(offsets[i]).padStart(10, "0")} 00000 n \n`);
  }

  pushStr(`trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`);

  const result = new Uint8Array(length);
  let pos = 0;
  for (const chunk of chunks) {
    result.set(chunk, pos);
    pos += chunk.length;
  }
  return result;
}

function dataUrlToUint8Array(dataUrl: string): Uint8Array {
  const base64 = dataUrl.split(",")[1] || "";
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export async function exportStandeePdf(
  upiId: string,
  shopName: string,
): Promise<Blob> {
  const canvas = await renderStandeeCanvas(upiId, shopName);
  const jpegDataUrl = canvas.toDataURL("image/jpeg", 0.92);
  const jpegBytes = dataUrlToUint8Array(jpegDataUrl);
  const pdfBytes = buildPdfFromJpegBytes(jpegBytes, canvas.width, canvas.height);
  return new Blob([pdfBytes], { type: "application/pdf" });
}

export async function exportStandeePng(
  upiId: string,
  shopName: string,
): Promise<string> {
  const canvas = await renderStandeeCanvas(upiId, shopName);
  return canvas.toDataURL("image/png");
}
