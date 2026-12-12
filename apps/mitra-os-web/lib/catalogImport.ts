import * as XLSX from "xlsx";

export const MAX_IMPORT_ROWS = 5000;
export const MAX_IMPORT_FILE_BYTES = 5 * 1024 * 1024; // 5 MB
export const IMPORT_BATCH_SIZE = 200;

export type CatalogFieldKey =
  | "sku"
  | "name"
  | "category"
  | "unit"
  | "costPrice"
  | "sellPrice"
  | "taxRate"
  | "openingStock"
  | "lowStockAlert"
  | "hsn"
  | "barcode";

export interface CatalogFieldDef {
  key: CatalogFieldKey;
  label: string;
  templateHeader: string;
  required: boolean;
  aliases: string[];
}

export const CATALOG_FIELDS: CatalogFieldDef[] = [
  {
    key: "sku",
    label: "SKU",
    templateHeader: "SKU",
    required: true,
    aliases: [
      "sku",
      "item code",
      "item_code",
      "itemcode",
      "product code",
      "product_code",
      "code",
      "item id",
      "sku code",
      "part no",
      "part number",
    ],
  },
  {
    key: "name",
    label: "Item Name",
    templateHeader: "Item Name",
    required: true,
    aliases: [
      "item name",
      "item_name",
      "itemname",
      "name",
      "product name",
      "product_name",
      "product",
      "item",
      "item title",
      "description",
      "particulars",
    ],
  },
  {
    key: "category",
    label: "Category",
    templateHeader: "Category",
    required: false,
    aliases: [
      "category",
      "item category",
      "item_category",
      "group",
      "item group",
      "department",
      "brand",
    ],
  },
  {
    key: "unit",
    label: "Unit",
    templateHeader: "Unit",
    required: false,
    aliases: [
      "unit",
      "base unit",
      "base_unit",
      "uom",
      "measuring unit",
      "unit name",
      "primary unit",
      "secondary unit",
    ],
  },
  {
    key: "costPrice",
    label: "Cost Price (₹)",
    templateHeader: "Cost Price",
    required: true,
    aliases: [
      "cost price",
      "cost_price",
      "purchase price",
      "purchase_price",
      "purchase rate",
      "purchase price (without tax)",
      "purchase price with tax",
      "cost",
      "buying price",
      "landing cost",
      "cp",
    ],
  },
  {
    key: "sellPrice",
    label: "Sell Price (₹)",
    templateHeader: "Sell Price",
    required: true,
    aliases: [
      "sell price",
      "sell_price",
      "sale price",
      "sale_price",
      "selling price",
      "sale rate",
      "sale price (without tax)",
      "sale price with tax",
      "mrp",
      "rate",
      "price",
      "sp",
    ],
  },
  {
    key: "taxRate",
    label: "Tax Rate (%)",
    templateHeader: "Tax Rate",
    required: false,
    aliases: [
      "tax rate",
      "tax_rate",
      "gst",
      "gst %",
      "gst%",
      "gst rate",
      "tax",
      "tax %",
      "tax percentage",
      "igst",
      "default tax rate",
    ],
  },
  {
    key: "openingStock",
    label: "Opening Stock",
    templateHeader: "Opening Stock",
    required: false,
    aliases: [
      "opening stock",
      "opening_stock",
      "opening qty",
      "opening quantity",
      "opening stock quantity",
      "stock",
      "qty",
      "quantity",
      "current stock",
      "stock qty",
      "closing stock",
    ],
  },
  {
    key: "lowStockAlert",
    label: "Low Stock Alert",
    templateHeader: "Low Stock Alert",
    required: false,
    aliases: [
      "low stock alert",
      "low_stock_alert",
      "min stock",
      "min_stock",
      "min stock qty",
      "minimum stock",
      "minimum stock qty",
      "reorder level",
      "reorder qty",
      "low stock",
      "low stock warning",
    ],
  },
  {
    key: "hsn",
    label: "HSN",
    templateHeader: "HSN",
    required: false,
    aliases: [
      "hsn",
      "hsn code",
      "hsn_code",
      "hsn/sac",
      "hsn/sac code",
      "sac",
      "sac code",
    ],
  },
  {
    key: "barcode",
    label: "Barcode",
    templateHeader: "Barcode",
    required: false,
    aliases: [
      "barcode",
      "bar code",
      "bar_code",
      "ean",
      "upc",
      "gtin",
      "barcode number",
    ],
  },
];

