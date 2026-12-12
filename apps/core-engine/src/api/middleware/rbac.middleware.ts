import { Request, Response, NextFunction } from 'express';
import { PrismaClient } from '@prisma/client';
import {
  ActorRole,
  isValidActorRole,
  verifyHmacSha256,
} from '../../core/outbox/rbac';
import { OutboxService } from '../../core/outbox/outbox.service';
import { verifyMerchantToken } from './auth.middleware';

export interface RbacActorContext {
  id: string;
  role: ActorRole;
  storeId?: string;
  storeIds?: string[];
  authMethod: 'jwt' | 'service_token' | 'hmac';
}

declare global {
  namespace Express {
    interface Request {
      rbacActor?: RbacActorContext;
    }
  }
}

export interface RbacMiddlewareOptions {
  prisma: PrismaClient;
  outboxService: OutboxService;
  serviceToken?: string;
  hmacSecret?: string;
  jwtSecret?: string;
}

function getRawBodyString(req: Request): string {
  if (Buffer.isBuffer(req.rawBody)) {
    return req.rawBody.toString('utf8');
  }
  if (typeof req.rawBody === 'string') {
    return req.rawBody;
  }
  return req.body ? JSON.stringify(req.body) : '';
}

function resolveServiceCredentials(options: RbacMiddlewareOptions) {
  const expectedServiceToken = (
    options.serviceToken ??
    process.env.INTEGRATION_SERVICE_TOKEN ??
    process.env.CORE_ENGINE_SERVICE_TOKEN ??
    ''
  ).trim();

  const expectedHmacSecret = (
    options.hmacSecret ??
    process.env.INTEGRATION_HMAC_SECRET ??
    process.env.CORE_ENGINE_HMAC_SECRET ??
    ''
  ).trim();

  const expectedJwtSecret = (
    options.jwtSecret ??
    process.env.JWT_SECRET ??
    process.env.CORE_ENGINE_JWT_SECRET ??
    ''
  ).trim();

  return { expectedServiceToken, expectedHmacSecret, expectedJwtSecret };
}

/**
 * Authenticates requests using either:
 * 1) HS256 Bearer JWT (merchant/frontend sessions)
 * 2) X-Service-Token or X-DukaanMitra-Signature HMAC-SHA256 + X-Actor-Id & X-Actor-Role
 *
 * Enforces valid 5-tier RBAC roles (super_admin, sales_rep, delivery_lead, finance, client)
 * and logs all 401/403 denials to PostgreSQL IntegrationAuditLog.
 */
export function authenticateRbacActor(options: RbacMiddlewareOptions) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const { expectedServiceToken, expectedHmacSecret, expectedJwtSecret } =
      resolveServiceCredentials(options);

    const authHeader = req.header('authorization')?.trim();
    const providedToken = req.header('x-service-token')?.trim();
    const providedSig = req.header('x-dukaanmitra-signature')?.trim();
    const headerActorId = req.header('x-actor-id')?.trim();
    const headerActorRole = req.header('x-actor-role')?.trim();
    const headerStoreId = req.header('x-store-id')?.trim();

    // Path 1: Bearer JWT
    if (authHeader && authHeader.startsWith('Bearer ')) {
      const token = authHeader.slice('Bearer '.length).trim();
      const merchant = expectedJwtSecret ? verifyMerchantToken(token, expectedJwtSecret) : null;
      if (!merchant) {
        await options.outboxService.recordAudit({
          actorId: headerActorId,
          actorRole: headerActorRole,
          action: 'rbac:auth',
          endpoint: req.originalUrl || req.path,
          outcome: 'DENIED',
          statusCode: 401,
          reason: 'Invalid or expired Bearer token',
        });
        res.status(401).json({ success: false, error: 'Unauthorized: invalid or expired token' });
        return;
      }

      const roleCandidate = merchant.role || headerActorRole || 'client';
      if (!isValidActorRole(roleCandidate)) {
        await options.outboxService.recordAudit({
          storeId: merchant.storeId || headerStoreId,
          actorId: merchant.merchantId,
          actorRole: roleCandidate,
          action: 'rbac:role_check',
          endpoint: req.originalUrl || req.path,
          outcome: 'DENIED',
          statusCode: 403,
          reason: `Invalid 5-tier RBAC role '${roleCandidate}'`,
        });
        res.status(403).json({
          success: false,
          error:
            'Forbidden: valid 5-tier RBAC role (super_admin, sales_rep, delivery_lead, finance, client) required',
        });
        return;
      }

      req.rbacActor = {
        id: merchant.merchantId,
        role: roleCandidate,
        storeId: merchant.storeId || headerStoreId,
        storeIds: merchant.storeIds,
        authMethod: 'jwt',
      };
      next();
      return;
    }

    // Path 2: Service token or HMAC signature
    const rawBody = getRawBodyString(req);
    const tokenValid = Boolean(expectedServiceToken && providedToken === expectedServiceToken);
    const sigValid = Boolean(
      expectedHmacSecret && verifyHmacSha256(rawBody, providedSig, expectedHmacSecret)
    );

    if (!tokenValid && !sigValid) {
      await options.outboxService.recordAudit({
        storeId: headerStoreId,
        actorId: headerActorId,
        actorRole: headerActorRole,
        action: 'rbac:auth',
        endpoint: req.originalUrl || req.path,
        outcome: 'DENIED',
        statusCode: 401,
        reason: 'Missing or invalid authentication credentials',
      });
      res.status(401).json({
        success: false,
        error: 'Unauthorized: valid Bearer JWT, X-Service-Token, or HMAC signature required',
      });
      return;
    }

    const bodyActor = req.body?.actor;
    const actorId =
      headerActorId || (typeof bodyActor?.id === 'string' ? bodyActor.id.trim() : undefined);
    const actorRole =
      headerActorRole || (typeof bodyActor?.role === 'string' ? bodyActor.role.trim() : undefined);

    if (!actorId || !actorRole || !isValidActorRole(actorRole)) {
      await options.outboxService.recordAudit({
        storeId: headerStoreId,
        actorId,
        actorRole,
        action: 'rbac:role_check',
        endpoint: req.originalUrl || req.path,
        outcome: 'DENIED',
        statusCode: 403,
        reason: `Missing or invalid 5-tier RBAC actor role '${actorRole || 'none'}'`,
      });
      res.status(403).json({
        success: false,
        error:
          'Forbidden: valid actor id and 5-tier RBAC role (super_admin, sales_rep, delivery_lead, finance, client) required',
      });
      return;
    }

    req.rbacActor = {
      id: actorId,
      role: actorRole,
      storeId: headerStoreId || (typeof bodyActor?.storeId === 'string' ? bodyActor.storeId.trim() : undefined),
      authMethod: sigValid ? 'hmac' : 'service_token',
    };
    next();
  };
}

