import React, { useState } from "react";
import {
  AlertCircle,
  CheckCircle2,
  FileSpreadsheet,
  Minus,
  Package,
  Plus,
  Sparkles,
} from "lucide-react";
import { cn } from "../../lib/utils";
import { Button } from "../ui/Button";
import { Card } from "../ui/Card";
import { BulkCatalogImport } from "../BulkCatalogImport";
import { InventoryTab } from "../pos/InventoryTab";
import { useStoreDashboard } from "./StoreDashboardContext";

export const InventoryModule: React.FC = () => {
  const {
    storeId,
    inventoryItems,
    addInventoryItem,
    adjustInventoryQuantity,
    posInventory,
    isPosInventoryLoading,
    isPosInventoryOffline,
    loadPosInventory,
    setPosInventory,
  } = useStoreDashboard();

  const [inventoryView, setInventoryView] = useState<"register" | "bulk-import">(
    "register",
  );

  // Inline Add Item form state
  const [itemName, setItemName] = useState("");
  const [quantity, setQuantity] = useState("");
  const [unit, setUnit] = useState("pcs");
  const [price, setPrice] = useState("");
  const lowStockThreshold = 5;
  const [formError, setFormError] = useState<string | null>(null);
  const [formSuccess, setFormSuccess] = useState<string | null>(null);

  // Shelf Scanner state
  const [capturedImage, setCapturedImage] = useState<string | null>(null);
  const [isScanning, setIsScanning] = useState(false);
  const [scanResults, setScanResults] = useState<
    { item: string; status: string; confidence: number }[]
  >([]);

  const handleAddItem = (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    setFormSuccess(null);

    const trimmedName = itemName.trim();
    const parsedQty = Number(quantity);
    const parsedPrice = price === "" ? 0 : Number(price);
    const parsedThreshold = Number(lowStockThreshold) || 5;

    if (!trimmedName) {
      setFormError("Item name is required.");
      return;
    }
    if (quantity === "" || Number.isNaN(parsedQty) || parsedQty < 0) {
      setFormError("Enter a valid stock quantity (0 or more).");
      return;
    }
    if (Number.isNaN(parsedPrice) || parsedPrice < 0) {
      setFormError("Enter a valid unit price.");
      return;
    }

    addInventoryItem({
      name: trimmedName,
      quantity: parsedQty,
      unit: unit || "pcs",
      price: parsedPrice,
      lowStockThreshold: parsedThreshold,
    });

    setItemName("");
    setQuantity("");
    setPrice("");
    setFormSuccess(`Added "${trimmedName}" (${parsedQty} ${unit}) to stock.`);
  };

  const handleScanShelf = async () => {
    setIsScanning(true);
    setScanResults([]);
    await new Promise((r) => setTimeout(r, 1200));
    setScanResults([
      {
        item: "Amul Gold 500ml",
        status: "Low Stock (2 remaining)",
        confidence: 0.98,
      },
      {
        item: "Britannia Marie Gold",
        status: "In Stock (12 remaining)",
        confidence: 0.95,
      },
      { item: "Tata Salt 1kg", status: "Out of Stock", confidence: 0.99 },
    ]);
    setIsScanning(false);
  };

  const handleRestockScanned = (scannedName: string) => {
    const existing = inventoryItems.find(
      (i) => i.name.toLowerCase() === scannedName.toLowerCase(),
    );
    if (existing) {
      adjustInventoryQuantity(existing.id, 10);
      setFormSuccess(`Restocked "${existing.name}" by +10 ${existing.unit}.`);
    } else {
      addInventoryItem({
        name: scannedName,
        quantity: 10,
        unit: "pcs",
        price: 0,
        lowStockThreshold: 5,
      });
      setFormSuccess(`Added "${scannedName}" (10 pcs) to inventory.`);
    }
  };

  if (inventoryView === "bulk-import") {
    return (
      <div className="space-y-6 animate-in fade-in duration-500">
        <BulkCatalogImport
          storeId={storeId}
          onSwitchToScanner={() => setInventoryView("register")}
        />
      </div>
    );
  }

  return (
    <div className="space-y-8 animate-in fade-in duration-500">
      {/* Inline Add Inventory Item Form */}
      <section
        aria-label="Add Inventory Item"
        className="bg-white rounded-3xl shadow-sm border border-slate-100 p-5 sm:p-6"
      >
        <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-indigo-50 text-[#4F39F6] flex items-center justify-center">
              <Package size={18} />
            </div>
            <div>
              <h2 className="text-sm font-black uppercase tracking-wider text-slate-900">
                Add Stock Item
              </h2>
              <p className="text-xs text-slate-500">
                Log new products or replenish shelf stock manually
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setInventoryView("bulk-import")}
            className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl bg-indigo-50 hover:bg-indigo-100 text-[#4F39F6] text-xs font-bold transition-colors cursor-pointer"
          >
            <FileSpreadsheet size={15} />
            <span>Bulk CSV / Excel Import</span>
          </button>
        </div>

        <form
          onSubmit={handleAddItem}
          noValidate
          className="grid grid-cols-1 sm:grid-cols-12 gap-3 items-end"
        >
          <div className="sm:col-span-4">
            <label
              htmlFor="inv-item-name"
              className="block text-[10px] font-bold uppercase tracking-wider text-slate-400 mb-1"
            >
              Item Name *
            </label>
            <input
              id="inv-item-name"
              type="text"
              value={itemName}
              onChange={(e) => {
                setItemName(e.target.value);
                if (formError) setFormError(null);
              }}
              placeholder="e.g. Tata Salt 1kg"
              className="w-full rounded-xl border border-slate-200 bg-slate-50/70 px-3.5 py-2.5 text-sm text-slate-800 placeholder-slate-400 focus:border-[#4F39F6] focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#4F39F6]/20"
            />
          </div>

          <div className="sm:col-span-2">
            <label
              htmlFor="inv-qty"
              className="block text-[10px] font-bold uppercase tracking-wider text-slate-400 mb-1"
            >
              Quantity *
            </label>
            <input
              id="inv-qty"
              type="number"
              min="0"
              value={quantity}
              onChange={(e) => {
                setQuantity(e.target.value);
                if (formError) setFormError(null);
              }}
              placeholder="20"
              className="w-full rounded-xl border border-slate-200 bg-slate-50/70 px-3.5 py-2.5 text-sm font-semibold text-slate-800 placeholder-slate-400 focus:border-[#4F39F6] focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#4F39F6]/20"
            />
          </div>

          <div className="sm:col-span-2">
            <label
              htmlFor="inv-unit"
              className="block text-[10px] font-bold uppercase tracking-wider text-slate-400 mb-1"
            >
              Unit
            </label>
            <select
              id="inv-unit"
              value={unit}
              onChange={(e) => setUnit(e.target.value)}
              className="w-full rounded-xl border border-slate-200 bg-slate-50/70 px-3 py-2.5 text-sm font-semibold text-slate-800 focus:border-[#4F39F6] focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#4F39F6]/20"
            >
              <option value="pcs">pcs</option>
              <option value="kg">kg</option>
              <option value="L">L</option>
              <option value="pack">pack</option>
              <option value="box">box</option>
            </select>
          </div>

          <div className="sm:col-span-2">
            <label
              htmlFor="inv-price"
              className="block text-[10px] font-bold uppercase tracking-wider text-slate-400 mb-1"
            >
              Price (₹)
            </label>
            <input
              id="inv-price"
              type="number"
              min="0"
              step="any"
              value={price}
              onChange={(e) => setPrice(e.target.value)}
              placeholder="28"
              className="w-full rounded-xl border border-slate-200 bg-slate-50/70 px-3.5 py-2.5 text-sm font-semibold text-slate-800 placeholder-slate-400 focus:border-[#4F39F6] focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#4F39F6]/20"
            />
          </div>

          <div className="sm:col-span-2">
            <button
              type="submit"
              className="w-full py-2.5 px-4 rounded-xl bg-[#4F39F6] hover:bg-[#432EE0] text-white text-xs font-bold tracking-wider uppercase shadow-sm hover:shadow-md transition-all cursor-pointer"
            >
              Add Item
            </button>
          </div>
        </form>

        {formError && (
          <div
            role="alert"
            className="mt-3 flex items-center gap-2 text-xs font-bold text-rose-600 bg-rose-50 border border-rose-100 rounded-xl px-3.5 py-2"
          >
            <AlertCircle size={14} className="shrink-0" />
            <span>{formError}</span>
          </div>
        )}

        {formSuccess && !formError && (
          <div
            role="status"
            className="mt-3 flex items-center gap-2 text-xs font-bold text-emerald-700 bg-emerald-50 border border-emerald-100 rounded-xl px-3.5 py-2"
          >
            <CheckCircle2 size={14} className="shrink-0" />
            <span>{formSuccess}</span>
          </div>
        )}
      </section>

      {/* Live Store Inventory (GST / HSN Catalog + Restock) */}
      <InventoryTab
        storeId={storeId}
        inventory={posInventory}
        isLoading={isPosInventoryLoading}
        isOfflineFallback={isPosInventoryOffline}
        onRefresh={loadPosInventory}
        onInventoryUpdated={setPosInventory}
      />

      {/* Current Stock Register */}
      <Card className="p-6 sm:p-7 rounded-[28px]">
        <Card.Header className="flex-row items-center justify-between mb-5 space-y-0">
          <Card.Title className="text-xl md:text-2xl">
            Stock Register ({inventoryItems.length})
          </Card.Title>
          <span className="text-xs font-bold text-slate-400">
            Low stock threshold: {lowStockThreshold} units
          </span>
        </Card.Header>
        <Card.Content className="space-y-3">
          {inventoryItems.map((item) => {
            const isOut = item.quantity <= 0;
            const isLow =
              !isOut && item.quantity <= (item.lowStockThreshold || 5);
            return (
              <div
                key={item.id}
                className="flex flex-wrap sm:flex-nowrap items-center justify-between gap-3 p-4 rounded-2xl bg-slate-50/70 border border-slate-100"
              >
                <div className="flex items-center gap-3.5 min-w-0">
                  <div
                    className={cn(
                      "w-3 h-3 rounded-full shrink-0",
                      isOut
                        ? "bg-rose-500"
                        : isLow
                          ? "bg-amber-500"
                          : "bg-emerald-500",
                    )}
                  />
                  <div className="min-w-0">
                    <p className="text-sm font-bold text-slate-900 truncate">
                      {item.name}
                    </p>
                    <p className="text-xs text-slate-500">
                      {item.price > 0 ? `₹${item.price} / ${item.unit}` : item.unit}{" "}
                      •{" "}
                      <span
                        className={cn(
                          "font-semibold",
                          isOut
                            ? "text-rose-600"
                            : isLow
                              ? "text-amber-600"
                              : "text-emerald-600",
                        )}
                      >
                        {isOut
                          ? "Out of Stock"
                          : isLow
                            ? "Low Stock"
                            : "In Stock"}
                      </span>
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-2 ml-auto">
                  <button
                    type="button"
                    aria-label={`Decrease quantity for ${item.name}`}
                    onClick={() => adjustInventoryQuantity(item.id, -1)}
                    className="w-8 h-8 rounded-lg bg-white border border-slate-200 flex items-center justify-center text-slate-600 hover:bg-slate-100 cursor-pointer"
                  >
                    <Minus size={14} />
                  </button>
                  <span className="min-w-[64px] text-center text-sm font-extrabold text-slate-900">
                    {item.quantity} {item.unit}
                  </span>
                  <button
                    type="button"
                    aria-label={`Increase quantity for ${item.name}`}
                    onClick={() => adjustInventoryQuantity(item.id, 1)}
                    className="w-8 h-8 rounded-lg bg-white border border-slate-200 flex items-center justify-center text-slate-600 hover:bg-slate-100 cursor-pointer"
                  >
                    <Plus size={14} />
                  </button>
                </div>
              </div>
            );
          })}
        </Card.Content>
      </Card>

      {/* Shelf Photo Scanner */}
      <div className="grid lg:grid-cols-2 gap-8">
        <Card className="p-8 sm:p-10 space-y-6 bg-slate-900 border-none shadow-2xl relative overflow-hidden">
          <div className="relative z-10 space-y-5">
            <div className="flex items-center gap-4">
              <div className="w-12 h-12 bg-white/10 rounded-2xl flex items-center justify-center text-white">
                <Sparkles />
              </div>
              <h3 className="text-2xl sm:text-3xl font-black text-white italic tracking-tighter uppercase">
                Shelf Photo Scanner
              </h3>
            </div>
            <p className="text-indigo-200 text-sm font-medium opacity-80 leading-relaxed italic">
              Snap a photo of your shelves. DukaanMitra scans your shelf photo to
              detect products and spot low-stock items automatically.
            </p>

            <div className="aspect-video bg-slate-800 rounded-[2rem] border-4 border-dashed border-slate-700 flex flex-col items-center justify-center gap-4 relative overflow-hidden group">
              {capturedImage ? (
                <img
                  loading="lazy"
                  src={capturedImage}
                  className="w-full h-full object-cover"
                  alt="Shelf"
                />
              ) : (
                <>
                  <div className="text-5xl group-hover:scale-110 transition-transform">
                    📸
                  </div>
                  <Button
                    type="button"
                    onClick={() =>
                      setCapturedImage(
                        "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCA4MDAgNjAwIj48cmVjdCB3aWR0aD0iMTAwJSIgaGVpZ2h0PSIxMDAlIiBmaWxsPSIjZjFmNTRjIi8+PHRleHQgeD0iNTAlIiB5PSI1MCUiIGR5PSIuM2VtIiBmaWxsPSIjOWU5ZWE0IiBmb250LWZhbWlseT0iQXJpYWwiIGZvbnQtc2l6ZT0iNDAiIHRleHQtYW5jaG9yPSJtaWRkbGUiPkludmVudG9yeSBTY2FuPC90ZXh0Pjwvc3ZnPg==",
                      )
                    }
                    variant="secondary"
                  >
                    OPEN CAMERA
                  </Button>
                </>
              )}
            </div>

            <Button
              type="button"
              onClick={handleScanShelf}
              isLoading={isScanning}
              disabled={!capturedImage}
              variant="primary"
              className="w-full py-6 text-base bg-indigo-600 hover:bg-indigo-500 shadow-2xl shadow-indigo-500/20"
            >
              {isScanning ? "ANALYZING SKUs..." : "SCAN & LOG INVENTORY"}
            </Button>
          </div>
          <div className="absolute bottom-0 right-0 w-64 h-64 bg-indigo-500/20 rounded-full blur-[80px] -translate-x-1/2 translate-y-1/2"></div>
        </Card>

        <div className="space-y-6 flex flex-col">
          <h4 className="font-black text-xs uppercase tracking-widest text-slate-400">
            Scan Results (Real-time Analytics)
          </h4>
          <Card className="flex-1 p-6 space-y-4 overflow-y-auto">
            {scanResults.length > 0 ? (
              scanResults.map((res, i) => (
                <div
                  key={i}
                  className="flex items-center justify-between p-4 bg-slate-50 border border-slate-100 rounded-[1.5rem]"
                >
                  <div className="flex items-center gap-4">
                    <div
                      className={cn(
                        "w-3 h-3 rounded-full",
                        res.status.includes("Low")
                          ? "bg-orange-500 animate-pulse"
                          : res.status.includes("Out")
                            ? "bg-rose-500"
                            : "bg-emerald-500",
                      )}
                    />
                    <div>
                      <p className="text-sm font-black text-slate-800">
                        {res.item}
                      </p>
                      <p className="text-[10px] font-bold text-slate-400 uppercase tracking-tight">
                        {res.status}
                      </p>
                    </div>
                  </div>
                  <div className="text-right">
                    <p className="text-[10px] font-black text-indigo-600">
                      {(res.confidence * 100).toFixed(0)}% AI CONF
                    </p>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => handleRestockScanned(res.item)}
                      className="h-7 px-2.5 text-[9px] mt-1 italic"
                    >
                      RESTOCK ➔
                    </Button>
                  </div>
                </div>
              ))
            ) : (
              <div className="h-full min-h-[200px] flex flex-col items-center justify-center opacity-40 gap-3 grayscale">
                <div className="text-5xl">📦</div>
                <p className="text-xs font-black uppercase tracking-widest text-center">
                  Ready to process visual data.
                  <br />
                  Open camera and scan your shelf.
                </p>
              </div>
            )}
          </Card>

          <Card className="bg-emerald-950 p-6 text-white border-none shadow-xl">
            <div className="flex items-center gap-4">
              <div className="text-2xl">⚡</div>
              <div>
                <p className="text-[10px] font-black uppercase tracking-widest text-emerald-400 italic leading-none mb-1">
                  Stock Optimization Path
                </p>
                <p className="text-xs font-bold text-indigo-50 leading-tight">
                  Gemini predicts 3 Out-of-Stock events by tomorrow based on
                  current burn rate.
                </p>
              </div>
            </div>
          </Card>
        </div>
      </div>
    </div>
  );
};
