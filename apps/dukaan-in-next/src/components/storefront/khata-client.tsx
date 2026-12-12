'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import {
  ArrowLeft,
  BadgeCheck,
  ExternalLink,
  Lock,
  MapPin,
  Receipt,
  ShieldCheck,
  AlertCircle,
} from 'lucide-react';
import type { PublicStoreProfile, ShopperKhataResponse } from '@/lib/storefront-types';

interface KhataClientProps {
  locale: string;
  store: PublicStoreProfile;
}

export default function KhataClient({ locale, store }: KhataClientProps) {
  const isHindi = locale === 'hi';
  const sessionKey = `dm_consumer_session_${store.id}`;

  const [phone, setPhone] = useState('9876543210');
  const [otp, setOtp] = useState('123456');
  const [token, setToken] = useState<string | null>(null);
  const [khata, setKhata] = useState<ShopperKhataResponse | null>(null);
  const [partialAmount, setPartialAmount] = useState<string>('');
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const fetchKhata = async (authToken: string) => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const res = await fetch(`/api/storefront/${encodeURIComponent(store.id)}/khata/`, {
        headers: { Authorization: `Bearer ${authToken}` },
        cache: 'no-store',
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        if (res.status === 401 || res.status === 403) {
          window.sessionStorage.removeItem(sessionKey);
          setToken(null);
          setKhata(null);
        }
        setErrorMsg(data.error || 'Unable to load your Khata ledger.');
        return;
      }
      setKhata(data);
      setPartialAmount(data.pendingBalance > 0 ? String(data.pendingBalance) : '');
    } catch {
      setErrorMsg('Network error while loading Khata ledger.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    const saved = typeof window !== 'undefined' ? window.sessionStorage.getItem(sessionKey) : null;
    if (saved) {
      setToken(saved);
      fetchKhata(saved);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [store.id]);

  const handleAuthenticate = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setErrorMsg(null);
    try {
      const res = await fetch(`/api/storefront/${encodeURIComponent(store.id)}/auth/`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phone: phone.trim(), otp: otp.trim() }),
      });
      const data = await res.json();
      if (!res.ok || !data.success || !data.token) {
        setErrorMsg(data.error || 'Phone verification failed. Check your mobile number and OTP.');
        return;
      }
      window.sessionStorage.setItem(sessionKey, data.token);
      setToken(data.token);
      await fetchKhata(data.token);
    } catch {
      setErrorMsg('Network error during phone verification.');
    } finally {
      setLoading(false);
    }
  };

  const handleLogout = () => {
    window.sessionStorage.removeItem(sessionKey);
    setToken(null);
    setKhata(null);
    setErrorMsg(null);
  };

  const parsedPayAmount = Number(partialAmount);
  const validPayAmount =
    khata && Number.isFinite(parsedPayAmount) && parsedPayAmount > 0
      ? Math.min(parsedPayAmount, khata.pendingBalance)
      : khata?.pendingBalance ?? 0;

  const settlementUri =
    khata && validPayAmount > 0 && khata.store.upiId
      ? `upi://pay?${new URLSearchParams({
          pa: khata.store.upiId,
          pn: khata.store.name,
          am: validPayAmount.toFixed(2),
          cu: 'INR',
          tn: `Khata settlement ${khata.shopper.phone}`,
        }).toString()}`
      : khata?.settlementUpiUri || null;

  return (
    <div className="min-h-screen flex flex-col bg-[#fbf9f6] text-[#1b1c1a] antialiased">
      {/* Header */}
      <header className="w-full border-b border-[#c4c7c7] bg-white sticky top-0 z-30">
        <div className="max-w-5xl mx-auto px-4 sm:px-6 py-3.5 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <Link
              href={`/${locale}/shop/${store.id}`}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[#c4c7c7] bg-white text-sm font-semibold text-[#1b1c1a] hover:border-[#747878] transition-colors shrink-0"
            >
              <ArrowLeft className="w-4 h-4" />
              <span>{isHindi ? 'दुकान पर वापस' : 'Back to Store'}</span>
            </Link>
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-sm font-semibold text-[#1b1c1a] truncate">{store.name}</span>
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[#ffdea6] text-[#5d4200] border border-[#f7bd48] text-[11px] font-semibold">
                  <BadgeCheck className="w-3.5 h-3.5" />
                  Verified Merchant
                </span>
              </div>
              <div className="flex items-center gap-1 text-xs text-[#444748]">
                <MapPin className="w-3.5 h-3.5 shrink-0" />
                <span>{store.address}</span>
              </div>
            </div>
          </div>

          {token && (
            <button
              type="button"
              onClick={handleLogout}
              className="px-3 py-1.5 rounded-lg bg-[#f5f3f0] border border-[#c4c7c7] text-xs font-semibold text-[#1b1c1a] hover:border-[#747878]"
            >
              {isHindi ? 'लॉग आउट' : 'Switch Phone'}
            </button>
          )}
        </div>
      </header>

      <main className="flex-1 max-w-5xl w-full mx-auto px-4 sm:px-6 py-8">
        <div className="mb-6">
          <h1
            className="text-3xl font-semibold text-[#1b1c1a] tracking-tight"
            style={{ fontFamily: "'Playfair Display', Georgia, serif" }}
          >
            {isHindi ? 'मेरा उधार खाता (केवल पठनीय)' : 'My Udhaar Khata'}
          </h1>
          <p className="text-sm text-[#444748] mt-1">
            {isHindi
              ? 'अपने सत्यापित मोबाइल नंबर के पिछले बिल देखें और UPI से भुगतान करें।'
              : 'Read-only personal ledger scoped strictly to your verified phone number at this store.'}
          </p>
        </div>

        {errorMsg && (
          <div className="mb-5 flex items-start gap-2 p-3.5 rounded-xl bg-[#ffdad6] text-[#93000a] text-sm font-medium border border-[#ba1a1a]/20">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{errorMsg}</span>
          </div>
        )}

        {!khata ? (
          <div className="max-w-md bg-white border border-[#c4c7c7] rounded-xl p-6">
            <div className="flex items-center gap-2.5 mb-4">
              <div className="w-9 h-9 rounded-lg bg-[#f5f3f0] border border-[#c4c7c7] flex items-center justify-center">
                <Lock className="w-4 h-4 text-[#1b1c1a]" />
              </div>
              <div>
                <h2 className="text-base font-semibold text-[#1b1c1a]">
                  {isHindi ? 'मोबाइल नंबर सत्यापित करें' : 'Verify Your Phone'}
                </h2>
                <p className="text-xs text-[#444748]">
                  Only you can view your personal Khata entries.
                </p>
              </div>
            </div>

            <form onSubmit={handleAuthenticate} className="flex flex-col gap-4">
              <div>
                <label
                  htmlFor="khata-phone"
                  className="block text-[11px] font-semibold uppercase tracking-wider text-[#444748] mb-1"
                >
                  Mobile Number
                </label>
                <input
                  id="khata-phone"
                  type="tel"
                  required
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  placeholder="9876543210"
                  className="w-full px-3 py-2 bg-white border border-[#c4c7c7] rounded-lg text-sm text-[#1b1c1a] focus:outline-none focus:border-black"
                />
              </div>

              <div>
                <label
                  htmlFor="khata-otp"
                  className="block text-[11px] font-semibold uppercase tracking-wider text-[#444748] mb-1"
                >
                  Verification OTP
                </label>
                <input
                  id="khata-otp"
                  type="text"
                  inputMode="numeric"
                  required
                  value={otp}
                  onChange={(e) => setOtp(e.target.value)}
                  placeholder="6-digit OTP"
                  className="w-full px-3 py-2 bg-white border border-[#c4c7c7] rounded-lg text-sm text-[#1b1c1a] font-mono focus:outline-none focus:border-black"
                />
              </div>

              <button
                type="submit"
                disabled={loading}
                className="w-full py-2.5 px-4 rounded-lg bg-black text-white text-sm font-semibold hover:bg-[#1c1b1b] disabled:opacity-50 transition-colors"
              >
                {loading ? 'Verifying...' : 'Unlock My Khata'}
              </button>
            </form>
          </div>
        ) : (
          <div className="flex flex-col gap-6">
            {/* Summary & UPI Settlement Card */}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <div className="md:col-span-2 bg-white border border-[#c4c7c7] rounded-xl p-6 flex flex-col justify-between gap-4">
                <div className="flex items-start justify-between gap-4 flex-wrap">
                  <div>
                    <span className="text-[11px] font-semibold uppercase tracking-wider text-[#444748]">
                      Current Pending Udhaar Balance
                    </span>
                    <div
                      className="text-3xl font-semibold text-[#1b1c1a] tabular-nums mt-1"
                      style={{ fontFamily: "'JetBrains Mono', monospace" }}
                    >
                      ₹{khata.pendingBalance.toLocaleString('en-IN')}
                    </div>
                  </div>
                  <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[#85f8c4]/40 text-[#005137] text-xs font-semibold">
                    <ShieldCheck className="w-3.5 h-3.5" />
                    <span>{khata.shopper.phone}</span>
                  </span>
                </div>

                {khata.pendingBalance > 0 && settlementUri && (
                  <div className="flex flex-col sm:flex-row items-stretch sm:items-end gap-3 pt-4 border-t border-[#e4e2df]">
                    <div className="flex-1">
                      <label
                        htmlFor="partial-pay"
                        className="block text-[11px] font-semibold uppercase tracking-wider text-[#444748] mb-1"
                      >
                        Amount to Settle (Partial or Full ₹)
                      </label>
                      <input
                        id="partial-pay"
                        type="number"
                        min={1}
                        max={khata.pendingBalance}
                        step="1"
                        value={partialAmount}
                        onChange={(e) => setPartialAmount(e.target.value)}
                        className="w-full px-3 py-2 bg-white border border-[#c4c7c7] rounded-lg text-sm font-mono text-[#1b1c1a] focus:outline-none focus:border-black"
                      />
                    </div>
                    <a
                      href={settlementUri}
                      className="inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-lg bg-[#069669] text-white text-sm font-semibold hover:opacity-95 transition-opacity shrink-0"
                    >
                      <span>Pay ₹{validPayAmount} via UPI</span>
                      <ExternalLink className="w-4 h-4" />
                    </a>
                  </div>
                )}
              </div>

              <div className="bg-white border border-[#c4c7c7] rounded-xl p-6 flex flex-col justify-between">
                <div>
                  <span className="text-[11px] font-semibold uppercase tracking-wider text-[#444748]">
                    Ledger Overview
                  </span>
                  <div
                    className="text-2xl font-semibold text-[#1b1c1a] tabular-nums mt-2"
                    style={{ fontFamily: "'JetBrains Mono', monospace" }}
                  >
                    {khata.totalOrders} {khata.totalOrders === 1 ? 'Entry' : 'Entries'}
                  </div>
                </div>
                <p className="text-xs text-[#444748] mt-4">
                  Read-only customer statement synced directly with {khata.store.name}.
                </p>
              </div>
            </div>

            {/* Read-only Ledger Entries */}
            <section className="bg-white border border-[#c4c7c7] rounded-xl overflow-hidden">
              <div className="px-6 py-4 border-b border-[#c4c7c7] flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Receipt className="w-4 h-4 text-[#1b1c1a]" />
                  <h2
                    className="text-lg font-medium text-[#1b1c1a]"
                    style={{ fontFamily: "'Playfair Display', Georgia, serif" }}
                  >
                    Past Bills &amp; Khata Entries
                  </h2>
                </div>
                <span className="text-xs text-[#444748] font-semibold">Read-Only</span>
              </div>

              {khata.entries.length === 0 ? (
                <div className="p-10 text-center text-sm text-[#444748]">
                  No Khata bills recorded for {khata.shopper.phone} at this store yet.
                </div>
              ) : (
                <ul className="divide-y divide-[#e4e2df]">
                  {khata.entries.map((entry) => (
                    <li key={entry.id} className="px-6 py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                      <div className="flex flex-col gap-1">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="text-sm font-semibold text-[#1b1c1a] font-mono">
                            #{entry.id}
                          </span>
                          <span className="px-2 py-0.5 rounded bg-[#f5f3f0] border border-[#c4c7c7] text-[11px] font-semibold text-[#1b1c1a]">
                            {entry.mode}
                          </span>
                          <span className="text-xs text-[#444748]">
                            {new Date(entry.date).toLocaleDateString('en-IN', {
                              day: '2-digit',
                              month: 'short',
                              year: 'numeric',
                            })}
                          </span>
                        </div>
                        {entry.items.length > 0 && (
                          <p className="text-xs text-[#444748]">
                            {entry.items
                              .map((it) => `${it.name} × ${it.quantity}`)
                              .join(' · ')}
                          </p>
                        )}
                      </div>
                      <span
                        className="text-base font-semibold text-[#1b1c1a] tabular-nums shrink-0"
                        style={{ fontFamily: "'JetBrains Mono', monospace" }}
                      >
                        ₹{entry.amount}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </div>
        )}
      </main>
    </div>
  );
}
