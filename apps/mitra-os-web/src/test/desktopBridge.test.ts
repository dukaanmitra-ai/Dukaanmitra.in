import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  enqueueOfflineBill,
  listOfflineBills,
  syncOfflineBills,
  cacheActiveInventory,
  getCachedInventory,
  triggerNativePrint,
  isTauriDesktop,
} from '../../lib/desktopBridge';

describe('desktopBridge (Tauri offline queue & native print)', () => {
  beforeEach(() => {
    window.localStorage.clear();
    delete (window as any).__TAURI_INTERNALS__;
  });

  it('queues offline bills in browser storage and syncs them to core-engine', async () => {
    expect(isTauriDesktop()).toBe(false);

    await enqueueOfflineBill({
      id: 'bill-001',
      storeId: 'sharma-kirana-demo',
      amount: 357,
      mode: 'UPI',
      phone: '+919876543210',
      items: [{ sku: 'ATTA-5KG', name: 'Atta 5kg', quantity: 1, unitPrice: 245 }],
      createdAt: new Date().toISOString(),
    });

    const queued = await listOfflineBills();
    expect(queued).toHaveLength(1);
    expect(queued[0].id).toBe('bill-001');

    const mockFetch = vi.fn().mockResolvedValue({ ok: true, status: 201 } as Response);
    const result = await syncOfflineBills('http://localhost:3000', mockFetch as unknown as typeof fetch);

    expect(result).toEqual({ synced: 1, failed: 0, remaining: 0 });
    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(await listOfflineBills()).toHaveLength(0);
  });

  it('caches and retrieves active store inventory locally', async () => {
    const count = await cacheActiveInventory([
      {
        id: 'p1',
        sku: 'MILK-1L',
        name: 'Amul Taaza 1L',
        category: 'Dairy',
        sellPrice: 56,
        currentStock: 24,
        unit: 'litre',
      },
    ]);
    expect(count).toBe(1);
    const cached = await getCachedInventory();
    expect(cached).toHaveLength(1);
    expect(cached[0].sku).toBe('MILK-1L');
  });

  it('routes IPC commands to Tauri runtime when __TAURI_INTERNALS__ is present', async () => {
    const invoke = vi.fn().mockResolvedValue(undefined);
    (window as any).__TAURI_INTERNALS__ = { invoke };

    expect(isTauriDesktop()).toBe(true);
    await triggerNativePrint();
    expect(invoke).toHaveBeenCalledWith('trigger_native_print');
  });
});
