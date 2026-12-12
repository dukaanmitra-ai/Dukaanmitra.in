import { PrismaClient } from '@prisma/client';

export interface CanonicalPlanDef {
  key: 'khata_basic' | 'merchant_pro' | 'growth_supply';
  name: string;
  priceInr: number;
  monthlyEntryLimit: number | null;
  maxStaffSeats: number;
  razorpayPlanIdEnv?: string;
  popular?: boolean;
  features: string[];
}

export const CANONICAL_PLANS: CanonicalPlanDef[] = [
  {
    key: 'khata_basic',
    name: 'Khata Basic',
    priceInr: 0,
    monthlyEntryLimit: 100,
    maxStaffSeats: 1,
    features: [
      'Daily Khata & Ledger',
      'WhatsApp Transactions',
      'Basic EOD Reports',
      'Max 100 Entries/mo',
      '1 Owner Seat',
    ],
  },
  {
    key: 'merchant_pro',
    name: 'Merchant Pro',
    priceInr: 299,
    monthlyEntryLimit: null,
    maxStaffSeats: 3,
    razorpayPlanIdEnv: 'RAZORPAY_PLAN_MERCHANT_PRO',
    popular: true,
    features: [
      'Unlimited Khata Entries',
      '3 Staff Seats with RBAC',
      'Inventory Alerts via AI',
      'Google Business Setup',
      'GST-Ready Billing',
    ],
  },
  {
    key: 'growth_supply',
    name: 'Growth + Supply',
    priceInr: 899,
    monthlyEntryLimit: null,
    maxStaffSeats: 10,
    razorpayPlanIdEnv: 'RAZORPAY_PLAN_GROWTH_SUPPLY',
    features: [
      'Unlimited Khata Entries',
      '10 Staff Seats with RBAC',
      'B2B Supply Chain Leads',
      'Advanced FMCG Analytics',
      'Distributor Referrals',
      'Google Cloud DB Backup',
    ],
  },
];

export function getCanonicalPlan(key: string): CanonicalPlanDef | undefined {
  return CANONICAL_PLANS.find((p) => p.key === key);
}

/**
 * Idempotently seeds canonical plans in PostgreSQL matching apps/mitra-os-web/components/Pricing.tsx.
 */
export async function seedCanonicalPlans(prisma: PrismaClient): Promise<void> {
  for (const plan of CANONICAL_PLANS) {
    const razorpayPlanId = plan.razorpayPlanIdEnv
      ? process.env[plan.razorpayPlanIdEnv] || `plan_${plan.key}`
      : null;

    await prisma.plan.upsert({
      where: { key: plan.key },
      update: {
        name: plan.name,
        priceInr: plan.priceInr,
        monthlyEntryLimit: plan.monthlyEntryLimit,
        maxStaffSeats: plan.maxStaffSeats,
        razorpayPlanId,
        features: plan.features,
        isActive: true,
      },
      create: {
        key: plan.key,
        name: plan.name,
        priceInr: plan.priceInr,
        monthlyEntryLimit: plan.monthlyEntryLimit,
        maxStaffSeats: plan.maxStaffSeats,
        razorpayPlanId,
        features: plan.features,
        isActive: true,
      },
    });
  }
}
