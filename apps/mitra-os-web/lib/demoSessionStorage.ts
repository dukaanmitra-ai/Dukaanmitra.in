export const DEMO_AUTH_STORAGE_KEY = "dm_demo_auth";
export const DEMO_STORE_ID = "sharma-kirana-demo";

export interface DemoSessionUser {
  displayName: string;
  email: string;
  uid: string;
}

export interface DemoSession {
  authenticated: true;
  role: "merchant";
  storeId: typeof DEMO_STORE_ID;
  user: DemoSessionUser;
}

const DEFAULT_DEMO_USER: DemoSessionUser = {
  displayName: "Sharma Ji (Kirana Store)",
  email: "sharma.kirana@dukaanmitra.in",
  uid: "usr_demo_merchant_1",
};

function getSafeStorage(): Storage | null {
  if (typeof window === "undefined") {
    return null;
  }
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function clearDemoSession(): void {
  const storage = getSafeStorage();
  if (!storage) return;
  try {
    storage.removeItem(DEMO_AUTH_STORAGE_KEY);
  } catch {
    // Ignore storage removal errors in restricted environments
  }
}

function isValidDemoUser(value: unknown): value is DemoSessionUser {
  if (!value || typeof value !== "object") {
    return false;
  }
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.displayName === "string" &&
    candidate.displayName.trim().length > 0 &&
    typeof candidate.email === "string" &&
    candidate.email.trim().length > 0 &&
    typeof candidate.uid === "string" &&
    candidate.uid.trim().length > 0
  );
}

/**
 * Safely parses and validates the merchant-only demo session from localStorage.
 * Malformed JSON, invalid shapes, or non-merchant roles are automatically cleared.
 */
export function readDemoSession(): DemoSession | null {
  const storage = getSafeStorage();
  if (!storage) return null;

  let raw: string | null = null;
  try {
    raw = storage.getItem(DEMO_AUTH_STORAGE_KEY);
  } catch {
    return null;
  }

  if (!raw) {
    return null;
  }

  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") {
      clearDemoSession();
      return null;
    }

    const record = parsed as Record<string, unknown>;
    if (
      record.authenticated !== true ||
      record.role !== "merchant" ||
      record.storeId !== DEMO_STORE_ID
    ) {
      clearDemoSession();
      return null;
    }

    const user: DemoSessionUser = isValidDemoUser(record.user)
      ? record.user
      : DEFAULT_DEMO_USER;

    return {
      authenticated: true,
      role: "merchant",
      storeId: DEMO_STORE_ID,
      user,
    };
  } catch {
    clearDemoSession();
    return null;
  }
}

/**
 * Persists a read-safe merchant-only demo session scoped to sharma-kirana-demo.
 */
export function writeDemoSession(): DemoSession {
  const session: DemoSession = {
    authenticated: true,
    role: "merchant",
    storeId: DEMO_STORE_ID,
    user: { ...DEFAULT_DEMO_USER },
  };

  const storage = getSafeStorage();
  if (storage) {
    try {
      storage.setItem(DEMO_AUTH_STORAGE_KEY, JSON.stringify(session));
    } catch {
      // Ignore storage quota / security errors while still returning session object
    }
  }

  return session;
}

export const demoSessionStorage = {
  key: DEMO_AUTH_STORAGE_KEY,
  storeId: DEMO_STORE_ID,
  read: readDemoSession,
  write: writeDemoSession,
  clear: clearDemoSession,
};