export const TEMPLATE_HEADERS = CATALOG_FIELDS.map((f) => f.templateHeader);

export const SAMPLE_TEMPLATE_ROWS: Record<string, string | number>[] = [
  {
    SKU: "KIR-001",
    "Item Name": "Tata Salt 1kg",
    Category: "Staples",
    Unit: "pcs",
    "Cost Price": 24,
    "Sell Price": 28,
    "Tax Rate": 0,
    "Opening Stock": 45,
    "Low Stock Alert": 10,
    HSN: "25010010",
    Barcode: "8904043901015",
  },
  {
    SKU: "KIR-002",
    "Item Name": "Amul Gold 500ml",
    Category: "Dairy",
    Unit: "pcs",
    "Cost Price": 31,
    "Sell Price": 34,
    "Tax Rate": 0,
    "Opening Stock": 20,
    "Low Stock Alert": 5,
    HSN: "04012000",
    Barcode: "8901262010016",
  },
  {
    SKU: "KIR-003",
    "Item Name": "Aashirvaad Atta 5kg",
    Category: "Staples",
    Unit: "bag",
    "Cost Price": 215,
    "Sell Price": 245,
    "Tax Rate": 5,
    "Opening Stock": 12,
    "Low Stock Alert": 4,
    HSN: "11010000",
    Barcode: "8901725121112",
  },
];

export type ColumnMapping = Record<string, CatalogFieldKey | "">;

export interface ParsedSpreadsheet {
  fileName: string;
  headers: string[];
  rows: Record<string, string>[];
}

export interface NormalizedCatalogItem {
  rowNumber: number;
  sku: string;
  name: string;
  category?: string;
  unit: string;
  costPrice: number;
  sellPrice: number;
  taxRate: number;
  openingStock: number;
  lowStockAlert: number;
  hsn?: string;
  barcode?: string;
}

export interface ValidatedCatalogRow {
  rowNumber: number;
  raw: Record<string, string>;
  values: Record<CatalogFieldKey, string>;
  normalized: NormalizedCatalogItem | null;
  status: "valid" | "warning" | "invalid";
  errors: Partial<Record<CatalogFieldKey, string>>;
  warnings: string[];
  primaryIssue: string | null;
}

export interface ValidationSummary {
  rows: ValidatedCatalogRow[];
  validCount: number;
  warningCount: number;
  invalidCount: number;
  importableRows: ValidatedCatalogRow[];
}

export interface BulkImportBatchSummary {
  created: number;
  updated: number;
  skipped: number;
  errors: Array<{ row?: number; sku?: string; message: string }>;
  usedDemoFallback?: boolean;
}

export interface InventoryProductRecord {
  id: string;
  sku: string;
  name: string;
  category?: string | null;
  unit: string;
  costPrice: number;
  sellPrice: number;
  taxRate: number;
  currentStock: number;
  lowStockAlert: number;
  hsn?: string | null;
  barcode?: string | null;
}

function normalizeHeader(header: string): string {
  return header
    .replace(/^\uFEFF/, "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ");
}

/**
 * Auto-map source spreadsheet headers to DukaanMitra canonical fields.
 * Supports DukaanMitra, Vyapar, and myBillBook export column names.
 */
export function autoMapColumns(headers: string[]): ColumnMapping {
  const mapping: ColumnMapping = {};
  const assigned = new Set<CatalogFieldKey>();

  for (const header of headers) {
    const norm = normalizeHeader(header);
    let matched: CatalogFieldKey | "" = "";

    for (const field of CATALOG_FIELDS) {
      if (assigned.has(field.key)) continue;
      if (field.aliases.includes(norm)) {
        matched = field.key;
        assigned.add(field.key);
        break;
      }
    }

    mapping[header] = matched;
  }

  return mapping;
}

