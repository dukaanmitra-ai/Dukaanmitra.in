import React, { useEffect, useState } from 'react';
import {
  X,
  MessageSquare,
  Send,
  Phone,
  CheckCircle2,
  CloudOff,
  AlertCircle,
  Loader2,
} from 'lucide-react';
import { SUPPORT_CONFIG, getWhatsAppSupportUrl } from '../lib/supportConfig';
import { submitSupportTicket } from '../services/supportService';
import { useOfflineSync } from '../hooks/useOfflineSync';

interface SupportDrawerProps {
  isOpen: boolean;
  onClose: () => void;
  defaultShopName?: string;
  storeId?: string;
}

export const SupportDrawer: React.FC<SupportDrawerProps> = ({
  isOpen,
  onClose,
  defaultShopName = '',
  storeId,
}) => {
  const { isOnline, refreshPendingTickets } = useOfflineSync();
  const [shopName, setShopName] = useState(defaultShopName);
  const [phone, setPhone] = useState('');
  const [message, setMessage] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{
    ticketId: string;
    status: 'received' | 'queued_offline';
  } | null>(null);

  useEffect(() => {
    if (defaultShopName && !shopName) {
      setShopName(defaultShopName);
    }
  }, [defaultShopName, shopName]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const submission = await submitSupportTicket({
        name: shopName,
        phone,
        message,
        source: 'dashboard_drawer',
        storeId,
      });
      refreshPendingTickets();
      setResult({
        ticketId: submission.ticketId,
        status: submission.status,
      });
      setMessage('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to submit support ticket. Please try again.');
    } finally {
      setSubmitting(false);
    }
  };

  const whatsappUrl = getWhatsAppSupportUrl(
    shopName
      ? `Hi DukaanMitra Support, I need help with ${shopName}.`
      : 'Hi DukaanMitra Support, I need help with my merchant dashboard.'
  );

  return (
    <div
      className="fixed inset-0 z-[250] flex justify-end"
      role="dialog"
      aria-modal="true"
      aria-labelledby="support-drawer-title"
    >
      {/* Backdrop */}
      <div
        className="fixed inset-0 bg-slate-900/40 backdrop-blur-[2px] transition-opacity"
        onClick={onClose}
        aria-hidden="true"
      />

      {/* Slide-over panel */}
      <aside className="relative z-10 w-full max-w-[380px] h-screen bg-white border-l border-slate-200 shadow-2xl flex flex-col justify-between p-6 overflow-y-auto">
        <div className="space-y-6">
          {/* Header */}
          <div className="flex items-center justify-between pb-3 border-b border-slate-200">
            <h2
              id="support-drawer-title"
              className="text-lg font-bold text-slate-900 tracking-tight"
            >
              Help &amp; Support
            </h2>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close Help & Support"
              className="w-8 h-8 rounded-lg flex items-center justify-center text-slate-500 hover:bg-slate-100 hover:text-slate-900 transition-colors"
            >
              <X size={18} />
            </button>
          </div>

          {/* Two-Way WhatsApp Support Card */}
          <div className="bg-emerald-50/70 border border-emerald-200 rounded-xl p-4 space-y-3">
            <div className="flex items-start gap-3">
              <div className="w-9 h-9 rounded-lg bg-emerald-700 text-white flex items-center justify-center shrink-0">
                <MessageSquare size={18} />
              </div>
              <div className="min-w-0">
                <h3 className="text-sm font-semibold text-slate-900">
                  Two-Way WhatsApp Support
                </h3>
                <p className="text-xs text-slate-600 mt-0.5">
                  Direct reply from DukaanMitra team · {SUPPORT_CONFIG.phoneDisplay}
                </p>
              </div>
            </div>

            <a
              href={whatsappUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="w-full py-2.5 px-4 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white text-sm font-semibold flex items-center justify-center gap-2 transition-colors"
            >
              <Send size={15} />
              <span>Chat on WhatsApp</span>
            </a>

            <a
              href={SUPPORT_CONFIG.phoneHref}
              className="w-full py-2 px-3 rounded-lg bg-white hover:bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs font-semibold flex items-center justify-center gap-2 transition-colors"
            >
              <Phone size={14} />
              <span>Call {SUPPORT_CONFIG.phoneDisplay}</span>
            </a>
          </div>

          {/* Submit Support Request Form */}
          <div className="space-y-4">
            <h3 className="text-base font-semibold text-slate-900">
              Submit Support Request
            </h3>

            {result ? (
              <div
                className={
                  result.status === 'queued_offline'
                    ? 'rounded-xl border border-amber-200 bg-amber-50 p-4 space-y-2'
                    : 'rounded-xl border border-emerald-200 bg-emerald-50 p-4 space-y-2'
                }
              >
                <div className="flex items-center gap-2 font-semibold text-sm text-slate-900">
                  {result.status === 'queued_offline' ? (
                    <>
                      <CloudOff size={16} className="text-amber-700 shrink-0" />
                      <span>Ticket Queued Locally</span>
                    </>
                  ) : (
                    <>
                      <CheckCircle2 size={16} className="text-emerald-700 shrink-0" />
                      <span>Support Ticket Received</span>
                    </>
                  )}
                </div>
                <p className="text-xs text-slate-600">
                  {result.status === 'queued_offline'
                    ? `Saved in offline cache (Ref: ${result.ticketId}). It will sync automatically when internet returns.`
                    : `Reference ID: ${result.ticketId}. Our support team has been alerted and will reply on WhatsApp shortly.`}
                </p>
                <button
                  type="button"
                  onClick={() => setResult(null)}
                  className="text-xs font-semibold text-indigo-600 hover:underline pt-1"
                >
                  Submit another request
                </button>
              </div>
            ) : (
              <form className="space-y-4" onSubmit={handleSubmit} noValidate>
                {error && (
                  <div
                    role="alert"
                    className="flex items-start gap-2 rounded-lg border border-rose-200 bg-rose-50 p-3 text-xs text-rose-800"
                  >
                    <AlertCircle size={15} className="shrink-0 mt-0.5 text-rose-600" />
                    <span>{error}</span>
                  </div>
                )}

                <div>
                  <label
                    htmlFor="drawer-shop-name"
                    className="block text-xs font-semibold text-slate-600 mb-1.5"
                  >
                    Shop Name
                  </label>
                  <input
                    id="drawer-shop-name"
                    type="text"
                    required
                    value={shopName}
                    onChange={(e) => setShopName(e.target.value)}
                    placeholder="e.g., Sharma Kirana"
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-600 focus:outline-none focus:ring-1 focus:ring-indigo-600"
                  />
                </div>

                <div>
                  <label
                    htmlFor="drawer-whatsapp-number"
                    className="block text-xs font-semibold text-slate-600 mb-1.5"
                  >
                    WhatsApp Number
                  </label>
                  <input
                    id="drawer-whatsapp-number"
                    type="tel"
                    required
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                    placeholder="+91 98765 43210"
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-600 focus:outline-none focus:ring-1 focus:ring-indigo-600"
                  />
                </div>

                <div>
                  <label
                    htmlFor="drawer-support-message"
                    className="block text-xs font-semibold text-slate-600 mb-1.5"
                  >
                    Message
                  </label>
                  <textarea
                    id="drawer-support-message"
                    required
                    rows={3}
                    value={message}
                    onChange={(e) => setMessage(e.target.value)}
                    placeholder="Need help connecting my catalog or billing..."
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-600 focus:outline-none focus:ring-1 focus:ring-indigo-600"
                  />
                </div>

                <button
                  type="submit"
                  disabled={submitting}
                  className="w-full py-2.5 px-4 rounded-lg bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 text-white text-sm font-semibold flex items-center justify-center gap-2 transition-colors"
                >
                  {submitting ? (
                    <>
                      <Loader2 size={16} className="animate-spin" />
                      <span>{isOnline ? 'Submitting...' : 'Queueing locally...'}</span>
                    </>
                  ) : isOnline ? (
                    <span>Submit Support Request</span>
                  ) : (
                    <span>Queue Support Ticket (Offline)</span>
                  )}
                </button>
              </form>
            )}
          </div>
        </div>

        {/* Footer Note */}
        <p className="text-xs text-slate-500 text-center pt-4 mt-6 border-t border-slate-200">
          {isOnline
            ? 'Tickets are saved to your account and alert our support team immediately.'
            : 'Ticket will send automatically when internet returns.'}
        </p>
      </aside>
    </div>
  );
};

export default SupportDrawer;
