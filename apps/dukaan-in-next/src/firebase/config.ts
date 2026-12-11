// This file reads the client-side Firebase configuration from environment variables.
// It is the recommended approach for production applications.

export const EXPECTED_FIREBASE_PROJECT_ID = 'mvp1-aafa3' as const;

// A helper function to ensure that all required environment variables are present
// and bound strictly to canonical Firebase project mvp1-aafa3.
function getFirebaseConfig() {
  const apiKey = process.env.NEXT_PUBLIC_FIREBASE_API_KEY;
  const authDomain = process.env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN;
  const projectId =
    process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID || EXPECTED_FIREBASE_PROJECT_ID;
  const storageBucket = process.env.NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET;
  const messagingSenderId = process.env.NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID;
  const appId = process.env.NEXT_PUBLIC_FIREBASE_APP_ID;
  const measurementId = process.env.NEXT_PUBLIC_FIREBASE_MEASUREMENT_ID;

  if (projectId !== EXPECTED_FIREBASE_PROJECT_ID) {
    throw new Error(
      `Invalid NEXT_PUBLIC_FIREBASE_PROJECT_ID "${projectId}". dukaan-in-next must bind to "${EXPECTED_FIREBASE_PROJECT_ID}".`
    );
  }

  if (
    apiKey &&
    authDomain &&
    projectId &&
    storageBucket &&
    messagingSenderId &&
    appId
  ) {
    return {
      apiKey,
      authDomain,
      projectId,
      storageBucket,
      messagingSenderId,
      appId,
      measurementId,
    };
  }

  // If any of the required variables are missing, return a partial or empty object.
  // The initializeFirebase function will handle this case and prevent the app from crashing.
  return {
    apiKey: undefined,
    authDomain: undefined,
    projectId: undefined,
    storageBucket: undefined,
    messagingSenderId: undefined,
    appId: undefined,
    measurementId: undefined,
  };
}

export const firebaseConfig = getFirebaseConfig();
