import React, { useState } from "react";
import { Helmet } from "react-helmet-async";
import { useAnalyticsEvent } from "../hooks/useAnalyticsEvent";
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
        <div className="bg-slate-900 p-10 rounded-[3rem] shadow-2xl relative overflow-hidden flex flex-col justify-center">
          <div className="absolute top-0 right-0 w-64 h-64 bg-indigo-500/20 rounded-full blur-[100px] -translate-y-1/2 translate-x-1/2"></div>

          <div className="relative z-10 space-y-6">
            <h2 className="text-3xl font-black text-white italic uppercase">
              Drop a Message
            </h2>
            {submittedRef ? (
              <div
                role="status"
                className="bg-green-500/10 border border-green-500/30 text-green-300 p-6 rounded-2xl text-center space-y-3"
              >
                <p className="font-black uppercase tracking-wider text-lg text-green-400">
                  Request Confirmed!
                </p>
                <p className="text-sm font-medium text-slate-200">
                  Your inquiry has been saved and routed to our growth team. We&apos;ll connect with you on WhatsApp shortly.
                </p>
                <p className="text-xs font-mono bg-white/10 inline-block px-4 py-1.5 rounded-full text-white">
                  Reference ID: {submittedRef}
                </p>
                <div className="pt-2">
                  <button
                    type="button"
                    onClick={() => setSubmittedRef(null)}
                    className="text-xs font-black uppercase tracking-widest text-indigo-300 hover:text-white underline"
                  >
                    Submit Another Request
                  </button>
                </div>
              </div>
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
                  <div
                    role="alert"
                    className="bg-rose-500/15 border border-rose-500/40 text-rose-200 p-4 rounded-2xl text-sm font-medium"
                  >
                    <p>{error}</p>
                    <p className="text-xs text-rose-300/80 mt-1">
                      Your details are preserved below — please review and try again.
                    </p>
                  </div>
                )}
                <div>
                  <input
                    type="text"
                    required
                    disabled={submitting}
                    aria-label="Your Name"
                    value={formData.name}
                    onChange={(e) =>
                      setFormData({ ...formData, name: e.target.value })
                    }
                    placeholder="Your Name *"
                    className="w-full px-6 py-4 rounded-2xl bg-white/10 text-white font-medium border border-white/20 focus:border-indigo-500 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-400 focus-visible:ring-2 focus-visible:ring-white transition-all placeholder:text-slate-400 disabled:opacity-60"
                  />
                </div>
                <div>
                  <input
                    type="tel"
                    required
                    disabled={submitting}
                    aria-label="WhatsApp Number"
                    value={formData.phone}
                    onChange={(e) =>
                      setFormData({ ...formData, phone: e.target.value })
                    }
                    placeholder="WhatsApp Number (10-digit) *"
                    className="w-full px-6 py-4 rounded-2xl bg-white/10 text-white font-medium border border-white/20 focus:border-indigo-500 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-400 focus-visible:ring-2 focus-visible:ring-white transition-all placeholder:text-slate-400 disabled:opacity-60"
                  />
                </div>
                <div>
                  <input
                    type="text"
                    disabled={submitting}
                    aria-label="Shop or Company Name"
                    value={formData.businessName}
                    onChange={(e) =>
                      setFormData({ ...formData, businessName: e.target.value })
                    }
                    placeholder="Shop / Company Name (Optional)"
                    className="w-full px-6 py-4 rounded-2xl bg-white/10 text-white font-medium border border-white/20 focus:border-indigo-500 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-400 focus-visible:ring-2 focus-visible:ring-white transition-all placeholder:text-slate-400 disabled:opacity-60"
                  />
                </div>
                <div>
                  <input
                    type="email"
                    aria-label="Work Email"
                    value={formData.email}
                    onChange={(e) =>
                      setFormData({ ...formData, email: e.target.value })
                    }
                    placeholder="Work Email (Optional)"
                    className="w-full px-6 py-4 rounded-2xl bg-white/10 text-white font-medium border border-white/20 focus:border-indigo-500 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-400 focus-visible:ring-2 focus-visible:ring-white transition-all placeholder:text-slate-400"
                  />
                </div>
                <div>
                  <select
                    aria-label="Plan Interest"
                    value={formData.planInterest}
                    onChange={(e) =>
                      setFormData({ ...formData, planInterest: e.target.value })
                    }
                    className="w-full px-6 py-4 rounded-2xl bg-slate-800 text-white font-medium border border-white/20 focus:border-indigo-500 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-400 focus-visible:ring-2 focus-visible:ring-white transition-all"
                  >
                    {PLAN_OPTIONS.map((plan) => (
                      <option key={plan} value={plan} className="bg-slate-900 text-white">
                        {plan}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <textarea
                    disabled={submitting}
                    aria-label="Message"
                    value={formData.message}
                    onChange={(e) =>
                      setFormData({ ...formData, message: e.target.value })
                    }
                    placeholder="How can we help you grow?"
                    rows={3}
                    className="w-full px-6 py-4 rounded-2xl bg-white/10 text-white font-medium border border-white/20 focus:border-indigo-500 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-400 focus-visible:ring-2 focus-visible:ring-white transition-all placeholder:text-slate-400 resize-none disabled:opacity-60"
                  ></textarea>
                </div>
                <button
                  type="submit"
                  disabled={submitting}
                  className="w-full bg-indigo-500 text-white font-black uppercase tracking-widest py-4 rounded-2xl shadow-xl shadow-indigo-500/30 hover:bg-indigo-400 transition-all active:scale-95 disabled:opacity-60 disabled:cursor-not-allowed"
                >
                  {submitting ? "Sending Request..." : "Send Request"}
                </button>
              </form>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

export default Contact;
