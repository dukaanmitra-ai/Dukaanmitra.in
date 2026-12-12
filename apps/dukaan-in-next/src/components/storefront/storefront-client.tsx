'use client';

import React, { useMemo, useState } from 'react';
import Link from 'next/link';
import {
  BadgeCheck,
  MapPin,
  Search,
  Plus,
  Minus,
  CheckCircle2,
  ExternalLink,
  AlertCircle,
  Package,
} from 'lucide-react';
import type { PublicCatalogProduct, PublicStoreProfile } from '@/lib/storefront-types';

interface StorefrontClientProps {
  locale: string;
  initialStore: PublicStoreProfile;
  initialCategories: string[];
  initialProducts: PublicCatalogProduct[];
}

interface OrderConfirmation {
  id: string;
  amount: number;
  mode: 'UPI' | 'KHATA';
  status: string;
  upiUri: string | null;
  storeName: string;
}

const CATEGORY_VISUALS: Record<string, { bg: string; accent: string; label: string }> = {
  'Atta & Grains': { bg: '#f6efe4', accent: '#8a5a19', label: 'Staples' },
  Dairy: { bg: '#edf4f9', accent: '#1d5d8a', label: 'Fresh Dairy' },
  Spices: { bg: '#fbf0e4', accent: '#a84316', label: 'Spices' },
  Beverages: { bg: '#f3efe9', accent: '#5a4634', label: 'Tea & Snacks' },
};

function ProductVisual({ product }: { product: PublicCatalogProduct }) {
  if (product.imageUrl) {
    return (
      <img
        src={product.imageUrl}
        alt={product.name}
        className="w-full h-full object-cover"
      />
    );
  }

  const style = CATEGORY_VISUALS[product.category] || {
    bg: '#f5f3f0',
    accent: '#444748',
    label: product.category || 'Grocery',
  };

  return (
    <div
      className="w-full h-full flex flex-col items-center justify-center p-4 text-center select-none"
      style={{ backgroundColor: style.bg }}
    >
      <div
        className="w-12 h-12 rounded-xl flex items-center justify-center mb-2 bg-white/85 border border-black/5 shadow-sm"
        style={{ color: style.accent }}
      >
        <Package className="w-6 h-6" />
      </div>
      <span
        className="text-[11px] font-semibold uppercase tracking-wider px-2 py-0.5 rounded bg-white/75"
        style={{ color: style.accent }}
      >
        {style.label}
      </span>
      <span className="text-[11px] text-[#444748] mt-1 font-mono">
        {product.sku} · {product.unit}
      </span>
    </div>
  );
}

