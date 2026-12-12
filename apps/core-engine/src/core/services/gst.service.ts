/**
 * Deterministic Indian GST Calculator & Financial Year utilities.
 *
 * Shared across:
 *  - Synchronous POS checkout (`PosCheckoutService`)
 *  - WhatsApp Munim digital invoice slips (`WhatsAppMunimService`)
 *  - ONDC `select` / `confirm` quotes (`OndcService`)
 */

export interface GstLineInput {
  productId?: string;
  sku?: string;
  name: string;
  hsn?: string | null;
  quantity: number;
  unitPrice: number;
  taxRate: number; // GST percentage, e.g. 0, 5, 12, 18, 28
}

export interface GstLineBreakdown {
  productId?: string;
  sku?: string;
  name: string;
  hsn: string;
  quantity: number;
  unitPrice: number;
  taxRate: number;
  taxableValue: number;
  cgstRate: number;
  sgstRate: number;
  igstRate: number;
  cgstAmount: number;
  sgstAmount: number;
  igstAmount: number;
  taxAmount: number;
  lineTotal: number;
}

export interface GstSlabSummary {
  taxRate: number;
  taxableValue: number;
  cgstAmount: number;
  sgstAmount: number;
  igstAmount: number;
  taxAmount: number;
}

export interface GstHsnSummary {
  hsn: string;
  taxRate: number;
  quantity: number;
  taxableValue: number;
  cgstAmount: number;
  sgstAmount: number;
  igstAmount: number;
  taxAmount: number;
}

export interface GstCalculationOptions {
  storeGstin?: string | null;
  buyerGstin?: string | null;
  buyerStateCode?: string | null;
  isInterState?: boolean;
  /**
   * When true (default for retail POS MRP), unitPrice already includes GST
   * and taxableValue = lineTotal / (1 + taxRate / 100).
   * When false (e.g., ONDC / B2B ex-tax pricing), GST is added on top of unitPrice.
   */
  taxInclusive?: boolean;
}

export interface GstInvoiceBreakdown {
  isInterState: boolean;
  storeStateCode: string | null;
  buyerStateCode: string | null;
  items: GstLineBreakdown[];
  slabSummary: GstSlabSummary[];
  hsnSummary: GstHsnSummary[];
  subtotal: number; // total taxable value
  cgstAmount: number;
  sgstAmount: number;
  igstAmount: number;
  taxAmount: number;
  grandTotal: number;
}

