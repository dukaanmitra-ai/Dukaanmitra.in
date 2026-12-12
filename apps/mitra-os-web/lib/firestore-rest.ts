import crypto from "crypto";

interface ServiceAccountCredentials {
  project_id: string;
  client_email: string;
  private_key: string;
}

interface CachedToken {
  accessToken: string;
  expiresAtMs: number;
}

let cachedToken: CachedToken | null = null;

export function clearFirestoreTokenCache() {
  cachedToken = null;
}

export function getFirestoreTarget() {
  const projectId =
    process.env.FIREBASE_PROJECT_ID || process.env.VITE_FIREBASE_PROJECT_ID || "";
  const databaseId =
    process.env.FIREBASE_DATABASE_ID ||
    process.env.VITE_FIREBASE_FIRESTORE_DATABASE_ID ||
    "(default)";
  return { projectId, databaseId };
}

function getServiceAccount(): ServiceAccountCredentials | null {
  if (process.env.FIREBASE_SERVICE_ACCOUNT_KEY) {
    try {
      const parsed = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT_KEY);
      if (parsed.client_email && parsed.private_key) {
        return {
          project_id: parsed.project_id || getFirestoreTarget().projectId,
          client_email: parsed.client_email,
          private_key: String(parsed.private_key).replace(/\\n/g, "\n"),
        };
      }
    } catch (err) {
      throw new Error(
        `Invalid FIREBASE_SERVICE_ACCOUNT_KEY JSON: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }

  if (process.env.FIREBASE_CLIENT_EMAIL && process.env.FIREBASE_PRIVATE_KEY) {
    return {
      project_id: getFirestoreTarget().projectId,
      client_email: process.env.FIREBASE_CLIENT_EMAIL,
      private_key: process.env.FIREBASE_PRIVATE_KEY.replace(/\\n/g, "\n"),
    };
  }

  return null;
}

function base64UrlEncode(input: Buffer | string): string {
  const buf = typeof input === "string" ? Buffer.from(input, "utf8") : input;
  return buf
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

async function getGoogleAccessToken(
  credentials: ServiceAccountCredentials,
  fetchImpl: typeof fetch = fetch
): Promise<string> {
  const nowMs = Date.now();
  if (cachedToken && cachedToken.expiresAtMs - 60_000 > nowMs) {
    return cachedToken.accessToken;
  }

  const nowSec = Math.floor(nowMs / 1000);
  const header = base64UrlEncode(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claimSet = base64UrlEncode(
    JSON.stringify({
      iss: credentials.client_email,
      scope: "https://www.googleapis.com/auth/datastore",
      aud: "https://oauth2.googleapis.com/token",
      iat: nowSec,
      exp: nowSec + 3600,
    })
  );

  const unsignedJwt = `${header}.${claimSet}`;
  const signer = crypto.createSign("RSA-SHA256");
  signer.update(unsignedJwt);
  signer.end();
  const signature = base64UrlEncode(signer.sign(credentials.private_key));
  const assertion = `${unsignedJwt}.${signature}`;

  const tokenRes = await fetchImpl("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion,
    }).toString(),
  });

  if (!tokenRes.ok) {
    const errBody = await tokenRes.text().catch(() => "");
    throw new Error(`Failed to obtain Google OAuth2 token (${tokenRes.status}): ${errBody}`);
  }

  const tokenJson = (await tokenRes.json()) as {
    access_token: string;
    expires_in?: number;
  };

  cachedToken = {
    accessToken: tokenJson.access_token,
    expiresAtMs: nowMs + (tokenJson.expires_in ?? 3600) * 1000,
  };

  return cachedToken.accessToken;
}

type FirestoreValue =
  | { stringValue: string }
  | { integerValue: string }
  | { doubleValue: number }
  | { booleanValue: boolean }
  | { nullValue: null }
  | { mapValue: { fields: Record<string, FirestoreValue> } }
  | { arrayValue: { values: FirestoreValue[] } };

export function toFirestoreValue(value: unknown): FirestoreValue {
  if (value === null || value === undefined) {
    return { nullValue: null };
  }
  if (typeof value === "string") {
    return { stringValue: value };
  }
  if (typeof value === "boolean") {
    return { booleanValue: value };
  }
  if (typeof value === "number") {
    return Number.isInteger(value)
      ? { integerValue: String(value) }
      : { doubleValue: value };
  }
  if (Array.isArray(value)) {
    return { arrayValue: { values: value.map(toFirestoreValue) } };
  }
  if (typeof value === "object") {
    const fields: Record<string, FirestoreValue> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v !== undefined) {
        fields[k] = toFirestoreValue(v);
      }
    }
    return { mapValue: { fields } };
  }
  return { stringValue: String(value) };
}

export function toFirestoreFields(
  obj: Record<string, unknown>
): Record<string, FirestoreValue> {
  const fields: Record<string, FirestoreValue> = {};
  for (const [key, value] of Object.entries(obj)) {
    if (value !== undefined) {
      fields[key] = toFirestoreValue(value);
    }
  }
  return fields;
}

function getFirestoreBaseUrl(): { baseUrl: string; isEmulator: boolean } {
  const { projectId, databaseId } = getFirestoreTarget();
  if (!projectId) {
    throw new Error(
      "Firestore project ID is not configured. Set FIREBASE_PROJECT_ID or VITE_FIREBASE_PROJECT_ID."
    );
  }
  const emulatorHost = process.env.FIRESTORE_EMULATOR_HOST;
  if (emulatorHost) {
    return {
      baseUrl: `http://${emulatorHost}/v1/projects/${projectId}/databases/${databaseId}/documents`,
      isEmulator: true,
    };
  }
  return {
    baseUrl: `https://firestore.googleapis.com/v1/projects/${projectId}/databases/${databaseId}/documents`,
    isEmulator: false,
  };
}

