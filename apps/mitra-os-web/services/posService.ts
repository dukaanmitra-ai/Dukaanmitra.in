/**
 * POS & Inventory API client for DukaanMitra MitraOS Web.
 *
 * Connects to core-engine endpoints:
 *  - GET  /api/stores/:storeId/inventory
 *  - POST /api/stores/:storeId/pos/checkout
 *  - GET  /api/stores/:storeId/invoices/next-number
 *  - GET  /api/invoices/:id/pdf
 *  - POST /api/inventory/intent
 *
 * Gracefully falls back to realistic demo catalog & local checkout when
 * `storeId === "demo-mode"` or `"sharma-kirana-demo"`, or when core-engine
 * is unreachable.
 */

export interface InventoryProduct {
  id: string;
  storeId: string;
  sku: string;
  name: string;
  hsn: string | null;
  category: string | null;
  unit: string;
  costPrice: number;
  sellPrice: number;
  taxRate: number;
  currentStock: number;
  lowStockAlert: number;
  barcode?: string | null;
  isService?: boolean;
}

export interface CartItem {
  product: InventoryProduct;
  quantity: number;
}

export interface PosGstLine {
  productId: string;
  sku: string;
  name: string;
  hsn: string;
  quantity: number;
  unitPrice: number;
  taxRate: number;
  taxableValue: number;
  cgstAmount: number;
  sgstAmount: number;
  igstAmount: number;
  taxAmount: number;
  lineTotal: number;
}

export interface PosGstSlab {
  taxRate: number;
  taxableValue: number;
  cgstAmount: number;
  sgstAmount: number;
  igstAmount: number;
  taxAmount: number;
}

export interface PosGstBreakdown {
  isInterState: boolean;
  items: PosGstLine[];
  slabSummary: PosGstSlab[];
  subtotal: number;
  cgstAmount: number;
  sgstAmount: number;
  igstAmount: number;
  taxAmount: number;
  grandTotal: number;
}

export interface CompletedInvoice {
  id: string;
  invoiceNumber: string;
  createdAt: string;
  storeName: string;
  storeGstin?: string | null;
  customerName?: string | null;
  customerPhone?: string | null;
  customerGstin?: string | null;
  paymentMode: "CASH" | "UPI" | "UDHAAR";
  isInterState: boolean;
  gst: PosGstBreakdown;
  pdfUrl: string;
  whatsappSlip: string;
  isDemo?: boolean;
}

export interface PosCheckoutPayload {
  items: Array<{ productId: string; sku: string; quantity: number; unitPrice: number }>;
  paymentMode: "CASH" | "UPI" | "UDHAAR";
  customerPhone?: string;
  customerName?: string;
  customerGstin?: string;
  isInterState?: boolean;
}

const DEFAULT_API_BASE =
  (typeof import.meta !== "undefined" && (import.meta as any).env?.VITE_CORE_ENGINE_URL) ||
  "http://localhost:3000/api";

export const DEMO_STORE_GSTIN = "27AABCS1429B1Z5";

