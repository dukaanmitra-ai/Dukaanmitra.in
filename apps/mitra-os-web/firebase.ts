
import { initializeApp } from 'firebase/app';
import { getAuth } from 'firebase/auth';
import {
  getFirestore,
  initializeFirestore,
  persistentLocalCache,
  persistentMultipleTabManager,
  type Firestore,
} from 'firebase/firestore';

const env = (import.meta as ImportMeta & { env?: Record<string, string | undefined> }).env ?? {};

if (!env.VITE_FIREBASE_API_KEY && env.MODE !== 'test' && !env.VITEST) {
  console.warn('VITE_FIREBASE_API_KEY is not configured; Firebase Auth requests will fail until set.');
}

const firebaseConfig = {
  // Firebase Auth validates that apiKey is non-empty during getAuth(app) initialization;
  // use a non-secret placeholder when unset so non-auth pages and tests can import this module.
  apiKey: env.VITE_FIREBASE_API_KEY || 'unconfigured',
  authDomain: env.VITE_FIREBASE_AUTH_DOMAIN ?? '',
  projectId: env.VITE_FIREBASE_PROJECT_ID ?? '',
  storageBucket: env.VITE_FIREBASE_STORAGE_BUCKET ?? '',
  messagingSenderId: env.VITE_FIREBASE_MESSAGING_SENDER_ID ?? '',
  appId: env.VITE_FIREBASE_APP_ID ?? '',
  measurementId: env.VITE_FIREBASE_MEASUREMENT_ID ?? '',
};

const firestoreDatabaseId = env.VITE_FIREBASE_FIRESTORE_DATABASE_ID || undefined;

// Initialize Firebase SDK
const app = initializeApp(firebaseConfig);

function createFirestoreInstance(): Firestore {
  try {
    return initializeFirestore(
      app,
      {
        localCache: persistentLocalCache({
          tabManager: persistentMultipleTabManager(),
        }),
      },
      firestoreDatabaseId
    );
  } catch (error) {
    // Fallback for environments without IndexedDB support (e.g. restricted private mode or jsdom tests)
    console.warn('Firestore persistent cache unavailable, falling back to default cache:', error);
    return firestoreDatabaseId ? getFirestore(app, firestoreDatabaseId) : getFirestore(app);
  }
}

export const db = createFirestoreInstance();
export const auth = getAuth(app);
