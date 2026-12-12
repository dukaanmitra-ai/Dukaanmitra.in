export const UTM_PARAM_KEYS = [
  "utm_source",
  "utm_medium",
  "utm_campaign",
  "utm_content",
  "utm_term",
  "li_fat_id",
] as const;

export type UtmParamKey = (typeof UTM_PARAM_KEYS)[number];

export type UtmParams = Partial<Record<UtmParamKey, string>>;

export interface AttributionTouch extends UtmParams {
  landing_path: string;
  referrer?: string;
  captured_at: string;
}

export interface AttributionSnapshot {
  firstTouch: AttributionTouch | null;
  lastTouch: AttributionTouch | null;
}

export interface LeadAttribution extends UtmParams {
  landing_path?: string;
  referrer?: string;
  first_touch?: AttributionTouch;
  last_touch?: AttributionTouch;
}

interface StoredFirstTouch {
  data: AttributionTouch;
  expiresAt: number;
}

export const FIRST_TOUCH_STORAGE_KEY = "dm_attribution_first_touch";
export const LAST_TOUCH_STORAGE_KEY = "dm_attribution_last_touch";
export const FIRST_TOUCH_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days

function safeGetStorage(type: "local" | "session"): Storage | null {
  if (typeof window === "undefined") {
    return null;
  }
  try {
    return type === "local" ? window.localStorage : window.sessionStorage;
  } catch {
    return null;
  }
}

function safeReadJson<T>(storage: Storage | null, key: string): T | null {
  if (!storage) {
    return null;
  }
  try {
    const raw = storage.getItem(key);
    if (!raw) {
      return null;
    }
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

function safeWriteJson(storage: Storage | null, key: string, value: unknown): void {
  if (!storage) {
    return;
  }
  try {
    storage.setItem(key, JSON.stringify(value));
  } catch {
    // Ignore quota or privacy-mode storage errors
  }
}

function safeRemoveItem(storage: Storage | null, key: string): void {
  if (!storage) {
    return;
  }
  try {
    storage.removeItem(key);
  } catch {
    // Ignore storage errors
  }
}

function stripUndefined<T extends Record<string, unknown>>(obj: T): T {
  const cleaned: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(obj)) {
    if (value !== undefined) {
      cleaned[key] = value;
    }
  }
  return cleaned as T;
}

export function parseUtmParams(search: string): UtmParams {
  const params = new URLSearchParams(search.startsWith("?") ? search : `?${search}`);
  const result: UtmParams = {};

  for (const key of UTM_PARAM_KEYS) {
    const value = params.get(key)?.trim();
    if (value) {
      result[key] = value;
    }
  }

  return result;
}

export function hasUtmParams(params: UtmParams): boolean {
  return UTM_PARAM_KEYS.some((key) => Boolean(params[key]));
}

export function getFirstTouchAttribution(now: number = Date.now()): AttributionTouch | null {
  const storage = safeGetStorage("local");
  const stored = safeReadJson<StoredFirstTouch>(storage, FIRST_TOUCH_STORAGE_KEY);
  if (!stored || !stored.data || typeof stored.expiresAt !== "number") {
    return null;
  }
  if (now > stored.expiresAt) {
    safeRemoveItem(storage, FIRST_TOUCH_STORAGE_KEY);
    return null;
  }
  return stored.data;
}

export function getLastTouchAttribution(): AttributionTouch | null {
  const storage = safeGetStorage("session");
  return safeReadJson<AttributionTouch>(storage, LAST_TOUCH_STORAGE_KEY);
}

export interface CaptureAttributionOptions {
  search?: string;
  pathname?: string;
  referrer?: string;
  now?: number;
}

export function captureAttribution(options: CaptureAttributionOptions = {}): AttributionSnapshot {
  if (typeof window === "undefined") {
    return { firstTouch: null, lastTouch: null };
  }

  const now = options.now ?? Date.now();
  const search = options.search ?? window.location.search;
  const pathname = options.pathname ?? window.location.pathname;
  const rawReferrer =
    options.referrer ?? (typeof document !== "undefined" ? document.referrer : "");
  const referrer = rawReferrer.trim() ? rawReferrer.trim() : undefined;

  const currentUtms = parseUtmParams(search);
  const hasNewUtms = hasUtmParams(currentUtms);
  const landingPath = `${pathname}${search || ""}` || "/";

  const touch: AttributionTouch = stripUndefined({
    ...currentUtms,
    landing_path: landingPath,
    referrer,
    captured_at: new Date(now).toISOString(),
  });

  const localStore = safeGetStorage("local");
  const sessionStore = safeGetStorage("session");

  let firstTouch = getFirstTouchAttribution(now);
  if (!firstTouch) {
    firstTouch = touch;
    const record: StoredFirstTouch = {
      data: firstTouch,
      expiresAt: now + FIRST_TOUCH_TTL_MS,
    };
    safeWriteJson(localStore, FIRST_TOUCH_STORAGE_KEY, record);
  }

  let lastTouch = getLastTouchAttribution();
  if (!lastTouch || hasNewUtms) {
    lastTouch = touch;
    safeWriteJson(sessionStore, LAST_TOUCH_STORAGE_KEY, lastTouch);
  }

  return { firstTouch, lastTouch };
}

export function getAttributionSnapshot(now: number = Date.now()): AttributionSnapshot {
  return {
    firstTouch: getFirstTouchAttribution(now),
    lastTouch: getLastTouchAttribution(),
  };
}

export function getAnalyticsUtmParams(now: number = Date.now()): UtmParams {
  const { firstTouch, lastTouch } = getAttributionSnapshot(now);
  const primary = lastTouch && hasUtmParams(lastTouch) ? lastTouch : firstTouch;
  if (!primary) {
    return {};
  }

  const utms: UtmParams = {};
  for (const key of UTM_PARAM_KEYS) {
    const value = primary[key];
    if (value) {
      utms[key] = value;
    }
  }
  return utms;
}

export function getLeadAttribution(now: number = Date.now()): LeadAttribution {
  const { firstTouch, lastTouch } = getAttributionSnapshot(now);
  const activeUtms = getAnalyticsUtmParams(now);
  const activeTouch = lastTouch ?? firstTouch;

  return stripUndefined({
    ...activeUtms,
    landing_path: activeTouch?.landing_path,
    referrer: activeTouch?.referrer,
    first_touch: firstTouch ? stripUndefined({ ...firstTouch }) : undefined,
    last_touch: lastTouch ? stripUndefined({ ...lastTouch }) : undefined,
  });
}