async function buildAuthHeaders(
  isEmulator: boolean,
  fetchImpl: typeof fetch
): Promise<Record<string, string>> {
  if (isEmulator) {
    return {
      "Content-Type": "application/json",
      Authorization: "Bearer owner",
    };
  }

  const credentials = getServiceAccount();
  if (!credentials) {
    throw new Error(
      "Firestore server credentials are not configured. Set FIREBASE_SERVICE_ACCOUNT_KEY or FIREBASE_CLIENT_EMAIL and FIREBASE_PRIVATE_KEY."
    );
  }

  const accessToken = await getGoogleAccessToken(credentials, fetchImpl);
  return {
    "Content-Type": "application/json",
    Authorization: `Bearer ${accessToken}`,
  };
}

export interface FirestoreLeadStore {
  createLead(leadId: string, data: Record<string, unknown>): Promise<void>;
  patchLead(leadId: string, fields: Record<string, unknown>): Promise<void>;
}

export function createFirestoreLeadStore(
  fetchImpl: typeof fetch = fetch
): FirestoreLeadStore {
  return {
    async createLead(leadId: string, data: Record<string, unknown>): Promise<void> {
      const { baseUrl, isEmulator } = getFirestoreBaseUrl();
      const headers = await buildAuthHeaders(isEmulator, fetchImpl);
      const url = `${baseUrl}/leads?documentId=${encodeURIComponent(leadId)}`;

      const res = await fetchImpl(url, {
        method: "POST",
        headers,
        body: JSON.stringify({ fields: toFirestoreFields(data) }),
      });

      if (!res.ok) {
        const errText = await res.text().catch(() => "");
        throw new Error(`Firestore createLead failed (${res.status}): ${errText}`);
      }
    },

    async patchLead(leadId: string, fields: Record<string, unknown>): Promise<void> {
      const keys = Object.keys(fields).filter((k) => fields[k] !== undefined);
      if (keys.length === 0) return;

      const { baseUrl, isEmulator } = getFirestoreBaseUrl();
      const headers = await buildAuthHeaders(isEmulator, fetchImpl);
      const maskParams = keys
        .map((k) => `updateMask.fieldPaths=${encodeURIComponent(k)}`)
        .join("&");
      const url = `${baseUrl}/leads/${encodeURIComponent(leadId)}?${maskParams}`;

      const res = await fetchImpl(url, {
        method: "PATCH",
        headers,
        body: JSON.stringify({ fields: toFirestoreFields(fields) }),
      });

      if (!res.ok) {
        const errText = await res.text().catch(() => "");
        throw new Error(`Firestore patchLead failed (${res.status}): ${errText}`);
      }
    },
  };
}
