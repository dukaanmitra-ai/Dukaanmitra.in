import { describe, it, expect, vi, beforeEach } from 'vitest';
import { DeterministicAgent } from '@/ai/free/deterministic-agent';
import type { ShopContext } from '@/ai/schemas';

const mockSet = vi.fn();
let currentShopFixtures: Array<{ status: string; mrr: number }> = [];

function createShopsQuery(docs: Array<{ status: string; mrr: number }>) {
  return {
    where: vi.fn((field: string, op: string, value: unknown) => {
      const filtered = docs.filter((d) =>
        op === '==' ? (d as Record<string, unknown>)[field] === value : true
      );
      return createShopsQuery(filtered);
    }),
    count: vi.fn(() => ({
      get: vi.fn(async () => ({
        data: () => ({ count: docs.length }),
      })),
    })),
    aggregate: vi.fn((spec: Record<string, { type: string; field?: string }>) => ({
      get: vi.fn(async () => ({
        data: () => {
          const result: Record<string, number> = {};
          for (const [key, agg] of Object.entries(spec)) {
            if (agg.type === 'count') {
              result[key] = docs.length;
            } else if (agg.type === 'sum' && agg.field) {
              result[key] = docs.reduce(
                (sum, d) => sum + Number((d as Record<string, unknown>)[agg.field!] ?? 0),
                0
              );
            }
          }
          return result;
        },
      })),
    })),
  };
}

vi.mock('@/ai/genkit', () => ({
  ai: {
    definePrompt: vi.fn(() => vi.fn()),
    defineFlow: vi.fn((_config: unknown, handler: (...args: unknown[]) => unknown) => handler),
  },
}));

vi.mock('@/lib/firebase-admin', () => ({
  adminDb: {
    collection: vi.fn((name: string) => {
      if (name === 'shops') {
        return createShopsQuery(currentShopFixtures);
      }
      if (name === 'metrics') {
        return {
          doc: vi.fn(() => ({
            set: mockSet,
          })),
        };
      }
      return {};
    }),
  },
}));

vi.mock('firebase-admin/firestore', () => ({
  AggregateField: {
    count: vi.fn(() => ({ type: 'count' })),
    sum: vi.fn((field: string) => ({ type: 'sum', field })),
  },
  FieldValue: {
    serverTimestamp: vi.fn(() => 'MOCK_SERVER_TIMESTAMP'),
  },
}));

import { ParseTransactionOutputSchema } from '@/ai/flows/transaction-parser-flow';
import { runGlobalMetrics } from '@/ai/flows/metrics-aggregator-flow';

const DEMO_SHOP_CONTEXT: ShopContext = {
  shop_id: 'DEMO123',
  name: 'Apna Bazar',
  region: 'Delhi',
  paymentModes: ['UPI', 'Cash'],
  timings: '9 AM - 9 PM',
  known_products_and_prices: 'Milk: 60, Bread: 40',
  rules: {
    credit_limit_per_transaction: 1000,
    allow_credit: true,
  },
};

describe('DeterministicAgent.process', () => {
  it('responds to Hinglish greetings with shop name and no escalation', async () => {
    const result = await DeterministicAgent.process({
      query: 'Namaste',
      shopContext: DEMO_SHOP_CONTEXT,
    });

    expect(result).not.toBeNull();
    expect(result?.intent).toBe('greeting');
    expect(result?.confidence).toBe(1.0);
    expect(result?.response).toContain('Apna Bazar');
    expect(result?.escalate).toBe(false);
  });

  it('parses Hinglish udhaar (credit) ledger entries deterministically', async () => {
    const result = await DeterministicAgent.process({
      query: '500 atta udhaar likh',
      shopContext: DEMO_SHOP_CONTEXT,
    });

    expect(result).not.toBeNull();
    expect(result?.intent).toBe('ledger_entry');
    expect(result?.action?.type).toBe('ADD_LEDGER_ENTRY');
    expect(result?.action?.payload.transaction).toMatchObject({
      amount: 500,
      type: 'credit',
      customer_name: 'Customer',
      confidence_score: 0.95,
    });
    expect(result?.response).toContain('₹500 udhaar');
  });

  it('parses Hinglish jama (payment) ledger entries deterministically', async () => {
    const result = await DeterministicAgent.process({
      query: '250 sabji jama',
      shopContext: DEMO_SHOP_CONTEXT,
    });

    expect(result).not.toBeNull();
    expect(result?.intent).toBe('ledger_entry');
    expect(result?.action?.payload.transaction).toMatchObject({
      amount: 250,
      type: 'payment',
    });
    expect(result?.response).toContain('₹250 jama');
  });

  it('returns null so complex queries escalate to the AI model', async () => {
    const result = await DeterministicAgent.process({
      query: 'Forecast next quarter MRR and compare supplier margins',
      shopContext: DEMO_SHOP_CONTEXT,
    });

    expect(result).toBeNull();
  });
});