/** RFC-4180 compliant CSV parser handling quoted fields, escaped quotes, and CRLF/LF. */
export function parseCsvText(csvText: string): { headers: string[]; rows: Record<string, string>[] } {
  const cleanText = csvText.replace(/^\uFEFF/, "");
  const matrix: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let inQuotes = false;

  for (let i = 0; i < cleanText.length; i++) {
    const ch = cleanText[i];
    const next = cleanText[i + 1];

    if (inQuotes) {
      if (ch === '"' && next === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cell += ch;
      }
    } else {
      if (ch === '"') {
        inQuotes = true;
      } else if (ch === ",") {
        row.push(cell);
        cell = "";
      } else if (ch === "\r" && next === "\n") {
        row.push(cell);
        matrix.push(row);
        row = [];
        cell = "";
        i++;
      } else if (ch === "\n" || ch === "\r") {
        row.push(cell);
        matrix.push(row);
        row = [];
        cell = "";
      } else {
        cell += ch;
      }
    }
  }

  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    matrix.push(row);
  }

  const nonEmptyRows = matrix.filter((r) => r.some((c) => c.trim() !== ""));
  if (nonEmptyRows.length === 0) {
    throw new Error("The uploaded CSV file is empty.");
  }

  const headers = nonEmptyRows[0].map((h) => h.trim()).filter(Boolean);
  if (headers.length === 0) {
    throw new Error("No column headers were found in the CSV file.");
  }

  const dataRows = nonEmptyRows.slice(1);
  if (dataRows.length > MAX_IMPORT_ROWS) {
    throw new Error(
      `File contains ${dataRows.length.toLocaleString()} rows, which exceeds the ${MAX_IMPORT_ROWS.toLocaleString()}-row single-file limit.`,
    );
  }

  const rows: Record<string, string>[] = dataRows.map((cols) => {
    const obj: Record<string, string> = {};
    headers.forEach((h, idx) => {
      obj[h] = (cols[idx] ?? "").trim();
    });
    return obj;
  });

  return { headers, rows };
}

/** Parse an Excel (.xlsx/.xls) ArrayBuffer using SheetJS. */
export function parseWorkbookBuffer(buffer: ArrayBuffer): { headers: string[]; rows: Record<string, string>[] } {
  const workbook = XLSX.read(buffer, { type: "array" });
  const firstSheetName = workbook.SheetNames[0];
  if (!firstSheetName) {
    throw new Error("The Excel workbook does not contain any sheets.");
  }

  const sheet = workbook.Sheets[firstSheetName];
  const matrix = XLSX.utils.sheet_to_json<unknown[]>(sheet, {
    header: 1,
    defval: "",
    blankrows: false,
  });

  const nonEmptyRows = matrix.filter(
    (r) => Array.isArray(r) && r.some((c) => String(c ?? "").trim() !== ""),
  );

  if (nonEmptyRows.length === 0) {
    throw new Error("The uploaded Excel sheet is empty.");
  }

  const headers = (nonEmptyRows[0] as unknown[]).map((h) => String(h ?? "").trim()).filter(Boolean);
  if (headers.length === 0) {
    throw new Error("No column headers were found in the Excel sheet.");
  }

  const dataRows = nonEmptyRows.slice(1);
  if (dataRows.length > MAX_IMPORT_ROWS) {
    throw new Error(
      `File contains ${dataRows.length.toLocaleString()} rows, which exceeds the ${MAX_IMPORT_ROWS.toLocaleString()}-row single-file limit.`,
    );
  }

  const rows: Record<string, string>[] = dataRows.map((cols) => {
    const arr = cols as unknown[];
    const obj: Record<string, string> = {};
    headers.forEach((h, idx) => {
      obj[h] = String(arr[idx] ?? "").trim();
    });
    return obj;
  });

  return { headers, rows };
}