export const DEMO_INVENTORY: InventoryProduct[] = [
  {
    id: "demo_amul_gold",
    storeId: "demo-mode",
    sku: "AMUL-GOLD-500",
    name: "Amul Gold 500ml",
    hsn: "0401",
    category: "Dairy",
    unit: "pcs",
    costPrice: 30,
    sellPrice: 34,
    taxRate: 0,
    currentStock: 18,
    lowStockAlert: 5,
  },
  {
    id: "demo_tata_salt",
    storeId: "demo-mode",
    sku: "TATA-SALT-1KG",
    name: "Tata Salt 1kg",
    hsn: "2501",
    category: "Staples",
    unit: "pcs",
    costPrice: 22,
    sellPrice: 28,
    taxRate: 0,
    currentStock: 3,
    lowStockAlert: 5,
  },
  {
    id: "demo_britannia_marie",
    storeId: "demo-mode",
    sku: "BRIT-MARIE-200",
    name: "Britannia Marie Gold",
    hsn: "1905",
    category: "Snacks",
    unit: "pcs",
    costPrice: 28,
    sellPrice: 35,
    taxRate: 18,
    currentStock: 24,
    lowStockAlert: 6,
  },
  {
    id: "demo_fortune_oil",
    storeId: "demo-mode",
    sku: "FORT-OIL-1L",
    name: "Fortune Mustard Oil 1L",
    hsn: "1514",
    category: "Staples",
    unit: "pcs",
    costPrice: 142,
    sellPrice: 165,
    taxRate: 5,
    currentStock: 14,
    lowStockAlert: 5,
  },
  {
    id: "demo_aashirvaad_atta",
    storeId: "demo-mode",
    sku: "AASH-ATTA-10KG",
    name: "Aashirvaad Atta 10kg",
    hsn: "1101",
    category: "Staples",
    unit: "pcs",
    costPrice: 410,
    sellPrice: 460,
    taxRate: 5,
    currentStock: 9,
    lowStockAlert: 4,
  },
  {
    id: "demo_surf_excel",
    storeId: "demo-mode",
    sku: "SURF-EXCEL-1KG",
    name: "Surf Excel 1kg",
    hsn: "3402",
    category: "Staples",
    unit: "pcs",
    costPrice: 185,
    sellPrice: 215,
    taxRate: 18,
    currentStock: 11,
    lowStockAlert: 5,
  },
];

export function isDemoStore(storeId: string): boolean {
  return !storeId || storeId === "demo-mode" || storeId === "sharma-kirana-demo";
}

function round2(val: number): number {
  return Math.round((val + Number.EPSILON) * 100) / 100;
}

export function getClientFinancialYear(date: Date = new Date()): string {
  const year = date.getFullYear();
  const month = date.getMonth();
  const startYear = month >= 3 ? year : year - 1;
  const endYear = startYear + 1;
  return `FY${String(startYear % 100).padStart(2, "0")}-${String(endYear % 100).padStart(2, "0")}`;
}

export function calculatePosGst(
  cart: CartItem[],
  options: { storeGstin?: string | null; buyerGstin?: string | null; isInterState?: boolean } = {}
): PosGstBreakdown {
  const storeState = options.storeGstin?.trim().slice(0, 2);
  const buyerState = options.buyerGstin?.trim().slice(0, 2);
  const isInterState =
    typeof options.isInterState === "boolean"
      ? options.isInterState
      : Boolean(storeState && buyerState && /^\d{2}$/.test(buyerState) && storeState !== buyerState);

  const items: PosGstLine[] = [];
  const slabMap = new Map<number, PosGstSlab>();

  let subtotal = 0;
  let cgstAmount = 0;
  let sgstAmount = 0;
  let igstAmount = 0;
  let taxAmount = 0;
  let grandTotal = 0;

  for (const entry of cart) {
    const { product, quantity } = entry;
    const taxRate = Math.max(0, Number(product.taxRate || 0));
    const lineTotal = round2(product.sellPrice * quantity);
    const taxableValue = taxRate === 0 ? lineTotal : round2(lineTotal / (1 + taxRate / 100));
    const lineTax = round2(lineTotal - taxableValue);

    const lineCgst = isInterState ? 0 : round2(lineTax / 2);
    const lineSgst = isInterState ? 0 : round2(lineTax - lineCgst);
    const lineIgst = isInterState ? lineTax : 0;

    items.push({
      productId: product.id,
      sku: product.sku,
      name: product.name,
      hsn: product.hsn || "N/A",
      quantity,
      unitPrice: product.sellPrice,
      taxRate,
      taxableValue,
      cgstAmount: lineCgst,
      sgstAmount: lineSgst,
      igstAmount: lineIgst,
      taxAmount: lineTax,
      lineTotal,
    });

    subtotal = round2(subtotal + taxableValue);
    cgstAmount = round2(cgstAmount + lineCgst);
    sgstAmount = round2(sgstAmount + lineSgst);
    igstAmount = round2(igstAmount + lineIgst);
    taxAmount = round2(taxAmount + lineTax);
    grandTotal = round2(grandTotal + lineTotal);

    const existing = slabMap.get(taxRate);
    if (existing) {
      existing.taxableValue = round2(existing.taxableValue + taxableValue);
      existing.cgstAmount = round2(existing.cgstAmount + lineCgst);
      existing.sgstAmount = round2(existing.sgstAmount + lineSgst);
      existing.igstAmount = round2(existing.igstAmount + lineIgst);
      existing.taxAmount = round2(existing.taxAmount + lineTax);
    } else {
      slabMap.set(taxRate, {
        taxRate,
        taxableValue,
        cgstAmount: lineCgst,
        sgstAmount: lineSgst,
        igstAmount: lineIgst,
        taxAmount: lineTax,
      });
    }
  }

  return {
    isInterState,
    items,
    slabSummary: Array.from(slabMap.values()).sort((a, b) => a.taxRate - b.taxRate),
    subtotal,
    cgstAmount,
    sgstAmount,
    igstAmount,
    taxAmount,
    grandTotal,
  };
}

