/**
 * desktopBridge — unified Tauri v2 desktop & browser offline billing bridge.
 *
 * When running inside the packaged Windows `.exe` (Tauri WebView2), commands
 * persist directly to the OS app data directory (`offline_bills.json` and
 * `cached_inventory.json`) and invoke the native print dialog.
 * In standard web browsers, it degrades gracefully to `localStorage` + `window.print()`.
 */

export interface OfflineBillItem {
  sku: string;
  name: string;
  quantity: number;
  unitPrice: number;
}

export interface OfflineBill {
  id: string;
  storeId: string;
  amount: number;
  mode: string;
  phone?: string;
  items: OfflineBillItem[];
  createdAt: string;
}

export interface CachedInventoryItem {
  id: string;
  sku: string;
  name: string;
  category?: string;
  sellPrice: number;
  currentStock: number;
  unit: string;
}

const BILLS_STORAGE_KEY = 'mitraos_offline_bills_v1';
const INVENTORY_STORAGE_KEY = 'mitraos_cached_inventory_v1';

type TauriInvoke = <T = unknown>(cmd: string, args?: Record<string, unknown>) => Promise<T>;

function getTauriInvoke(): TauriInvoke | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as {
    __TAURI_INTERNALS__?: { invoke?: TauriInvoke };
    __TAURI__?: { core?: { invoke?: TauriInvoke } };
  };
  return w.__TAURI_INTERNALS__?.invoke ?? w.__TAURI__?.core?.invoke ?? null;
}

export function isTauriDesktop(): boolean {
  return getTauriInvoke() !== null;
}

export async function listOfflineBills(): Promise<OfflineBill[]> {
  const invoke = getTauriInvoke();
  if (invoke) {
    return invoke<OfflineBill[]>('list_offline_bills');
  }
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(BILLS_STORAGE_KEY);
    return raw ? (JSON.parse(raw) as OfflineBill[]) : [];
  } catch {
    return [];
  }
}

export async function enqueueOfflineBill(bill: OfflineBill): Promise<OfflineBill[]> {
  const invoke = getTauriInvoke();
  if (invoke) {
    return invoke<OfflineBill[]>('save_offline_bill', { bill });
  }
  const existing = await listOfflineBills();
  if (!existing.some((b) => b.id === bill.id)) {
    existing.push(bill);
  }
  if (typeof window !== 'undefined') {
    window.localStorage.setItem(BILLS_STORAGE_KEY, JSON.stringify(existing));
  }
  return existing;
}

export async function removeOfflineBill(billId: string): Promise<OfflineBill[]> {
  const invoke = getTauriInvoke();
  if (invoke) {
    return invoke<OfflineBill[]>('remove_offline_bill', { billId });
  }
  const remaining = (await listOfflineBills()).filter((b) => b.id !== billId);
  if (typeof window !== 'undefined') {
    window.localStorage.setItem(BILLS_STORAGE_KEY, JSON.stringify(remaining));
  }
  return remaining;
}

export async function cacheActiveInventory(items: CachedInventoryItem[]): Promise<number> {
  const invoke = getTauriInvoke();
  if (invoke) {
    return invoke<number>('cache_inventory', { items });
  }
  if (typeof window !== 'undefined') {
    window.localStorage.setItem(INVENTORY_STORAGE_KEY, JSON.stringify(items));
  }
  return items.length;
}

export async function getCachedInventory(): Promise<CachedInventoryItem[]> {
  const invoke = getTauriInvoke();
  if (invoke) {
    return invoke<CachedInventoryItem[]>('get_cached_inventory');
  }
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(INVENTORY_STORAGE_KEY);
    return raw ? (JSON.parse(raw) as CachedInventoryItem[]) : [];
  } catch {
    return [];
  }
}

/**
 * Syncs all queued offline bills to apps/core-engine (`POST /api/sales`).
 */
export async function syncOfflineBills(
  coreEngineUrl: string,
  fetchImpl: typeof fetch = fetch
): Promise<{ synced: number; failed: number; remaining: number }> {
  const queue = await listOfflineBills();
  let synced = 0;
  let failed = 0;

  for (const bill of queue) {
    try {
      const res = await fetchImpl(`${coreEngineUrl.replace(/\/$/, '')}/api/sales`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          storeId: bill.storeId,
          amount: bill.amount,
          mode: bill.mode,
          phone: bill.phone,
          items: bill.items,
        }),
      });
      if (res.ok) {
        await removeOfflineBill(bill.id);
        synced += 1;
      } else {
        failed += 1;
      }
    } catch {
      failed += 1;
    }
  }

  const remaining = (await listOfflineBills()).length;
  return { synced, failed, remaining };
}

/**
 * Invokes the native OS print dialog inside Tauri WebView2 or falls back to window.print().
 */
export async function triggerNativePrint(): Promise<void> {
  const invoke = getTauriInvoke();
  if (invoke) {
    await invoke('trigger_native_print');
    return;
  }
  if (typeof window !== 'undefined' && typeof window.print === 'function') {
    window.print();
  }
}
