import React, { useState } from "react";
import { RazorpayCheckoutButton } from "./RazorpayCheckoutButton";
import { Helmet } from "react-helmet-async";
import { LeadCaptureModal } from "./LeadCaptureModal";
import { DEFAULT_OG_IMAGE_URL } from "../lib/brandLinks";

const Pricing: React.FC = () => {
  const [selectedFreePlan, setSelectedFreePlan] = useState<string | null>(null);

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
      <h1 className="text-4xl font-black text-slate-900 mb-8 italic tracking-tighter uppercase text-center">
        Simple Pricing
      </h1>
      <div className="grid md:grid-cols-3 gap-8">
        {[
          {
            name: "Khata Basic",
            price: "Free Forever",
            features: [
              "Daily Khata & Ledger",
              "WhatsApp Transactions",
              "Basic EOD Reports",
              "Max 100 Entries/mo",
            ],
            color: "bg-slate-100 text-slate-900",
          },
          {
            name: "Merchant Pro",
            price: "₹299/mo",
            features: [
              "Unlimited Khata Entries",
              "Inventory Alerts via AI",
              "Google Business Setup",
              "GST-Ready Billing",
            ],
            color: "bg-indigo-600 text-white",
            popular: true,
          },
          {
            name: "Growth + Supply",
            price: "₹899/mo",
            features: [
              "B2B Supply Chain Leads",
              "Advanced FMCG Analytics",
              "Distributor Referrals",
              "Google Cloud DB Backup",
            ],
            color: "bg-slate-900 text-white",
          },
        ].map((p, i) => (
          <div
            key={i}
            className={`p-10 rounded-[3rem] shadow-xl relative overflow-hidden ${p.color}`}
          >
            {p.popular && (
              <span className="absolute top-6 right-6 bg-amber-400 text-black text-[10px] font-black px-3 py-1 rounded-full uppercase">
                Popular
              </span>
            )}
            <h2 className="text-2xl font-black mb-2">{p.name}</h2>
            <div className="text-4xl font-black mb-6 italic">{p.price}</div>
            <ul className="space-y-4 mb-10">
              {p.features.map((f, j) => (
                <li
                  key={j}
                  className="flex items-center gap-3 font-bold text-sm"
                >
                  <span className="opacity-50">✓</span> {f}
                </li>
              ))}
            </ul>
            {p.price === "Free Forever" ? (
              <button
                type="button"
                onClick={() => setSelectedFreePlan(p.name)}
                className={`block text-center w-full py-4 rounded-2xl font-black uppercase tracking-widest transition active:scale-95 ${p.popular ? "bg-white text-indigo-600" : "bg-indigo-600 text-white hover:bg-indigo-700"}`}
              >
                Get Started
              </button>
            ) : (
              <RazorpayCheckoutButton
                amount={parseInt(p.price.replace(/[^0-9]/g, ""), 10)}
                planName={p.name}
                planKey={p.name === "Merchant Pro" ? "merchant_pro" : "growth_supply"}
                sourceRoute="/pricing"
                className={`block text-center w-full py-4 rounded-2xl font-black uppercase tracking-widest transition active:scale-95 ${p.popular ? "bg-white text-indigo-600" : "bg-indigo-600 text-white hover:bg-indigo-700"}`}
              />
            )}
          </div>
        ))}
      </div>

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
