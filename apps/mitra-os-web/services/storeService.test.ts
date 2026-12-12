import { describe, it, expect, vi } from 'vitest';
import { logTransaction, normalizeCustomerPhone } from './storeService';

describe('mitra-os-web storeService', () => {
  it('normalizes Indian and international phone numbers to canonical E.164', () => {
    expect(normalizeCustomerPhone('9876543210')).toBe('+919876543210');
    expect(normalizeCustomerPhone('09876543210')).toBe('+919876543210');
    expect(normalizeCustomerPhone('91 98765-43210')).toBe('+919876543210');
    expect(normalizeCustomerPhone('+919876543210')).toBe('+919876543210');
  });

  it('rejects missing or invalid customer phone numbers', () => {
    expect(() => normalizeCustomerPhone('')).toThrow(/phone number is required/i);
    expect(() => normalizeCustomerPhone('12345')).toThrow(/Invalid customer phone number/i);
  });

  it('routes udhaar transactions through authenticated POST /api/ledger/entries using normalized phone', async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 201,
      json: async () => ({
        success: true,
        entryId: 'entry-1',
        sequenceNumber: 1,
        previousHash: '0'.repeat(64),
        entryHash: 'a'.repeat(64),
        correlationId: 'corr-1',
        customerPhone: '+919876543210',
        mirrored: true,
      }),
    });

    const result = await logTransaction(
      'shop-abc',
      {
        type: 'udhaar',
        amount: 250,
        customerPhone: '9876543210',
        customerName: 'Ravi',
        items: 'Sugar 5kg',
      },
      {
        apiBaseUrl: 'https://api.dukaanmitra.in',
        idToken: 'test-firebase-id-token',
        fetchImpl: mockFetch as unknown as typeof fetch,
      }
    );

    expect(mockFetch).toHaveBeenCalledTimes(1);
    const [url, init] = mockFetch.mock.calls[0];
    expect(url).toBe('https://api.dukaanmitra.in/api/ledger/entries');
    expect(init.method).toBe('POST');
    expect(init.headers.Authorization).toBe('Bearer test-firebase-id-token');

    const sentBody = JSON.parse(init.body);
    expect(sentBody).toMatchObject({
      shopId: 'shop-abc',
      customerPhone: '+919876543210',
      customerName: 'Ravi',
      amount: 250,
      item: 'Sugar 5kg',
      type: 'credit',
      source: 'app',
    });
    expect(result.entryHash).toHaveLength(64);
  });

  it('maps payment transactions to payment type and rejects missing phone before calling API', async () => {
    const mockFetch = vi.fn();
    await expect(
      logTransaction(
        'shop-abc',
        {
          type: 'payment',
          amount: 100,
          customerPhone: '',
          customerName: 'Ravi',
        },
        {
          idToken: 'tok',
          fetchImpl: mockFetch as unknown as typeof fetch,
        }
      )
    ).rejects.toThrow(/phone number is required/i);

    expect(mockFetch).not.toHaveBeenCalled();
  });
});
