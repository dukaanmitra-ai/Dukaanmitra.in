import React, { useState, useMemo } from "react";
import {
  Search,
  Package,
  AlertTriangle,
  RefreshCw,
  Plus,
  CheckCircle2,
} from "lucide-react";
import { InventoryProduct, restockInventoryItem } from "../../services/posService";

interface InventoryTabProps {
  storeId: string;
  inventory: InventoryProduct[];
  isLoading: boolean;
  isOfflineFallback: boolean;
  onRefresh: () => void;
  onInventoryUpdated: (updated: InventoryProduct[]) => void;
}

export const InventoryTab: React.FC<InventoryTabProps> = ({
  storeId,
  inventory,
  isLoading,
  isOfflineFallback,
  onRefresh,
  onInventoryUpdated,
}) => {
  const [searchQuery, setSearchQuery] = useState("");
  const [showLowStockOnly, setShowLowStockOnly] = useState(false);
  const [restockTargetId, setRestockTargetId] = useState<string | null>(null);
  const [restockQty, setRestockQty] = useState<number>(10);
  const [isRestocking, setIsRestocking] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  const lowStockCount = useMemo(
    () =>
      inventory.filter((p) => !p.isService && p.currentStock <= p.lowStockAlert)
        .length,
    [inventory]
  );

  const totalInventoryValue = useMemo(
    () =>
      inventory.reduce(
        (acc, p) => acc + (p.isService ? 0 : p.currentStock * p.sellPrice),
        0
      ),
    [inventory]
  );

  const filtered = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return inventory.filter((p) => {
      if (showLowStockOnly && (p.isService || p.currentStock > p.lowStockAlert)) {
        return false;
      }
      if (!q) return true;
      return (
        p.name.toLowerCase().includes(q) ||
        p.sku.toLowerCase().includes(q) ||
        (p.hsn || "").toLowerCase().includes(q) ||
        (p.category || "").toLowerCase().includes(q)
      );
    });
  }, [inventory, searchQuery, showLowStockOnly]);

  const handleConfirmRestock = async (product: InventoryProduct) => {
    const qty = Math.max(1, Number(restockQty) || 0);
    setIsRestocking(true);
    setStatusMessage(null);
    try {
      await restockInventoryItem(storeId, product, qty);
      const updated = inventory.map((p) =>
        p.id === product.id ? { ...p, currentStock: p.currentStock + qty } : p
      );
      onInventoryUpdated(updated);
      setRestockTargetId(null);
      setRestockQty(10);
      setStatusMessage(`Restocked +${qty} ${product.unit} of ${product.name}`);
    } finally {
      setIsRestocking(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* KPI Summary Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="bg-white border border-slate-200 rounded-xl p-4 flex items-center justify-between">
          <div>
            <p className="text-xs font-medium text-slate-500">Total Active SKUs</p>
            <p className="text-2xl font-bold text-slate-900 tabular-nums mt-0.5">
              {inventory.length}
            </p>
          </div>
          <div className="w-10 h-10 rounded-lg bg-indigo-50 text-indigo-600 flex items-center justify-center">
            <Package className="w-5 h-5" />
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-4 flex items-center justify-between">
          <div>
            <p className="text-xs font-medium text-slate-500">Low Stock Alerts</p>
            <p className="text-2xl font-bold text-amber-600 tabular-nums mt-0.5">
              {lowStockCount}
            </p>
          </div>
          <div className="w-10 h-10 rounded-lg bg-amber-50 text-amber-600 flex items-center justify-center">
            <AlertTriangle className="w-5 h-5" />
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-4 flex items-center justify-between">
          <div>
            <p className="text-xs font-medium text-slate-500">Catalog Stock Value</p>
            <p className="text-2xl font-bold text-emerald-700 tabular-nums mt-0.5">
              ₹{totalInventoryValue.toLocaleString("en-IN")}
            </p>
          </div>
          <button
            type="button"
            onClick={onRefresh}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isLoading ? "animate-spin" : ""}`} />
            <span>Sync</span>
          </button>
        </div>
      </div>

      {statusMessage && (
        <div className="flex items-center gap-2 text-xs font-medium text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-lg px-4 py-2.5">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>{statusMessage}</span>
        </div>
      )}

      {/* Live Inventory Table Card */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden shadow-xs">
        <div className="p-4 sm:p-5 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              Live Store Inventory
            </h2>
            <p className="text-xs text-slate-500">
              {isOfflineFallback
                ? "Demo catalog active (syncs with GET /stores/:storeId/inventory when connected)"
                : "Synced live with core-engine inventory ledger"}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <div className="relative">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Filter SKU, name, HSN..."
                className="pl-9 pr-3 py-2 bg-white border border-slate-300 rounded-lg text-xs text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-500"
              />
            </div>

            <button
              type="button"
              onClick={() => setShowLowStockOnly((prev) => !prev)}
              className={
                showLowStockOnly
                  ? "px-3 py-2 rounded-lg text-xs font-medium bg-amber-100 text-amber-900 border border-amber-300"
                  : "px-3 py-2 rounded-lg text-xs font-medium bg-white text-slate-700 border border-slate-300 hover:bg-slate-50"
              }
            >
              Low Stock Only ({lowStockCount})
            </button>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                <th className="py-3 px-4">Product &amp; SKU</th>
                <th className="py-3 px-4">HSN Code</th>
                <th className="py-3 px-4">GST Slab</th>
                <th className="py-3 px-4 text-right">MRP / Price</th>
                <th className="py-3 px-4">Stock Status</th>
                <th className="py-3 px-4 text-right">Restock Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-sm">
              {filtered.map((product) => {
                const isOut = !product.isService && product.currentStock <= 0;
                const isLow =
                  !product.isService &&
                  product.currentStock > 0 &&
                  product.currentStock <= product.lowStockAlert;
                const isEditing = restockTargetId === product.id;

                return (
                  <tr key={product.id} className="hover:bg-slate-50/70 transition-colors">
                    <td className="py-3.5 px-4">
                      <p className="font-semibold text-slate-900">{product.name}</p>
                      <p className="text-xs text-slate-500 tabular-nums">
                        {product.sku}
                        {product.category ? ` • ${product.category}` : ""}
                      </p>
                    </td>
                    <td className="py-3.5 px-4 font-mono text-xs text-slate-700">
                      {product.hsn || "N/A"}
                    </td>
                    <td className="py-3.5 px-4">
                      <span className="px-2 py-0.5 rounded-md bg-indigo-50 text-indigo-700 text-xs font-medium tabular-nums">
                        {product.taxRate}% GST
                      </span>
                    </td>
                    <td className="py-3.5 px-4 text-right font-semibold text-slate-900 tabular-nums">
                      ₹{product.sellPrice.toFixed(2)}
                    </td>
                    <td className="py-3.5 px-4">
                      <span
                        className={
                          isOut
                            ? "inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium bg-rose-100 text-rose-700 tabular-nums"
                            : isLow
                              ? "inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium bg-amber-100 text-amber-800 tabular-nums"
                              : "inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium bg-emerald-100 text-emerald-800 tabular-nums"
                        }
                      >
                        {product.currentStock} {product.unit}
                        {isOut ? " (Out of Stock)" : isLow ? " (Low Stock)" : ""}
                      </span>
                    </td>
                    <td className="py-3.5 px-4 text-right">
                      {isEditing ? (
                        <div className="inline-flex items-center gap-1.5">
                          <input
                            type="number"
                            min={1}
                            value={restockQty}
                            onChange={(e) => setRestockQty(parseInt(e.target.value, 10) || 1)}
                            aria-label={`Restock quantity for ${product.name}`}
                            className="w-16 px-2 py-1 border border-slate-300 rounded-md text-xs text-right tabular-nums"
                          />
                          <button
                            type="button"
                            disabled={isRestocking}
                            onClick={() => handleConfirmRestock(product)}
                            className="px-2.5 py-1 rounded-md bg-indigo-600 text-white text-xs font-medium hover:bg-indigo-700 disabled:opacity-50"
                          >
                            Save
                          </button>
                          <button
                            type="button"
                            onClick={() => setRestockTargetId(null)}
                            className="px-2 py-1 rounded-md border border-slate-300 text-xs text-slate-600 hover:bg-slate-50"
                          >
                            Cancel
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => {
                            setRestockTargetId(product.id);
                            setRestockQty(10);
                          }}
                          data-testid={`restock-btn-${product.sku}`}
                          className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-medium transition-colors"
                        >
                          <Plus className="w-3.5 h-3.5" />
                          <span>Restock</span>
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
