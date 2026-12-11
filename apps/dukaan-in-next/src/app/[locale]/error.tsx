'use client';

import { useEffect } from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { AlertTriangle, Home, RefreshCw, ShieldAlert } from 'lucide-react';
import { FirestorePermissionError } from '@/firebase/errors';

interface LocaleErrorProps {
  error: Error & { digest?: string };
  reset: () => void;
}

function isPermissionError(error: Error): boolean {
  return (
    error instanceof FirestorePermissionError ||
    error?.name === 'FirebaseError'
  );
}

export default function LocaleError({ error, reset }: LocaleErrorProps) {
  const t = useTranslations('ErrorRecovery');
  const permissionDenied = isPermissionError(error);

  useEffect(() => {
    console.error('[LocaleErrorBoundary] Caught error:', {
      name: error?.name,
      digest: error?.digest,
      permissionDenied,
    });
  }, [error, permissionDenied]);

  return (
    <div
      role="alert"
      className="min-h-[65vh] flex items-center justify-center px-4 py-12 bg-slate-50/70"
    >
      <div className="w-full max-w-lg rounded-3xl bg-white border border-slate-200 shadow-sm p-8 text-center space-y-6">
        <div className="mx-auto w-14 h-14 rounded-2xl bg-amber-50 border border-amber-200 flex items-center justify-center text-amber-600">
          {permissionDenied ? (
            <ShieldAlert className="w-7 h-7" aria-hidden="true" />
          ) : (
            <AlertTriangle className="w-7 h-7" aria-hidden="true" />
          )}
        </div>

        <div className="space-y-2">
          <h1 className="text-xl font-bold text-slate-900 tracking-tight">
            {permissionDenied ? t('permissionTitle') : t('genericTitle')}
          </h1>
          <p className="text-sm text-slate-600 leading-relaxed">
            {permissionDenied
              ? t('permissionDescription')
              : t('genericDescription')}
          </p>
        </div>

        <div className="flex flex-col sm:flex-row items-center justify-center gap-3 pt-2">
          <button
            type="button"
            onClick={() => reset()}
            className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-semibold transition shadow-sm"
          >
            <RefreshCw className="w-4 h-4" aria-hidden="true" />
            <span>{t('tryAgain')}</span>
          </button>
          <Link
            href="/"
            className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-xl bg-white hover:bg-slate-50 border border-slate-300 text-slate-700 text-sm font-semibold transition"
          >
            <Home className="w-4 h-4" aria-hidden="true" />
            <span>{t('returnHome')}</span>
          </Link>
        </div>
      </div>
    </div>
  );
}
