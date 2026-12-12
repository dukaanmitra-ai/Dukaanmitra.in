import { describe, it, expect, vi } from "vitest";
import * as XLSX from "xlsx";
import {
  IMPORT_BATCH_SIZE,
  MAX_IMPORT_FILE_BYTES,
  MAX_IMPORT_ROWS,
  TEMPLATE_HEADERS,
  autoMapColumns,
  buildCsvTemplateContent,
  buildSkippedRowsCsv,
  chunkItems,
  parseCatalogFile,
  parseCsvText,
  parseWorkbookBuffer,
  uploadCatalogBatches,
  validateCatalogRows,
} from "../../lib/catalogImport";

describe("catalogImport utilities", () => {
  it("auto-maps Vyapar and myBillBook header aliases", () => {
    const vyaparHeaders = [
      "Item Name",
      "Item Code",
      "Sale Price",
      "Purchase Price",
      "Opening Qty",
      "HSN Code",
      "Min Stock Qty",
      "GST %",
      "Base Unit",
    ];

    const mapped = autoMapColumns(vyaparHeaders);
    expect(mapped["Item Name"]).toBe("name");
    expect(mapped["Item Code"]).toBe("sku");
    expect(mapped["Sale Price"]).toBe("sellPrice");
    expect(mapped["Purchase Price"]).toBe("costPrice");
    expect(mapped["Opening Qty"]).toBe("openingStock");
    expect(mapped["HSN Code"]).toBe("hsn");
    expect(mapped["Min Stock Qty"]).toBe("lowStockAlert");
    expect(mapped["GST %"]).toBe("taxRate");
    expect(mapped["Base Unit"]).toBe("unit");
  });

  it("parses CSV starter template and validates all sample rows as ready", () => {
    const csv = buildCsvTemplateContent();
    const { headers, rows } = parseCsvText(csv);

    expect(headers).toEqual(TEMPLATE_HEADERS);
    expect(rows.length).toBeGreaterThanOrEqual(3);

    const mapping = autoMapColumns(headers);
    const summary = validateCatalogRows(rows, mapping);
    expect(summary.invalidCount).toBe(0);
    expect(summary.validCount).toBe(rows.length);
    expect(summary.importableRows[0].normalized?.sku).toBe("KIR-001");
  });

  it("parses .xlsx workbook buffers with Vyapar columns", () => {
    const ws = XLSX.utils.json_to_sheet([
      {
        "Item Code": "VY-101",
        "Item Name": "Tata Tea Gold 250g",
        "Base Unit": "pkt",
        "Purchase Price": "₹120",
        "Sale Price": "₹145",
        "Opening Qty": 30,
        "HSN Code": "0902",
      },
    ]);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "Items");
    const buf = XLSX.write(wb, { bookType: "xlsx", type: "array" }) as ArrayBuffer;

    const { headers, rows } = parseWorkbookBuffer(buf);
    const mapping = autoMapColumns(headers);
    const summary = validateCatalogRows(rows, mapping);

    expect(summary.validCount).toBe(1);
    expect(summary.invalidCount).toBe(0);
    expect(summary.importableRows[0].normalized).toMatchObject({
      sku: "VY-101",
      name: "Tata Tea Gold 250g",
      unit: "pkt",
      costPrice: 120,
      sellPrice: 145,
      openingStock: 30,
      hsn: "0902",
    });
  });

  it("flags invalid rows and supports inline fix overrides", () => {
    const csv = [
      "Item Code,Item Name,Base Unit,Purchase Price,Sale Price,Opening Qty",
      "KIR-001,Tata Salt 1kg,pcs,24,28,45",
      "KIR-004,Fortune Soyabean Oil 1L,ltr,,145,18",
      "KIR-005,,pkt,25,30,-5",
    ].join("\n");

    const { headers, rows } = parseCsvText(csv);
    const mapping = autoMapColumns(headers);

    const beforeFix = validateCatalogRows(rows, mapping);
    expect(beforeFix.validCount).toBe(1);
    expect(beforeFix.invalidCount).toBe(2);
    expect(beforeFix.rows[1].errors.costPrice).toBe("Missing Cost Price");
    expect(beforeFix.rows[2].errors.name).toBe("Missing Item Name");
    expect(beforeFix.rows[2].errors.openingStock).toBe("Stock must be >= 0");

    // Inline fix on row 2
    const afterFix = validateCatalogRows(rows, mapping, {
      2: { costPrice: "128" },
    });
    expect(afterFix.validCount).toBe(2);
    expect(afterFix.invalidCount).toBe(1);
    expect(afterFix.rows[1].status).toBe("valid");
    expect(afterFix.rows[1].normalized?.costPrice).toBe(128);

    // Skipped rows CSV includes remaining invalid row
    const skippedCsv = buildSkippedRowsCsv(afterFix.rows.filter((r) => r.status === "invalid"));
    expect(skippedCsv).toContain("KIR-005");
    expect(skippedCsv).toContain("Missing Item Name");
  });

  it("enforces 5,000 row limit and 5 MB file size limit", async () => {
    const header = "SKU,Item Name,Cost Price,Sell Price";
    const lines = [header];
    for (let i = 0; i <= MAX_IMPORT_ROWS; i++) {
      lines.push(`SKU-${i},Item ${i},10,15`);
    }
    expect(() => parseCsvText(lines.join("\n"))).toThrow(/exceeds the 5,000-row/);

    const oversizedFile = {
      name: "huge.csv",
      size: MAX_IMPORT_FILE_BYTES + 1,
      text: async () => "",
      arrayBuffer: async () => new ArrayBuffer(0),
    } as unknown as File;

    await expect(parseCatalogFile(oversizedFile)).rejects.toThrow(/exceeds the 5 MB limit/);
  });

  it("chunks 500 items into 200-item batches and aggregates API counts", async () => {
    const items = Array.from({ length: 500 }, (_, i) => ({
      rowNumber: i + 1,
      sku: `SKU-${i + 1}`,
      name: `Product ${i + 1}`,
      unit: "pcs",
      costPrice: 10,
      sellPrice: 15,
      taxRate: 5,
      openingStock: 10,
      lowStockAlert: 5,
    }));

    const chunks = chunkItems(items);
    expect(chunks.length).toBe(3);
    expect(chunks[0].length).toBe(IMPORT_BATCH_SIZE);
    expect(chunks[1].length).toBe(IMPORT_BATCH_SIZE);
    expect(chunks[2].length).toBe(100);

    const mockFetch = vi.fn().mockImplementation(async (_url, init) => {
      const body = JSON.parse(String(init?.body));
      return {
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          created: body.items.length,
          updated: 0,
          skipped: 0,
          errors: [],
        }),
      };
    });
    vi.stubGlobal("fetch", mockFetch);

    try {
      const progressCalls: Array<[number, number]> = [];
      const summary = await uploadCatalogBatches({
        storeId: "store_500",
        items,
        overwriteStock: false,
        apiBase: "/api",
        onProgress: (done, total) => progressCalls.push([done, total]),
      });

      expect(mockFetch).toHaveBeenCalledTimes(3);
      expect(summary.created).toBe(500);
      expect(summary.updated).toBe(0);
      expect(summary.skipped).toBe(0);
      expect(progressCalls).toEqual([
        [1, 3],
        [2, 3],
        [3, 3],
      ]);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
