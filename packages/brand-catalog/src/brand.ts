export interface BrandMetadata {
  readonly monogram: "D";
  readonly displayName: string;
  readonly domain: string;
  readonly websiteUrl: string;
  readonly tagline: string;
  readonly shortTagline: string;
  readonly announcementBanner: string;
  readonly copyright: string;
  readonly crawlerSummary: string;
}

export const BRAND: BrandMetadata = {
  monogram: "D",
  displayName: "DukaanMitra",
  domain: "dukaanmitra.in",
  websiteUrl: "https://dukaanmitra.in",
  tagline: "WhatsApp Business App for Indian Retail Shops",
  shortTagline: "Aapka Digital Munim",
  announcementBanner: "India's AI Business Operating System",
  copyright: "© 2026 DukaanMitra. All Rights Reserved.",
  crawlerSummary:
    "DukaanMitra is an AI-powered WhatsApp business app for Indian retail shops to manage daily khata, billing, inventory alerts, and customer reminders.",
} as const;
