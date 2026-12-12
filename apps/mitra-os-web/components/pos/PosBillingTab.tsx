import React, { useState, useMemo } from "react";
import {
  Search,
  ScanBarcode,
  Plus,
  Minus,
  Phone,
  Banknote,
  QrCode,
  Wallet,
  Printer,
  FileDown,
  Send,
  Trash2,
  AlertCircle,
} from "lucide-react";
import {
  InventoryProduct,
  CartItem,
  CompletedInvoice,
  calculatePosGst,
  submitPosCheckout,
  incrementInvoiceNumberString,
} from "../../services/posService";
import { ThermalReceiptModal } from "./ThermalReceiptModal";

interface PosBillingTabProps {
  storeId: string;
  storeName: string;
  storeGstin: string | null;
  inventory: InventoryProduct[];
  nextInvoiceNumber: string;
  onCheckoutSuccess: (invoice: CompletedInvoice, updatedInventory: InventoryProduct[], nextInvoiceNum: string) => void;
}

export const PosBillingTab: React.FC<PosBillingTabProps> = ({
  storeId,
  storeName,
  storeGstin,
  inventory,
  nextInvoiceNumber,
  onCheckoutSuccess,
}) => {
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedCategory, setSelectedCategory] = useState("All");
  const [cart, setCart] = useState<CartItem[]>([]);
  const [buyerMode, setBuyerMode] = useState<"walkin" | "gst">("walkin");
  const [customerPhone, setCustomerPhone] = useState("");
  const [customerName, setCustomerName] = useState("");
  const [customerGstin, setCustomerGstin] = useState("");
  const [interStateOverride, setInterStateOverride] = useState(false);
  const [paymentMode, setPaymentMode] = useState<"CASH" | "UPI" | "UDHAAR">("CASH");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [completedInvoice, setCompletedInvoice] = useState<CompletedInvoice | null>(null);
  const [lastInvoice, setLastInvoice] = useState<CompletedInvoice | null>(null);

  const categories = useMemo(() => {
    const cats = new Set<string>(["All", "Dairy", "Staples", "Snacks"]);
    inventory.forEach((p) => {
      if (p.category) cats.add(p.category);
    });
    return Array.from(cats);
  }, [inventory]);

  const filteredProducts = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return inventory.filter((p) => {
      const matchesCat =
        selectedCategory === "All" ||
        (p.category || "").toLowerCase() === selectedCategory.toLowerCase();
      const matchesQuery =
        !q ||
        p.name.toLowerCase().includes(q) ||
        p.sku.toLowerCase().includes(q) ||
        (p.hsn || "").toLowerCase().includes(q) ||
        (p.barcode || "").toLowerCase().includes(q);
      return matchesCat && matchesQuery;
    });
  }, [inventory, searchQuery, selectedCategory]);

  const gstBreakdown = useMemo(
    () =>
      calculatePosGst(cart, {
        storeGstin,
        buyerGstin: buyerMode === "gst" ? customerGstin : null,
        isInterState: buyerMode === "gst" && interStateOverride ? true : undefined,
      }),
    [cart, storeGstin, buyerMode, customerGstin, interStateOverride]
  );

  const addToCart = (product: InventoryProduct) => {
    setErrorMsg(null);
    setCart((prev) => {
      const idx = prev.findIndex((c) => c.product.id === product.id);
      if (idx >= 0) {
        const nextQty = prev[idx].quantity + 1;
        if (!product.isService && nextQty > product.currentStock) {
          setErrorMsg(`Only ${product.currentStock} ${product.unit} of ${product.name} in stock.`);
          return prev;
        }
        return prev.map((c, i) => (i === idx ? { ...c, quantity: nextQty } : c));
      }
      if (!product.isService && product.currentStock < 1) {
        setErrorMsg(`${product.name} is out of stock.`);
        return prev;
      }
      return [...prev, { product, quantity: 1 }];
    });
  };

  const updateCartQty = (productId: string, delta: number) => {
    setErrorMsg(null);
    setCart((prev) =>
      prev
        .map((item) => {
          if (item.product.id !== productId) return item;
          const nextQty = item.quantity + delta;
          if (!item.product.isService && nextQty > item.product.currentStock) {
            setErrorMsg(`Only ${item.product.currentStock} ${item.product.unit} available.`);
            return item;
          }
          return { ...item, quantity: nextQty };
        })
        .filter((item) => item.quantity > 0)
    );
  };

  const runCheckout = async (action: "print" | "pdf" | "whatsapp") => {
    if (cart.length === 0) {
      setErrorMsg("Add at least one item to the cart before checking out.");
      return;
    }

    setIsSubmitting(true);
    setErrorMsg(null);

    try {
      const invoice = await submitPosCheckout(storeId, storeName, storeGstin, cart, {
        paymentMode,
        customerPhone: customerPhone.trim() || undefined,
        customerName: buyerMode === "gst" ? customerName.trim() || undefined : undefined,
        customerGstin: buyerMode === "gst" ? customerGstin.trim() || undefined : undefined,
        isInterState: buyerMode === "gst" && interStateOverride ? true : undefined,
        nextInvoiceNumber,
      });

      // Immediately update local stock balances
      const qtySoldById = new Map<string, number>();
      cart.forEach((c) => qtySoldById.set(c.product.id, (qtySoldById.get(c.product.id) || 0) + c.quantity));
      const updatedInventory = inventory.map((p) => {
        const sold = qtySoldById.get(p.id) || 0;
        if (sold === 0 || p.isService) return p;
        return { ...p, currentStock: Math.max(0, p.currentStock - sold) };
      });

      const nextNum = incrementInvoiceNumberString(invoice.invoiceNumber);
      setLastInvoice(invoice);
      setCart([]);
      setCustomerPhone("");
      setCustomerName("");
      setCustomerGstin("");
      onCheckoutSuccess(invoice, updatedInventory, nextNum);

      if (action === "print") {
        setCompletedInvoice(invoice);
      } else if (action === "pdf") {
        const link = document.createElement("a");
        link.href = invoice.pdfUrl;
        link.download = `GST-Invoice-${invoice.invoiceNumber.replace(/[^a-zA-Z0-9-_]/g, "_")}.pdf`;
        link.target = "_blank";
        link.rel = "noopener noreferrer";
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        setCompletedInvoice(invoice);
      } else if (action === "whatsapp") {
        const cleanPhone = (invoice.customerPhone || "").replace(/[^\d]/g, "");
        const url = cleanPhone
          ? `https://wa.me/${cleanPhone}?text=${encodeURIComponent(invoice.whatsappSlip)}`
          : `https://wa.me/?text=${encodeURIComponent(invoice.whatsappSlip)}`;
        window.open(url, "_blank", "noopener,noreferrer");
        setCompletedInvoice(invoice);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Checkout failed. Please try again.");
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="flex flex-col lg:flex-row gap-5 items-start">
      {/* Left Column (60%): Store Catalog */}
      <section className="w-full lg:w-[60%] bg-white border border-slate-200 rounded-xl p-6 shadow-xs">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 mb-4">
          <h2 className="text-lg font-semibold text-slate-900">Store Catalog</h2>
          <span className="text-xs font-medium text-slate-500 tabular-nums">
            {filteredProducts.length} items shown
          </span>
        </div>

        {/* Search Input */}
        <div className="relative mb-4">
          <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search SKU, product name, or scan barcode..."
            aria-label="Search store catalog"
            className="w-full pl-10 pr-10 py-2.5 bg-white border border-slate-300 rounded-lg text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500"
          />
          <ScanBarcode
            className="w-4 h-4 text-slate-400 absolute right-3.5 top-1/2 -translate-y-1/2"
            aria-label="Barcode scanner ready"
          />
        </div>

        {/* Category Filter Chips */}
        <div className="flex flex-wrap items-center gap-2 mb-5">
          {categories.map((cat) => {
            const active = selectedCategory === cat;
            return (
              <button
                key={cat}
                type="button"
                onClick={() => setSelectedCategory(cat)}
                className={
                  active
                    ? "px-3.5 py-1.5 rounded-full text-xs font-medium bg-indigo-600 text-white transition-colors"
                    : "px-3.5 py-1.5 rounded-full text-xs font-medium bg-indigo-50/60 text-slate-600 border border-slate-200 hover:text-slate-900 transition-colors"
                }
              >
                {cat}
              </button>
            );
          })}
        </div>

        {/* 2-Column Product Grid */}
        {filteredProducts.length === 0 ? (
          <div className="py-12 text-center text-slate-400 text-sm border border-dashed border-slate-200 rounded-lg">
            No matching products in catalog.
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            {filteredProducts.map((product) => {
              const isOut = !product.isService && product.currentStock <= 0;
              const isLow =
                !product.isService &&
                product.currentStock > 0 &&
                product.currentStock <= product.lowStockAlert;
              return (
                <div
                  key={product.id}
                  className="border border-slate-200 rounded-lg p-4 bg-white flex flex-col justify-between gap-3 hover:border-indigo-500 transition-colors"
                >
                  <div>
                    <div className="flex items-start justify-between gap-2 mb-1">
                      <h3 className="text-sm font-semibold text-slate-900 leading-snug">
                        {product.name}
                      </h3>
                      <span className="text-sm font-semibold text-slate-900 tabular-nums shrink-0">
                        ₹{product.sellPrice}
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5 text-xs text-slate-500 tabular-nums">
                      <span>HSN {product.hsn || "N/A"}</span>
                      <span>•</span>
                      <span>{product.taxRate}% GST</span>
                    </div>
                  </div>

                  <div className="flex items-center justify-between gap-2 pt-2.5 border-t border-slate-100">
                    <span
                      className={
                        isOut
                          ? "px-2.5 py-0.5 rounded-full bg-rose-100 text-rose-700 text-xs font-medium tabular-nums"
                          : isLow
                            ? "px-2.5 py-0.5 rounded-full bg-amber-100 text-amber-800 text-xs font-medium tabular-nums"
                            : "px-2.5 py-0.5 rounded-full bg-emerald-100 text-emerald-800 text-xs font-medium tabular-nums"
                      }
                    >
                      {isOut
                        ? "Out of Stock"
                        : isLow
                          ? `Stock: ${product.currentStock} ${product.unit} (Low Stock)`
                          : `Stock: ${product.currentStock} ${product.unit}`}
                    </span>

                    <button
                      type="button"
                      disabled={isOut}
                      onClick={() => addToCart(product)}
                      data-testid={`add-product-${product.sku}`}
                      className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-indigo-600 text-white text-xs font-medium hover:bg-indigo-700 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>Add</span>
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Right Column (40%): GST Invoice Cart */}
      <aside className="w-full lg:w-[40%] bg-white border border-slate-200 rounded-xl p-6 flex flex-col gap-5 shadow-xs">
        {/* Cart Header */}
        <div className="flex items-center justify-between gap-2">
          <div>
            <h2 className="text-lg font-semibold text-slate-900">GST Invoice Cart</h2>
            <p className="text-xs font-medium text-slate-500 tabular-nums">
              Invoice #{nextInvoiceNumber}
            </p>
          </div>
          <span className="px-2.5 py-1 rounded-full bg-indigo-50/70 border border-slate-200 text-[11px] font-semibold text-slate-600">
            {buyerMode === "gst" && customerGstin.trim() ? "B2B GST" : "B2C Retail"}
          </span>
        </div>

        {/* Segmented Toggle: Walk-in Cash vs Phone / GST Buyer */}
        <div className="flex flex-col gap-2.5">
          <div className="grid grid-cols-2 p-1 rounded-lg bg-slate-100 border border-slate-200">
            <button
              type="button"
              onClick={() => {
                setBuyerMode("walkin");
                setInterStateOverride(false);
              }}
              className={
                buyerMode === "walkin"
                  ? "py-1.5 px-3 rounded-md text-xs font-medium bg-white text-slate-900 border border-slate-200 shadow-2xs transition-all"
                  : "py-1.5 px-3 rounded-md text-xs font-medium text-slate-500 hover:text-slate-900 transition-all"
              }
            >
              Walk-in Cash
            </button>
            <button
              type="button"
              onClick={() => setBuyerMode("gst")}
              className={
                buyerMode === "gst"
                  ? "py-1.5 px-3 rounded-md text-xs font-medium bg-white text-slate-900 border border-slate-200 shadow-2xs transition-all"
                  : "py-1.5 px-3 rounded-md text-xs font-medium text-slate-500 hover:text-slate-900 transition-all"
              }
            >
              Phone / GST Buyer
            </button>
          </div>

          <div className="relative">
            <Phone className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="tel"
              value={customerPhone}
              onChange={(e) => setCustomerPhone(e.target.value)}
              placeholder="Optional customer phone (+91)..."
              aria-label="Optional customer phone"
              className="w-full pl-9 pr-3 py-2 bg-white border border-slate-300 rounded-lg text-xs text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500"
            />
          </div>

          {buyerMode === "gst" && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-0.5">
              <input
                type="text"
                value={customerName}
                onChange={(e) => setCustomerName(e.target.value)}
                placeholder="Buyer / Business name"
                className="px-3 py-2 bg-white border border-slate-300 rounded-lg text-xs text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-500"
              />
              <input
                type="text"
                value={customerGstin}
                onChange={(e) => setCustomerGstin(e.target.value.toUpperCase())}
                placeholder="Buyer GSTIN (e.g. 07...)"
                className="px-3 py-2 bg-white border border-slate-300 rounded-lg text-xs text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-500 uppercase"
              />
              <label className="sm:col-span-2 flex items-center gap-2 text-xs text-slate-600 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={interStateOverride || gstBreakdown.isInterState}
                  onChange={(e) => setInterStateOverride(e.target.checked)}
                  className="rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                />
                <span>Inter-state supply (Apply IGST instead of CGST + SGST)</span>
              </label>
            </div>
          )}
        </div>

        {/* Compact Line-Item Table */}
        <div className="border-t border-b border-slate-200 divide-y divide-slate-100">
          {cart.length === 0 ? (
            <div className="py-8 text-center text-xs text-slate-400">
              Cart is empty. Click <span className="font-semibold text-indigo-600">+ Add</span> on any item to bill.
            </div>
          ) : (
            cart.map(({ product, quantity }) => (
              <div
                key={product.id}
                className="py-3 flex items-center justify-between gap-2.5"
              >
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium text-slate-900 truncate">
                    {product.name}
                  </p>
                  <p className="text-xs text-slate-500 tabular-nums">
                    HSN {product.hsn || "N/A"} • {product.taxRate}% GST
                  </p>
                </div>

                <div className="flex items-center border border-slate-200 rounded-lg bg-slate-50">
                  <button
                    type="button"
                    aria-label={`Decrease quantity of ${product.name}`}
                    onClick={() => updateCartQty(product.id, -1)}
                    className="px-2 py-1 text-slate-500 hover:text-slate-900"
                  >
                    {quantity === 1 ? (
                      <Trash2 className="w-3.5 h-3.5 text-rose-500" />
                    ) : (
                      <Minus className="w-3.5 h-3.5" />
                    )}
                  </button>
                  <span className="px-2 text-xs font-semibold text-slate-900 tabular-nums">
                    {quantity}
                  </span>
                  <button
                    type="button"
                    aria-label={`Increase quantity of ${product.name}`}
                    onClick={() => updateCartQty(product.id, 1)}
                    className="px-2 py-1 text-slate-500 hover:text-slate-900"
                  >
                    <Plus className="w-3.5 h-3.5" />
                  </button>
                </div>

                <div className="w-20 text-right text-sm font-semibold text-slate-900 tabular-nums">
                  ₹{(product.sellPrice * quantity).toFixed(2)}
                </div>
              </div>
            ))
          )}
        </div>

        {/* Crisp Tax Breakdown */}
        <div className="flex flex-col gap-2 bg-indigo-50/40 rounded-lg p-3.5 border border-slate-200">
          <div className="flex items-center justify-between text-sm text-slate-600">
            <span>Taxable Value</span>
            <span className="tabular-nums text-slate-900 font-medium" data-testid="pos-taxable-val">
              ₹{gstBreakdown.subtotal.toFixed(2)}
            </span>
          </div>

          {gstBreakdown.isInterState ? (
            <div className="flex items-center justify-between text-sm text-slate-600">
              <span>IGST</span>
              <span className="tabular-nums text-slate-900 font-medium" data-testid="pos-igst-val">
                ₹{gstBreakdown.igstAmount.toFixed(2)}
              </span>
            </div>
          ) : (
            <>
              <div className="flex items-center justify-between text-sm text-slate-600">
                <span>CGST</span>
                <span className="tabular-nums text-slate-900 font-medium" data-testid="pos-cgst-val">
                  ₹{gstBreakdown.cgstAmount.toFixed(2)}
                </span>
              </div>
              <div className="flex items-center justify-between text-sm text-slate-600">
                <span>SGST</span>
                <span className="tabular-nums text-slate-900 font-medium" data-testid="pos-sgst-val">
                  ₹{gstBreakdown.sgstAmount.toFixed(2)}
                </span>
              </div>
            </>
          )}

          <div className="border-t border-slate-200 pt-2 mt-1 flex items-center justify-between text-base font-bold text-slate-900">
            <span>Grand Total</span>
            <span className="tabular-nums text-indigo-600" data-testid="pos-grand-total">
              ₹{gstBreakdown.grandTotal.toFixed(2)}
            </span>
          </div>
        </div>

        {/* Payment Mode Selector */}
        <div>
          <p className="text-xs font-medium text-slate-500 mb-2">Payment Mode</p>
          <div className="grid grid-cols-3 gap-2">
            {(
              [
                { key: "CASH", label: "Cash", icon: Banknote },
                { key: "UPI", label: "UPI", icon: QrCode },
                { key: "UDHAAR", label: "Udhaar", icon: Wallet },
              ] as const
            ).map(({ key, label, icon: Icon }) => {
              const active = paymentMode === key;
              return (
                <button
                  key={key}
                  type="button"
                  onClick={() => setPaymentMode(key)}
                  className={
                    active
                      ? "flex items-center justify-center gap-1.5 py-2 px-3 rounded-lg bg-indigo-600 text-white text-sm font-medium transition-colors"
                      : "flex items-center justify-center gap-1.5 py-2 px-3 rounded-lg bg-white border border-slate-300 text-slate-800 text-sm font-medium hover:bg-slate-50 transition-colors"
                  }
                >
                  <Icon className="w-4 h-4" />
                  <span>{label}</span>
                </button>
              );
            })}
          </div>
        </div>

        {errorMsg && (
          <div className="flex items-center gap-2 text-xs text-rose-700 bg-rose-50 border border-rose-200 rounded-lg px-3 py-2">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{errorMsg}</span>
          </div>
        )}

        {/* Action Buttons */}
        <div className="flex flex-col gap-2.5 pt-0.5">
          <button
            type="button"
            disabled={isSubmitting || cart.length === 0}
            onClick={() => runCheckout("print")}
            data-testid="pos-complete-print-btn"
            className="w-full py-3 px-4 rounded-lg bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 disabled:cursor-not-allowed text-white text-sm font-semibold flex items-center justify-center gap-2 transition-colors"
          >
            <Printer className="w-4 h-4" />
            <span>{isSubmitting ? "Processing Checkout..." : "Complete & Print (80mm)"}</span>
          </button>

          <div className="grid grid-cols-2 gap-2.5">
            <button
              type="button"
              disabled={isSubmitting || (cart.length === 0 && !lastInvoice)}
              onClick={() => {
                if (cart.length > 0) {
                  runCheckout("pdf");
                } else if (lastInvoice) {
                  setCompletedInvoice(lastInvoice);
                }
              }}
              className="py-2.5 px-3 rounded-lg bg-white border border-slate-300 hover:bg-slate-50 disabled:opacity-50 text-slate-800 text-xs font-medium flex items-center justify-center gap-1.5 transition-colors"
            >
              <FileDown className="w-4 h-4" />
              <span>Download A4 PDF</span>
            </button>
            <button
              type="button"
              disabled={isSubmitting || (cart.length === 0 && !lastInvoice)}
              onClick={() => {
                if (cart.length > 0) {
                  runCheckout("whatsapp");
                } else if (lastInvoice) {
                  setCompletedInvoice(lastInvoice);
                }
              }}
              className="py-2.5 px-3 rounded-lg bg-white border border-slate-300 hover:bg-slate-50 disabled:opacity-50 text-slate-800 text-xs font-medium flex items-center justify-center gap-1.5 transition-colors"
            >
              <Send className="w-4 h-4" />
              <span>Send WhatsApp</span>
            </button>
          </div>
        </div>
      </aside>

      <ThermalReceiptModal
        invoice={completedInvoice}
        onClose={() => setCompletedInvoice(null)}
      />
    </div>
  );
};
