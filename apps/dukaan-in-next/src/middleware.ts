import createMiddleware from 'next-intl/middleware';
import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { routing } from './i18n/routing';

const intlMiddleware = createMiddleware(routing);

const PUBLIC_API_ROUTES = new Set([
  '/api/health',
  '/api/whatsapp',
  '/api/verify-payment',
  '/api/contact',
  '/api/interactive-demo',
  '/api/warmup',
]);

function isPublicApiPath(pathname: string): boolean {
  if (PUBLIC_API_ROUTES.has(pathname)) {
    return true;
  }
  return pathname.startsWith('/api/whatsapp/');
}

function hasAuthHeader(request: NextRequest): boolean {
  const auth = request.headers.get('authorization');
  if (auth && /^Bearer\s+\S+/i.test(auth.trim())) {
    return true;
  }
  const serviceToken = request.headers.get('x-service-token') || request.headers.get('x-api-key');
  return Boolean(serviceToken && serviceToken.trim().length > 0);
}

/**
 * DukaanMitra Unified Security & Locale Middleware
 *
 * Enforces default-deny authentication header presence checks across /api/*
 * (allowing signed public webhooks and health checks) and ensures all non-API,
 * non-static storefront and console routes resolve under a supported locale
 * prefix (`en`, `hi`, `mr`).
 */
export function middleware(request: NextRequest) {
  const { pathname } = request.nextUrl;

  if (pathname.startsWith('/api/')) {
    if (request.method === 'OPTIONS' || isPublicApiPath(pathname)) {
      return NextResponse.next();
    }

    if (!hasAuthHeader(request)) {
      return NextResponse.json(
        { success: false, message: 'Unauthorized' },
        { status: 401 }
      );
    }

    return NextResponse.next();
  }

  return intlMiddleware(request);
}

export const config = {
  // Match all API endpoints and all non-static storefront/console pathnames
  matcher: ['/((?!_next|_vercel|.*\\..*).*)'],
};