/** Parse a browser File (.csv or .xlsx) while enforcing the 5 MB and 5,000-row caps. */
export async function parseCatalogFile(file: File): Promise<ParsedSpreadsheet> {
  if (file.size > MAX_IMPORT_FILE_BYTES) {
    throw new Error(
      `File size (${(file.size / (1024 * 1024)).toFixed(1)} MB) exceeds the 5 MB limit.`,
    );
  }

  const lowerName = file.name.toLowerCase();
  if (lowerName.endsWith(".csv")) {
    const text = await file.text();
    const { headers, rows } = parseCsvText(text);
    return { fileName: file.name, headers, rows };
  }

  if (lowerName.endsWith(".xlsx") || lowerName.endsWith(".xls")) {
    const buffer = await file.arrayBuffer();
    const { headers, rows } = parseWorkbookBuffer(buffer);
    return { fileName: file.name, headers, rows };
  }

  throw new Error("Unsupported file format. Please upload a .csv or .xlsx spreadsheet.");
}

function parseNumericInput(raw: string): number | null {
  const cleaned = raw
    .replace(/₹/g, "")
    .replace(/\bRs\.?\b/gi, "")
    .replace(/\bINR\b/gi, "")
    .replace(/%/g, "")
    .replace(/,/g, "")
    .trim();

  if (cleaned === "") return null;
  const parsed = Number(cleaned);
  return Number.isFinite(parsed) ? parsed : Number.NaN;
}

/**
 * Validate all parsed spreadsheet rows against the active column mapping and any inline edits.
 */
