import {
  CANONICAL_PLANS,
  PLAN_CATALOG_BY_ID,
  PAID_PLANS,
  PLAN_PRICE_SUMMARY,
  SUBSCRIPTION_DURATION_DAYS,
  isCanonicalPlanId,
  isPaidPlanId,
  getPaidPlanById,
  normalizePlanId,
  computePaidTillDate,
  formatPlanExpiry,
  type PlanId as CanonicalPlanId,
  type PaidPlanId,
  type PlanDefinition as CanonicalPlanDefinition,
} from '../../../../packages/plan-catalog/index';

export {
  CANONICAL_PLANS,
  PLAN_CATALOG_BY_ID,
  PAID_PLANS,
  PLAN_PRICE_SUMMARY,
  SUBSCRIPTION_DURATION_DAYS,
  isCanonicalPlanId,
  isPaidPlanId,
  getPaidPlanById,
  normalizePlanId,
  computePaidTillDate,
  formatPlanExpiry,
};
export type { CanonicalPlanId, PaidPlanId, CanonicalPlanDefinition };

export type LegacyPlanId = 'free' | 'basic' | 'pro' | 'enterprise';
export type PlanId = CanonicalPlanId | LegacyPlanId;
export type CheckoutPlanId = 'basic' | 'pro';

export interface LegacyPlanDefinition {
  id: LegacyPlanId;
  name: string;
  label: string;
  monthlyFeeInr: number;
  monthlyPriceInr: number;
  monthlyPricePaise: number;
  maxSalesPerMonth: number;
  features: readonly string[];
}

export interface UnifiedPlanDefinition extends CanonicalPlanDefinition {
  label: string;
  monthlyFeeInr: number;
  maxSalesPerMonth: number;
}

export type PlanDefinition = UnifiedPlanDefinition;

export const PLAN_CATALOG: Record<LegacyPlanId, LegacyPlanDefinition> = {
  free: {
    id: 'free',
    name: 'Free Plan',
    label: 'Free',
    monthlyFeeInr: 0,
    monthlyPriceInr: 0,
    monthlyPricePaise: 0,
    maxSalesPerMonth: 50,
    features: ['manual_whatsapp_redirect', 'basic_inventory', 'basic_ledger'],
  },
  basic: {
    id: 'basic',
    name: 'Basic Plan',
    label: 'Basic',
    monthlyFeeInr: 1999,
    monthlyPriceInr: 1999,
    monthlyPricePaise: 199900,
    maxSalesPerMonth: 10000,
    features: [
      'magic_button_insights',
      'csv_import',
      'voice_bookkeeping',
      'manual_whatsapp_redirect',
      'basic_inventory',
      'basic_ledger',
    ],
  },
  pro: {
    id: 'pro',
    name: 'Pro Plan',
    label: 'Pro',
    monthlyFeeInr: 4999,
    monthlyPriceInr: 4999,
    monthlyPricePaise: 499900,
    maxSalesPerMonth: 999999,
    features: [
      'magic_button_insights',
      'csv_import',
      'voice_bookkeeping',
      'openwa_autopilot_marketing',
      'supplier_mandi_analyzer',
      'priority_support',
    ],
  },
  enterprise: {
    id: 'enterprise',
    name: 'Enterprise Plan',
    label: 'Enterprise',
    monthlyFeeInr: 9999,
    monthlyPriceInr: 9999,
    monthlyPricePaise: 999900,
    maxSalesPerMonth: 9999999,
    features: [
      'magic_button_insights',
      'csv_import',
      'voice_bookkeeping',
      'openwa_autopilot_marketing',
      'supplier_mandi_analyzer',
      'priority_support',
      'multi_store_analytics',
      'dedicated_account_manager',
    ],
  },
} as const;

const CANONICAL_MAX_SALES: Record<CanonicalPlanId, number> = {
  khata_basic: 100,
  merchant_pro: 100000,
  growth_supply: 9999999,
};

export const PLAN_IDS = ['free', 'basic', 'pro', 'enterprise'] as const;

export const ALL_PLAN_IDS = [
  'khata_basic',
  'merchant_pro',
  'growth_supply',
  'free',
  'basic',
  'pro',
  'enterprise',
] as const;

export const CHECKOUT_PLAN_IDS = ['basic', 'pro'] as const;

export const PLAN_LIST: readonly LegacyPlanDefinition[] = PLAN_IDS.map(
  (id) => PLAN_CATALOG[id]
);

export function isValidPlanId(value: unknown): value is PlanId {
  return (
    isCanonicalPlanId(value) ||
    (typeof value === 'string' && value in PLAN_CATALOG)
  );
}

export function getPlanById(value: CanonicalPlanId): UnifiedPlanDefinition;
export function getPlanById(value: unknown): UnifiedPlanDefinition | LegacyPlanDefinition;
export function getPlanById(value: unknown): UnifiedPlanDefinition | LegacyPlanDefinition {
  if (isCanonicalPlanId(value)) {
    const plan = PLAN_CATALOG_BY_ID[value];
    return {
      ...plan,
      label: plan.name,
      monthlyFeeInr: plan.monthlyPriceInr,
      maxSalesPerMonth: CANONICAL_MAX_SALES[value],
    };
  }
  if (typeof value === 'string' && value in PLAN_CATALOG) {
    return PLAN_CATALOG[value as LegacyPlanId];
  }
  return PLAN_CATALOG.free;
}