describe('ParseTransactionOutputSchema (Hinglish transaction parser contract)', () => {
  it('validates a well-formed Hinglish credit transaction', () => {
    const parsed = ParseTransactionOutputSchema.parse({
      customer_name: 'Ramesh Kumar',
      phone: '9876543210',
      amount: 500,
      items: 'Atta, Tel',
      type: 'credit',
      confidence_score: 0.96,
    });

    expect(parsed.customer_name).toBe('Ramesh Kumar');
    expect(parsed.amount).toBe(500);
    expect(parsed.type).toBe('credit');
  });

  it('validates a payment transaction without an optional phone number', () => {
    const parsed = ParseTransactionOutputSchema.parse({
      customer_name: 'Sunita Devi',
      amount: 350,
      items: 'Sabji',
      type: 'payment',
      confidence_score: 0.98,
    });

    expect(parsed.phone).toBeUndefined();
    expect(parsed.type).toBe('payment');
  });

  it('rejects invalid transaction types and out-of-range confidence scores', () => {
    const badType = ParseTransactionOutputSchema.safeParse({
      customer_name: 'Ramesh',
      amount: 100,
      items: 'Milk',
      type: 'refund',
      confidence_score: 0.9,
    });
    expect(badType.success).toBe(false);

    const badConfidence = ParseTransactionOutputSchema.safeParse({
      customer_name: 'Ramesh',
      amount: 100,
      items: 'Milk',
      type: 'credit',
      confidence_score: 1.5,
    });
    expect(badConfidence.success).toBe(false);
  });
});

describe('metricsAggregatorFlow / runGlobalMetrics (MRR aggregation)', () => {
  beforeEach(() => {
    currentShopFixtures = [];
    mockSet.mockReset();
  });

  it('aggregates MRR, subscription counts, and trial-to-paid conversion rate from shop fixtures', async () => {
    currentShopFixtures = [
      { status: 'active', mrr: 1500 },
      { status: 'active', mrr: 2500 },
      { status: 'trial', mrr: 0 },
      { status: 'cancelled', mrr: 0 },
    ];
    mockSet.mockResolvedValueOnce(undefined);

    const result = await runGlobalMetrics();

    expect(result).toEqual({
      success: true,
      shopsProcessed: 4,
    });
    expect(mockSet).toHaveBeenCalledTimes(1);
    expect(mockSet).toHaveBeenCalledWith({
      id: 'global',
      version: 1,
      mrr: 4000,
      activeSubscriptions: 2,
      activeTrials: 1,
      churnedShops: 1,
      totalShops: 4,
      trialToPaidConversionRate: 50,
      updatedAt: 'MOCK_SERVER_TIMESTAMP',
    });
  });

  it('handles zero shops safely without dividing by zero', async () => {
    currentShopFixtures = [];
    mockSet.mockResolvedValueOnce(undefined);

    const result = await runGlobalMetrics();

    expect(result).toEqual({ success: true, shopsProcessed: 0 });
    expect(mockSet).toHaveBeenCalledWith(
      expect.objectContaining({
        mrr: 0,
        activeSubscriptions: 0,
        activeTrials: 0,
        churnedShops: 0,
        totalShops: 0,
        trialToPaidConversionRate: 0,
      })
    );
  });
});
