/**
 * Pure TypeScript A4 GST Tax Invoice PDF (PDF 1.4) generator.
 *
 * Generates a standards-compliant A4 (595.28 x 841.89 pt) PDF buffer with zero
 * native binary dependencies, containing store details, GSTIN, sequential
 * financial-year invoice number, itemized HSN/GST breakdown, CGST/SGST or IGST
 * totals, and grand total.
 */

import { GstLineBreakdown, GstSlabSummary } from './gst.service';

export interface GstInvoicePdfInput {
  invoiceNumber: string;
  date: Date | string;
  storeName: string;
  storeGstin?: string | null;
  storeAddress?: string | null;
  storePhone?: string | null;
  customerName?: string | null;
  customerPhone?: string | null;
  customerGstin?: string | null;
  isInterState: boolean;
  paymentMode: string;
  items: Array<
    Pick<
      GstLineBreakdown,
      'name' | 'hsn' | 'quantity' | 'unitPrice' | 'taxRate' | 'taxableValue' | 'cgstAmount' | 'sgstAmount' | 'igstAmount' | 'lineTotal'
    >
  >;
  slabSummary?: GstSlabSummary[];
  subtotal: number;
  cgstAmount: number;
  sgstAmount: number;
  igstAmount: number;
  taxAmount: number;
  grandTotal: number;
}

function escapePdfText(text: string): string {
  // Replace non-ASCII characters (like ₹) with ASCII "Rs." for standard Helvetica WinAnsiEncoding
  const ascii = text
    .replace(/₹/g, 'Rs.')
    .replace(/[^\x20-\x7E]/g, ' ');
  return ascii
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)');
}

function truncate(text: string, maxLen: number): string {
  if (text.length <= maxLen) return text;
  return text.slice(0, maxLen - 2) + '..';
}

function fmtMoney(n: number): string {
  return `Rs.${Number(n || 0).toFixed(2)}`;
}