export async function fetchStoreInventory(storeId: string): Promise<{
  products: InventoryProduct[];
  isOfflineFallback: boolean;
}> {
  if (isDemoStore(storeId)) {
    return { products: DEMO_INVENTORY.map((p) => ({ ...p })), isOfflineFallback: true };
  }

  try {
    const res = await fetch(`${DEFAULT_API_BASE}/stores/${encodeURIComponent(storeId)}/inventory`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    if (data?.success && Array.isArray(data.inventory)) {
      return { products: data.inventory, isOfflineFallback: false };
    }
    throw new Error("Invalid inventory payload");
  } catch {
    return { products: DEMO_INVENTORY.map((p) => ({ ...p })), isOfflineFallback: true };
  }
}

export async function fetchNextInvoiceNumber(storeId: string): Promise<string> {
  const fy = getClientFinancialYear();
  if (isDemoStore(storeId)) {
    return `${fy}/0042`;
  }
  try {
    const res = await fetch(
      `${DEFAULT_API_BASE}/stores/${encodeURIComponent(storeId)}/invoices/next-number`
    );
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    if (data?.success && data.nextInvoiceNumber) {
      return data.nextInvoiceNumber;
    }
  } catch {
    // fallback
  }
  return `${fy}/0001`;
}

export function buildDemoPdfBlobUrl(invoice: CompletedInvoice): string {
  const escapePdf = (t: string) =>
    t
      .replace(/₹/g, "Rs.")
      .replace(/[^\x20-\x7E]/g, " ")
      .replace(/\\/g, "\\\\")
      .replace(/\(/g, "\\(")
      .replace(/\)/g, "\\)");

  const cmds: string[] = [];
  const text = (x: number, y: number, str: string, size = 10, bold = false) => {
    cmds.push(`BT ${bold ? "/F2" : "/F1"} ${size} Tf 1 0 0 1 ${x} ${y} Tm (${escapePdf(str)}) Tj ET`);
  };

  let y = 790;
  text(40, y, `${invoice.storeName.toUpperCase()} - GST TAX INVOICE`, 14, true);
  y -= 18;
  text(40, y, `GSTIN: ${invoice.storeGstin || DEMO_STORE_GSTIN}   |   Invoice #: ${invoice.invoiceNumber}`, 10);
  y -= 16;
  text(40, y, `Date: ${new Date(invoice.createdAt).toLocaleDateString("en-IN")}   |   Mode: ${invoice.paymentMode}`, 10);
  y -= 24;
  text(40, y, "Item | HSN | Qty | Rate | GST% | Total", 9, true);
  y -= 16;
  for (const item of invoice.gst.items) {
    text(
      40,
      y,
      `${item.name} | HSN ${item.hsn} | x${item.quantity} | Rs.${item.unitPrice} | ${item.taxRate}% | Rs.${item.lineTotal.toFixed(2)}`,
      9
    );
    y -= 14;
  }
  y -= 12;
  text(40, y, `Taxable Value: Rs.${invoice.gst.subtotal.toFixed(2)}`, 10);
  y -= 14;
  if (invoice.isInterState) {
    text(40, y, `IGST: Rs.${invoice.gst.igstAmount.toFixed(2)}`, 10);
    y -= 14;
  } else {
    text(40, y, `CGST: Rs.${invoice.gst.cgstAmount.toFixed(2)}   |   SGST: Rs.${invoice.gst.sgstAmount.toFixed(2)}`, 10);
    y -= 14;
  }
  text(40, y, `GRAND TOTAL: Rs.${invoice.gst.grandTotal.toFixed(2)}`, 12, true);

  const stream = cmds.join("\n");
  const objects = [
    "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
    "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
    "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595.28 841.89] /Resources << /Font << /F1 4 0 R /F2 5 0 R >> >> /Contents 6 0 R >>\nendobj\n",
    "4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n",
    "5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>\nendobj\n",
    `6 0 obj\n<< /Length ${stream.length} >>\nstream\n${stream}\nendstream\nendobj\n`,
  ];

  let body = "%PDF-1.4\n";
  const offsets: number[] = [0];
  for (const obj of objects) {
    offsets.push(body.length);
    body += obj;
  }
  const xrefPos = body.length;
  let xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i < offsets.length; i++) {
    xref += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  }
  const pdf = `${body}${xref}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`;

  if (typeof Blob !== "undefined" && typeof URL !== "undefined" && URL.createObjectURL) {
    return URL.createObjectURL(new Blob([pdf], { type: "application/pdf" }));
  }
  return `data:application/pdf;charset=utf-8,${encodeURIComponent(pdf)}`;
}

