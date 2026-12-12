export type CatalogLocale = "en" | "hinglish";

export interface CatalogPlan {
  id: string;
  name: string;
  priceInr: number;
  currency: "INR";
  billingCycle: "forever" | "month" | "year";
  priceLabel: string;
  shortLabel: string;
  trialDays: number;
  isFree: boolean;
  isPopular: boolean;
  badge: string | null;
  description: string;
  features: string[];
  ctaLabel: string;
  active: boolean;
}

export interface TrialPolicy {
  trialDays: number;
  summaryEn: string;
  summaryHinglish: string;
}

export interface PlansCatalogData {
  currency: "INR";
  trialPolicy: TrialPolicy;
  plans: CatalogPlan[];
}

export interface BrandMetadata {
  monogram: string;
  wordmark: string;
  domain: string;
  taglineEn: string;
  taglineHinglish: string;
  announcementEn: string;
  announcementHinglish: string;
  footerCopyright: string;
  supportNote: string;
}

export interface LocaleCopyBundle {
  login: {
    title: string;
    subtitle: string;
    liveInrBadge: string;
    demoTitle: string;
    demoDescription: string;
    demoCta: string;
    accountLoginTitle: string;
    mobileEmailLabel: string;
    mobileEmailPlaceholder: string;
    pinPasswordLabel: string;
    signInCta: string;
    googleCta: string;
    currentPlansHeading: string;
    viewFullPlansCta: string;
  };
  pricing: {
    heading: string;
    subheading: string;
    footnote: string;
    freeCta: string;
  };
  dashboard: {
    loadingMessage: string;
    customerNotePrefix: string;
    autoReplyBadge: string;
    shelfScannerTitle: string;
    shelfScannerDescription: string;
    shelfScannerEmptyTitle: string;
    shelfScannerEmptySubtitle: string;
    alertModalTitle: string;
    alertModalActionPrefix: string;
    alertModalBadge: string;
  };
  whatsapp: {
    demoBadge: string;
    heading: string;
    subtitle: string;
    headerBadge: string;
    statusOnline: string;
    footerEncrypted: string;
    footerAssistant: string;
    welcomeMessage: string;
  };
}

export interface BrandCopyCatalogData {
  brand: BrandMetadata;
  locales: {
    en: LocaleCopyBundle;
    hinglish: LocaleCopyBundle;
  };
}

export interface CatalogSnapshot {
  plans: PlansCatalogData;
  brandCopy: BrandCopyCatalogData;
  plansVersion: number;
  brandCopyVersion: number;
  etag: string | null;
  source: "live" | "cache" | "fallback";
  fetchedAt: number;
}

export const FALLBACK_PLANS_CATALOG: PlansCatalogData = {
  currency: "INR",
  trialPolicy: {
    trialDays: 14,
    summaryEn:
      "Khata Basic is free forever. Paid plans (Merchant Pro at ₹299/mo and Growth + Supply at ₹899/mo) include a 14-day free trial with transparent INR billing.",
    summaryHinglish:
      "Khata Basic hamesha ke liye free hai. Paid plans (Merchant Pro ₹299/mo aur Growth + Supply ₹899/mo) mein 14 din ka free trial aur saaf INR pricing milti hai.",
  },
  plans: [
    {
      id: "khata-basic",
      name: "Khata Basic",
      priceInr: 0,
      currency: "INR",
      billingCycle: "forever",
      priceLabel: "Free Forever",
      shortLabel: "Free",
      trialDays: 0,
      isFree: true,
      isPopular: false,
      badge: null,
      description: "New shops adopting digital khata and WhatsApp billing.",
      features: [
        "Daily Khata & Ledger",
        "WhatsApp Transactions",
        "Basic EOD Reports",
        "Max 100 Entries/mo",
      ],
      ctaLabel: "Get Started",
      active: true,
    },
    {
      id: "merchant-pro",
      name: "Merchant Pro",
      priceInr: 299,
      currency: "INR",
      billingCycle: "month",
      priceLabel: "₹299/mo",
      shortLabel: "₹299/mo",
      trialDays: 14,
      isFree: false,
      isPopular: true,
      badge: "Most Popular",
      description: "Growing shops aiming for faster billing and more footfall.",
      features: [
        "Unlimited Khata Entries",
        "Inventory Alerts via AI",
        "Google Business Setup",
        "GST-Ready Billing",
      ],
      ctaLabel: "Pay ₹299",
      active: true,
    },
    {
      id: "growth-supply",
      name: "Growth + Supply",
      priceInr: 899,
      currency: "INR",
      billingCycle: "month",
      priceLabel: "₹899/mo",
      shortLabel: "₹899/mo",
      trialDays: 14,
      isFree: false,
      isPopular: false,
      badge: null,
      description: "Established stores optimizing procurement and analytics.",
      features: [
        "B2B Supply Chain Leads",
        "Advanced FMCG Analytics",
        "Distributor Referrals",
        "Google Cloud DB Backup",
      ],
      ctaLabel: "Pay ₹899",
      active: true,
    },
  ],
};

