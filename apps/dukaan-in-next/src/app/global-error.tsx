'use client';

import { useEffect } from 'react';
import { AlertTriangle, Home, RefreshCw, ShieldAlert } from 'lucide-react';
import { FirestorePermissionError } from '@/firebase/errors';

interface GlobalErrorProps {
  error: Error & { digest?: string };
  reset: () => void;
}

function isPermissionError(error: Error): boolean {
  return (
    error instanceof FirestorePermissionError ||
    error?.name === 'FirebaseError'
  );
}

export default function GlobalError({ error, reset }: GlobalErrorProps) {
  const permissionDenied = isPermissionError(error);

  useEffect(() => {
    console.error('[GlobalErrorBoundary] Caught unhandled error:', {
      name: error?.name,
      digest: error?.digest,
      permissionDenied,
    });
  }, [error, permissionDenied]);

  return (
    <html lang="en">
      <body className="min-h-screen bg-[#F5F7FB] text-slate-900 antialiased flex items-center justify-center p-6">
        <main
          role="alert"
          className="w-full max-w-lg rounded-3xl bg-white border border-slate-200 shadow-sm p-8 text-center space-y-6"
        >
          <div className="mx-auto w-14 h-14 rounded-2xl bg-amber-50 border border-amber-200 flex items-center justify-center text-amber-600">
            {permissionDenied ? (
              <ShieldAlert className="w-7 h-7" aria-hidden="true" />
            ) : (
              <AlertTriangle className="w-7 h-7" aria-hidden="true" />
            )}
          </div>

          <div className="space-y-2">
            <h1 className="text-xl font-bold text-slate-900 tracking-tight">
              {permissionDenied
                ? 'Access permission required'
                : 'Something went wrong'}
            </h1>
            <p className="text-sm text-slate-600 leading-relaxed">
              {permissionDenied
                ? 'We could not sync this shop data with your current session. Please try again or sign in to continue.'
                : 'DukaanMitra hit an unexpected issue while loading. Your sales and udhaar records remain safe.'}
            </p>
          </div>

          <div className="flex flex-col sm:flex-row items-center justify-center gap-3 pt-2">
            <button
              type="button"
              onClick={() => reset()}
              className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-semibold transition shadow-sm"
            >
              <RefreshCw className="w-4 h-4" aria-hidden="true" />
              <span>Try Again</span>
            </button>
            <a
              href="/"
              className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-xl bg-white hover:bg-slate-50 border border-slate-300 text-slate-700 text-sm font-semibold transition"
            >
              <Home className="w-4 h-4" aria-hidden="true" />
              <span>Return to Home</span>
            </a>
          </div>
        </main>
      </body>
    </html>
  );
}
