import React, { useState, useEffect } from "react";
import { useAnalyticsEvent } from "../hooks/useAnalyticsEvent";
import {
  submitLead,
  LeadSubmissionError,
  WHATSAPP_CHANNEL_URL,
} from "../lib/leads-client";

export interface CapturedLead {
  leadId: string;
  name: string;
  phone: string;
  email?: string;
  businessName?: string;
}

interface LeadCaptureModalProps {
  isOpen: boolean;
  onClose: () => void;
  planName: string;
  sourceRoute: string;
  ctaAction: "whatsapp_handoff" | "razorpay_checkout" | "demo_request";
  title?: string;
  subtitle?: string;
  submitLabel?: string;
  requireEmail?: boolean;
  onLeadCaptured?: (lead: CapturedLead) => void;
}

export const LeadCaptureModal: React.FC<LeadCaptureModalProps> = ({
  isOpen,
  onClose,
  planName,
  sourceRoute,
  ctaAction,
  title,
  subtitle,
  submitLabel,
  requireEmail = false,
  onLeadCaptured,
}) => {
  const { trackEvent } = useAnalyticsEvent();
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [businessName, setBusinessName] = useState("");
  const [email, setEmail] = useState("");
  const [website, setWebsite] = useState(""); // Honeypot
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [capturedLead, setCapturedLead] = useState<CapturedLead | null>(null);

  useEffect(() => {
    if (!isOpen) {
      setError(null);
      setSubmitting(false);
      setCapturedLead(null);
    }
  }, [isOpen]);

  if (!isOpen) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);

    try {
      const result = await submitLead({
        name,
        phone,
        email: email.trim() || undefined,
        businessName: businessName.trim() || undefined,
        planInterest: planName,
        sourceRoute,
        ctaAction,
        website,
      });

      const lead: CapturedLead = {
        leadId: result.leadId,
        name: name.trim(),
        phone: phone.trim(),
        email: email.trim() || undefined,
        businessName: businessName.trim() || undefined,
      };

      trackEvent("form_submission", {
        form_id: `lead_modal_${ctaAction}`,
        lead_id: result.leadId,
        plan_interest: planName,
        source_route: sourceRoute,
      });

      if (ctaAction === "whatsapp_handoff") {
        setCapturedLead(lead);
        trackEvent("whatsapp_contact", {
          plan: planName,
          source: sourceRoute,
          lead_id: result.leadId,
        });
      }

      if (onLeadCaptured) {
        onLeadCaptured(lead);
      }
    } catch (err) {
      if (err instanceof LeadSubmissionError) {
        setError(err.message);
      } else {
        setError("Something went wrong. Please try again.");
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 backdrop-blur-sm p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="lead-capture-modal-title"
    >
      <div className="bg-slate-900 text-white w-full max-w-md rounded-3xl p-8 shadow-2xl border border-white/10 relative">
        <button
          type="button"
          onClick={onClose}
          aria-label="Close modal"
          className="absolute top-5 right-5 w-9 h-9 rounded-full bg-white/10 hover:bg-white/20 flex items-center justify-center text-white font-bold transition"
        >
          ✕
        </button>

        <div className="mb-6 pr-8">
          <span className="inline-block text-[10px] font-black uppercase tracking-widest text-indigo-400 mb-2">
            {planName}
          </span>
          <h3
            id="lead-capture-modal-title"
            className="text-2xl font-black italic uppercase tracking-tight"
          >
            {title ||
              (ctaAction === "razorpay_checkout"
                ? "Enter Your Details for Checkout"
                : "Start with DukaanMitra")}
          </h3>
          <p className="text-sm text-slate-400 mt-1 font-medium">
            {subtitle ||
              (ctaAction === "razorpay_checkout"
                ? "We'll prefill your real details in Razorpay and link your subscription."
                : "Share your WhatsApp number so our onboarding team can activate your account.")}
          </p>
        </div>

        {capturedLead && ctaAction === "whatsapp_handoff" ? (
          <div className="space-y-5">
            <div className="bg-emerald-500/10 border border-emerald-500/30 text-emerald-300 p-5 rounded-2xl">
              <p className="font-black uppercase tracking-wider text-sm mb-1">
                Details Saved!
              </p>
              <p className="text-sm text-emerald-200/90">
                Reference ID:{" "}
                <span className="font-mono font-bold text-white">
                  {capturedLead.leadId}
                </span>
              </p>
              <p className="text-xs text-emerald-200/80 mt-2">
                Our growth team has been notified. Join our WhatsApp Channel now
                to get started immediately.
              </p>
            </div>
            <a
              href={WHATSAPP_CHANNEL_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="block text-center w-full py-4 rounded-2xl bg-emerald-500 text-slate-950 font-black uppercase tracking-widest hover:bg-emerald-400 transition"
            >
              Continue to WhatsApp ➔
            </a>
            <button
              type="button"
              onClick={onClose}
              className="w-full py-3 rounded-2xl bg-white/10 text-white font-bold text-sm hover:bg-white/20 transition"
            >
              Close
            </button>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="space-y-4">
            {/* Hidden honeypot field for bot protection */}
            <div
              className="absolute -left-[9999px] opacity-0 pointer-events-none"
              aria-hidden="true"
            >
              <label htmlFor="lead-modal-website">Website</label>
              <input
                id="lead-modal-website"
                name="website"
                type="text"
                tabIndex={-1}
                autoComplete="off"
                value={website}
                onChange={(e) => setWebsite(e.target.value)}
              />
            </div>

            {error && (
              <div
                role="alert"
                className="bg-rose-500/15 border border-rose-500/40 text-rose-200 p-4 rounded-2xl text-sm font-medium"
              >
                {error}
              </div>
            )}

            <div>
              <label
                htmlFor="lead-modal-name"
                className="block text-xs font-bold uppercase tracking-wider text-slate-300 mb-1.5"
              >
                Your Name *
              </label>
              <input
                id="lead-modal-name"
                type="text"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. Rajesh Gupta"
                className="w-full px-4 py-3.5 rounded-2xl bg-white/10 text-white font-medium border border-white/20 focus:outline-none focus:border-indigo-400 placeholder:text-slate-400"
              />
            </div>

            <div>
              <label
                htmlFor="lead-modal-phone"
                className="block text-xs font-bold uppercase tracking-wider text-slate-300 mb-1.5"
              >
                WhatsApp Number *
              </label>
              <input
                id="lead-modal-phone"
                type="tel"
                required
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder="10-digit mobile e.g. 9876543210"
                className="w-full px-4 py-3.5 rounded-2xl bg-white/10 text-white font-medium border border-white/20 focus:outline-none focus:border-indigo-400 placeholder:text-slate-400"
              />
            </div>

            <div>
              <label
                htmlFor="lead-modal-business"
                className="block text-xs font-bold uppercase tracking-wider text-slate-300 mb-1.5"
              >
                Shop / Company Name
              </label>
              <input
                id="lead-modal-business"
                type="text"
                value={businessName}
                onChange={(e) => setBusinessName(e.target.value)}
                placeholder="e.g. Gupta Kirana Store"
                className="w-full px-4 py-3.5 rounded-2xl bg-white/10 text-white font-medium border border-white/20 focus:outline-none focus:border-indigo-400 placeholder:text-slate-400"
              />
            </div>

            <div>
              <label
                htmlFor="lead-modal-email"
                className="block text-xs font-bold uppercase tracking-wider text-slate-300 mb-1.5"
              >
                Work Email {requireEmail ? "*" : "(Optional)"}
              </label>
              <input
                id="lead-modal-email"
                type="email"
                required={requireEmail}
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@company.com"
                className="w-full px-4 py-3.5 rounded-2xl bg-white/10 text-white font-medium border border-white/20 focus:outline-none focus:border-indigo-400 placeholder:text-slate-400"
              />
            </div>

            <button
              type="submit"
              disabled={submitting}
              className="w-full bg-indigo-500 text-white font-black uppercase tracking-widest py-4 rounded-2xl shadow-xl shadow-indigo-500/30 hover:bg-indigo-400 transition-all active:scale-95 disabled:opacity-60 disabled:cursor-not-allowed"
            >
              {submitting
                ? "Saving Details..."
                : submitLabel ||
                  (ctaAction === "razorpay_checkout"
                    ? "Continue to Payment"
                    : "Save & Continue")}
            </button>
          </form>
        )}
      </div>
    </div>
  );
};