export function round2(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

/**
 * Returns the Indian GST financial year string for a given date.
 * Financial year runs April 1 to March 31.
 * Example: Dec 2026 -> "FY26-27", Feb 2027 -> "FY26-27", Apr 2026 -> "FY26-27".
 */
export function getFinancialYear(date: Date = new Date()): string {
  const year = date.getFullYear();
  const month = date.getMonth(); // 0 = Jan, 3 = Apr
  const startYear = month >= 3 ? year : year - 1;
  const endYear = startYear + 1;
  const startShort = String(startYear % 100).padStart(2, '0');
  const endShort = String(endYear % 100).padStart(2, '0');
  return `FY${startShort}-${endShort}`;
}

export function formatInvoiceNumber(financialYear: string, sequence: number): string {
  return `${financialYear}/${String(sequence).padStart(4, '0')}`;
}

/**
 * Extracts the 2-digit Indian GST state code prefix from a GSTIN (e.g. "27AABCS1429B1Z5" -> "27").
 */
export function extractStateCodeFromGstin(gstin?: string | null): string | null {
  if (!gstin) return null;
  const trimmed = gstin.trim().toUpperCase();
  const match = trimmed.match(/^(\d{2})/);
  return match ? match[1] : null;
}

/**
 * Determines whether a transaction is inter-state (IGST) or intra-state (CGST + SGST).
 */
export function isInterStateSale(options: {
  storeGstin?: string | null;
  buyerGstin?: string | null;
  buyerStateCode?: string | null;
  isInterState?: boolean;
}): boolean {
  if (typeof options.isInterState === 'boolean') {
    return options.isInterState;
  }
  const storeState = extractStateCodeFromGstin(options.storeGstin);
  const buyerState =
    extractStateCodeFromGstin(options.buyerGstin) ||
    (options.buyerStateCode ? options.buyerStateCode.trim().slice(0, 2) : null);

  if (storeState && buyerState && /^\d{2}$/.test(buyerState)) {
    return storeState !== buyerState;
  }
  return false;
}

/**
 * Computes deterministic per-item, per-slab, and per-HSN GST breakdown.
 */
export function calculateGstBreakdown(
  inputs: GstLineInput[],
  options: GstCalculationOptions = {}
): GstInvoiceBreakdown {
  const taxInclusive = options.taxInclusive ?? true;
  const storeStateCode = extractStateCodeFromGstin(options.storeGstin);
  const buyerStateCode =
    extractStateCodeFromGstin(options.buyerGstin) ||
    (options.buyerStateCode ? options.buyerStateCode.trim().slice(0, 2) : null);
  const interState = isInterStateSale(options);

  const items: GstLineBreakdown[] = [];
  const slabMap = new Map<number, GstSlabSummary>();
  const hsnMap = new Map<string, GstHsnSummary>();

  let subtotal = 0;
  let totalCgst = 0;
  let totalSgst = 0;
  let totalIgst = 0;
  let totalTax = 0;
  let grandTotal = 0;

  for (const input of inputs) {
    const qty = Number(input.quantity);
    const unitPrice = Number(input.unitPrice);
    const taxRate = Math.max(0, Number(input.taxRate || 0));
    const hsn = input.hsn?.trim() || 'N/A';

    let taxableValue: number;
    let taxAmount: number;
    let lineTotal: number;

    if (taxInclusive) {
      lineTotal = round2(unitPrice * qty);
      if (taxRate === 0) {
        taxableValue = lineTotal;
        taxAmount = 0;
      } else {
        taxableValue = round2(lineTotal / (1 + taxRate / 100));
        taxAmount = round2(lineTotal - taxableValue);
      }
    } else {
      taxableValue = round2(unitPrice * qty);
      taxAmount = taxRate === 0 ? 0 : round2(taxableValue * (taxRate / 100));
      lineTotal = round2(taxableValue + taxAmount);
    }

    let cgstRate = 0;
    let sgstRate = 0;
    let igstRate = 0;
    let cgstAmount = 0;
    let sgstAmount = 0;
    let igstAmount = 0;

    if (interState) {
      igstRate = taxRate;
      igstAmount = taxAmount;
    } else {
      cgstRate = round2(taxRate / 2);
      sgstRate = round2(taxRate / 2);
      cgstAmount = round2(taxAmount / 2);
      // Ensure cgstAmount + sgstAmount === taxAmount with zero 1-paisa rounding drift
      sgstAmount = round2(taxAmount - cgstAmount);
    }

    const line: GstLineBreakdown = {
      productId: input.productId,
      sku: input.sku,
      name: input.name,
      hsn,
      quantity: qty,
      unitPrice,
      taxRate,
      taxableValue,
      cgstRate,
      sgstRate,
      igstRate,
      cgstAmount,
      sgstAmount,
      igstAmount,
      taxAmount,
      lineTotal,
    };

    items.push(line);

    subtotal = round2(subtotal + taxableValue);
    totalCgst = round2(totalCgst + cgstAmount);
    totalSgst = round2(totalSgst + sgstAmount);
    totalIgst = round2(totalIgst + igstAmount);
    totalTax = round2(totalTax + taxAmount);
    grandTotal = round2(grandTotal + lineTotal);

    const existingSlab = slabMap.get(taxRate);
    if (existingSlab) {
      existingSlab.taxableValue = round2(existingSlab.taxableValue + taxableValue);
      existingSlab.cgstAmount = round2(existingSlab.cgstAmount + cgstAmount);
      existingSlab.sgstAmount = round2(existingSlab.sgstAmount + sgstAmount);
      existingSlab.igstAmount = round2(existingSlab.igstAmount + igstAmount);
      existingSlab.taxAmount = round2(existingSlab.taxAmount + taxAmount);
    } else {
      slabMap.set(taxRate, {
        taxRate,
        taxableValue,
        cgstAmount,
        sgstAmount,
        igstAmount,
        taxAmount,
      });
    }

    const hsnKey = `${hsn}::${taxRate}`;
    const existingHsn = hsnMap.get(hsnKey);
    if (existingHsn) {
      existingHsn.quantity = round2(existingHsn.quantity + qty);
      existingHsn.taxableValue = round2(existingHsn.taxableValue + taxableValue);
      existingHsn.cgstAmount = round2(existingHsn.cgstAmount + cgstAmount);
      existingHsn.sgstAmount = round2(existingHsn.sgstAmount + sgstAmount);
      existingHsn.igstAmount = round2(existingHsn.igstAmount + igstAmount);
      existingHsn.taxAmount = round2(existingHsn.taxAmount + taxAmount);
    } else {
      hsnMap.set(hsnKey, {
        hsn,
        taxRate,
        quantity: qty,
        taxableValue,
        cgstAmount,
        sgstAmount,
        igstAmount,
        taxAmount,
      });
    }
  }

  const slabSummary = Array.from(slabMap.values()).sort((a, b) => a.taxRate - b.taxRate);
  const hsnSummary = Array.from(hsnMap.values()).sort((a, b) => a.hsn.localeCompare(b.hsn));

  return {
    isInterState: interState,
    storeStateCode,
    buyerStateCode,
    items,
    slabSummary,
    hsnSummary,
    subtotal,
    cgstAmount: totalCgst,
    sgstAmount: totalSgst,
    igstAmount: totalIgst,
    taxAmount: totalTax,
    grandTotal,
  };
}