export function validateCatalogRows(
  rawRows: Record<string, string>[],
  mapping: ColumnMapping,
  inlineOverrides: Record<number, Partial<Record<CatalogFieldKey, string>>> = {},
): ValidationSummary {
  const reverseMap: Partial<Record<CatalogFieldKey, string>> = {};
  for (const [sourceCol, targetField] of Object.entries(mapping)) {
    if (targetField && !reverseMap[targetField]) {
      reverseMap[targetField] = sourceCol;
    }
  }

  const seenSkus = new Set<string>();
  const rows: ValidatedCatalogRow[] = [];
  let validCount = 0;
  let warningCount = 0;
  let invalidCount = 0;

  rawRows.forEach((raw, idx) => {
    const rowNumber = idx + 1;
    const overrides = inlineOverrides[rowNumber] || {};

    const getVal = (field: CatalogFieldKey): string => {
      if (overrides[field] !== undefined) {
        return overrides[field]!.trim();
      }
      const col = reverseMap[field];
      return col ? (raw[col] ?? "").trim() : "";
    };

    const values: Record<CatalogFieldKey, string> = {
      sku: getVal("sku"),
      name: getVal("name"),
      category: getVal("category"),
      unit: getVal("unit") || "pcs",
      costPrice: getVal("costPrice"),
      sellPrice: getVal("sellPrice"),
      taxRate: getVal("taxRate"),
      openingStock: getVal("openingStock"),
      lowStockAlert: getVal("lowStockAlert"),
      hsn: getVal("hsn"),
      barcode: getVal("barcode"),
    };

    const errors: Partial<Record<CatalogFieldKey, string>> = {};
    const warnings: string[] = [];

    if (!values.sku) {
      errors.sku = "Missing SKU";
    }
    if (!values.name) {
      errors.name = "Missing Item Name";
    }

    const costNum = parseNumericInput(values.costPrice);
    if (costNum === null) {
      errors.costPrice = "Missing Cost Price";
    } else if (Number.isNaN(costNum) || costNum < 0) {
      errors.costPrice = "Invalid Cost Price";
    }

    const sellNum = parseNumericInput(values.sellPrice);
    if (sellNum === null) {
      errors.sellPrice = "Missing Sell Price";
    } else if (Number.isNaN(sellNum) || sellNum <= 0) {
      errors.sellPrice = "Invalid Sell Price";
    }

    const stockNum = parseNumericInput(values.openingStock);
    let finalStock = 0;
    if (stockNum !== null) {
      if (Number.isNaN(stockNum) || stockNum < 0) {
        errors.openingStock = "Stock must be >= 0";
      } else {
        finalStock = stockNum;
      }
    }

    const taxNum = parseNumericInput(values.taxRate);
    let finalTax = 0;
    if (taxNum !== null) {
      if (Number.isNaN(taxNum) || taxNum < 0 || taxNum > 100) {
        errors.taxRate = "Tax Rate must be 0–100%";
      } else {
        finalTax = taxNum;
      }
    }

    const alertNum = parseNumericInput(values.lowStockAlert);
    let finalLowStockAlert = 5;
    if (alertNum !== null) {
      if (Number.isNaN(alertNum) || alertNum < 0) {
        errors.lowStockAlert = "Low Stock Alert must be >= 0";
      } else {
        finalLowStockAlert = alertNum;
      }
    }

    // Warnings (non-blocking)
    if (
      costNum !== null &&
      sellNum !== null &&
      !Number.isNaN(costNum) &&
      !Number.isNaN(sellNum) &&
      sellNum > 0 &&
      sellNum < costNum
    ) {
      warnings.push("Sell price is below cost price");
    }

    if (values.sku) {
      const skuKey = values.sku.toLowerCase();
      if (seenSkus.has(skuKey)) {
        warnings.push("Duplicate SKU in file (will update earlier row)");
      } else {
        seenSkus.add(skuKey);
      }
    }

    const errorMessages = Object.values(errors).filter(Boolean) as string[];
    const hasErrors = errorMessages.length > 0;
    const status: ValidatedCatalogRow["status"] = hasErrors
      ? "invalid"
      : warnings.length > 0
        ? "warning"
        : "valid";

    if (status === "invalid") {
      invalidCount++;
    } else {
      validCount++;
      if (status === "warning") warningCount++;
    }

    const normalized: NormalizedCatalogItem | null = hasErrors
      ? null
      : {
          rowNumber,
          sku: values.sku,
          name: values.name,
          category: values.category || undefined,
          unit: values.unit || "pcs",
          costPrice: costNum ?? 0,
          sellPrice: sellNum ?? 0,
          taxRate: finalTax,
          openingStock: finalStock,
          lowStockAlert: finalLowStockAlert,
          hsn: values.hsn || undefined,
          barcode: values.barcode || undefined,
        };

    rows.push({
      rowNumber,
      raw,
      values,
      normalized,
      status,
      errors,
      warnings,
      primaryIssue: errorMessages[0] ?? warnings[0] ?? null,
    });
  });

  return {
    rows,
    validCount,
    warningCount,
    invalidCount,
    importableRows: rows.filter((r) => r.normalized !== null),
  };
}