export const FALLBACK_BRAND_COPY_CATALOG: BrandCopyCatalogData = {
  brand: {
    monogram: "D",
    wordmark: "DukaanMitra",
    domain: "dukaanmitra.in",
    taglineEn: "Universal AI Business OS for Bharat MSMEs",
    taglineHinglish: "Bharat ke MSMEs ke liye Aapka Digital Munim",
    announcementEn: "India's AI Business Operating System",
    announcementHinglish: "Bharat ka AI Business Operating System",
    footerCopyright:
      "© 2026 DukaanMitra. Built for Bharat Retail & MSME Businesses. All Rights Reserved.",
    supportNote: "All plans include free onboarding and 24/7 WhatsApp support.",
  },
  locales: {
    en: {
      login: {
        title: "DukaanMitra Merchant Portal",
        subtitle: "Universal AI Business OS for Bharat MSMEs",
        liveInrBadge: "Live INR Pricing",
        demoTitle: "Instant 1-Click Demo Access",
        demoDescription:
          "No signup or password required! Explore the full merchant console, inventory insights, and digital Khata instantly:",
        demoCta: "Launch Demo Merchant Dashboard",
        accountLoginTitle: "Merchant Account Login",
        mobileEmailLabel: "Mobile / Email",
        mobileEmailPlaceholder: "+91 98765 43210 or store@example.com",
        pinPasswordLabel: "PIN / Password",
        signInCta: "Sign In to Store",
        googleCta: "Continue with Google",
        currentPlansHeading: "Current Plans",
        viewFullPlansCta: "View full plan details →",
      },
      pricing: {
        heading: "Simple Pricing",
        subheading: "Transparent & Scalable INR Plans",
        footnote:
          "Note: All plans include free onboarding and 24/7 WhatsApp support.",
        freeCta: "Get Started",
      },
      dashboard: {
        loadingMessage: "Opening your DukaanMitra store...",
        customerNotePrefix: "Customer Note",
        autoReplyBadge: "Suggested Reply",
        shelfScannerTitle: "Smart Shelf Scanner",
        shelfScannerDescription:
          "Snap a photo of your shelves to automatically detect items and low-stock products.",
        shelfScannerEmptyTitle: "Ready to scan your shelf photo.",
        shelfScannerEmptySubtitle: "Tap Open Camera above to get started.",
        alertModalTitle: "Smart Action Assistant",
        alertModalActionPrefix: "Action",
        alertModalBadge: "Smart Retail Assistant",
      },
      whatsapp: {
        demoBadge: "Interactive WhatsApp Demo",
        heading: "WhatsApp Munim",
        subtitle:
          'Try logging a sale (e.g. "Sent 2L milk to Ramesh for 120") or check your ledger in the dashboard after.',
        headerBadge: "Live Digital Khata",
        statusOnline: "Online & Ready",
        footerEncrypted: "End-to-End Encrypted",
        footerAssistant: "Smart Retail Assistant",
        welcomeMessage:
          "Namaste! I'm your DukaanMitra assistant. Send me a sale or ask about customer balances — I'll keep your khata updated.",
      },
    },
    hinglish: {
      login: {
        title: "DukaanMitra Merchant Portal",
        subtitle: "Bharat ke MSMEs ke liye Aapka Digital Munim",
        liveInrBadge: "Live INR Pricing",
        demoTitle: "1-Click Instant Demo",
        demoDescription:
          "Bina signup ya password ke! Apna merchant dashboard, stock alerts aur digital Khata abhi dekhein:",
        demoCta: "Demo Merchant Dashboard Kholein",
        accountLoginTitle: "Merchant Account Login",
        mobileEmailLabel: "Mobile / Email",
        mobileEmailPlaceholder: "+91 98765 43210 ya store@example.com",
        pinPasswordLabel: "PIN / Password",
        signInCta: "Store Mein Sign In Karein",
        googleCta: "Google se Continue Karein",
        currentPlansHeading: "Active Plans",
        viewFullPlansCta: "Saare plans dekhein →",
      },
      pricing: {
        heading: "Seedha aur Saaf Pricing",
        subheading: "Har Dukaan ke liye Transparent INR Plans",
        footnote:
          "Note: Har plan mein free onboarding aur 24/7 WhatsApp support shaamil hai.",
        freeCta: "Free Shuru Karein",
      },
      dashboard: {
        loadingMessage: "Aapka DukaanMitra store khul raha hai...",
        customerNotePrefix: "Customer Pasand",
        autoReplyBadge: "Auto-Drafted Jawab",
        shelfScannerTitle: "Smart Shelf Scanner",
        shelfScannerDescription:
          "Apni shelf ki photo lein aur kam hone wale saamaan ka turant pata lagayein.",
        shelfScannerEmptyTitle: "Shelf scan karne ke liye taiyaar.",
        shelfScannerEmptySubtitle: "Shuru karne ke liye Open Camera dabayein.",
        alertModalTitle: "Smart Action Madad",
        alertModalActionPrefix: "Kaam",
        alertModalBadge: "Smart Retail Madad",
      },
      whatsapp: {
        demoBadge: "Interactive WhatsApp Demo",
        heading: "WhatsApp Munim",
        subtitle:
          'Ek sale likh kar dekhein (jaise "Ramesh ko 120 ka 2L doodh diya") aur dashboard mein khata check karein.',
        headerBadge: "Live Digital Khata",
        statusOnline: "Online & Taiyaar",
        footerEncrypted: "End-to-End Surakshit",
        footerAssistant: "Smart Retail Madad",
        welcomeMessage:
          "Namaste! Main aapka DukaanMitra Munim hoon. Sale bhejein ya kisi customer ka udhaar poochein — sab khata main yaad rakhunga.",
      },
    },
  },
};

