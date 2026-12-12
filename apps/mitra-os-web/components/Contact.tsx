import React, { useId, useState } from "react";
import { Helmet } from "react-helmet-async";
import { Info } from "lucide-react";
import { useAnalyticsEvent } from "../hooks/useAnalyticsEvent";
import { Input } from "./ui/Input";
import { Textarea } from "./ui/Textarea";
import { FormAlert } from "./ui/FormAlert";
import { SUPPORT_CONFIG, getWhatsAppSupportUrl } from "../lib/supportConfig";
import { submitLead, LeadSubmissionError } from "../lib/leads-client";
import {
  DEFAULT_OG_IMAGE_URL,
  OFFICIAL_PARTNERSHIPS_EMAIL,
  OFFICIAL_PARTNERSHIPS_MAILTO,
} from "../lib/brandLinks";

const PLAN_OPTIONS = [
  "Studio OS Demo",
  "Khata Basic (Free Forever)",
  "Merchant Pro (₹299/mo)",
  "Growth + Supply (₹899/mo)",
  "Enterprise / B2B Finance",
];

const INITIAL_FORM = {
  name: "",
  phone: "",
  email: "",
  businessName: "",
  planInterest: "Studio OS Demo",
  message: "",
  website: "", // Hidden honeypot
};

const Contact: React.FC = () => {
  const { trackEvent } = useAnalyticsEvent();
  const planSelectId = useId();
  const [formData, setFormData] = useState(INITIAL_FORM);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submittedRef, setSubmittedRef] = useState<string | null>(null);

  const localBusinessSchema = {
    "@context": "https://schema.org",
    "@type": "LocalBusiness",
    name: "DukaanMitra Technologies",
    image: "https://dukaanmitra.in/logo.svg",
    "@id": "https://dukaanmitra.in",
    url: "https://dukaanmitra.in",
    telephone: SUPPORT_CONFIG.phoneDisplay,
    email: OFFICIAL_PARTNERSHIPS_EMAIL,
    address: {
      "@type": "PostalAddress",
      streetAddress: "Swaroop Nagar",
      addressLocality: "Kanpur",
      addressRegion: "UP",
      postalCode: "208005",
      addressCountry: "IN",
    },
    geo: {
      "@type": "GeoCoordinates",
      latitude: 26.4837,
      longitude: 80.3168,
    },
    founder: {
      "@type": "Person",
      name: "Amit Sharma",
    },
  };

  const handleWhatsAppClick = () => {
    trackEvent("whatsapp_contact", { source: "contact_page" });
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);

    try {
      const result = await submitLead({
        name: formData.name,
        phone: formData.phone,
        email: formData.email.trim() || undefined,
        businessName: formData.businessName.trim() || undefined,
        planInterest: formData.planInterest,
        message: formData.message.trim() || undefined,
        sourceRoute: "/contact",
        ctaAction: "contact_form",
        website: formData.website,
      });

      trackEvent("form_submission", {
        form_id: "contact_form",
        lead_id: result.leadId,
        plan_interest: formData.planInterest,
        source_route: "/contact",
        source: "contact_page",
        has_message: Boolean(formData.message.trim()),
      });

      setSubmittedRef(result.referenceId);
      setFormData(INITIAL_FORM);
    } catch (err) {
      if (err instanceof LeadSubmissionError) {
        setError(err.message);
      } else {
        setError("We could not submit your request. Please try again.");
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="max-w-4xl mx-auto py-24 px-6 relative z-10">
      <Helmet>
        <title>Contact Us | DukaanMitra Support Kanpur</title>
        <meta
          name="description"
          content="Contact DukaanMitra for merchant support, WhatsApp business setup, and Google Business Profile consulting in Kanpur and across India."
        />
        <link rel="canonical" href="https://dukaanmitra.in/contact" />
        <meta
          property="og:title"
          content="Contact Us | DukaanMitra Support Kanpur"
        />
        <meta
          property="og:description"
          content="Contact DukaanMitra for merchant support, WhatsApp business setup, and Google Business Profile consulting in Kanpur and across India."
        />
        <meta property="og:type" content="website" />
        <meta property="og:url" content="https://dukaanmitra.in/contact" />
        <meta property="og:image" content={DEFAULT_OG_IMAGE_URL} />
        <meta property="og:image:width" content="1200" />
        <meta property="og:image:height" content="630" />
        <meta name="twitter:card" content="summary_large_image" />
        <meta name="twitter:image" content={DEFAULT_OG_IMAGE_URL} />
        <script type="application/ld+json">
          {JSON.stringify(localBusinessSchema)}
        </script>
      </Helmet>

      <div className="text-center mb-16 space-y-6">
        <h1 className="text-5xl md:text-7xl font-black text-slate-900 italic tracking-tighter uppercase relative inline-block">
          Get in Touch
          <div className="absolute -bottom-4 left-0 w-full h-2 bg-indigo-600 rounded-full"></div>
        </h1>
        <p className="text-xl text-slate-600 font-bold max-w-2xl mx-auto">
          Need help digitizing your retail shop or setting up your WhatsApp
          Munim? We are here to help.
        </p>
      </div>

      <div className="grid md:grid-cols-2 gap-12">
        {/* Contact info */}
        <div className="bg-white p-10 rounded-[3rem] shadow-xl border border-slate-100 flex flex-col space-y-8">
          <h2 className="text-3xl font-black text-slate-900 italic uppercase">
            Reach Out
          </h2>

          <div className="flex items-start gap-4">
            <div className="w-12 h-12 bg-green-100 text-green-600 rounded-full flex items-center justify-center text-2xl shrink-0">
              📱
            </div>
            <div>
              <h3 className="font-black text-lg text-slate-900">
                WhatsApp Support
              </h3>
              <p className="text-slate-500 font-medium mb-2">
                Fastest way to reach us for app set up or business queries.
              </p>
              <a
                href={getWhatsAppSupportUrl("Hi DukaanMitra Support, I need help with my retail shop setup.")}
                target="_blank"
                rel="noopener noreferrer"
                onClick={handleWhatsAppClick}
                className="text-success-fg font-black uppercase tracking-widest text-sm hover:underline"
              >
                Chat with DukaanMitra ➔
              </a>
            </div>
          </div>

          <div className="flex items-start gap-4">
            <div className="w-12 h-12 bg-indigo-100 text-indigo-600 rounded-full flex items-center justify-center text-2xl shrink-0">
              ✉️
            </div>
            <div>
              <h3 className="font-black text-lg text-slate-900">Email Us</h3>
              <p className="text-slate-500 font-medium mb-2">
                For business partnerships or detailed SEO consultation.
              </p>
              <a
                href={OFFICIAL_PARTNERSHIPS_MAILTO}
                className="text-indigo-600 font-black uppercase tracking-widest text-sm hover:underline"
              >
                {OFFICIAL_PARTNERSHIPS_EMAIL}
              </a>
            </div>
          </div>

          <div className="flex items-start gap-4">
            <div className="w-12 h-12 bg-slate-100 text-slate-600 rounded-full flex items-center justify-center text-2xl shrink-0">
              📍
            </div>
            <div>
              <h3 className="font-black text-lg text-slate-900">Our Offices</h3>
              <p className="text-slate-500 font-medium space-y-4">
                <strong>HQ (Kanpur)</strong>
                <br />
                Swaroop Nagar, Kanpur <br />
                Uttar Pradesh 208005 <br />
                <br />
                <strong>Delhi Office</strong>
                <br />
                New Delhi <br />
                Delhi, 110001
              </p>
            </div>
          </div>

          <div className="flex items-start gap-4">
            <div className="w-12 h-12 bg-slate-100 text-slate-600 rounded-full flex items-center justify-center text-2xl shrink-0">
              📞
            </div>
            <div>
              <h3 className="font-black text-lg text-slate-900">Call Us</h3>
              <p className="text-slate-500 font-medium mb-2">
                Direct Founder Contact
              </p>
              <a
                href={SUPPORT_CONFIG.phoneHref}
                className="text-indigo-600 font-black uppercase tracking-widest text-sm hover:underline"
              >
                {SUPPORT_CONFIG.phoneDisplay}
              </a>
            </div>
          </div>
        </div>

        {/* Contact form */}
        <div className="bg-[#0b1121] p-8 sm:p-10 rounded-[28px] shadow-[0_25px_60px_rgba(11,17,33,0.28)] border border-slate-800/80 relative overflow-hidden flex flex-col justify-center">
          <div className="absolute top-0 right-0 w-64 h-64 bg-indigo-500/20 rounded-full blur-[100px] -translate-y-1/2 translate-x-1/2 pointer-events-none"></div>

          <div className="relative z-10 space-y-5">
            <h2 className="text-2xl sm:text-[26px] font-extrabold text-white italic tracking-tight uppercase">
              Drop a Message
            </h2>
            <div
              role="note"
              className="flex items-center gap-2.5 rounded-xl bg-indigo-950/60 border border-indigo-500/25 px-3.5 py-2.5 text-xs text-indigo-200/90"
            >
              <Info
                aria-hidden="true"
                className="w-4 h-4 text-indigo-400 shrink-0"
              />
              <span>
                Fields marked with * are required so our team can reach you on
                WhatsApp.
              </span>
            </div>

            {submittedRef ? (
              <FormAlert variant="status" title="Request Confirmed!">
                <div className="space-y-3">
                  <p className="text-sm font-medium text-slate-200">
                    Your inquiry has been saved and routed to our growth team.
                    We&apos;ll connect with you on WhatsApp shortly.
                  </p>
                  <p className="text-xs font-mono bg-white/10 inline-block px-4 py-1.5 rounded-full text-white">
                    Reference ID: {submittedRef}
                  </p>
                  <div className="pt-1">
                    <button
                      type="button"
                      onClick={() => setSubmittedRef(null)}
                      className="text-xs font-black uppercase tracking-widest text-indigo-300 hover:text-white underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-400"
                    >
                      Submit Another Request
                    </button>
                  </div>
                </div>
              </FormAlert>
            ) : (
              <form className="space-y-4" onSubmit={handleSubmit}>
                {/* Hidden honeypot field for bot spam protection */}
                <div
                  className="absolute -left-[9999px] opacity-0 pointer-events-none"
                  aria-hidden="true"
                >
                  <label htmlFor="contact-website">Website</label>
                  <input
                    id="contact-website"
                    name="website"
                    type="text"
                    tabIndex={-1}
                    autoComplete="off"
                    value={formData.website}
                    onChange={(e) =>
                      setFormData({ ...formData, website: e.target.value })
                    }
                  />
                </div>

                {error && (
                  <FormAlert variant="error">
                    <p>{error}</p>
                    <p className="text-xs text-rose-300/80 mt-1">
                      Your details are preserved below — please review and try
                      again.
                    </p>
                  </FormAlert>
                )}
                <Input
                  variant="dark"
                  label="Your Name"
                  requiredIndicator
                  required
                  type="text"
                  name="name"
                  value={formData.name}
                  onChange={(e) =>
                    setFormData({ ...formData, name: e.target.value })
                  }
                  placeholder="e.g. Ramesh Sharma"
                />

                <Input
                  variant="dark"
                  label="WhatsApp Number"
                  requiredIndicator
                  required
                  type="tel"
                  name="whatsapp_number"
                  value={formData.phone}
                  onChange={(e) =>
                    setFormData({ ...formData, phone: e.target.value })
                  }
                  placeholder="e.g. +91 98290 12345"
                  helperText="We reply fastest on WhatsApp."
                />

                <Input
                  variant="dark"
                  label="Shop or Company Name"
                  type="text"
                  name="business_name"
                  value={formData.businessName}
                  onChange={(e) =>
                    setFormData({ ...formData, businessName: e.target.value })
                  }
                  placeholder="Shop / Company Name (Optional)"
                />

                <Input
                  variant="dark"
                  label="Work Email"
                  type="email"
                  name="email"
                  value={formData.email}
                  onChange={(e) =>
                    setFormData({ ...formData, email: e.target.value })
                  }
                  placeholder="Work Email (Optional)"
                />

                <div className="w-full group space-y-2">
                  <label
                    htmlFor={planSelectId}
                    className="block text-[11px] font-bold uppercase tracking-[0.08em] text-slate-300 group-focus-within:text-indigo-300 transition-colors"
                  >
                    Plan Interest
                  </label>
                  <select
                    id={planSelectId}
                    name="plan_interest"
                    value={formData.planInterest}
                    onChange={(e) =>
                      setFormData({ ...formData, planInterest: e.target.value })
                    }
                    className="w-full rounded-xl bg-[#131b2e] border border-slate-700/80 px-4 py-3 text-sm text-white focus:border-indigo-500 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-400 focus-visible:ring-2 focus-visible:ring-white transition-colors"
                  >
                    {PLAN_OPTIONS.map((plan) => (
                      <option
                        key={plan}
                        value={plan}
                        className="bg-slate-900 text-white"
                      >
                        {plan}
                      </option>
                    ))}
                  </select>
                </div>

                <Textarea
                  variant="dark"
                  label="Message"
                  name="message"
                  value={formData.message}
                  onChange={(e) =>
                    setFormData({ ...formData, message: e.target.value })
                  }
                  placeholder="How can we help you grow?"
                  rows={3}
                />

                <div className="pt-1">
                  <button
                    type="submit"
                    disabled={submitting}
                    className="w-full rounded-xl bg-[#6366f1] hover:bg-[#5558e6] active:bg-[#4f46e5] py-3.5 px-6 text-xs font-extrabold uppercase tracking-[0.12em] text-white shadow-[0_10px_28px_rgba(99,102,241,0.45)] transition-all focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-400 focus-visible:ring-2 focus-visible:ring-white disabled:opacity-60 disabled:cursor-not-allowed"
                  >
                    {submitting ? "Sending Request..." : "Send Request"}
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

export default Contact;