export default function StorefrontClient({
  locale,
  initialStore,
  initialCategories,
  initialProducts,
}: StorefrontClientProps) {
  const isHindi = locale === 'hi';
  const [products, setProducts] = useState<PublicCatalogProduct[]>(initialProducts);
  const [selectedCategory, setSelectedCategory] = useState<string>('ALL');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [cart, setCart] = useState<Record<string, number>>(() => {
    const initial: Record<string, number> = {};
    if (initialProducts[0] && initialProducts[0].currentStock > 0) {
      initial[initialProducts[0].id] = 1;
    }
    if (initialProducts[1] && initialProducts[1].currentStock >= 2) {
      initial[initialProducts[1].id] = 2;
    }
    return initial;
  });
  const [paymentMode, setPaymentMode] = useState<'UPI' | 'KHATA'>('UPI');
  const [customerPhone, setCustomerPhone] = useState<string>('9876543210');
  const [customerName, setCustomerName] = useState<string>('');
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [confirmation, setConfirmation] = useState<OrderConfirmation | null>(null);

  const productMap = useMemo(() => {
    const map = new Map<string, PublicCatalogProduct>();
    for (const p of products) map.set(p.id, p);
    return map;
  }, [products]);

  const filteredProducts = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return products.filter((p) => {
      const catMatch = selectedCategory === 'ALL' || p.category === selectedCategory;
      const searchMatch =
        !q ||
        p.name.toLowerCase().includes(q) ||
        p.category.toLowerCase().includes(q) ||
        p.sku.toLowerCase().includes(q);
      return catMatch && searchMatch;
    });
  }, [products, selectedCategory, searchQuery]);

  const cartLines = useMemo(() => {
    return Object.entries(cart)
      .filter(([, qty]) => qty > 0)
      .map(([productId, qty]) => {
        const product = productMap.get(productId);
        if (!product) return null;
        return {
          product,
          qty,
          lineTotal: Number((product.sellPrice * qty).toFixed(2)),
        };
      })
      .filter(Boolean) as Array<{ product: PublicCatalogProduct; qty: number; lineTotal: number }>;
  }, [cart, productMap]);

  const totalItems = useMemo(
    () => cartLines.reduce((sum, line) => sum + line.qty, 0),
    [cartLines]
  );

  const subtotal = useMemo(
    () => Number(cartLines.reduce((sum, line) => sum + line.lineTotal, 0).toFixed(2)),
    [cartLines]
  );

  const updateQty = (product: PublicCatalogProduct, delta: number) => {
    setErrorMsg(null);
    setConfirmation(null);
    setCart((prev) => {
      const current = prev[product.id] || 0;
      const next = current + delta;
      if (next <= 0) {
        const copy = { ...prev };
        delete copy[product.id];
        return copy;
      }
      if (!product.isService && next > product.currentStock) {
        setErrorMsg(
          `Only ${product.currentStock} unit${product.currentStock === 1 ? '' : 's'} of ${product.name} available in stock.`
        );
        return prev;
      }
      return { ...prev, [product.id]: next };
    });
  };

  const handlePlaceOrder = async () => {
    setErrorMsg(null);
    if (cartLines.length === 0) {
      setErrorMsg(isHindi ? 'कृपया कार्ट में कम से कम 1 आइटम जोड़ें।' : 'Add at least one item to your cart.');
      return;
    }

    const digits = customerPhone.replace(/\D/g, '');
    if (digits.length !== 10 && !(digits.length === 12 && digits.startsWith('91'))) {
      setErrorMsg(
        isHindi
          ? 'कृपया सही 10 अंकों का मोबाइल नंबर दर्ज करें।'
          : 'Please enter a valid 10-digit Indian mobile number.'
      );
      return;
    }

    setIsSubmitting(true);
    try {
      const res = await fetch('/api/create-order/', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          shopId: initialStore.id,
          customerPhone: customerPhone.trim(),
          customerName: customerName.trim() || undefined,
          paymentMode,
          items: cartLines.map((line) => ({
            productId: line.product.id,
            quantity: line.qty,
          })),
        }),
      });

      const data = await res.json();
      if (!res.ok || !data.success) {
        setErrorMsg(data.message || data.error || 'Could not place order. Please try again.');
        return;
      }

      // Sync local stock counts immediately from verified server response
      if (Array.isArray(data.order?.items)) {
        const remainingMap = new Map<string, number>();
        for (const it of data.order.items) {
          if (typeof it.remainingStock === 'number') {
            remainingMap.set(it.productId, it.remainingStock);
          }
        }
        setProducts((prev) =>
          prev.map((p) => {
            if (!remainingMap.has(p.id)) return p;
            const nextStock = remainingMap.get(p.id)!;
            return { ...p, currentStock: nextStock, inStock: p.isService || nextStock > 0 };
          })
        );
      }

      setCart({});
      setConfirmation({
        id: data.order.id,
        amount: data.order.amount,
        mode: data.order.mode,
        status: data.order.status,
        upiUri: data.order.upiUri || null,
        storeName: data.order.storeName || initialStore.name,
      });
    } catch {
      setErrorMsg('Network error while confirming your order. Please retry.');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen flex flex-col bg-[#fbf9f6] text-[#1b1c1a] antialiased">
      {/* TopNavBar */}
      <header className="w-full border-b border-[#c4c7c7] bg-white sticky top-0 z-30">
        <div className="flex flex-wrap lg:flex-nowrap justify-between items-center w-full max-w-7xl mx-auto px-4 sm:px-6 py-3.5 gap-3">
          {/* Left: Brand & Store Identity */}
          <div className="flex items-center gap-3 sm:gap-4 min-w-0">
            <Link
              href={`/${locale}/shop`}
              className="text-2xl font-semibold text-[#1b1c1a] tracking-tight shrink-0"
              style={{ fontFamily: "'Playfair Display', Georgia, serif" }}
            >
              DukaanMitra
            </Link>
            <span aria-hidden="true" className="h-6 w-px bg-[#c4c7c7] shrink-0 hidden sm:block" />
            <div className="flex flex-col min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-sm font-semibold text-[#1b1c1a] truncate">
                  {initialStore.name}
                </span>
                {initialStore.verified && (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[#ffdea6] text-[#5d4200] border border-[#f7bd48] text-[11px] font-semibold tracking-wide shrink-0">
                    <BadgeCheck className="w-3.5 h-3.5" />
                    <span>{isHindi ? 'सत्यापित दुकान' : 'Verified Merchant'}</span>
                  </span>
                )}
              </div>
              <div className="flex items-center gap-1 text-[#444748] text-xs">
                <MapPin className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate">{initialStore.address}</span>
              </div>
            </div>
          </div>

          {/* Right: Search, My Khata, Language Switcher */}
          <div className="flex items-center gap-2 w-full lg:w-auto shrink-0">
            <div className="relative flex-1 lg:w-72">
              <Search className="w-4 h-4 text-[#444748] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={isHindi ? 'आटा, दाल, दूध खोजें...' : 'Search atta, dal, milk...'}
                aria-label="Search store products"
                className="w-full pl-9 pr-3 py-2 bg-white border border-[#c4c7c7] rounded-lg text-sm text-[#1b1c1a] placeholder:text-[#444748] focus:outline-none focus:border-black transition-colors"
              />
            </div>
            <Link
              href={`/${locale}/shop/${initialStore.id}/khata`}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-white border border-[#c4c7c7] rounded-lg text-sm font-semibold text-[#1b1c1a] hover:border-[#747878] transition-colors shrink-0"
            >
              <span>{isHindi ? 'मेरा खाता' : 'My Khata'}</span>
            </Link>
            <Link
              href={`/${locale === 'hi' ? 'en' : 'hi'}/shop/${initialStore.id}`}
              className="inline-flex items-center px-3 py-2 bg-[#f5f3f0] border border-[#c4c7c7] rounded-lg text-sm font-semibold text-[#1b1c1a] hover:border-[#747878] transition-colors shrink-0"
            >
              <span>EN / हिं</span>
            </Link>
          </div>
        </div>
      </header>

      {/* Main Two-Column Body */}
      <main className="flex-1 w-full max-w-7xl mx-auto px-4 sm:px-6 py-6">
        <div className="flex flex-col lg:flex-row items-start gap-6">
          {/* Left Column (~68%): Category Tabs + 3-Column Product Grid */}
          <section className="w-full lg:w-[68%] flex flex-col gap-4">
            {/* Horizontal Category Tabs */}
            <div className="flex items-center gap-2 border-b border-[#c4c7c7] pb-3 overflow-x-auto">
              <button
                type="button"
                onClick={() => setSelectedCategory('ALL')}
                className={`px-3.5 py-1.5 rounded-lg text-sm font-semibold transition-colors shrink-0 ${
                  selectedCategory === 'ALL'
                    ? 'bg-black text-white'
                    : 'bg-white border border-[#c4c7c7] text-[#444748] hover:border-[#747878] hover:text-[#1b1c1a]'
                }`}
              >
                {isHindi ? 'सभी आइटम' : 'All Items'}
              </button>
              {initialCategories.map((cat) => (
                <button
                  key={cat}
                  type="button"
                  onClick={() => setSelectedCategory(cat)}
                  className={`px-3.5 py-1.5 rounded-lg text-sm font-semibold transition-colors shrink-0 ${
                    selectedCategory === cat
                      ? 'bg-black text-white'
                      : 'bg-white border border-[#c4c7c7] text-[#444748] hover:border-[#747878] hover:text-[#1b1c1a]'
                  }`}
                >
                  {cat}
                </button>
              ))}
            </div>

            {/* 3-Column Product Grid */}
            {filteredProducts.length === 0 ? (
              <div className="bg-white border border-[#c4c7c7] rounded-xl p-10 text-center text-sm text-[#444748]">
                No matching products found in this store.
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                {filteredProducts.map((product) => {
                  const qtyInCart = cart[product.id] || 0;
                  const isOutOfStock = !product.isService && product.currentStock <= 0;
                  const atStockLimit = !product.isService && qtyInCart >= product.currentStock;

                  return (
                    <article
                      key={product.id}
                      className="bg-white border border-[#c4c7c7] hover:border-[#747878] rounded-xl p-3 flex flex-col justify-between gap-3 transition-colors"
                    >
                      <div className="w-full aspect-[4/3] bg-[#f5f3f0] rounded-lg overflow-hidden border border-[#c4c7c7]/50">
                        <ProductVisual product={product} />
                      </div>

                      <div className="flex flex-col gap-1.5">
                        <h2 className="text-sm font-semibold text-[#1b1c1a] leading-snug line-clamp-2">
                          {product.name}
                        </h2>
                        <div className="flex items-center justify-between gap-2">
                          <span
                            className="text-lg font-semibold text-[#1b1c1a] tabular-nums"
                            style={{ fontFamily: "'JetBrains Mono', monospace" }}
                          >
                            ₹{product.sellPrice}
                          </span>
                          {isOutOfStock ? (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[#ffdad6] text-[#93000a] text-[11px] font-semibold">
                              <span className="w-1.5 h-1.5 rounded-full bg-[#ba1a1a]" />
                              <span>{isHindi ? 'स्टॉक खत्म' : 'Out of stock'}</span>
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[#85f8c4]/40 text-[#005137] text-[11px] font-semibold">
                              <span className="w-1.5 h-1.5 rounded-full bg-[#069669]" />
                              <span>
                                {product.currentStock} {isHindi ? 'उपलब्ध' : 'in stock'}
                              </span>
                            </span>
                          )}
                        </div>
                      </div>

                      <div className="pt-1">
                        {isOutOfStock ? (
                          <button
                            type="button"
                            disabled
                            className="w-full h-8 flex items-center justify-center rounded-lg bg-[#e4e2df] text-[#747878] text-sm font-semibold cursor-not-allowed"
                          >
                            {isHindi ? 'उपलब्ध नहीं' : 'Unavailable'}
                          </button>
                        ) : qtyInCart > 0 ? (
                          <div className="flex items-center justify-between w-full border border-black rounded-lg overflow-hidden bg-white">
                            <button
                              type="button"
                              aria-label={`Decrease quantity of ${product.name}`}
                              onClick={() => updateQty(product, -1)}
                              className="w-9 h-8 flex items-center justify-center bg-black text-white hover:bg-[#1c1b1b] transition-colors"
                            >
                              <Minus className="w-4 h-4" />
                            </button>
                            <span
                              className="text-sm font-semibold text-[#1b1c1a] tabular-nums"
                              style={{ fontFamily: "'JetBrains Mono', monospace" }}
                            >
                              {qtyInCart}
                            </span>
                            <button
                              type="button"
                              aria-label={`Increase quantity of ${product.name}`}
                              disabled={atStockLimit}
                              onClick={() => updateQty(product, 1)}
                              className={`w-9 h-8 flex items-center justify-center transition-colors ${
                                atStockLimit
                                  ? 'bg-[#c4c7c7] text-white cursor-not-allowed'
                                  : 'bg-black text-white hover:bg-[#1c1b1b]'
                              }`}
                            >
                              <Plus className="w-4 h-4" />
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => updateQty(product, 1)}
                            className="w-full h-8 flex items-center justify-center gap-1 bg-black text-white rounded-lg text-sm font-semibold hover:bg-[#1c1b1b] transition-colors"
                          >
                            <span>+ {isHindi ? 'जोड़ें' : 'Add'}</span>
                          </button>
                        )}
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
          </section>

          {/* Right Column (~32%): Sticky Your Cart Checkout Panel */}
          <aside className="w-full lg:w-[32%] lg:sticky lg:top-24">
            <div className="bg-white border border-[#c4c7c7] rounded-xl p-6 flex flex-col gap-4">
              {/* Cart Header */}
              <div className="flex items-center justify-between border-b border-[#c4c7c7] pb-3">
                <h2
                  className="text-xl font-medium text-[#1b1c1a]"
                  style={{ fontFamily: "'Playfair Display', Georgia, serif" }}
                >
                  {isHindi ? 'आपका कार्ट' : 'Your Cart'}
                </h2>
                <span
                  className="text-sm font-medium text-[#444748] tabular-nums"
                  style={{ fontFamily: "'JetBrains Mono', monospace" }}
                >
                  {totalItems} {totalItems === 1 ? 'item' : 'items'}
                </span>
              </div>

              {/* Cart Items Ledger */}
              {cartLines.length === 0 ? (
                <p className="text-sm text-[#444748] py-4 text-center">
                  {isHindi ? 'आपका कार्ट खाली है।' : 'Your cart is empty. Add items from the shelf.'}
                </p>
              ) : (
                <ul className="divide-y divide-[#c4c7c7]">
                  {cartLines.map(({ product, qty, lineTotal }) => (
                    <li key={product.id} className="py-2.5 flex items-start justify-between gap-3">
                      <div className="flex flex-col">
                        <span className="text-sm text-[#1b1c1a] font-medium">{product.name}</span>
                        <span
                          className="text-xs text-[#444748] tabular-nums"
                          style={{ fontFamily: "'JetBrains Mono', monospace" }}
                        >
                          x{qty}
                        </span>
                      </div>
                      <span
                        className="text-sm font-medium text-[#1b1c1a] tabular-nums shrink-0"
                        style={{ fontFamily: "'JetBrains Mono', monospace" }}
                      >
                        ₹{lineTotal}
                      </span>
                    </li>
                  ))}
                </ul>
              )}

              {/* Subtotal */}
              <div className="flex items-center justify-between border-t border-[#c4c7c7] pt-3">
                <span className="text-sm font-semibold text-[#1b1c1a]">
                  {isHindi ? 'कुल योग' : 'Subtotal'}
                </span>
                <span
                  className="text-lg font-semibold text-[#1b1c1a] tabular-nums"
                  style={{ fontFamily: "'JetBrains Mono', monospace" }}
                >
                  ₹{subtotal}
                </span>
              </div>

              {/* Payment Method Toggle */}
              <div className="flex flex-col gap-2">
                <span className="text-[11px] font-semibold tracking-wider text-[#444748] uppercase">
                  {isHindi ? 'भुगतान का तरीका' : 'Payment Method'}
                </span>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setPaymentMode('UPI')}
                    className={`px-3 py-2 rounded-lg border text-sm font-semibold text-center transition-colors ${
                      paymentMode === 'UPI'
                        ? 'border-black bg-black text-white'
                        : 'border-[#c4c7c7] bg-white text-[#1b1c1a] hover:border-[#747878]'
                    }`}
                  >
                    {isHindi ? 'UPI से भुगतान' : 'Pay via UPI'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setPaymentMode('KHATA')}
                    className={`px-3 py-2 rounded-lg border text-sm font-semibold text-center transition-colors ${
                      paymentMode === 'KHATA'
                        ? 'border-black bg-black text-white'
                        : 'border-[#c4c7c7] bg-white text-[#1b1c1a] hover:border-[#747878]'
                    }`}
                  >
                    {isHindi ? 'उधार खाते में जोड़ें' : 'Add to Udhaar Khata'}
                  </button>
                </div>
              </div>

              {/* Shopper Phone Input */}
              <div className="flex flex-col gap-1.5">
                <label
                  htmlFor="shopper-phone"
                  className="text-[11px] font-semibold tracking-wider text-[#444748] uppercase"
                >
                  {isHindi ? 'मोबाइल नंबर (बिल व खाते के लिए)' : 'Mobile Number (Receipt & Khata)'}
                </label>
                <input
                  id="shopper-phone"
                  type="tel"
                  value={customerPhone}
                  onChange={(e) => setCustomerPhone(e.target.value)}
                  placeholder="9876543210"
                  className="w-full px-3 py-2 bg-white border border-[#c4c7c7] rounded-lg text-sm text-[#1b1c1a] focus:outline-none focus:border-black"
                />
              </div>

              {/* Compact Khata Balance Note */}
              <div className="flex items-center justify-between px-3 py-2 rounded-lg bg-[#f5f3f0] border border-[#c4c7c7]">
                <span className="text-xs text-[#444748]">
                  {isHindi ? 'खाता विवरण देखें:' : 'Personal Udhaar Khata:'}
                </span>
                <Link
                  href={`/${locale}/shop/${initialStore.id}/khata`}
                  className="text-xs font-semibold text-[#1b1c1a] underline underline-offset-2 hover:text-[#069669]"
                >
                  {isHindi ? 'मेरा खाता खोलें →' : 'View My Khata →'}
                </Link>
              </div>

              {errorMsg && (
                <div className="flex items-start gap-2 p-3 rounded-lg bg-[#ffdad6] text-[#93000a] text-xs font-medium">
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>{errorMsg}</span>
                </div>
              )}

              {confirmation && (
                <div className="flex flex-col gap-2.5 p-3.5 rounded-lg bg-[#85f8c4]/30 border border-[#069669]/40 text-[#002114]">
                  <div className="flex items-center gap-2 text-sm font-semibold">
                    <CheckCircle2 className="w-4 h-4 text-[#069669] shrink-0" />
                    <span>
                      {confirmation.mode === 'KHATA'
                        ? 'Added to Udhaar Khata'
                        : 'Order Confirmed'}
                    </span>
                  </div>
                  <p className="text-xs text-[#005137]">
                    Order <span className="font-mono font-semibold">{confirmation.id}</span> · ₹
                    {confirmation.amount} recorded with live stock deduction.
                  </p>
                  {confirmation.upiUri && (
                    <a
                      href={confirmation.upiUri}
                      className="inline-flex items-center justify-center gap-1.5 w-full py-2 px-3 rounded-lg bg-black text-white text-xs font-semibold hover:bg-[#1c1b1b] transition-colors"
                    >
                      <span>Open UPI App to Pay ₹{confirmation.amount}</span>
                      <ExternalLink className="w-3.5 h-3.5" />
                    </a>
                  )}
                </div>
              )}

              {/* Primary Mint Green Checkout CTA */}
              <button
                type="button"
                disabled={isSubmitting || cartLines.length === 0}
                onClick={handlePlaceOrder}
                className="w-full py-3 px-4 rounded-lg bg-[#069669] text-white text-sm font-semibold flex items-center justify-center gap-2 hover:opacity-95 disabled:opacity-50 disabled:cursor-not-allowed transition-opacity"
              >
                <span>
                  {isSubmitting
                    ? isHindi
                      ? 'ऑर्डर कन्फर्म हो रहा है...'
                      : 'Confirming Order...'
                    : isHindi
                    ? 'ऑर्डर करें ·'
                    : 'Place Order ·'}
                </span>
                <span
                  className="text-sm font-semibold tabular-nums"
                  style={{ fontFamily: "'JetBrains Mono', monospace" }}
                >
                  ₹{subtotal}
                </span>
              </button>
            </div>
          </aside>
        </div>
      </main>

      {/* Footer */}
      <footer className="w-full border-t border-[#c4c7c7] bg-[#f5f3f0] mt-auto">
        <div className="flex justify-between items-center w-full max-w-7xl mx-auto px-6 py-5 flex-wrap gap-4">
          <div className="flex items-center gap-4">
            <span
              className="text-xl font-medium text-[#1b1c1a]"
              style={{ fontFamily: "'Playfair Display', Georgia, serif" }}
            >
              DukaanMitra
            </span>
            <span className="text-xs text-[#444748]">© 2026 DukaanMitra. All rights reserved.</span>
          </div>
          <nav className="flex items-center gap-6 text-xs text-[#444748]">
            <Link href={`/${locale}/shop/${initialStore.id}`} className="hover:text-[#1b1c1a]">
              About Store
            </Link>
            <Link href={`/${locale}/shop/${initialStore.id}/khata`} className="hover:text-[#1b1c1a]">
              Khata Terms
            </Link>
            <Link href={`/${locale}/privacy-policy`} className="hover:text-[#1b1c1a]">
              Delivery Policy
            </Link>
            <Link href={`/${locale}/contact`} className="hover:text-[#1b1c1a]">
              Contact
            </Link>
          </nav>
        </div>
      </footer>
    </div>
  );
}
