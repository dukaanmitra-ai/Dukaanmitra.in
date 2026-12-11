import React, { useState } from "react";
import { User } from "firebase/auth";
import {
  addDoc,
  collection,
  doc,
  serverTimestamp,
  setDoc,
} from "firebase/firestore";
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  Package,
  Store,
} from "lucide-react";
import { db } from "../firebase";
import {
  BUSINESS_TEMPLATE_OPTIONS,
  BusinessTemplateOption,
} from "../lib/businessTemplates";
import {
  clearPendingOnboarding,
  isValidIndianPhone,
  loadPendingOnboarding,
  normalizeIndianPhone,
  toE164IndianPhone,
} from "../lib/phoneAuth";

interface ShopSetupWizardProps {
  user: User;
  onComplete: (storeId: string) => void;
}

export const ShopSetupWizard: React.FC<ShopSetupWizardProps> = ({
  user,
  onComplete,
}) => {
  const pending = loadPendingOnboarding();
  const initialPhone = normalizeIndianPhone(
    user.phoneNumber || pending.phone || "",
  );
  const initialShopName =
    pending.shopName ||
    (user.displayName ? `${user.displayName}'s Shop` : "");

  const [step, setStep] = useState<1 | 2>(1);
  const [shopName, setShopName] = useState(initialShopName);
  const [whatsappNumber, setWhatsappNumber] = useState(initialPhone);
  const [selectedTemplate, setSelectedTemplate] =
    useState<BusinessTemplateOption>(BUSINESS_TEMPLATE_OPTIONS[0]);
  const [includeStarterSkus, setIncludeStarterSkus] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const handleStep1Continue = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedShop = shopName.trim();
    const cleanPhone = normalizeIndianPhone(whatsappNumber);

    if (!trimmedShop) {
      setErrorMsg("Please enter your shop name to continue.");
      return;
    }
    if (!isValidIndianPhone(cleanPhone)) {
      setErrorMsg(
        "Please enter a valid 10-digit Indian WhatsApp number (starting with 6–9).",
      );
      return;
    }

    setErrorMsg(null);
    setStep(2);
  };

  const handleFinishSetup = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedShop = shopName.trim();
    const cleanPhone = normalizeIndianPhone(whatsappNumber);

    if (!trimmedShop || !isValidIndianPhone(cleanPhone)) {
      setErrorMsg("Please check your shop name and 10-digit WhatsApp number.");
      setStep(1);
      return;
    }

    setSubmitting(true);
    setErrorMsg(null);

    try {
      const storeRef = await addDoc(collection(db, "stores"), {
        name: trimmedShop,
        ownerUid: user.uid,
        whatsappNumber: toE164IndianPhone(cleanPhone),
        businessType: selectedTemplate.key,
        businessTypeName: selectedTemplate.name,
        createdAt: serverTimestamp(),
        totalSales: 0,
        totalUdhaar: 0,
      });

      await setDoc(doc(db, "merchants", user.uid), {
        storeId: storeRef.id,
        businessType: selectedTemplate.key,
        onboardingCompletedAt: serverTimestamp(),
      });

      if (includeStarterSkus && selectedTemplate.skus.length > 0) {
        const inventoryCollection = collection(
          db,
          "stores",
          storeRef.id,
          "inventory",
        );
        await Promise.all(
          selectedTemplate.skus.map((sku) =>
            addDoc(inventoryCollection, {
              ...sku,
              createdAt: serverTimestamp(),
              source: "template",
            }),
          ),
        );
      }

      clearPendingOnboarding();
      onComplete(storeRef.id);
    } catch (err: any) {
      console.error("Shop setup error:", err);
      setErrorMsg(
        err?.message ||
          "We could not create your shop right now. Please try again.",
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#070B19] text-slate-100 py-10 px-4 flex flex-col items-center justify-center font-sans">
      <div className="w-full max-w-xl space-y-6">
        {/* Header */}
        <div className="text-center space-y-2">
          <div className="w-12 h-12 rounded-2xl bg-[#5B45FF] mx-auto flex items-center justify-center shadow-lg shadow-indigo-500/25">
            <Store className="w-6 h-6 text-white" aria-hidden="true" />
          </div>
          <h1 className="text-2xl font-black uppercase tracking-tight text-white">
            Set Up Your Shop
          </h1>
          <p className="text-xs text-slate-400">
            Configure your real digital khata &amp; inventory. Starts clean at ₹0
            with zero fake entries.
          </p>
        </div>

        {/* Two-step progress indicator */}
        <div
          className="flex items-center justify-between text-xs font-semibold px-2"
          aria-label="Shop setup progress"
        >
          <div className="flex items-center gap-2 text-indigo-400">
            <span
              className={`w-6 h-6 rounded-full flex items-center justify-center text-[11px] font-bold ${
                step === 1
                  ? "bg-[#5B45FF] text-white"
                  : "bg-emerald-500/20 text-emerald-400 border border-emerald-500/40"
              }`}
            >
              {step > 1 ? "✓" : "1"}
            </span>
            <span>1. Shop Details</span>
          </div>
          <div className="h-px flex-1 bg-slate-800 mx-4" />
          <div
            className={`flex items-center gap-2 ${
              step === 2 ? "text-indigo-400" : "text-slate-500"
            }`}
          >
            <span
              className={`w-6 h-6 rounded-full flex items-center justify-center text-[11px] font-bold ${
                step === 2
                  ? "bg-[#5B45FF] text-white"
                  : "bg-slate-800 text-slate-400"
              }`}
            >
              2
            </span>
            <span>2. Pick Shop Type</span>
          </div>
        </div>

        {/* Wizard Card */}
        <div className="bg-[#0D1326] border border-slate-800/90 rounded-2xl p-6 shadow-xl space-y-5">
          {errorMsg && (
            <div
              role="alert"
              className="p-3 bg-rose-950/60 border border-rose-800/70 rounded-xl text-xs text-rose-200 flex items-start gap-2.5"
            >
              <AlertCircle
                className="w-4 h-4 text-rose-400 shrink-0 mt-0.5"
                aria-hidden="true"
              />
              <span>{errorMsg}</span>
            </div>
          )}

          {step === 1 ? (
            <form onSubmit={handleStep1Continue} className="space-y-4" noValidate>
              <div>
                <label
                  htmlFor="setup-shop-name"
                  className="block text-xs font-semibold text-slate-300 mb-1.5"
                >
                  Shop Name
                </label>
                <input
                  id="setup-shop-name"
                  type="text"
                  value={shopName}
                  onChange={(e) => {
                    setShopName(e.target.value);
                    if (errorMsg) setErrorMsg(null);
                  }}
                  placeholder="e.g. Sharma Kirana & General Store"
                  required
                  className="w-full rounded-xl bg-[#070B19] border border-slate-700/80 px-4 py-3 text-sm text-white placeholder-slate-500 focus:border-indigo-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
                />
              </div>

              <div>
                <label
                  htmlFor="setup-whatsapp"
                  className="block text-xs font-semibold text-slate-300 mb-1.5"
                >
                  WhatsApp Business Number
                </label>
                <div className="flex items-center rounded-xl bg-[#070B19] border border-slate-700/80 focus-within:border-indigo-500 focus-within:ring-2 focus-within:ring-indigo-500 overflow-hidden">
                  <span className="px-3.5 py-3 text-sm font-bold text-slate-300 bg-slate-800/60 border-r border-slate-700/80 select-none">
                    +91
                  </span>
                  <input
                    id="setup-whatsapp"
                    type="tel"
                    inputMode="numeric"
                    maxLength={10}
                    value={whatsappNumber}
                    onChange={(e) => {
                      setWhatsappNumber(normalizeIndianPhone(e.target.value));
                      if (errorMsg) setErrorMsg(null);
                    }}
                    placeholder="9829012345"
                    required
                    className="w-full bg-transparent border-0 px-3.5 py-3 text-sm text-white placeholder-slate-500 focus:outline-none"
                  />
                </div>
                <p className="mt-1.5 text-[11px] text-slate-400">
                  Used to link your WhatsApp Munim AI receipts and udhaar reminders.
                </p>
              </div>

              <button
                type="submit"
                className="w-full py-3 px-4 rounded-xl bg-[#5B45FF] hover:bg-indigo-500 text-white text-sm font-bold flex items-center justify-center gap-2 shadow-lg shadow-indigo-600/25 transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400 focus-visible:ring-offset-2 focus-visible:ring-offset-[#0D1326]"
              >
                <span>Continue to Shop Type</span>
                <ArrowRight className="w-4 h-4" aria-hidden="true" />
              </button>
            </form>
          ) : (
            <form onSubmit={handleFinishSetup} className="space-y-5" noValidate>
              <div>
                <p className="text-xs font-semibold text-slate-300 mb-3">
                  Select your business type
                </p>
                <div
                  className="grid grid-cols-1 sm:grid-cols-2 gap-2.5"
                  role="radiogroup"
                  aria-label="Business type template"
                >
                  {BUSINESS_TEMPLATE_OPTIONS.map((tpl) => {
                    const isSelected = selectedTemplate.key === tpl.key;
                    return (
                      <button
                        key={tpl.key}
                        type="button"
                        role="radio"
                        aria-checked={isSelected}
                        onClick={() => setSelectedTemplate(tpl)}
                        className={`text-left p-3.5 rounded-xl border transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400 ${
                          isSelected
                            ? "bg-indigo-600/20 border-indigo-400 text-white shadow-sm"
                            : "bg-[#070B19] border-slate-800 text-slate-300 hover:border-slate-600"
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-bold text-xs flex items-center gap-2">
                            <span aria-hidden="true">{tpl.icon}</span>
                            {tpl.shortLabel}
                          </span>
                          {isSelected && (
                            <CheckCircle2
                              className="w-4 h-4 text-indigo-400 shrink-0"
                              aria-hidden="true"
                            />
                          )}
                        </div>
                        <p className="text-[11px] text-slate-400 mt-1 line-clamp-2">
                          {tpl.description}
                        </p>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Optional Starter SKUs toggle */}
              <label className="flex items-start gap-3 p-3.5 rounded-xl bg-[#070B19] border border-slate-800 cursor-pointer">
                <input
                  type="checkbox"
                  checked={includeStarterSkus}
                  onChange={(e) => setIncludeStarterSkus(e.target.checked)}
                  className="mt-0.5 h-4 w-4 rounded border-slate-600 bg-slate-900 text-indigo-500 focus:ring-indigo-500"
                />
                <div className="text-xs">
                  <div className="font-semibold text-slate-200 flex items-center gap-1.5">
                    <Package
                      className="w-3.5 h-3.5 text-indigo-400"
                      aria-hidden="true"
                    />
                    <span>
                      Add {selectedTemplate.skus.length} starter items for{" "}
                      {selectedTemplate.shortLabel}
                    </span>
                  </div>
                  <p className="text-[11px] text-slate-400 mt-0.5">
                    Pre-fills editable catalog items only. Your sales and udhaar
                    balances still start cleanly at ₹0.
                  </p>
                </div>
              </label>

              <div className="flex items-center gap-3">
                <button
                  type="button"
                  onClick={() => {
                    setErrorMsg(null);
                    setStep(1);
                  }}
                  disabled={submitting}
                  className="px-4 py-3 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-bold flex items-center gap-1.5 transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400"
                >
                  <ArrowLeft className="w-4 h-4" aria-hidden="true" />
                  <span>Back</span>
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="flex-1 py-3 px-4 rounded-xl bg-[#5B45FF] hover:bg-indigo-500 disabled:opacity-60 text-white text-sm font-bold flex items-center justify-center gap-2 shadow-lg shadow-indigo-600/25 transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400 focus-visible:ring-offset-2 focus-visible:ring-offset-[#0D1326]"
                >
                  <span>
                    {submitting ? "Creating Your Shop..." : "Launch My Shop"}
                  </span>
                  {!submitting && (
                    <ArrowRight className="w-4 h-4" aria-hidden="true" />
                  )}
                </button>
              </div>
            </form>
          )}
        </div>
      </div>
    </div>
  );
};

export default ShopSetupWizard;
