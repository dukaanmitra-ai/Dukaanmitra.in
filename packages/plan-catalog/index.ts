export type PlanId = "khata_basic" | "merchant_pro" | "growth_supply";
export type PaidPlanId = "merchant_pro" | "growth_supply";

export interface PlanDefinition {
  id: PlanId;
  name: string;
  monthlyPriceInr: number;
  monthlyPricePaise: number;
  priceDisplay: string;
  periodDisplay: string;
  tagline: string;
  bestFor: string;
  features: readonly string[];
  popular?: boolean;
  isFree: boolean;
  ctaLabel: string;
}

export const SUBSCRIPTION_DURATION_DAYS = 30;

export const CANONICAL_PLANS: readonly PlanDefinition[] = [
  {
    id: "khata_basic",
    name: "Khata Basic",
    monthlyPriceInr: 0,
    monthlyPricePaise: 0,
    priceDisplay: "Free Forever",
    periodDisplay: "",
    tagline: "Start managing your dukaan digitally at zero cost.",
    bestFor: "New shops adopting digital.",
    features: [
      "Daily Khata & Ledger",
      "WhatsApp Transactions",
      "Basic EOD Reports",
      "Max 100 Entries/mo",
    ],
    isFree: true,
    ctaLabel: "Get Started",
  },
  {
    id: "merchant_pro",
    name: "Merchant Pro",
    monthlyPriceInr: 299,
    monthlyPricePaise: 29900,
    priceDisplay: "₹299",
    periodDisplay: "/mo",
    tagline: "Unlimited billing, AI inventory alerts, and GST-ready workflows.",
    bestFor: "Growing kiranas aiming for more footfall.",
    features: [
      "Unlimited Khata Entries",
      "Inventory Alerts via AI",
      "Google Business Setup",
      "GST-Ready Billing",
    ],
    popular: true,
    isFree: false,
    ctaLabel: "Upgrade to ₹299/mo",
  },
  {
    id: "growth_supply",
    name: "Growth + Supply",
    monthlyPriceInr: 899,
    monthlyPricePaise: 89900,
    priceDisplay: "₹899",
    periodDisplay: "/mo",
    tagline: "Procurement leads, FMCG analytics, and cloud backup.",
    bestFor: "Established stores wanting to optimize procurement.",
    features: [
      "B2B Supply Chain Leads",
      "Advanced FMCG Analytics",
      "Distributor Referrals",
      "Google Cloud DB Backup",
    ],
    isFree: false,
    ctaLabel: "Upgrade to ₹899/mo",
  },
] as const;

export const PLAN_CATALOG_BY_ID: Record<PlanId, PlanDefinition> = {
  khata_basic: CANONICAL_PLANS[0],
  merchant_pro: CANONICAL_PLANS[1],
  growth_supply: CANONICAL_PLANS[2],
};

export const PAID_PLANS: readonly PlanDefinition[] = CANONICAL_PLANS.filter(
  (plan) => !plan.isFree
);

export const PLAN_PRICE_SUMMARY = CANONICAL_PLANS.map(
  (plan) => `₹${plan.monthlyPriceInr}`
).join(" / ");

export function isCanonicalPlanId(value: unknown): value is PlanId {
  return (
    typeof value === "string" &&
    (value === "khata_basic" ||
      value === "merchant_pro" ||
      value === "growth_supply")
  );
}

export function isPaidPlanId(value: unknown): value is PaidPlanId {
  return (
    typeof value === "string" &&
    (value === "merchant_pro" || value === "growth_supply")
  );
}

export function getPlanById(planId: PlanId): PlanDefinition {
  return PLAN_CATALOG_BY_ID[planId];
}

export function getPaidPlanById(planId: unknown): PlanDefinition | null {
  if (!isPaidPlanId(planId)) {
    return null;
  }
  return PLAN_CATALOG_BY_ID[planId];
}

/**
 * Maps legacy or canonical plan identifiers stored in Firestore to a canonical PlanId.
 */
export function normalizePlanId(rawPlan?: string | null): PlanId {
  if (!rawPlan) return "khata_basic";
  const normalized = rawPlan.trim().toLowerCase();
  if (isCanonicalPlanId(normalized)) {
    return normalized;
  }
  switch (normalized) {
    case "free":
    case "basic":
    case "trial":
    case "starter":
      return "khata_basic";
    case "pro":
    case "mitra":
    case "merchant":
      return "merchant_pro";
    case "enterprise":
    case "vyapari":
    case "growth":
      return "growth_supply";
    default:
      return "khata_basic";
  }
}

export function computePaidTillDate(fromDate: Date = new Date()): Date {
  return new Date(
    fromDate.getTime() + SUBSCRIPTION_DURATION_DAYS * 24 * 60 * 60 * 1000
  );
}

export function formatPlanExpiry(
  value: Date | string | { toDate?: () => Date; seconds?: number } | null | undefined
): string | null {
  if (!value) return null;
  let date: Date;
  if (value instanceof Date) {
    date = value;
  } else if (typeof value === "string") {
    date = new Date(value);
  } else if (typeof value === "object" && typeof value.toDate === "function") {
    date = value.toDate();
  } else if (typeof value === "object" && typeof value.seconds === "number") {
    date = new Date(value.seconds * 1000);
  } else {
    return null;
  }

  if (Number.isNaN(date.getTime())) {
    return null;
  }

  return new Intl.DateTimeFormat("en-IN", {
    day: "2-digit",
    month: "short",
    year: "numeric",
  }).format(date);
}