export function generateGstInvoicePdfBuffer(invoice: GstInvoicePdfInput): Buffer {
  const dateObj = invoice.date instanceof Date ? invoice.date : new Date(invoice.date);
  const dateStr = isNaN(dateObj.getTime())
    ? String(invoice.date)
    : dateObj.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });

  const commands: string[] = [];

  const drawText = (x: number, y: number, text: string, size = 10, bold = false) => {
    const font = bold ? '/F2' : '/F1';
    commands.push(`BT ${font} ${size} Tf 1 0 0 1 ${x.toFixed(2)} ${y.toFixed(2)} Tm (${escapePdfText(text)}) Tj ET`);
  };

  const drawLine = (x1: number, y1: number, x2: number, y2: number, width = 0.6) => {
    commands.push(`${width} w ${x1.toFixed(2)} ${y1.toFixed(2)} m ${x2.toFixed(2)} ${y2.toFixed(2)} l S`);
  };

  const drawRectFill = (x: number, y: number, w: number, h: number, r: number, g: number, b: number) => {
    commands.push(`q ${r} ${g} ${b} rg ${x.toFixed(2)} ${y.toFixed(2)} ${w.toFixed(2)} ${h.toFixed(2)} re f Q`);
  };

  // Page dimensions: A4 595.28 x 841.89 pt
  const left = 40;
  const right = 555;
  let y = 795;

  // Header Banner
  drawRectFill(left, y - 14, right - left, 42, 0.94, 0.95, 1.0);
  drawText(left + 12, y + 10, invoice.storeName.toUpperCase(), 15, true);
  drawText(right - 135, y + 10, 'GST TAX INVOICE', 13, true);
  drawText(left + 12, y - 5, invoice.storeGstin ? `GSTIN: ${invoice.storeGstin}` : 'GSTIN: Unregistered / Retail', 9, false);
  drawText(right - 135, y - 5, `Invoice #: ${invoice.invoiceNumber}`, 9, true);

  y -= 34;

  // Store & Invoice metadata row
  if (invoice.storeAddress) {
    drawText(left, y, `Address: ${truncate(invoice.storeAddress, 60)}`, 9, false);
  }
  drawText(right - 170, y, `Date: ${dateStr}`, 9, false);
  y -= 14;

  if (invoice.storePhone) {
    drawText(left, y, `Phone: ${invoice.storePhone}`, 9, false);
  }
  drawText(right - 170, y, `Payment Mode: ${invoice.paymentMode.toUpperCase()}`, 9, true);
  y -= 14;

  // Customer block
  const buyerLabel = invoice.customerName
    ? `${invoice.customerName}${invoice.customerPhone ? ` (${invoice.customerPhone})` : ''}`
    : invoice.customerPhone
      ? `Customer (${invoice.customerPhone})`
      : 'Walk-in Cash Customer';
  drawText(left, y, `Billed To: ${truncate(buyerLabel, 55)}`, 9, true);
  drawText(
    right - 170,
    y,
    `Supply Type: ${invoice.isInterState ? 'Inter-State (IGST)' : 'Intra-State (CGST+SGST)'}`,
    9,
    false
  );
  y -= 14;

  if (invoice.customerGstin) {
    drawText(left, y, `Buyer GSTIN: ${invoice.customerGstin}`, 9, false);
    y -= 14;
  }

  y -= 6;
  drawLine(left, y, right, y, 1.0);
  y -= 16;

  // Table Header
  drawRectFill(left, y - 5, right - left, 18, 0.92, 0.93, 0.97);
  drawText(left + 4, y, 'Item Description', 8.5, true);
  drawText(left + 185, y, 'HSN', 8.5, true);
  drawText(left + 235, y, 'Qty', 8.5, true);
  drawText(left + 270, y, 'Rate', 8.5, true);
  drawText(left + 325, y, 'Taxable', 8.5, true);
  drawText(left + 385, y, 'GST%', 8.5, true);
  drawText(left + 425, y, 'Tax', 8.5, true);
  drawText(left + 475, y, 'Total', 8.5, true);

  y -= 18;
  drawLine(left, y + 10, right, y + 10, 0.5);

  // Line Items
  for (const item of invoice.items) {
    if (y < 140) break; // keep single-page A4 safe
    const itemTax = (item.cgstAmount || 0) + (item.sgstAmount || 0) + (item.igstAmount || 0);
    drawText(left + 4, y, truncate(item.name, 30), 8.5, false);
    drawText(left + 185, y, truncate(item.hsn || 'N/A', 8), 8.5, false);
    drawText(left + 235, y, String(item.quantity), 8.5, false);
    drawText(left + 270, y, fmtMoney(item.unitPrice), 8.5, false);
    drawText(left + 325, y, fmtMoney(item.taxableValue), 8.5, false);
    drawText(left + 385, y, `${item.taxRate}%`, 8.5, false);
    drawText(left + 425, y, fmtMoney(itemTax), 8.5, false);
    drawText(left + 475, y, fmtMoney(item.lineTotal), 8.5, true);
    y -= 15;
    drawLine(left, y + 10, right, y + 10, 0.25);
  }

  y -= 8;

  // Tax Slab Summary (if provided)
  if (invoice.slabSummary && invoice.slabSummary.length > 0 && y > 160) {
    drawText(left, y, 'GST Slab Summary', 9, true);
    y -= 14;
    for (const slab of invoice.slabSummary) {
      const slabDetail = invoice.isInterState
        ? `GST ${slab.taxRate}% | Taxable: ${fmtMoney(slab.taxableValue)} | IGST: ${fmtMoney(slab.igstAmount)}`
        : `GST ${slab.taxRate}% | Taxable: ${fmtMoney(slab.taxableValue)} | CGST: ${fmtMoney(slab.cgstAmount)} | SGST: ${fmtMoney(slab.sgstAmount)}`;
      drawText(left + 4, y, slabDetail, 8, false);
      y -= 12;
    }
    y -= 8;
  }

  // Totals Box on right
  const boxX = 340;
  drawLine(boxX, y + 8, right, y + 8, 0.8);
  drawText(boxX + 4, y - 6, 'Taxable Value:', 9, false);
  drawText(right - 85, y - 6, fmtMoney(invoice.subtotal), 9, false);
  y -= 15;

  if (invoice.isInterState) {
    drawText(boxX + 4, y - 6, 'IGST:', 9, false);
    drawText(right - 85, y - 6, fmtMoney(invoice.igstAmount), 9, false);
    y -= 15;
  } else {
    drawText(boxX + 4, y - 6, 'CGST:', 9, false);
    drawText(right - 85, y - 6, fmtMoney(invoice.cgstAmount), 9, false);
    y -= 15;
    drawText(boxX + 4, y - 6, 'SGST:', 9, false);
    drawText(right - 85, y - 6, fmtMoney(invoice.sgstAmount), 9, false);
    y -= 15;
  }

  drawRectFill(boxX, y - 14, right - boxX, 22, 0.94, 0.95, 1.0);
  drawText(boxX + 6, y - 6, 'GRAND TOTAL:', 11, true);
  drawText(right - 85, y - 6, fmtMoney(invoice.grandTotal), 11, true);

  // Footer
  drawLine(left, 65, right, 65, 0.5);
  drawText(left, 50, 'Generated by DukaanMitra Digital Munim — Computer-generated GST Tax Invoice', 8, false);
  drawText(right - 120, 50, `Ref: ${invoice.invoiceNumber}`, 8, false);

  const streamContent = commands.join('\n');
  const streamByteLength = Buffer.byteLength(streamContent, 'utf8');

  // Assemble PDF 1.4 objects
  const objects: string[] = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595.28 841.89] /Resources << /Font << /F1 4 0 R /F2 5 0 R >> >> /Contents 6 0 R >>\nendobj\n',
    '4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n',
    '5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>\nendobj\n',
    `6 0 obj\n<< /Length ${streamByteLength} >>\nstream\n${streamContent}\nendstream\nendobj\n`,
  ];

  const header = '%PDF-1.4\n';
  let body = header;
  const offsets: number[] = [0]; // object 0 is free

  for (const obj of objects) {
    offsets.push(Buffer.byteLength(body, 'utf8'));
    body += obj;
  }

  const xrefOffset = Buffer.byteLength(body, 'utf8');
  let xref = `xref\n0 ${objects.length + 1}\n`;
  xref += '0000000000 65535 f \n';
  for (let i = 1; i < offsets.length; i++) {
    xref += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }

  const trailer = `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;

  return Buffer.from(body + xref + trailer, 'utf8');
}
