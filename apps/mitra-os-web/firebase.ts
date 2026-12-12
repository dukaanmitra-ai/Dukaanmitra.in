import { initializeApp, getApps } from 'firebase/app';
import { getAuth, Auth } from 'firebase/auth';
import type { Firestore } from 'firebase/firestore';

/**
 * Firebase Auth initialization (optional identity provider only).
 *
 * Store, customer, ledger, and inventory persistence have been consolidated onto
 * the canonical core-engine PostgreSQL REST API (services/coreApi.ts).
 * Do NOT import the legacy hardcoded firebase-applet-config.json (amit-ahi) here.
 */
const firebaseConfig = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY || 'demo-auth-only',
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN || 'dukaanmitra.in',
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID || 'dukaanmitra-auth',
  appId: import.meta.env.VITE_FIREBASE_APP_ID || '1:000000000000:web:dukaanmitra',
};

const app = getApps().length ? getApps()[0] : initializeApp(firebaseConfig);
export const auth: Auth = getAuth(app);
export const db: Firestore | null = null;