function escapeCsvCell(value: unknown): string {
  const str = String(value ?? "");
  if (str.includes(",") || str.includes('"') || str.includes("\n") || str.includes("\r")) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function buildCsvTemplateContent(): string {
  const headerLine = TEMPLATE_HEADERS.map(escapeCsvCell).join(",");
  const rowLines = SAMPLE_TEMPLATE_ROWS.map((row) =>
    TEMPLATE_HEADERS.map((h) => escapeCsvCell(row[h] ?? "")).join(","),
  );
  return [headerLine, ...rowLines].join("\n");
}

function triggerFileDownload(blob: Blob, fileName: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export function downloadCsvTemplate() {
  const csv = buildCsvTemplateContent();
  triggerFileDownload(new Blob([csv], { type: "text/csv;charset=utf-8;" }), "dukaanmitra-catalog-template.csv");
}

export function downloadXlsxTemplate() {
  const worksheet = XLSX.utils.json_to_sheet(SAMPLE_TEMPLATE_ROWS, {
    header: TEMPLATE_HEADERS,
  });
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, worksheet, "Catalog");
  const arrayBuffer = XLSX.write(workbook, { bookType: "xlsx", type: "array" });
  triggerFileDownload(
    new Blob([arrayBuffer], {
      type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    }),
    "dukaanmitra-catalog-template.xlsx",
  );
}

export function buildSkippedRowsCsv(skippedRows: ValidatedCatalogRow[]): string {
  const headers = ["Row #", ...TEMPLATE_HEADERS, "Skip Reason"];
  const lines = [
    headers.map(escapeCsvCell).join(","),
    ...skippedRows.map((row) => {
      const reason = Object.values(row.errors).filter(Boolean).join("; ") || row.primaryIssue || "Skipped";
      return [
        row.rowNumber,
        row.values.sku,
        row.values.name,
        row.values.category,
        row.values.unit,
        row.values.costPrice,
        row.values.sellPrice,
        row.values.taxRate,
        row.values.openingStock,
        row.values.lowStockAlert,
        row.values.hsn,
        row.values.barcode,
        reason,
      ]
        .map(escapeCsvCell)
        .join(",");
    }),
  ];
  return lines.join("\n");
}

export function downloadSkippedRowsCsv(skippedRows: ValidatedCatalogRow[]) {
  const csv = buildSkippedRowsCsv(skippedRows);
  triggerFileDownload(new Blob([csv], { type: "text/csv;charset=utf-8;" }), "dukaanmitra-skipped-rows.csv");
}

/** Split an array into fixed-size chunks (default 200 items per API batch). */
export function chunkItems<T>(items: T[], batchSize: number = IMPORT_BATCH_SIZE): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += batchSize) {
    chunks.push(items.slice(i, i + batchSize));
  }
  return chunks;
}

export function getCoreEngineApiBase(): string {
  const envUrl = (import.meta as any)?.env?.VITE_CORE_ENGINE_URL;
  if (typeof envUrl === "string" && envUrl.trim()) {
    return envUrl.replace(/\/+$/, "");
  }
  return "/api";
}

export async function fetchStoreInventory(
  storeId: string,
  apiBase: string = getCoreEngineApiBase(),
): Promise<InventoryProductRecord[]> {
  const res = await fetch(`${apiBase}/stores/${encodeURIComponent(storeId)}/inventory`);
  if (!res.ok) {
    throw new Error(`Failed to fetch inventory (${res.status})`);
  }
  const data = await res.json();
  return Array.isArray(data?.inventory) ? data.inventory : [];
}

/**
 * Send validated items to core-engine in 200-item batches.
 */
export async function uploadCatalogBatches(params: {
  storeId: string;
  items: NormalizedCatalogItem[];
  overwriteStock: boolean;
  apiBase?: string;
  onProgress?: (completedBatches: number, totalBatches: number) => void;
}): Promise<BulkImportBatchSummary> {
  const { storeId, items, overwriteStock, apiBase = getCoreEngineApiBase(), onProgress } = params;
  const batches = chunkItems(items, IMPORT_BATCH_SIZE);

  const summary: BulkImportBatchSummary = {
    created: 0,
    updated: 0,
    skipped: 0,
    errors: [],
  };

  for (let i = 0; i < batches.length; i++) {
    const batch = batches[i];
    const response = await fetch(
      `${apiBase}/stores/${encodeURIComponent(storeId)}/inventory/bulk-import`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ items: batch, overwriteStock }),
      },
    );

    const payload = await response.json().catch(() => ({}));
    if (!response.ok || payload?.success === false) {
      throw new Error(payload?.error || `Batch ${i + 1} failed with HTTP ${response.status}`);
    }

    summary.created += Number(payload.created ?? 0);
    summary.updated += Number(payload.updated ?? 0);
    summary.skipped += Number(payload.skipped ?? 0);
    if (Array.isArray(payload.errors)) {
      summary.errors.push(...payload.errors);
    }

    onProgress?.(i + 1, batches.length);
  }

  return summary;
}
