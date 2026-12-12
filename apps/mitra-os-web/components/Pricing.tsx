import React, { useState } from "react";
import { RazorpayCheckoutButton } from "./RazorpayCheckoutButton";
import { Helmet } from "react-helmet-async";
import { useAnalyticsEvent } from "../hooks/useAnalyticsEvent";
import { useCatalog } from "../hooks/useCatalog";
import { LeadCaptureModal } from "./LeadCaptureModal";
import { DEFAULT_OG_IMAGE_URL } from "../lib/brandLinks";

const Pricing: React.FC = () => {
  const { trackEvent } = useAnalyticsEvent();
  const { plans, copy, brand } = useCatalog();
  const [selectedFreePlan, setSelectedFreePlan] = useState<string | null>(null);

  const handleFreeGetStarted = (planName: string) => {
    trackEvent("whatsapp_contact", { plan: planName, source: "pricing_page" });
    setSelectedFreePlan(planName);
  };

  return (
    <div className="max-w-6xl mx-auto py-12 px-6">
      <Helmet>
        <title>
          {brand.wordmark} Pricing | Free Shop Management App & Affordable AI
          Business OS
        </title>
        <meta
          name="description"
          content="Simple and affordable pricing plans for every small business. Start managing your dukaan today with our free shop management app and AI-powered tools. Dukaan ka hisaab kaise rakhe app?"
        />
        <meta
          name="keywords"
          content="free shop management app, affordable AI Business OS, dukaan ka hisaab kaise rakhe app, Inventory Business software price"
        />
        <link rel="canonical" href="https://dukaanmitra.in/pricing" />
        <meta
          property="og:title"
          content="DukaanMitra Pricing | Free Shop Management App & Affordable AI Business OS"
        />
        <meta
          property="og:description"
          content="Simple and affordable pricing plans for every small business. Start managing your dukaan today with our free shop management app and AI-powered tools."
        />
        <meta property="og:type" content="website" />
        <meta property="og:url" content="https://dukaanmitra.in/pricing" />
        <meta property="og:image" content={DEFAULT_OG_IMAGE_URL} />
        <meta property="og:image:width" content="1200" />
        <meta property="og:image:height" content="630" />
        <meta name="twitter:card" content="summary_large_image" />
        <meta name="twitter:image" content={DEFAULT_OG_IMAGE_URL} />
      </Helmet>
      <h1 className="text-4xl font-black text-slate-900 mb-3 italic tracking-tighter uppercase text-center">
        {copy.pricing.heading}
      </h1>
      <p className="text-center text-sm font-bold text-indigo-600 uppercase tracking-widest mb-10">
        {copy.pricing.subheading}
      </p>
      <div className="grid md:grid-cols-3 gap-8">
        {plans.map((p, i) => {
          const cardColor = p.isPopular
            ? "bg-indigo-600 text-white"
            : i === plans.length - 1
              ? "bg-slate-900 text-white"
              : "bg-slate-100 text-slate-900";
          return (
            <div
              key={p.id}
              className={`p-10 rounded-[3rem] shadow-xl relative overflow-hidden flex flex-col ${cardColor}`}
            >
              {(p.badge || p.isPopular) && (
                <span className="absolute top-6 right-6 bg-amber-400 text-black text-xs font-black px-3 py-1 rounded-full uppercase">
                  {p.badge || "Popular"}
                </span>
              )}
              <h2 className="text-2xl font-black mb-2">{p.name}</h2>
              <div className="text-4xl font-black mb-3 italic">{p.priceLabel}</div>
              <p className="text-xs font-medium opacity-80 mb-6">{p.description}</p>
              <ul className="space-y-4 mb-10 flex-1">
                {p.features.map((f, j) => (
                  <li
                    key={j}
                    className="flex items-center gap-3 font-bold text-sm"
                  >
                    <span className="opacity-50">✓</span> {f}
                  </li>
                ))}
              </ul>
              {p.isFree ? (
                <button
                  type="button"
                  onClick={() => handleFreeGetStarted(p.name)}
                  className={`block text-center w-full py-4 rounded-2xl font-black uppercase tracking-widest transition active:scale-95 ${p.isPopular ? "bg-white text-indigo-600" : "bg-indigo-600 text-white hover:bg-indigo-700"}`}
                >
                  {p.ctaLabel || copy.pricing.freeCta}
                </button>
              ) : (
                <RazorpayCheckoutButton
                  planId={p.id}
                  planKey={p.id === "merchant-pro" ? "merchant_pro" : "growth_supply"}
                  amount={p.priceInr}
                  planName={p.name}
                  sourceRoute="/pricing"
                  className={`block text-center w-full py-4 rounded-2xl font-black uppercase tracking-widest transition active:scale-95 ${p.isPopular ? "bg-white text-indigo-600" : "bg-indigo-600 text-white hover:bg-indigo-700"}`}
                />
              )}
            </div>
          );
        })}
      </div>
      <p className="text-center text-xs font-bold text-slate-500 mt-10">
        {copy.pricing.footnote}
      </p>

      <LeadCaptureModal
        isOpen={selectedFreePlan !== null}
        onClose={() => setSelectedFreePlan(null)}
        planName={selectedFreePlan || "Khata Basic"}
        sourceRoute="/pricing"
        ctaAction="whatsapp_handoff"
        title="Start Your Free Khata Trial"
        subtitle="Share your WhatsApp number so our onboarding team can activate Khata Basic and connect you on WhatsApp."
        submitLabel="Start Free Trial"
      />
    </div>
  );
};

export default Pricing;