export function buildWhatsappSlipText(invoice: CompletedInvoice): string {
  const lines = [
    `🧾 *DUKAANMITRA GST BILL*`,
    `🏪 *${invoice.storeName}*`,
    invoice.storeGstin ? `🏛️ GSTIN: ${invoice.storeGstin}` : "",
    `📄 Invoice: #${invoice.invoiceNumber}`,
    `💳 Mode: ${invoice.paymentMode}`,
    "━━━━━━━━━━━━━━",
    ...invoice.gst.items.map(
      (i) => `• ${i.name} [HSN ${i.hsn} • ${i.taxRate}%] x${i.quantity} = ₹${i.lineTotal.toFixed(2)}`
    ),
    "━━━━━━━━━━━━━━",
    `Taxable: ₹${invoice.gst.subtotal.toFixed(2)}`,
    invoice.isInterState
      ? `IGST: ₹${invoice.gst.igstAmount.toFixed(2)}`
      : `CGST: ₹${invoice.gst.cgstAmount.toFixed(2)} | SGST: ₹${invoice.gst.sgstAmount.toFixed(2)}`,
    `*Grand Total: ₹${invoice.gst.grandTotal.toFixed(2)}*`,
  ];
  return lines.filter(Boolean).join("\n");
}

export async function submitPosCheckout(
  storeId: string,
  storeName: string,
  storeGstin: string | null,
  cart: CartItem[],
  options: {
    paymentMode: "CASH" | "UPI" | "UDHAAR";
    customerPhone?: string;
    customerName?: string;
    customerGstin?: string;
    isInterState?: boolean;
    nextInvoiceNumber: string;
  }
): Promise<CompletedInvoice> {
  const gst = calculatePosGst(cart, {
    storeGstin,
    buyerGstin: options.customerGstin,
    isInterState: options.isInterState,
  });

  const payload: PosCheckoutPayload = {
    items: cart.map((c) => ({
      productId: c.product.id,
      sku: c.product.sku,
      quantity: c.quantity,
      unitPrice: c.product.sellPrice,
    })),
    paymentMode: options.paymentMode,
    customerPhone: options.customerPhone?.trim() || undefined,
    customerName: options.customerName?.trim() || undefined,
    customerGstin: options.customerGstin?.trim() || undefined,
    isInterState: options.isInterState,
  };

  if (!isDemoStore(storeId)) {
    try {
      const res = await fetch(
        `${DEFAULT_API_BASE}/stores/${encodeURIComponent(storeId)}/pos/checkout`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        }
      );
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data?.error || `Checkout failed (HTTP ${res.status})`);
      }

      const invoiceId = data.invoice.id;
      const pdfUrl = data.pdfUrl?.startsWith("http")
        ? data.pdfUrl
        : `${DEFAULT_API_BASE.replace(/\/api$/, "")}${data.pdfUrl || `/api/invoices/${invoiceId}/pdf`}`;

      return {
        id: invoiceId,
        invoiceNumber: data.invoice.invoiceNumber,
        createdAt: data.invoice.createdAt || new Date().toISOString(),
        storeName: data.invoice.storeName || storeName,
        storeGstin: data.invoice.storeGstin || storeGstin,
        customerName: data.invoice.customerName,
        customerPhone: data.invoice.customerPhone,
        customerGstin: data.invoice.customerGstin,
        paymentMode: options.paymentMode,
        isInterState: data.gst?.isInterState ?? gst.isInterState,
        gst: data.gst || gst,
        pdfUrl,
        whatsappSlip: data.whatsappSlip || "",
        isDemo: false,
      };
    } catch (err) {
      // If it's a validation/stock error from server, surface it; only fall back on network errors
      if (err instanceof Error && !err.message.includes("fetch") && !err.message.includes("Failed to fetch")) {
        throw err;
      }
    }
  }

  // Demo mode / offline fallback
  const demoInvoice: CompletedInvoice = {
    id: `demo_inv_${Date.now()}`,
    invoiceNumber: options.nextInvoiceNumber,
    createdAt: new Date().toISOString(),
    storeName,
    storeGstin: storeGstin || DEMO_STORE_GSTIN,
    customerName: options.customerName?.trim() || null,
    customerPhone: options.customerPhone?.trim() || null,
    customerGstin: options.customerGstin?.trim() || null,
    paymentMode: options.paymentMode,
    isInterState: gst.isInterState,
    gst,
    pdfUrl: "",
    whatsappSlip: "",
    isDemo: true,
  };
  demoInvoice.pdfUrl = buildDemoPdfBlobUrl(demoInvoice);
  demoInvoice.whatsappSlip = buildWhatsappSlipText(demoInvoice);
  return demoInvoice;
}

export async function restockInventoryItem(
  storeId: string,
  product: InventoryProduct,
  quantity: number
): Promise<{ success: boolean; syncedToBackend: boolean }> {
  if (quantity <= 0) throw new Error("Restock quantity must be positive");

  if (isDemoStore(storeId)) {
    return { success: true, syncedToBackend: false };
  }

  try {
    const res = await fetch(`${DEFAULT_API_BASE}/inventory/intent`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        storeId,
        intent: "STOCK_IN",
        productId: product.id,
        sku: product.sku,
        name: product.name,
        quantity,
        source: "APP",
      }),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return { success: true, syncedToBackend: true };
  } catch {
    return { success: true, syncedToBackend: false };
  }
}

export function incrementInvoiceNumberString(current: string): string {
  const parts = current.split("/");
  if (parts.length === 2) {
    const seq = parseInt(parts[1], 10);
    if (!isNaN(seq)) {
      return `${parts[0]}/${String(seq + 1).padStart(4, "0")}`;
    }
  }
  return `${getClientFinancialYear()}/0002`;
}
