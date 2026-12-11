export interface CatalogPlan {
  id: string;
  name: string;
  priceInr: number;
  currency: 'INR';
  billingCycle: 'forever' | 'month' | 'year';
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

export interface PlansCatalogData {
  currency: 'INR';
  trialPolicy: {
    trialDays: number;
    summaryEn: string;
    summaryHinglish: string;
  };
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

export interface RuntimeCatalogData {
  plans: PlansCatalogData;
  brand: BrandMetadata;
  version: number;
  source: 'live' | 'fallback';
}

export const FALLBACK_PLANS_CATALOG: PlansCatalogData = {
  currency: 'INR',
  trialPolicy: {
    trialDays: 14,
    summaryEn:
      'Khata Basic is free forever. Paid plans (Merchant Pro at ₹299/mo and Growth + Supply at ₹899/mo) include a 14-day free trial with transparent INR billing.',
    summaryHinglish:
      'Khata Basic hamesha ke liye free hai. Paid plans (Merchant Pro ₹299/mo aur Growth + Supply ₹899/mo) mein 14 din ka free trial aur saaf INR pricing milti hai.',
  },
  plans: [
    {
      id: 'khata-basic',
      name: 'Khata Basic',
      priceInr: 0,
      currency: 'INR',
      billingCycle: 'forever',
      priceLabel: 'Free Forever',
      shortLabel: 'Free',
      trialDays: 0,
      isFree: true,
      isPopular: false,
      badge: null,
      description: 'New shops adopting digital khata and WhatsApp billing.',
      features: [
        'Daily Khata & Ledger',
        'WhatsApp Transactions',
        'Basic EOD Reports',
        'Max 100 Entries/mo',
      ],
      ctaLabel: 'Get Started',
      active: true,
    },
    {
      id: 'merchant-pro',
      name: 'Merchant Pro',
      priceInr: 299,
      currency: 'INR',
      billingCycle: 'month',
      priceLabel: '₹299/mo',
      shortLabel: '₹299/mo',
      trialDays: 14,
      isFree: false,
      isPopular: true,
      badge: 'Most Popular',
      description: 'Growing shops aiming for faster billing and more footfall.',
      features: [
        'Unlimited Khata Entries',
        'Inventory Alerts via AI',
        'Google Business Setup',
        'GST-Ready Billing',
      ],
      ctaLabel: 'Activate Merchant Pro',
      active: true,
    },
    {
      id: 'growth-supply',
      name: 'Growth + Supply',
      priceInr: 899,
      currency: 'INR',
      billingCycle: 'month',
      priceLabel: '₹899/mo',
      shortLabel: '₹899/mo',
      trialDays: 14,
      isFree: false,
      isPopular: false,
      badge: null,
      description: 'Established stores optimizing procurement and analytics.',
      features: [
        'B2B Supply Chain Leads',
        'Advanced FMCG Analytics',
        'Distributor Referrals',
        'Google Cloud DB Backup',
      ],
      ctaLabel: 'Choose Growth + Supply',
      active: true,
    },
  ],
};

export const FALLBACK_BRAND_METADATA: BrandMetadata = {
  monogram: 'D',
  wordmark: 'DukaanMitra',
  domain: 'dukaanmitra.in',
  taglineEn: 'Universal AI Business OS for Bharat MSMEs',
  taglineHinglish: 'Bharat ke MSMEs ke liye Aapka Digital Munim',
  announcementEn: "India's AI Business Operating System",
  announcementHinglish: 'Bharat ka AI Business Operating System',
  footerCopyright:
    '© 2026 DukaanMitra. Built for Bharat Retail & MSME Businesses. All Rights Reserved.',
  supportNote: 'All plans include free onboarding and 24/7 WhatsApp support.',
};

export function getCatalogApiBaseUrl(): string {
  const url =
    process.env.CORE_ENGINE_URL ||
    process.env.NEXT_PUBLIC_CATALOG_API_URL ||
    'http://localhost:3001';
  return url.replace(/\/$/, '');
}

/**
 * Fetches live catalog data for public/marketing pages with ISR caching and
 * graceful fallback if the catalog service is slow or unreachable.
 */
export async function getCatalogForStorefront(): Promise<RuntimeCatalogData> {
  const baseUrl = getCatalogApiBaseUrl();
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3000);
    const res = await fetch(`${baseUrl}/api/catalog/all`, {
      next: { revalidate: 60 },
      signal: controller.signal,
    } as RequestInit);
    clearTimeout(timer);

    if (!res.ok) {
      throw new Error(`Catalog API returned ${res.status}`);
    }

    const body = await res.json();
    if (!body?.success || !body?.plans?.data?.plans?.length) {
      throw new Error('Malformed catalog response');
    }

    return {
      plans: body.plans.data as PlansCatalogData,
      brand: (body.brandCopy?.data?.brand as BrandMetadata) || FALLBACK_BRAND_METADATA,
      version: body.plans.version ?? 1,
      source: 'live',
    };
  } catch {
    return {
      plans: FALLBACK_PLANS_CATALOG,
      brand: FALLBACK_BRAND_METADATA,
      version: 1,
      source: 'fallback',
    };
  }
}

export type AuthoritativePlanResult =
  | { ok: true; plan: CatalogPlan; version: number }
  | { ok: false; status: 400 | 404 | 503; error: string };

/**
 * Authoritative live plan lookup for checkout routes.
 * Fails closed (503) if the catalog service is unreachable — NEVER uses static fallback.
 */
export async function fetchAuthoritativePlan(planId: string): Promise<AuthoritativePlanResult> {
  if (!planId || !/^[a-z0-9-]+$/.test(planId)) {
    return { ok: false, status: 400, error: 'Invalid planId format' };
  }

  const baseUrl = getCatalogApiBaseUrl();
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4000);
    const res = await fetch(
      `${baseUrl}/api/catalog/plans/${encodeURIComponent(planId)}`,
      {
        cache: 'no-store',
        signal: controller.signal,
      }
    );
    clearTimeout(timer);

    if (res.status === 404) {
      return { ok: false, status: 404, error: `Unknown planId: ${planId}` };
    }
    if (!res.ok) {
      return {
        ok: false,
        status: 503,
        error: 'Unable to verify live plan pricing from catalog service',
      };
    }

    const body = await res.json();
    const plan = body?.plan as CatalogPlan | undefined;
    if (!plan || plan.currency !== 'INR') {
      return {
        ok: false,
        status: 503,
        error: 'Catalog service returned an invalid plan record',
      };
    }

    if (plan.isFree || typeof plan.priceInr !== 'number' || plan.priceInr <= 0) {
      return {
        ok: false,
        status: 400,
        error: 'Selected plan does not require paid checkout',
      };
    }

    return { ok: true, plan, version: Number(body.version || 1) };
  } catch {
    return {
      ok: false,
      status: 503,
      error: 'Catalog service unreachable; checkout blocked to prevent unverified pricing',
    };
  }
}
