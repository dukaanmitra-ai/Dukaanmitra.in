import crypto from 'crypto';
import { Request, Response, NextFunction } from 'express';
import { AppError } from './error-handler';

function timingSafeMatch(provided: string, expected: string): boolean {
  const providedBuf = Buffer.from(provided);
  const expectedBuf = Buffer.from(expected);
  if (providedBuf.length !== expectedBuf.length) {
    return false;
  }
  return crypto.timingSafeEqual(providedBuf, expectedBuf);
}

export function requireAdminAuth(req: Request, _res: Response, next: NextFunction): void {
  const configuredKey = process.env.ADMIN_API_KEY;
  if (!configuredKey) {
    return next(
      new AppError(
        503,
        'ADMIN_AUTH_NOT_CONFIGURED',
        'Admin API authentication is not configured on this server'
      )
    );
  }

  const authHeader = req.headers.authorization;
  const bearerToken =
    typeof authHeader === 'string' && authHeader.startsWith('Bearer ')
      ? authHeader.slice('Bearer '.length).trim()
      : undefined;
  const headerKey =
    typeof req.headers['x-admin-api-key'] === 'string'
      ? req.headers['x-admin-api-key'].trim()
      : undefined;

  const provided = bearerToken || headerKey;
  if (!provided || !timingSafeMatch(provided, configuredKey)) {
    return next(
      new AppError(401, 'UNAUTHORIZED', 'Valid admin credentials are required')
    );
  }

  next();
}