/**
 * Enforces that the authenticated actor has one of the allowed 5-tier RBAC roles.
 * Logs HTTP 403 denials to IntegrationAuditLog in PostgreSQL.
 */
export function requireRbacRoles(
  outboxService: OutboxService,
  allowedRoles: readonly ActorRole[],
  actionName: string
) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const actor = req.rbacActor;
    if (!actor) {
      res.status(401).json({ success: false, error: 'Authentication required' });
      return;
    }

    if (!allowedRoles.includes(actor.role)) {
      const storeId = req.params?.storeId || req.body?.storeId || actor.storeId;
      await outboxService.recordAudit({
        storeId,
        actorId: actor.id,
        actorRole: actor.role,
        action: actionName,
        endpoint: req.originalUrl || req.path,
        outcome: 'DENIED',
        statusCode: 403,
        reason: `Role '${actor.role}' is not permitted for '${actionName}' (allowed: ${allowedRoles.join(', ')})`,
      });
      res.status(403).json({
        success: false,
        error: `Forbidden: role '${actor.role}' is not permitted for '${actionName}'`,
      });
      return;
    }

    next();
  };
}

/**
 * Enforces tenant `storeId` isolation on store-scoped routes.
 * - `super_admin` has platform-wide access.
 * - `finance` has cross-store access when `allowFinanceCrossStore` is true.
 * - All other roles (`sales_rep`, `delivery_lead`, `client`) must match either
 *   their token/header `storeId` or an active `StoreMembership` row in PostgreSQL.
 * Logs every 403 tenant violation to IntegrationAuditLog in PostgreSQL.
 */
export function requireTenantIsolation(
  prisma: PrismaClient,
  outboxService: OutboxService,
  options: {
    paramName?: string;
    allowFinanceCrossStore?: boolean;
  } = {}
) {
  const paramName = options.paramName || 'storeId';
  const allowFinanceCrossStore = options.allowFinanceCrossStore ?? false;

  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const actor = req.rbacActor;
    if (!actor) {
      res.status(401).json({ success: false, error: 'Authentication required' });
      return;
    }

    const targetStoreId =
      req.params?.[paramName] ||
      (typeof req.body?.storeId === 'string' ? req.body.storeId.trim() : undefined);

    if (!targetStoreId) {
      res.status(400).json({ success: false, error: `Missing tenant identifier '${paramName}'` });
      return;
    }

    if (actor.role === 'super_admin') {
      next();
      return;
    }

    if (allowFinanceCrossStore && actor.role === 'finance') {
      next();
      return;
    }

    const scopedStores = new Set<string>();
    if (actor.storeId) scopedStores.add(actor.storeId);
    if (actor.storeIds) {
      for (const sid of actor.storeIds) scopedStores.add(sid);
    }

    if (scopedStores.has(targetStoreId)) {
      next();
      return;
    }

    // Check StoreMembership table in PostgreSQL when actor isn't explicitly scoped to another store
    if (scopedStores.size === 0 && (prisma as any).storeMembership?.findUnique) {
      try {
        const membership = await (prisma as any).storeMembership.findUnique({
          where: {
            storeId_userId: {
              storeId: targetStoreId,
              userId: actor.id,
            },
          },
        });
        if (membership && membership.status === 'active') {
          next();
          return;
        }
      } catch {
        // Fall through to fail-closed 403
      }
    }

    await outboxService.recordAudit({
      storeId: targetStoreId,
      actorId: actor.id,
      actorRole: actor.role,
      action: 'tenant:isolation',
      endpoint: req.originalUrl || req.path,
      outcome: 'DENIED',
      statusCode: 403,
      reason: `Actor '${actor.id}' (role='${actor.role}') is not authorized for store '${targetStoreId}'`,
      metadata: {
        requestedStoreId: targetStoreId,
        actorStoreId: actor.storeId,
      },
    });
    res.status(403).json({
      success: false,
      error: `Forbidden: tenant isolation violation for store '${targetStoreId}'`,
    });
  };
}
