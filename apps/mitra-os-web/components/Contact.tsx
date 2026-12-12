import React, { useState } from "react";
import { Helmet } from "react-helmet-async";
import { useAnalyticsEvent } from "../hooks/useAnalyticsEvent";
import { SUPPORT_CONFIG, getWhatsAppSupportUrl } from "../lib/supportConfig";
import { submitSupportTicket } from "../services/supportService";
import { useOfflineSync } from "../hooks/useOfflineSync";
import {
  DEFAULT_OG_IMAGE_URL,
  OFFICIAL_PARTNERSHIPS_EMAIL,
  OFFICIAL_PARTNERSHIPS_MAILTO,
} from "../lib/brandLinks";

const Contact: React.FC = () => {
  const { trackEvent } = useAnalyticsEvent();
  const { isOnline, refreshPendingTickets } = useOfflineSync();
  const [formData, setFormData] = useState({ name: "", phone: "", message: "" });
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submissionResult, setSubmissionResult] = useState<{
    ticketId: string;
    status: "received" | "queued_offline";
  } | null>(null);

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

    trackEvent("form_submission", {
      form_id: "contact_form",
      has_message: Boolean(formData.message.trim()),
      source: "contact_page",
    });

    try {
      const result = await submitSupportTicket({
        name: formData.name,
        phone: formData.phone,
        message: formData.message,
        source: "contact_page",
      });

      refreshPendingTickets();
      setSubmissionResult({
        ticketId: result.ticketId,
        status: result.status,
      });
      setFormData({ name: "", phone: "", message: "" });
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Unable to submit your request right now. Please try again or chat on WhatsApp."
      );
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
            {submissionResult ? (
              <div
                className={
                  submissionResult.status === "queued_offline"
                    ? "bg-amber-500/10 border border-amber-500/30 text-amber-300 p-6 rounded-2xl text-center space-y-3"
                    : "bg-green-500/10 border border-green-500/20 text-green-400 p-6 rounded-2xl text-center space-y-3"
                }
              >
                <p className="font-black uppercase tracking-wider">
                  {submissionResult.status === "queued_offline"
                    ? "Queued Offline!"
                    : "Ticket Received!"}
                </p>
                <p className="text-sm font-medium">
                  {submissionResult.status === "queued_offline"
                    ? `Your support ticket (${submissionResult.ticketId}) is saved locally and will sync automatically when internet returns.`
                    : `We received your request (Ticket #${submissionResult.ticketId}) and alerted our team. We'll connect with you on WhatsApp shortly.`}
                </p>
                <button
                  type="button"
                  onClick={() => setSubmissionResult(null)}
                  className="text-xs font-bold uppercase tracking-widest underline text-white/80 hover:text-white"
                >
                  Send Another Request
                </button>
              </div>
            ) : (
              <form className="space-y-4" onSubmit={handleSubmit} noValidate>
                {error && (
                  <div
                    role="alert"
                    className="bg-rose-500/15 border border-rose-500/40 text-rose-200 px-4 py-3 rounded-2xl text-sm font-medium"
                  >
                    {error}
                  </div>
                )}
                <div>
                  <input
                    type="text"
                    required
                    value={formData.name}
                    onChange={(e) => setFormData({ ...formData, name: e.target.value })}
                    placeholder="Your Name or Shop Name"
                    className="w-full px-6 py-4 rounded-2xl bg-white/10 text-white font-medium border border-white/20 focus:border-indigo-500 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-400 focus-visible:ring-2 focus-visible:ring-white transition-all placeholder:text-slate-400"
                  />
                </div>
                <div>
                  <input
                    type="tel"
                    required
                    value={formData.phone}
                    onChange={(e) => setFormData({ ...formData, phone: e.target.value })}
                    placeholder="WhatsApp Number"
                    className="w-full px-6 py-4 rounded-2xl bg-white/10 text-white font-medium border border-white/20 focus:border-indigo-500 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-400 focus-visible:ring-2 focus-visible:ring-white transition-all placeholder:text-slate-400"
                  />
                </div>
                <div>
                  <textarea
                    required
                    value={formData.message}
                    onChange={(e) => setFormData({ ...formData, message: e.target.value })}
                    placeholder="How can we help you grow?"
                    rows={4}
                    className="w-full px-6 py-4 rounded-2xl bg-white/10 text-white font-medium border border-white/20 focus:border-indigo-500 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-400 focus-visible:ring-2 focus-visible:ring-white transition-all placeholder:text-slate-400 resize-none"
                  ></textarea>
                </div>
                <button
                  type="submit"
                  disabled={submitting}
                  className="w-full bg-indigo-500 text-white font-black uppercase tracking-widest py-4 rounded-2xl shadow-xl shadow-indigo-500/30 hover:bg-indigo-400 disabled:opacity-60 transition-all active:scale-95"
                >
                  {submitting
                    ? isOnline
                      ? "Sending Request..."
                      : "Queueing Offline..."
                    : isOnline
                      ? "Send Request"
                      : "Queue Request (Offline)"}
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
