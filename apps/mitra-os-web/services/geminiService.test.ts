import { describe, it, expect, vi, afterEach } from 'vitest';
import { parseMessage } from './geminiService';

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
