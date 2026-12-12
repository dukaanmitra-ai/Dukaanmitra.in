import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { parseMessage, getTemporalForecast } from './geminiService';
import type { Transaction } from '../types';

describe('mitra-os-web parseMessage canonical khata integration', () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it('maps canonical UDHAAR_ENTRY response to ParsedBill fields', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        intent: 'UDHAAR_ENTRY',
        entry_type: 'debit',
        customer_name: 'Rahul',
        phone: null,
        amount: 500,
        items: ['chini'],
        mode: 'UDHAAR',
        confidence: 0.92,
        requires_approval: true,
        message: 'Rahul ke khate mein ₹500 udhaar.',
        parser_source: 'deterministic',
      }),
    });
    globalThis.fetch = fetchMock as any;

    const result = await parseMessage('Rahul 500 chini udhaar');

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toMatch(/\/api\/v1\/ai\/khata\/parse$/);
    expect(JSON.parse(init.body).message).toBe('Rahul 500 chini udhaar');

    expect(result.action).toBe('add_entry');
    expect(result.intent).toBe('NEW_BILL');
    expect(result.strategic_intent).toBe('UDHAAR_ENTRY');
    expect(result.customer_name).toBe('Rahul');
    expect(result.amount).toBe(500);
    expect(result.items).toBe('chini');
    expect(result.confidence).toBe(0.92);
    expect(result.logic_trace).toContain('intent:UDHAAR_ENTRY');
    expect(result.logic_trace).toContain('entry_type:debit');
  });

  it('maps canonical JAMA_ENTRY response to PAYMENT_RECEIVED', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        intent: 'JAMA_ENTRY',
        entry_type: 'credit',
        customer_name: 'Ramesh',
        phone: null,
        amount: 200,
        items: [],
        mode: 'CASH',
        confidence: 0.94,
        requires_approval: true,
        message: 'Ramesh se ₹200 jama.',
        parser_source: 'groq',
      }),
    }) as any;

    const result = await parseMessage('Ramesh ne 200 jama kiye');
    expect(result.action).toBe('add_entry');
    expect(result.intent).toBe('PAYMENT_RECEIVED');
    expect(result.strategic_intent).toBe('JAMA_ENTRY');
    expect(result.amount).toBe(200);
    expect(result.logic_trace).toContain('parser:groq');
    expect(result.logic_trace).toContain('entry_type:credit');
  });

  it('returns clarification_required when canonical parser flags CLARIFICATION_REQUIRED', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        intent: 'CLARIFICATION_REQUIRED',
        entry_type: null,
        customer_name: 'Mishra ji',
        phone: null,
        amount: null,
        items: ['daal'],
        mode: 'UNKNOWN',
        confidence: 0.4,
        requires_approval: false,
        message: 'Kripya exact rupee amount batayein.',
        parser_source: 'deterministic',
      }),
    }) as any;

    const result = await parseMessage('Mishra ji ne daal udhaar li');
    expect(result.action).toBe('clarification_required');
    expect(result.intent).toBe('SKIP');
    expect(result.amount).toBeUndefined();
    expect(result.strategic_intent).toBe('CLARIFICATION_REQUIRED');
  });
});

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
