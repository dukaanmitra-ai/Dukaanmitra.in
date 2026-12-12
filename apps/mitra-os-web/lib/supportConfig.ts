const env = (typeof import.meta !== 'undefined' && import.meta.env) || ({} as Record<string, string | undefined>);

const rawPhoneDisplay = env.VITE_SUPPORT_PHONE || '+91 63937 41171';
const rawWhatsAppDigits = (env.VITE_SUPPORT_WHATSAPP_NUMBER || rawPhoneDisplay).replace(/\D/g, '') || '916393741171';
const rawEmail = env.VITE_SUPPORT_EMAIL || 'amitsharma99976@gmail.com';

export const SUPPORT_CONFIG = {
  phoneDisplay: rawPhoneDisplay,
  phoneHref: `tel:+${rawWhatsAppDigits}`,
  whatsappDigits: rawWhatsAppDigits,
  email: rawEmail,
  emailHref: `mailto:${rawEmail}`,
  defaultMessage: 'Hi DukaanMitra Support, I need help with my shop account.',
} as const;

export function getWhatsAppSupportUrl(prefillMessage?: string): string {
  const message = (prefillMessage || SUPPORT_CONFIG.defaultMessage).trim();
  return `https://wa.me/${SUPPORT_CONFIG.whatsappDigits}?text=${encodeURIComponent(message)}`;
}
