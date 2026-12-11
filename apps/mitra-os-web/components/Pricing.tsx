import React from "react";
import { RazorpayCheckoutButton } from "./RazorpayCheckoutButton";
import { Helmet } from "react-helmet-async";
import { useAnalyticsEvent } from "../hooks/useAnalyticsEvent";
import { PLAN_CATALOG, type PaidPlanId, type PlanId } from "@dukaanmitra/brand-catalog";

const PLAN_CARD_COLORS: Record<PlanId, string> = {
  khata_basic: "bg-slate-100 text-slate-900",
  merchant_pro: "bg-indigo-600 text-white",
  growth_supply: "bg-slate-900 text-white",
};

const Pricing: React.FC = () => {
  const { trackEvent } = useAnalyticsEvent();

  const handleFreeGetStarted = () => {
    trackEvent("whatsapp_contact", { plan: "Khata Basic", source: "pricing_page" });
  };

  return (
    <div className="max-w-6xl mx-auto py-12 px-6">
      <Helmet>
        <title>
          DukaanMitra Pricing | Free Shop Management App & Affordable AI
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
      </Helmet>
      <h1 className="text-4xl font-black text-slate-900 mb-8 italic tracking-tighter uppercase text-center">
        Simple Pricing
      </h1>
      <div className="grid md:grid-cols-3 gap-8">
        {PLAN_CATALOG.map((plan) => (
          <div
            key={plan.id}
            className={`p-10 rounded-[3rem] shadow-xl relative overflow-hidden ${PLAN_CARD_COLORS[plan.id]}`}
          >
            {plan.popular && (
              <span className="absolute top-6 right-6 bg-amber-400 text-black text-[10px] font-black px-3 py-1 rounded-full uppercase">
                Popular
              </span>
            )}
            <h3 className="text-2xl font-black mb-2">{plan.name}</h3>
            <div className="text-4xl font-black mb-6 italic">{plan.priceDisplay}</div>
            <ul className="space-y-4 mb-10">
              {plan.features.map((f, j) => (
                <li
                  key={j}
                  className="flex items-center gap-3 font-bold text-sm"
                >
                  <span className="opacity-50">✓</span> {f}
                </li>
              ))}
            </ul>
            {plan.isFree ? (
              <a
                href="https://whatsapp.com/channel/0029VbBxi9eJZg4DGvYpBx0U"
                target="_blank"
                rel="noopener noreferrer"
                onClick={handleFreeGetStarted}
                className={`block text-center w-full py-4 rounded-2xl font-black uppercase tracking-widest transition active:scale-95 ${plan.popular ? "bg-white text-indigo-600" : "bg-indigo-600 text-white hover:bg-indigo-700"}`}
              >
                {plan.ctaLabel}
              </a>
            ) : (
              <RazorpayCheckoutButton
                planId={plan.id as PaidPlanId}
                className={`block text-center w-full py-4 rounded-2xl font-black uppercase tracking-widest transition active:scale-95 ${plan.popular ? "bg-white text-indigo-600" : "bg-indigo-600 text-white hover:bg-indigo-700"}`}
              />
            )}
          </div>
        ))}
      </div>
    </div>
  );
};

export default Pricing;