const CACHE_STORAGE_KEY = "dm_runtime_catalog_cache_v1";
const LOCALE_STORAGE_KEY = "dm_catalog_locale";
const CACHE_TTL_MS = 60_000;

let memorySnapshot: CatalogSnapshot | null = null;
let inflightFetch: Promise<CatalogSnapshot> | null = null;

export function getCatalogApiBaseUrl(): string {
  const configured =
    typeof import.meta !== "undefined" && (import.meta as any).env?.VITE_CATALOG_API_URL;
  return configured ? String(configured).replace(/\/$/, "") : "";
}

export function getFallbackSnapshot(): CatalogSnapshot {
  return {
    plans: FALLBACK_PLANS_CATALOG,
    brandCopy: FALLBACK_BRAND_COPY_CATALOG,
    plansVersion: 1,
    brandCopyVersion: 1,
    etag: null,
    source: "fallback",
    fetchedAt: 0,
  };
}

export function getStoredLocale(): CatalogLocale {
  if (typeof window === "undefined") return "en";
  try {
    const val = window.localStorage.getItem(LOCALE_STORAGE_KEY);
    return val === "hinglish" ? "hinglish" : "en";
  } catch {
    return "en";
  }
}

export function setStoredLocale(locale: CatalogLocale): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(LOCALE_STORAGE_KEY, locale);
    window.dispatchEvent(new CustomEvent("dm:locale-changed", { detail: locale }));
  } catch {
    // ignore storage errors
  }
}

export function getCachedCatalogSync(): CatalogSnapshot {
  if (memorySnapshot) return memorySnapshot;
  if (typeof window !== "undefined") {
    try {
      const raw = window.localStorage.getItem(CACHE_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as CatalogSnapshot;
        if (parsed?.plans?.plans?.length && parsed?.brandCopy?.brand?.monogram) {
          memorySnapshot = { ...parsed, source: "cache" };
          return memorySnapshot;
        }
      }
    } catch {
      // ignore corrupted cache
    }
  }
  return getFallbackSnapshot();
}

export function clearCatalogClientCache(): void {
  memorySnapshot = null;
  if (typeof window !== "undefined") {
    try {
      window.localStorage.removeItem(CACHE_STORAGE_KEY);
      window.dispatchEvent(new CustomEvent("dm:catalog-invalidated"));
    } catch {
      // ignore
    }
  }
}

export async function fetchRuntimeCatalog(forceRefresh = false): Promise<CatalogSnapshot> {
  const cached = getCachedCatalogSync();
  const now = Date.now();
  if (!forceRefresh && cached.source !== "fallback" && now - cached.fetchedAt < CACHE_TTL_MS) {
    return cached;
  }

  if (inflightFetch && !forceRefresh) {
    return inflightFetch;
  }

  const baseUrl = getCatalogApiBaseUrl();
  const headers: Record<string, string> = {};
  if (!forceRefresh && cached.etag) {
    headers["If-None-Match"] = cached.etag;
  }

  inflightFetch = (async () => {
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 4000);
      const res = await fetch(`${baseUrl}/api/catalog/all`, {
        headers,
        signal: controller.signal,
      });
      clearTimeout(timeout);

      if (res.status === 304 && cached.source !== "fallback") {
        const refreshed: CatalogSnapshot = { ...cached, source: "live", fetchedAt: Date.now() };
        memorySnapshot = refreshed;
        return refreshed;
      }

      if (!res.ok) {
        throw new Error(`Catalog API responded with ${res.status}`);
      }

      const body = await res.json();
      if (!body?.success || !body?.plans?.data || !body?.brandCopy?.data) {
        throw new Error("Malformed catalog response");
      }

      const nextSnapshot: CatalogSnapshot = {
        plans: body.plans.data,
        brandCopy: body.brandCopy.data,
        plansVersion: body.plans.version ?? 1,
        brandCopyVersion: body.brandCopy.version ?? 1,
        etag: res.headers.get("etag") || body.etag || null,
        source: "live",
        fetchedAt: Date.now(),
      };

      memorySnapshot = nextSnapshot;
      if (typeof window !== "undefined") {
        try {
          window.localStorage.setItem(CACHE_STORAGE_KEY, JSON.stringify(nextSnapshot));
        } catch {
          // ignore quota errors
        }
      }
      return nextSnapshot;
    } catch {
      // Graceful fallback on marketing/UI surfaces when catalog API is unreachable
      return cached.source !== "fallback" ? cached : getFallbackSnapshot();
    } finally {
      inflightFetch = null;
    }
  })();

  return inflightFetch;
}
