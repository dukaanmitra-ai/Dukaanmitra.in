import {
  applicationDefault,
  cert,
  getApps,
  initializeApp,
  type App,
} from "firebase-admin/app";
import { getAuth, type Auth } from "firebase-admin/auth";
import { getFirestore, type Firestore } from "firebase-admin/firestore";
import firebaseAppletConfig from "../../firebase-applet-config.json";

let cachedApp: App | null = null;

function initAdminApp(): App {
  if (cachedApp) {
    return cachedApp;
  }

  const existingApps = getApps();
  if (existingApps.length > 0) {
    cachedApp = existingApps[0];
    return cachedApp;
  }

  const serviceAccountJson = process.env.FIREBASE_SERVICE_ACCOUNT_KEY;
  if (serviceAccountJson) {
    const parsed = JSON.parse(serviceAccountJson);
    cachedApp = initializeApp({
      credential: cert(parsed),
      projectId: parsed.project_id || process.env.FIREBASE_PROJECT_ID || firebaseAppletConfig.projectId,
    });
    return cachedApp;
  }

  cachedApp = initializeApp({
    credential: applicationDefault(),
    projectId: process.env.FIREBASE_PROJECT_ID || firebaseAppletConfig.projectId,
  });
  return cachedApp;
}

export function getAdminAuth(): Auth {
  return getAuth(initAdminApp());
}

export function getAdminDb(): Firestore {
  const app = initAdminApp();
  const databaseId =
    process.env.FIREBASE_DATABASE_ID ||
    firebaseAppletConfig.firestoreDatabaseId;
  return databaseId ? getFirestore(app, databaseId) : getFirestore(app);
}

export function extractBearerToken(
  authorizationHeader?: string | string[]
): string | null {
  if (!authorizationHeader) return null;
  const headerValue = Array.isArray(authorizationHeader)
    ? authorizationHeader[0]
    : authorizationHeader;
  if (!headerValue || !headerValue.startsWith("Bearer ")) {
    return null;
  }
  const token = headerValue.slice("Bearer ".length).trim();
  return token.length > 0 ? token : null;
}

export async function verifyFirebaseIdToken(
  authorizationHeader?: string | string[]
): Promise<{ uid: string; email?: string; name?: string; phone_number?: string } | null> {
  const token = extractBearerToken(authorizationHeader);
  if (!token) return null;
  try {
    const decoded = await getAdminAuth().verifyIdToken(token);
    return {
      uid: decoded.uid,
      email: decoded.email,
      name: decoded.name,
      phone_number: decoded.phone_number,
    };
  } catch {
    return null;
  }
}
