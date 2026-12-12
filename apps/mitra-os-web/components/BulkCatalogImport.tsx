import React, { useState, useMemo, useRef, useEffect, useCallback } from "react";
import {
  AlertCircle,
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  Download,
  FileSpreadsheet,
  Loader2,
  Package,
  RefreshCw,
  ScanLine,
  Upload,
} from "lucide-react";
import {
  CATALOG_FIELDS,
  CatalogFieldKey,
  ColumnMapping,
  IMPORT_BATCH_SIZE,
  InventoryProductRecord,
  MAX_IMPORT_ROWS,
  ParsedSpreadsheet,
  ValidatedCatalogRow,
  autoMapColumns,
  downloadCsvTemplate,
  downloadSkippedRowsCsv,
  downloadXlsxTemplate,
  fetchStoreInventory,
  parseCatalogFile,
  uploadCatalogBatches,
  validateCatalogRows,
} from "../lib/catalogImport";

interface BulkCatalogImportProps {
  storeId: string;
  onSwitchToScanner: () => void;
}

const PREVIEW_PAGE_SIZE = 50;

export const BulkCatalogImport: React.FC<BulkCatalogImportProps> = ({
  storeId,
  onSwitchToScanner,
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [templateMenuOpen, setTemplateMenuOpen] = useState(false);
  const [parseError, setParseError] = useState<string | null>(null);

  const [parsedFile, setParsedFile] = useState<ParsedSpreadsheet | null>(null);
  const [columnMapping, setColumnMapping] = useState<ColumnMapping>({});
  const [inlineOverrides, setInlineOverrides] = useState<
    Record<number, Partial<Record<CatalogFieldKey, string>>>
  >({});

  const [skipInvalidRows, setSkipInvalidRows] = useState(true);
  const [overwriteStock, setOverwriteStock] = useState(false);
  const [statusFilter, setStatusFilter] = useState<"all" | "valid" | "warning" | "invalid">("all");
  const [page, setPage] = useState(1);

  const [isImporting, setIsImporting] = useState(false);
  const [importProgress, setImportProgress] = useState<{ done: number; total: number } | null>(
    null
  );
  const [importError, setImportError] = useState<string | null>(null);
  const [importResult, setImportResult] = useState<{
    created: number;
    updated: number;
    skipped: number;
    clientSkippedRows: ValidatedCatalogRow[];
    errors: Array<{ row?: number; sku?: string; message: string }>;
    usedDemoFallback?: boolean;
  } | null>(null);

  const [inventory, setInventory] = useState<InventoryProductRecord[]>([]);
  const [isLoadingInventory, setIsLoadingInventory] = useState(false);

  const isDemoStore = !storeId || storeId === "demo-mode" || storeId === "sharma-kirana-demo";

  const loadInventory = useCallback(async () => {
    setIsLoadingInventory(true);
    try {
      const items = await fetchStoreInventory(storeId || "sharma-kirana-demo");
      setInventory(items);
    } catch {
      // If core-engine backend is not running during static preview/demo, keep local state
    } finally {
      setIsLoadingInventory(false);
    }
  }, [storeId]);

  useEffect(() => {
    let cancelled = false;
    queueMicrotask(() => {
      if (!cancelled) {
        void loadInventory();
      }
    });
    return () => {
      cancelled = true;
    };
  }, [loadInventory]);

  const validation = useMemo(() => {
    if (!parsedFile) {
      return {
        rows: [] as ValidatedCatalogRow[],
        validCount: 0,
        warningCount: 0,
        invalidCount: 0,
        importableRows: [] as ValidatedCatalogRow[],
      };
    }
    return validateCatalogRows(parsedFile.rows, columnMapping, inlineOverrides);
  }, [parsedFile, columnMapping, inlineOverrides]);

  const mappedColumnCount = useMemo(() => {
    if (!parsedFile) return 0;
    return parsedFile.headers.filter((h) => Boolean(columnMapping[h])).length;
  }, [parsedFile, columnMapping]);

  const filteredRows = useMemo(() => {
    if (statusFilter === "all") return validation.rows;
    return validation.rows.filter((r) => r.status === statusFilter);
  }, [validation.rows, statusFilter]);

  const totalPages = Math.max(1, Math.ceil(filteredRows.length / PREVIEW_PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const paginatedRows = useMemo(() => {
    const start = (safePage - 1) * PREVIEW_PAGE_SIZE;
    return filteredRows.slice(start, start + PREVIEW_PAGE_SIZE);
  }, [filteredRows, safePage]);

  const handleFileSelected = async (file: File) => {
    setParseError(null);
    setImportError(null);
    setImportResult(null);
    try {
      const parsed = await parseCatalogFile(file);
      const autoMapped = autoMapColumns(parsed.headers);
      setParsedFile(parsed);
      setColumnMapping(autoMapped);
      setInlineOverrides({});
      setStatusFilter("all");
      setPage(1);
    } catch (err) {
      setParseError(err instanceof Error ? err.message : "Failed to parse spreadsheet.");
    }
  };

  const handleInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      handleFileSelected(file);
    }
    e.target.value = "";
  };

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragging(false);
    const file = e.dataTransfer.files?.[0];
    if (file) {
      handleFileSelected(file);
    }
  };

  const handleMappingChange = (sourceHeader: string, targetField: CatalogFieldKey | "") => {
    setColumnMapping((prev) => {
      const next: ColumnMapping = { ...prev };
      if (targetField) {
        // Clear any other column currently mapped to this same target field
        for (const key of Object.keys(next)) {
          if (key !== sourceHeader && next[key] === targetField) {
            next[key] = "";
          }
        }
      }
      next[sourceHeader] = targetField;
      return next;
    });
  };

  const handleInlineEdit = (rowNumber: number, field: CatalogFieldKey, value: string) => {
    setInlineOverrides((prev) => ({
      ...prev,
      [rowNumber]: {
        ...(prev[rowNumber] || {}),
        [field]: value,
      },
    }));
  };

  const handleCancel = () => {
    setParsedFile(null);
    setColumnMapping({});
    setInlineOverrides({});
    setParseError(null);
    setImportError(null);
    setImportProgress(null);
    setStatusFilter("all");
    setPage(1);
  };

  const handleImport = async () => {
    if (!parsedFile) return;
    if (validation.invalidCount > 0 && !skipInvalidRows) return;
    if (validation.importableRows.length === 0) return;

    const itemsToImport = validation.importableRows
      .map((r) => r.normalized)
      .filter((item): item is NonNullable<typeof item> => item !== null);
    const clientSkippedRows = validation.rows.filter((r) => r.status === "invalid");

    setIsImporting(true);
    setImportError(null);
    setImportResult(null);
    const totalBatches = Math.max(1, Math.ceil(itemsToImport.length / IMPORT_BATCH_SIZE));
    setImportProgress({ done: 0, total: totalBatches });

    try {
      const summary = await uploadCatalogBatches({
        storeId: storeId || "sharma-kirana-demo",
        items: itemsToImport,
        overwriteStock,
        onProgress: (done, total) => setImportProgress({ done, total }),
      });

      setImportResult({
        created: summary.created,
        updated: summary.updated,
        skipped: summary.skipped + clientSkippedRows.length,
        clientSkippedRows,
        errors: summary.errors,
      });

      await loadInventory();
    } catch (err) {
      if (isDemoStore) {
        // Graceful local demo simulation when core-engine API is not attached
        let created = 0;
        let updated = 0;
        let skipped = 0;
        const nextMap = new Map<string, InventoryProductRecord>();
        inventory.forEach((p) => nextMap.set(p.sku, { ...p }));

        for (const item of itemsToImport) {
          const existing = nextMap.get(item.sku);
          if (!existing) {
            nextMap.set(item.sku, {
              id: `demo_${item.sku}`,
              sku: item.sku,
              name: item.name,
              category: item.category ?? null,
              unit: item.unit,
              costPrice: item.costPrice,
              sellPrice: item.sellPrice,
              taxRate: item.taxRate,
              currentStock: item.openingStock,
              lowStockAlert: item.lowStockAlert,
              hsn: item.hsn ?? null,
              barcode: item.barcode ?? null,
            });
            created++;
          } else {
            const stockChanged = overwriteStock && item.openingStock !== existing.currentStock;
            const changed =
              existing.name !== item.name ||
              existing.costPrice !== item.costPrice ||
              existing.sellPrice !== item.sellPrice ||
              existing.unit !== item.unit ||
              stockChanged;
            if (!changed) {
              skipped++;
            } else {
              nextMap.set(item.sku, {
                ...existing,
                name: item.name,
                category: item.category ?? existing.category,
                unit: item.unit,
                costPrice: item.costPrice,
                sellPrice: item.sellPrice,
                taxRate: item.taxRate,
                currentStock: stockChanged ? item.openingStock : existing.currentStock,
                lowStockAlert: item.lowStockAlert,
                hsn: item.hsn ?? existing.hsn,
                barcode: item.barcode ?? existing.barcode,
              });
              updated++;
            }
          }
        }

        setInventory(Array.from(nextMap.values()));
        setImportProgress({ done: totalBatches, total: totalBatches });
        setImportResult({
          created,
          updated,
          skipped: skipped + clientSkippedRows.length,
          clientSkippedRows,
          errors: [],
          usedDemoFallback: true,
        });
      } else {
        setImportError(err instanceof Error ? err.message : "Failed to import catalog batch.");
      }
    } finally {
      setIsImporting(false);
    }
  };

  const canImport =
    Boolean(parsedFile) &&
    !isImporting &&
    validation.importableRows.length > 0 &&
    (skipInvalidRows || validation.invalidCount === 0);

  return (
    <div className="space-y-6 animate-in fade-in duration-300">
      {/* Hidden file input */}
      <input
        ref={fileInputRef}
        type="file"
        accept=".csv,.xlsx,.xls"
        className="hidden"
        onChange={handleInputChange}
        aria-label="Upload CSV or Excel catalog spreadsheet"
      />

      {/* 1. Top Compact Toolbar Card */}
      <section className="bg-white border border-slate-200 rounded-xl px-6 py-4 flex flex-wrap items-center justify-between gap-4 shadow-sm">
        <div className="flex flex-wrap items-center gap-3">
          <h2 className="text-lg font-semibold text-slate-900 tracking-tight">
            Bulk Catalog Import (Vyapar / Excel / CSV)
          </h2>
          {parsedFile && (
            <span className="bg-indigo-50/70 border border-indigo-200/80 text-slate-700 px-3 py-1 rounded-full text-xs font-medium flex items-center gap-1.5 tabular-nums">
              <FileSpreadsheet className="w-4 h-4 text-indigo-600 shrink-0" />
              <span>
                {parsedFile.fileName} · {parsedFile.rows.length.toLocaleString()} rows detected
              </span>
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-3">
          {/* Download Template Dropdown */}
          <div className="relative">
            <button
              type="button"
              onClick={() => setTemplateMenuOpen((o) => !o)}
              className="bg-white border border-slate-300 text-slate-800 hover:bg-slate-50 px-4 py-2 rounded-lg text-sm font-medium flex items-center gap-2 transition-colors"
            >
              <Download className="w-4 h-4 text-slate-600" />
              <span>Download Template</span>
              <ChevronDown className="w-3.5 h-3.5 text-slate-400" />
            </button>
            {templateMenuOpen && (
              <div
                className="absolute right-0 mt-1.5 w-56 bg-white border border-slate-200 rounded-xl shadow-lg py-1.5 z-30"
                onMouseLeave={() => setTemplateMenuOpen(false)}
              >
                <button
                  type="button"
                  onClick={() => {
                    downloadXlsxTemplate();
                    setTemplateMenuOpen(false);
                  }}
                  className="w-full text-left px-4 py-2 text-sm text-slate-700 hover:bg-indigo-50 hover:text-indigo-700 flex items-center gap-2.5"
                >
                  <FileSpreadsheet className="w-4 h-4 text-emerald-600" />
                  <span>Excel Template (.xlsx)</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    downloadCsvTemplate();
                    setTemplateMenuOpen(false);
                  }}
                  className="w-full text-left px-4 py-2 text-sm text-slate-700 hover:bg-indigo-50 hover:text-indigo-700 flex items-center gap-2.5"
                >
                  <Download className="w-4 h-4 text-indigo-600" />
                  <span>CSV Template (.csv)</span>
                </button>
              </div>
            )}
          </div>

          <button
            type="button"
            onClick={onSwitchToScanner}
            className="bg-slate-900 text-white hover:bg-slate-800 px-4 py-2 rounded-lg text-sm font-medium flex items-center gap-2 transition-colors"
          >
            <ScanLine className="w-4 h-4" />
            <span>Switch to Shelf Scanner</span>
          </button>
        </div>
      </section>

      {/* Parse / Import Error Banner */}
      {(parseError || importError) && (
        <div
          role="alert"
          className="bg-rose-50 border border-rose-200 text-rose-800 rounded-xl px-5 py-3.5 flex items-center gap-3 text-sm"
        >
          <AlertCircle className="w-5 h-5 text-rose-600 shrink-0" />
          <span className="font-medium">{parseError || importError}</span>
        </div>
      )}

      {/* Post-Import Result Banner */}
      {importResult && (
        <div className="bg-emerald-50 border border-emerald-200 rounded-xl px-5 py-4 flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-start gap-3">
            <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0 mt-0.5" />
            <div>
              <p className="text-sm font-semibold text-emerald-950">
                Catalog import complete
                {importResult.usedDemoFallback ? " (Demo Mode)" : ""}
              </p>
              <p className="text-xs text-emerald-800 mt-0.5 tabular-nums">
                <strong>{importResult.created}</strong> created ·{" "}
                <strong>{importResult.updated}</strong> updated ·{" "}
                <strong>{importResult.skipped}</strong> skipped
                {importResult.errors.length > 0 && (
                  <>
                    {" "}
                    · <strong className="text-rose-700">{importResult.errors.length}</strong> server
                    errors
                  </>
                )}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {importResult.clientSkippedRows.length > 0 && (
              <button
                type="button"
                onClick={() => downloadSkippedRowsCsv(importResult.clientSkippedRows)}
                className="bg-white border border-emerald-300 text-emerald-900 hover:bg-emerald-100 px-3.5 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition-colors"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Download Skipped Rows ({importResult.clientSkippedRows.length})</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="bg-emerald-700 text-white hover:bg-emerald-800 px-3.5 py-1.5 rounded-lg text-xs font-semibold transition-colors"
            >
              Upload Another File
            </button>
          </div>
        </div>
      )}

      {/* 2. Primary Interactive Workbench Card */}
      <section className="bg-white border border-slate-200 rounded-xl overflow-hidden flex flex-col shadow-sm">
        {!parsedFile ? (
          /* Empty Upload Dropzone */
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setIsDragging(true);
            }}
            onDragLeave={() => setIsDragging(false)}
            onDrop={handleDrop}
            className={`m-6 rounded-xl border-2 border-dashed p-10 text-center transition-colors ${
              isDragging
                ? "border-indigo-500 bg-indigo-50/50"
                : "border-slate-300 bg-slate-50/50 hover:border-indigo-400"
            }`}
          >
            <div className="w-12 h-12 rounded-xl bg-indigo-100 text-indigo-600 flex items-center justify-center mx-auto mb-4">
              <Upload className="w-6 h-6" />
            </div>
            <h3 className="text-base font-semibold text-slate-900">
              Drop your Vyapar, myBillBook, or Excel/CSV catalog here
            </h3>
            <p className="text-sm text-slate-500 mt-1 max-w-lg mx-auto">
              Auto-maps item names, SKUs, sale/purchase prices, opening stock, GST, and HSN codes in
              your browser. Up to {MAX_IMPORT_ROWS.toLocaleString()} rows · 5 MB max.
            </p>
            <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="bg-indigo-600 hover:bg-indigo-700 text-white px-5 py-2.5 rounded-lg text-sm font-medium flex items-center gap-2 transition-colors"
              >
                <Upload className="w-4 h-4" />
                <span>Choose .csv or .xlsx File</span>
              </button>
              <button
                type="button"
                onClick={downloadXlsxTemplate}
                className="bg-white border border-slate-300 hover:bg-slate-50 text-slate-700 px-4 py-2.5 rounded-lg text-sm font-medium flex items-center gap-2 transition-colors"
              >
                <FileSpreadsheet className="w-4 h-4 text-emerald-600" />
                <span>Sample Excel (.xlsx)</span>
              </button>
              <button
                type="button"
                onClick={downloadCsvTemplate}
                className="bg-white border border-slate-300 hover:bg-slate-50 text-slate-700 px-4 py-2.5 rounded-lg text-sm font-medium flex items-center gap-2 transition-colors"
              >
                <Download className="w-4 h-4 text-indigo-600" />
                <span>Sample CSV (.csv)</span>
              </button>
            </div>
          </div>
        ) : (
          <>
            {/* Top Strip: Inline Column Mapping Selectors */}
            <div className="bg-slate-50/80 border-b border-slate-200 px-6 py-4">
              <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                  Column Mapping (Auto-Matched)
                </span>
                <div className="flex items-center gap-4">
                  <span className="text-xs font-medium text-emerald-700 flex items-center gap-1 tabular-nums">
                    <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                    {mappedColumnCount} of {parsedFile.headers.length} columns mapped
                  </span>
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="text-xs font-medium text-indigo-600 hover:text-indigo-800 underline underline-offset-2"
                  >
                    Replace file
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3">
                {parsedFile.headers.map((header) => (
                  <div
                    key={header}
                    className="bg-white border border-slate-200 rounded-lg px-3 py-2 flex flex-col gap-1"
                  >
                    <span className="text-xs text-slate-500 truncate" title={header}>
                      {header}
                    </span>
                    <div className="flex items-center gap-1.5 text-slate-900">
                      <ArrowRight className="w-3.5 h-3.5 text-indigo-600 shrink-0" />
                      <select
                        aria-label={`Map column ${header}`}
                        value={columnMapping[header] || ""}
                        onChange={(e) =>
                          handleMappingChange(header, e.target.value as CatalogFieldKey | "")
                        }
                        className="w-full border-0 p-0 bg-transparent text-xs font-medium text-slate-900 focus:ring-0 cursor-pointer"
                      >
                        <option value="">Ignore column</option>
                        {CATALOG_FIELDS.map((field) => (
                          <option key={field.key} value={field.key}>
                            {field.label}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {/* Filter Strip (shown when there are issues or multiple pages) */}
            {(validation.invalidCount > 0 || validation.warningCount > 0 || totalPages > 1) && (
              <div className="px-6 py-2.5 bg-white border-b border-slate-100 flex flex-wrap items-center justify-between gap-3 text-xs">
                <div className="flex items-center gap-2">
                  {(
                    [
                      { key: "all", label: `All (${validation.rows.length})` },
                      {
                        key: "valid",
                        label: `Ready (${validation.validCount - validation.warningCount})`,
                      },
                      { key: "warning", label: `Warnings (${validation.warningCount})` },
                      { key: "invalid", label: `Needs Attention (${validation.invalidCount})` },
                    ] as const
                  ).map((tab) => (
                    <button
                      key={tab.key}
                      type="button"
                      onClick={() => {
                        setStatusFilter(tab.key);
                        setPage(1);
                      }}
                      className={`px-2.5 py-1 rounded-md font-medium transition-colors tabular-nums ${
                        statusFilter === tab.key
                          ? "bg-indigo-50 text-indigo-700 border border-indigo-200"
                          : "text-slate-600 hover:bg-slate-100"
                      }`}
                    >
                      {tab.label}
                    </button>
                  ))}
                </div>

                {totalPages > 1 && (
                  <div className="flex items-center gap-2 text-slate-600 tabular-nums">
                    <button
                      type="button"
                      disabled={safePage <= 1}
                      onClick={() => setPage((p) => Math.max(1, p - 1))}
                      className="px-2 py-1 border border-slate-200 rounded hover:bg-slate-50 disabled:opacity-40"
                    >
                      Prev
                    </button>
                    <span>
                      Page {safePage} of {totalPages}
                    </span>
                    <button
                      type="button"
                      disabled={safePage >= totalPages}
                      onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                      className="px-2 py-1 border border-slate-200 rounded hover:bg-slate-50 disabled:opacity-40"
                    >
                      Next
                    </button>
                  </div>
                )}
              </div>
            )}

            {/* Middle Section: Preview Table */}
            <div className="overflow-x-auto flex-1 max-h-[460px] overflow-y-auto">
              <table className="w-full text-left border-collapse">
                <thead className="sticky top-0 z-10 bg-white">
                  <tr className="border-b border-slate-200">
                    <th className="py-3.5 px-6 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                      Row #
                    </th>
                    <th className="py-3.5 px-4 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                      SKU
                    </th>
                    <th className="py-3.5 px-4 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                      Item Name
                    </th>
                    <th className="py-3.5 px-4 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                      Unit
                    </th>
                    <th className="py-3.5 px-4 text-[11px] font-semibold uppercase tracking-wider text-slate-500 text-right">
                      Cost Price
                    </th>
                    <th className="py-3.5 px-4 text-[11px] font-semibold uppercase tracking-wider text-slate-500 text-right">
                      Sell Price
                    </th>
                    <th className="py-3.5 px-4 text-[11px] font-semibold uppercase tracking-wider text-slate-500 text-right">
                      Opening Stock
                    </th>
                    <th className="py-3.5 px-6 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                      Status
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-sm">
                  {paginatedRows.map((row) => {
                    const isError = row.status === "invalid";
                    const isWarning = row.status === "warning";

                    return (
                      <tr
                        key={row.rowNumber}
                        className={
                          isError
                            ? "bg-rose-50/75 transition-colors"
                            : isWarning
                              ? "bg-amber-50/40 hover:bg-amber-50/70 transition-colors"
                              : "hover:bg-slate-50/70 transition-colors"
                        }
                      >
                        <td
                          className={`py-3.5 px-6 tabular-nums ${
                            isError ? "text-rose-800 font-medium" : "text-slate-500"
                          }`}
                        >
                          {row.rowNumber}
                        </td>

                        {/* SKU */}
                        <td className="py-3.5 px-4">
                          {row.errors.sku ? (
                            <input
                              aria-label={`Enter SKU for row ${row.rowNumber}`}
                              type="text"
                              value={inlineOverrides[row.rowNumber]?.sku ?? row.values.sku}
                              onChange={(e) =>
                                handleInlineEdit(row.rowNumber, "sku", e.target.value)
                              }
                              placeholder="SKU-001"
                              className="w-28 bg-white border border-rose-500 rounded-lg px-2.5 py-1 text-xs font-medium text-slate-900 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                            />
                          ) : (
                            <span
                              className={`text-xs font-medium tabular-nums ${
                                isError ? "text-rose-800" : "text-slate-900"
                              }`}
                            >
                              {row.values.sku}
                            </span>
                          )}
                        </td>

                        {/* Item Name */}
                        <td className="py-3.5 px-4">
                          {row.errors.name ? (
                            <input
                              aria-label={`Enter Item Name for row ${row.rowNumber}`}
                              type="text"
                              value={inlineOverrides[row.rowNumber]?.name ?? row.values.name}
                              onChange={(e) =>
                                handleInlineEdit(row.rowNumber, "name", e.target.value)
                              }
                              placeholder="Item name"
                              className="w-44 bg-white border border-rose-500 rounded-lg px-2.5 py-1 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                            />
                          ) : (
                            <span className="font-medium text-slate-900">{row.values.name}</span>
                          )}
                        </td>

                        {/* Unit */}
                        <td className="py-3.5 px-4 text-slate-500">{row.values.unit || "pcs"}</td>

                        {/* Cost Price */}
                        <td className="py-3.5 px-4 text-right tabular-nums">
                          {row.errors.costPrice ? (
                            <div className="inline-flex items-center bg-white border border-rose-500 rounded-lg px-2.5 py-1 w-24 focus-within:ring-2 focus-within:ring-indigo-500">
                              <span className="text-slate-400 text-xs mr-1">₹</span>
                              <input
                                aria-label={`Enter Cost Price for ${row.values.name || `row ${row.rowNumber}`}`}
                                type="number"
                                min="0"
                                step="any"
                                value={
                                  inlineOverrides[row.rowNumber]?.costPrice ?? row.values.costPrice
                                }
                                onChange={(e) =>
                                  handleInlineEdit(row.rowNumber, "costPrice", e.target.value)
                                }
                                placeholder="—"
                                className="w-full border-0 p-0 text-right text-sm text-slate-900 tabular-nums focus:outline-none bg-transparent"
                              />
                            </div>
                          ) : (
                            <span className="text-slate-900">
                              ₹{row.normalized ? row.normalized.costPrice : row.values.costPrice}
                            </span>
                          )}
                        </td>

                        {/* Sell Price */}
                        <td className="py-3.5 px-4 text-right tabular-nums">
                          {row.errors.sellPrice ? (
                            <div className="inline-flex items-center bg-white border border-rose-500 rounded-lg px-2.5 py-1 w-24 focus-within:ring-2 focus-within:ring-indigo-500">
                              <span className="text-slate-400 text-xs mr-1">₹</span>
                              <input
                                aria-label={`Enter Sell Price for ${row.values.name || `row ${row.rowNumber}`}`}
                                type="number"
                                min="0"
                                step="any"
                                value={
                                  inlineOverrides[row.rowNumber]?.sellPrice ?? row.values.sellPrice
                                }
                                onChange={(e) =>
                                  handleInlineEdit(row.rowNumber, "sellPrice", e.target.value)
                                }
                                placeholder="—"
                                className="w-full border-0 p-0 text-right text-sm text-slate-900 tabular-nums focus:outline-none bg-transparent"
                              />
                            </div>
                          ) : (
                            <span className="text-slate-900">
                              ₹{row.normalized ? row.normalized.sellPrice : row.values.sellPrice}
                            </span>
                          )}
                        </td>

                        {/* Opening Stock */}
                        <td className="py-3.5 px-4 text-right tabular-nums">
                          {row.errors.openingStock ? (
                            <input
                              aria-label={`Enter Opening Stock for ${row.values.name || `row ${row.rowNumber}`}`}
                              type="number"
                              min="0"
                              step="any"
                              value={
                                inlineOverrides[row.rowNumber]?.openingStock ??
                                row.values.openingStock
                              }
                              onChange={(e) =>
                                handleInlineEdit(row.rowNumber, "openingStock", e.target.value)
                              }
                              placeholder="0"
                              className="w-20 bg-white border border-rose-500 rounded-lg px-2.5 py-1 text-right text-sm text-slate-900 tabular-nums focus:outline-none focus:ring-2 focus:ring-indigo-500"
                            />
                          ) : (
                            <span className="text-slate-900">
                              {row.normalized
                                ? row.normalized.openingStock
                                : row.values.openingStock || "0"}
                            </span>
                          )}
                        </td>

                        {/* Status */}
                        <td className="py-3.5 px-6 whitespace-nowrap">
                          {isError ? (
                            <span className="inline-flex items-center gap-1.5 text-rose-700 text-xs font-medium">
                              <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
                              <span>{row.primaryIssue}</span>
                            </span>
                          ) : isWarning ? (
                            <span className="inline-flex items-center gap-1.5 text-amber-700 text-xs font-medium">
                              <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
                              <span>{row.primaryIssue}</span>
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1.5 text-emerald-700 text-xs font-medium">
                              <span className="w-1.5 h-1.5 rounded-full bg-emerald-600" />
                              <span>Ready</span>
                            </span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* Sticky Bottom Action Bar */}
            <div className="sticky bottom-0 bg-white border-t border-slate-200 px-6 py-4 flex flex-wrap items-center justify-between gap-4">
              <div className="flex flex-wrap items-center gap-5">
                <p className="text-sm text-slate-900 tabular-nums">
                  <span className="font-semibold text-emerald-700">
                    {validation.validCount} valid {validation.validCount === 1 ? "row" : "rows"}{" "}
                    ready
                  </span>
                  {validation.warningCount > 0 && (
                    <>
                      <span className="text-slate-400 mx-1.5">·</span>
                      <span className="font-semibold text-amber-700">
                        {validation.warningCount}{" "}
                        {validation.warningCount === 1 ? "warning" : "warnings"}
                      </span>
                    </>
                  )}
                  {validation.invalidCount > 0 && (
                    <>
                      <span className="text-slate-400 mx-1.5">·</span>
                      <span className="font-semibold text-rose-700">
                        {validation.invalidCount}{" "}
                        {validation.invalidCount === 1 ? "row needs" : "rows need"} attention
                      </span>
                    </>
                  )}
                </p>

                <label className="inline-flex items-center gap-2 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={skipInvalidRows}
                    onChange={(e) => setSkipInvalidRows(e.target.checked)}
                    className="rounded border-slate-300 text-indigo-600 focus:ring-indigo-500 w-4 h-4"
                  />
                  <span className="text-sm font-medium text-slate-600">Skip invalid rows</span>
                </label>

                <label
                  className="inline-flex items-center gap-2 cursor-pointer select-none"
                  title="By default, existing SKU stock levels are preserved when re-importing."
                >
                  <input
                    type="checkbox"
                    checked={overwriteStock}
                    onChange={(e) => setOverwriteStock(e.target.checked)}
                    className="rounded border-slate-300 text-indigo-600 focus:ring-indigo-500 w-4 h-4"
                  />
                  <span className="text-sm font-medium text-slate-600">
                    Overwrite existing stock
                  </span>
                </label>
              </div>

              <div className="flex items-center gap-3">
                <button
                  type="button"
                  onClick={handleCancel}
                  disabled={isImporting}
                  className="bg-white border border-slate-300 text-slate-800 hover:bg-slate-50 px-4 py-2.5 rounded-lg text-sm font-medium transition-colors disabled:opacity-50"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={handleImport}
                  disabled={!canImport}
                  className="bg-indigo-600 text-white hover:bg-indigo-700 px-5 py-2.5 rounded-lg text-sm font-medium flex items-center gap-2 transition-colors tabular-nums disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {isImporting ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      <span>
                        Importing
                        {importProgress
                          ? ` (${importProgress.done}/${importProgress.total})`
                          : "..."}
                      </span>
                    </>
                  ) : (
                    <span>
                      Import {validation.importableRows.length}{" "}
                      {validation.importableRows.length === 1 ? "Item" : "Items"}
                    </span>
                  )}
                </button>
              </div>
            </div>
          </>
        )}
      </section>

      {/* 3. Live Store Inventory Snapshot */}
      <section className="bg-white border border-slate-200 rounded-xl overflow-hidden shadow-sm">
        <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between gap-4">
          <div className="flex items-center gap-2.5">
            <Package className="w-5 h-5 text-indigo-600" />
            <h3 className="text-sm font-semibold text-slate-900">
              Store Inventory Catalog ({inventory.length} SKUs)
            </h3>
          </div>
          <button
            type="button"
            onClick={loadInventory}
            disabled={isLoadingInventory}
            className="text-xs font-medium text-slate-600 hover:text-indigo-600 flex items-center gap-1.5 transition-colors"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isLoadingInventory ? "animate-spin" : ""}`} />
            <span>Refresh</span>
          </button>
        </div>

        {inventory.length === 0 ? (
          <div className="px-6 py-8 text-center text-sm text-slate-500">
            No items imported yet. Upload a CSV or Excel sheet above to populate your store catalog.
          </div>
        ) : (
          <div className="overflow-x-auto max-h-80 overflow-y-auto">
            <table className="w-full text-left border-collapse text-sm">
              <thead className="bg-slate-50/70 sticky top-0">
                <tr className="border-b border-slate-200">
                  <th className="py-2.5 px-6 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                    SKU
                  </th>
                  <th className="py-2.5 px-4 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                    Item Name
                  </th>
                  <th className="py-2.5 px-4 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                    Category
                  </th>
                  <th className="py-2.5 px-4 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                    Unit
                  </th>
                  <th className="py-2.5 px-4 text-[11px] font-semibold uppercase tracking-wider text-slate-500 text-right">
                    Cost
                  </th>
                  <th className="py-2.5 px-4 text-[11px] font-semibold uppercase tracking-wider text-slate-500 text-right">
                    Sell
                  </th>
                  <th className="py-2.5 px-6 text-[11px] font-semibold uppercase tracking-wider text-slate-500 text-right">
                    Stock
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {inventory.map((item) => (
                  <tr key={item.id || item.sku} className="hover:bg-slate-50/60">
                    <td className="py-2.5 px-6 text-xs font-medium text-slate-700 tabular-nums">
                      {item.sku}
                    </td>
                    <td className="py-2.5 px-4 font-medium text-slate-900">{item.name}</td>
                    <td className="py-2.5 px-4 text-slate-500">{item.category || "—"}</td>
                    <td className="py-2.5 px-4 text-slate-500">{item.unit}</td>
                    <td className="py-2.5 px-4 text-right text-slate-700 tabular-nums">
                      ₹{item.costPrice}
                    </td>
                    <td className="py-2.5 px-4 text-right text-slate-900 font-medium tabular-nums">
                      ₹{item.sellPrice}
                    </td>
                    <td className="py-2.5 px-6 text-right font-semibold text-slate-900 tabular-nums">
                      {item.currentStock}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
};
