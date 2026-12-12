const rawPhoneDisplay = process.env.NEXT_PUBLIC_SUPPORT_PHONE || '+91 63937 41171';
const rawWhatsAppDigits =
  (process.env.NEXT_PUBLIC_SUPPORT_WHATSAPP_NUMBER || rawPhoneDisplay).replace(/\D/g, '') ||
  '916393741171';
const rawEmail = process.env.NEXT_PUBLIC_SUPPORT_EMAIL || 'support@dukaanmitra.ai';
const rawTwitterUrl = process.env.NEXT_PUBLIC_TWITTER_URL || 'https://x.com/dukaanmitra';

export const SUPPORT_CONFIG = {
  phoneDisplay: rawPhoneDisplay,
  phoneHref: `tel:+${rawWhatsAppDigits}`,
  whatsappDigits: rawWhatsAppDigits,
  email: rawEmail,
  emailHref: `mailto:${rawEmail}`,
  twitterUrl: rawTwitterUrl,
  defaultMessage: 'Hi DukaanMitra Support, I need help with my shop.',
} as const;

export function getWhatsAppSupportUrl(prefillMessage?: string): string {
  const message = (prefillMessage || SUPPORT_CONFIG.defaultMessage).trim();
  return `https://wa.me/${SUPPORT_CONFIG.whatsappDigits}?text=${encodeURIComponent(message)}`;
}
