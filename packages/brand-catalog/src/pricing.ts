export type PlanId = "khata_basic" | "merchant_pro" | "growth_supply";
export type PaidPlanId = "merchant_pro" | "growth_supply";

export interface SubscriptionPlan {
  readonly id: PlanId;
  readonly name: string;
  readonly priceInr: number;
  readonly amountInPaise: number;
  readonly currency: "INR";
  readonly priceDisplay: string;
  readonly shortPriceDisplay: string;
  readonly billingPeriod: "forever" | "month";
  readonly billingPeriodLabel: string;
  readonly isFree: boolean;
  readonly popular: boolean;
  readonly summary: string;
  readonly bestFor: string;
  readonly features: readonly string[];
  readonly ctaLabel: string;
}

export interface ServerPlanCharge {
  readonly planId: PaidPlanId;
  readonly name: string;
  readonly amountInr: number;
  readonly amountInPaise: number;
  readonly currency: "INR";
}

export interface PricingJsonLdOffer {
  readonly "@type": "AggregateOffer";
  readonly offerCount: string;
  readonly lowPrice: string;
  readonly highPrice: string;
  readonly priceCurrency: "INR";
}

export const PLAN_IDS = ["khata_basic", "merchant_pro", "growth_supply"] as const;
export const PAID_PLAN_IDS = ["merchant_pro", "growth_supply"] as const;

export const PLAN_CATALOG: readonly SubscriptionPlan[] = [
  {
    id: "khata_basic",
    name: "Khata Basic",
    priceInr: 0,
    amountInPaise: 0,
    currency: "INR",
    priceDisplay: "Free Forever",
    shortPriceDisplay: "₹0",
    billingPeriod: "forever",
    billingPeriodLabel: "",
    isFree: true,
    popular: false,
    summary: "Daily Khata, 100 entries/mo",
    bestFor: "New shops adopting digital.",
    features: [
      "Daily Khata & Ledger",
      "WhatsApp Transactions",
      "Basic EOD Reports",
      "Max 100 Entries/mo",
    ],
    ctaLabel: "Get Started",
  },
  {
    id: "merchant_pro",
    name: "Merchant Pro",
    priceInr: 299,
    amountInPaise: 29900,
    currency: "INR",
    priceDisplay: "₹299/mo",
    shortPriceDisplay: "₹299",
    billingPeriod: "month",
    billingPeriodLabel: "/ month",
    isFree: false,
    popular: true,
    summary: "Unlimited Khata, Inventory alerts, GST billing",
    bestFor: "Growing businesses aiming for more footfall.",
    features: [
      "Unlimited Khata Entries",
      "Inventory Alerts via AI",
      "Google Business Setup",
      "GST-Ready Billing",
    ],
    ctaLabel: "Pay ₹299",
  },
  {
    id: "growth_supply",
    name: "Growth + Supply",
    priceInr: 899,
    amountInPaise: 89900,
    currency: "INR",
    priceDisplay: "₹899/mo",
    shortPriceDisplay: "₹899",
    billingPeriod: "month",
    billingPeriodLabel: "/ month",
    isFree: false,
    popular: false,
    summary: "FMCG analytics, B2B supply leads",
    bestFor: "Established businesses wanting to optimize procurement.",
    features: [
      "B2B Supply Chain Leads",
      "Advanced FMCG Analytics",
      "Distributor Referrals",
      "Google Cloud DB Backup",
    ],
    ctaLabel: "Pay ₹899",
  },
] as const;

export const PLANS_BY_ID: Readonly<Record<PlanId, SubscriptionPlan>> = {
  khata_basic: PLAN_CATALOG[0],
  merchant_pro: PLAN_CATALOG[1],
  growth_supply: PLAN_CATALOG[2],
};

export const TRIAL_AND_PRICING_POLICY =
  "Start free forever with Khata Basic (₹0, up to 100 entries/month). Upgrade anytime to Merchant Pro (₹299/mo) for unlimited khata, inventory alerts, and GST billing, or Growth + Supply (₹899/mo) for FMCG analytics and B2B supply leads. Same price at checkout with no hidden fees.";

export function isValidPlanId(value: string): value is PlanId {
  return (PLAN_IDS as readonly string[]).includes(value);
}

export function isPaidPlanId(value: string): value is PaidPlanId {
  return (PAID_PLAN_IDS as readonly string[]).includes(value);
}

export function getPlanById(planId: string): SubscriptionPlan | undefined {
  if (!isValidPlanId(planId)) {
    return undefined;
  }
  return PLANS_BY_ID[planId];
}

export function getServerPlanCharge(planId: string): ServerPlanCharge {
  if (!isPaidPlanId(planId)) {
    throw new Error(
      `Invalid or non-billable planId "${planId}". Expected one of: ${PAID_PLAN_IDS.join(", ")}.`,
    );
  }
  const plan = PLANS_BY_ID[planId];
  return {
    planId: plan.id as PaidPlanId,
    name: plan.name,
    amountInr: plan.priceInr,
    amountInPaise: plan.amountInPaise,
    currency: plan.currency,
  };
}

export function formatPlanSummaryLine(): string {
  const prices = PLAN_CATALOG.map((plan) => plan.shortPriceDisplay).join(" / ");
  return `Plans (${prices})`;
}

export function buildPricingJsonLdOffers(): PricingJsonLdOffer {
  const prices = PLAN_CATALOG.map((plan) => plan.priceInr);
  const lowPrice = Math.min(...prices);
  const highPrice = Math.max(...prices);
  return {
    "@type": "AggregateOffer",
    offerCount: String(PLAN_CATALOG.length),
    lowPrice: String(lowPrice),
    highPrice: String(highPrice),
    priceCurrency: "INR",
  };
}
