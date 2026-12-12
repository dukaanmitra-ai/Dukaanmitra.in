import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { getTemporalForecast } from './geminiService';
import type { Transaction } from '../types';

describe('getTemporalForecast', () => {
  const originalGeminiKey = process.env.GEMINI_API_KEY;

  beforeEach(() => {
    delete process.env.GEMINI_API_KEY;
  });

  afterEach(() => {
    if (originalGeminiKey !== undefined) {
      process.env.GEMINI_API_KEY = originalGeminiKey;
    } else {
      delete process.env.GEMINI_API_KEY;
    }
  });

  it('returns zero baseline and explicit insufficient-data message for empty history', async () => {
    const forecast = await getTemporalForecast([]);
    expect(forecast.predicted_revenue).toEqual([0, 0, 0, 0, 0, 0, 0]);
    expect(forecast.confidence_interval.toLowerCase()).toContain('insufficient');
    expect(forecast.growth_strategy.toLowerCase()).toContain('insufficient');
  });

  it('ignores udhaar-only entries when calculating revenue baseline', async () => {
    const udhaarOnly: Transaction[] = [
      {
        transId: 't1',
        storeId: 's1',
        phone: '9999999999',
        amount: 500,
        items: 'Aata',
        date: '2026-12-01',
        customerName: 'Ramesh',
        type: 'udhaar',
      },
    ];
    const forecast = await getTemporalForecast(udhaarOnly);
    expect(forecast.predicted_revenue).toEqual([0, 0, 0, 0, 0, 0, 0]);
    expect(forecast.growth_strategy.toLowerCase()).toContain('insufficient');
  });

  it('derives grounded 7-day projections and variance confidence band from real sales and payments', async () => {
    const transactions: Transaction[] = [
      { transId: '1', storeId: 's1', phone: '9999999991', amount: 1000, items: 'Rice', date: '2026-12-01', customerName: 'A', type: 'sale' },
      { transId: '2', storeId: 's1', phone: '9999999992', amount: 1200, items: 'Oil', date: '2026-12-02', customerName: 'B', type: 'sale' },
      { transId: '3', storeId: 's1', phone: '9999999993', amount: 800, items: 'Dal', date: '2026-12-03', customerName: 'C', type: 'sale' },
      { transId: '4', storeId: 's1', phone: '9999999993', amount: 600, items: 'Payment', date: '2026-12-03', customerName: 'C', type: 'payment' },
      { transId: '5', storeId: 's1', phone: '9999999994', amount: 1600, items: 'Sugar', date: '2026-12-04', customerName: 'D', type: 'sale' },
      { transId: '6', storeId: 's1', phone: '9999999995', amount: 9999, items: 'Credit', date: '2026-12-04', customerName: 'E', type: 'udhaar' },
    ];

    const forecast = await getTemporalForecast(transactions);
    expect(forecast.predicted_revenue).toHaveLength(7);
    // Must not return the old hardcoded stub
    expect(forecast.predicted_revenue).not.toEqual([100, 200, 150, 300, 250, 400, 350]);
    // Daily totals are [1000, 1200, 1400, 1600] -> upward slope +200/day, recent avg 1300
    expect(forecast.predicted_revenue[0]).toBeGreaterThan(1300);
    expect(forecast.predicted_revenue[6]).toBeGreaterThan(forecast.predicted_revenue[0]);
    expect(forecast.confidence_interval).toMatch(/\d+%/);
    expect(forecast.growth_strategy).toContain('trending upward');
  });
});
