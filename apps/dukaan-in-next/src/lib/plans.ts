export type PlanId = 'free' | 'basic' | 'pro' | 'enterprise';

export type CheckoutPlanId = 'basic' | 'pro';

export interface PlanDefinition {
  id: PlanId;
  name: string;
  label: string;
  monthlyFeeInr: number;
  maxSalesPerMonth: number;
  features: readonly string[];
}

export const PLAN_CATALOG: Record<PlanId, PlanDefinition> = {
  free: {
    id: 'free',
    name: 'Free Plan',
    label: 'Free',
    monthlyFeeInr: 0,
    maxSalesPerMonth: 50,
    features: ['manual_whatsapp_redirect', 'basic_inventory', 'basic_ledger'],
  },
  basic: {
    id: 'basic',
    name: 'Basic Plan',
    label: 'Basic',
    monthlyFeeInr: 1999,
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

export const PLAN_IDS = ['free', 'basic', 'pro', 'enterprise'] as const;

export const CHECKOUT_PLAN_IDS = ['basic', 'pro'] as const;

export const PLAN_LIST: readonly PlanDefinition[] = PLAN_IDS.map((id) => PLAN_CATALOG[id]);

export function isValidPlanId(value: unknown): value is PlanId {
  return typeof value === 'string' && value in PLAN_CATALOG;
}

export function getPlanById(value: unknown): PlanDefinition {
  if (isValidPlanId(value)) {
    return PLAN_CATALOG[value];
  }
  return PLAN_CATALOG.free;
}
