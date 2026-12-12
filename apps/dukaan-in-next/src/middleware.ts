import createMiddleware from "next-intl/middleware";
import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { routing } from "./i18n/routing";

const intlMiddleware = createMiddleware(routing);

/**
 * DukaanMitra Unified Locale Middleware
 *
 * Ensures all non-API, non-static storefront and console routes resolve
 * under a supported locale prefix (`en`, `hi`, `mr`), while API routes
 * (`/api/*`) and static assets bypass locale rewriting.
 */
export function middleware(request: NextRequest) {
  return intlMiddleware(request);
}

export const config = {
  // Match all pathnames except API routes, Next.js internals, Vercel internals, and static files
  matcher: ["/((?!api|_next|_vercel|.*\\..*).*)"],
};
