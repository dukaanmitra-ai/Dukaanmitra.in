import { Router, Request, Response } from 'express';
import { PrismaClient } from '@prisma/client';
import { z } from 'zod';
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  OutboxService,
} from '../../core/outbox/outbox.service';
import { APPROVER_ROLES } from '../../core/outbox/rbac';
import {
  StoreLockedError,
  SystemOfRecordService,
} from '../../core/services/sor.service';
import {
  authenticateRbacActor,
  requireRbacRoles,
  requireTenantIsolation,
} from '../middleware/rbac.middleware';

const OnboardStoreBodySchema = z.object({
  id: z.string().min(1).optional(),
  name: z.string().min(1).max(200),
  phone: z.string().min(5).max(30),
  ownerId: z.string().min(1).optional(),
  type: z.enum(['retail', 'services', 'hybrid']).optional(),
  address: z.string().max(500).optional(),
  gstin: z.string().max(30).optional(),
  mrr: z.number().nonnegative().optional(),
  templateKey: z.string().min(1).optional(),
  settings: z.record(z.unknown()).optional(),
});

const RecordLedgerBodySchema = z.object({
  customerPhone: z.string().min(3).max(30),
  customerName: z.string().max(200).optional(),
  entryType: z.enum(['credit', 'payment', 'sale']),
  amount: z.coerce.number().positive(),
  item: z.string().max(500).optional(),
  notes: z.string().max(1000).optional(),
  source: z.string().max(50).optional(),
  idempotencyKey: z.string().min(1).optional(),
  correlationId: z.string().min(1).optional(),
  metadata: z.record(z.unknown()).optional(),
});

const CreateProposalBodySchema = z.object({
  actionType: z.string().min(1).max(100),
  payload: z.record(z.unknown()),
  riskLevel: z.enum(['MEDIUM', 'HIGH', 'CRITICAL']).optional(),
  requiredRoles: z.array(z.string()).optional(),
  idempotencyKey: z.string().min(1).optional(),
  expiresInMinutes: z.number().int().positive().max(1440).optional(),
});

const ResolveProposalBodySchema = z.object({
  note: z.string().max(1000).optional(),
});

export interface SorRoutesOptions {
  serviceToken?: string;
  hmacSecret?: string;
  jwtSecret?: string;
}

export function createSorRoutes(
  prisma: PrismaClient,
  sorService: SystemOfRecordService,
  outboxService: OutboxService,
  options: SorRoutesOptions = {}
): Router {
  const router = Router();

  const authRbac = authenticateRbacActor({
    prisma,
    outboxService,
    serviceToken: options.serviceToken,
    hmacSecret: options.hmacSecret,
    jwtSecret: options.jwtSecret,
  });

  const storeIsolation = requireTenantIsolation(prisma, outboxService, {
    paramName: 'storeId',
    allowFinanceCrossStore: true,
  });

  // ─── Store onboarding & directory ──────────────────────────────────────────

  router.post(
    '/stores',
    authRbac,
    requireRbacRoles(outboxService, ['super_admin', 'sales_rep', 'client'], 'store:onboard'),
    async (req: Request, res: Response) => {
      try {
        const parsed = OnboardStoreBodySchema.parse(req.body);
        const store = await sorService.onboardStore(parsed, {
          id: req.rbacActor!.id,
          role: req.rbacActor!.role,
        });
        res.status(201).json({ success: true, store });
      } catch (err) {
        res.status(400).json({
          success: false,
          error: err instanceof Error ? err.message : 'Failed to onboard store',
        });
      }
    }
  );

  router.get(
    '/stores',
    authRbac,
    requireRbacRoles(outboxService, ['super_admin', 'finance', 'sales_rep'], 'store:list'),
    async (req: Request, res: Response) => {
      try {
        const cursor = typeof req.query.cursor === 'string' ? req.query.cursor : undefined;
        const limit = req.query.limit ? Number(req.query.limit) : 50;
        const search = typeof req.query.search === 'string' ? req.query.search : undefined;
        const page = await sorService.listStores({ cursor, limit, search });
        res.json({ success: true, ...page });
      } catch (err) {
        res.status(500).json({
          success: false,
          error: err instanceof Error ? err.message : 'Failed to list stores',
        });
      }
    }
  );

  router.get(
    '/stores/:storeId',
    authRbac,
    storeIsolation,
    async (req: Request, res: Response) => {
      try {
        const store = await sorService.getStore(req.params.storeId);
        res.json({ success: true, store });
      } catch (err) {
        if (err instanceof NotFoundError) {
          res.status(404).json({ success: false, error: err.message });
          return;
        }
        res.status(500).json({
          success: false,
          error: err instanceof Error ? err.message : 'Failed to fetch store',
        });
      }
    }
  );

  // ─── Khata ledger transactions & customer balances ────────────────────────

  router.get(
    '/stores/:storeId/ledger',
    authRbac,
    storeIsolation,
    async (req: Request, res: Response) => {
      try {
        const limit = req.query.limit ? Number(req.query.limit) : 50;
        const entries = await sorService.listLedgerEntries(req.params.storeId, limit);
        res.json({ success: true, entries });
      } catch (err) {
        res.status(500).json({
          success: false,
          error: err instanceof Error ? err.message : 'Failed to fetch ledger entries',
        });
      }
    }
  );

  router.post(
    '/stores/:storeId/ledger',
    authRbac,
    requireRbacRoles(outboxService, ['super_admin', 'finance', 'client'], 'ledger:write'),
    storeIsolation,
    async (req: Request, res: Response) => {
      try {
        const headerKey = req.header('idempotency-key')?.trim();
        const parsed = RecordLedgerBodySchema.parse({
          ...req.body,
          idempotencyKey: req.body?.idempotencyKey || headerKey,
        });
        const result = await sorService.recordLedgerEntry(
          {
            storeId: req.params.storeId,
            ...parsed,
          },
          {
            id: req.rbacActor!.id,
            role: req.rbacActor!.role,
          }
        );
        res.status(result.duplicate ? 200 : 201).json({
          success: true,
          duplicate: result.duplicate,
          entry: result.entry,
          customer: result.customer,
        });
      } catch (err) {
        if (err instanceof StoreLockedError) {
          res.status(403).json({ success: false, error: err.message });
          return;
        }
        if (err instanceof NotFoundError) {
          res.status(404).json({ success: false, error: err.message });
          return;
        }
        res.status(400).json({
          success: false,
          error: err instanceof Error ? err.message : 'Failed to record ledger entry',
        });
      }
    }
  );

  router.get(
    '/stores/:storeId/customers',
    authRbac,
    storeIsolation,
    async (req: Request, res: Response) => {
      try {
        const minBalance =
          req.query.minBalance !== undefined ? Number(req.query.minBalance) : undefined;
        const limit = req.query.limit ? Number(req.query.limit) : 50;
        const customers = await sorService.listStoreCustomers(req.params.storeId, {
          minBalance: Number.isFinite(minBalance) ? minBalance : undefined,
          limit,
        });
        res.json({ success: true, customers });
      } catch (err) {
        res.status(500).json({
          success: false,
          error: err instanceof Error ? err.message : 'Failed to fetch customers',
        });
      }
    }
  );

  // ─── Approval proposals queue ─────────────────────────────────────────────

  router.post(
    '/stores/:storeId/proposals',
    authRbac,
    requireRbacRoles(
      outboxService,
      ['super_admin', 'finance', 'sales_rep', 'delivery_lead', 'client'],
      'proposal:create'
    ),
    storeIsolation,
    async (req: Request, res: Response) => {
      try {
        const headerKey = req.header('idempotency-key')?.trim();
        const parsed = CreateProposalBodySchema.parse({
          ...req.body,
          idempotencyKey: req.body?.idempotencyKey || headerKey,
        });
        const result = await sorService.createProposal(
          {
            storeId: req.params.storeId,
            ...parsed,
          },
          {
            id: req.rbacActor!.id,
            role: req.rbacActor!.role,
          }
        );
        res.status(result.duplicate ? 200 : 201).json({
          success: true,
          ...result,
        });
      } catch (err) {
        if (err instanceof StoreLockedError) {
          res.status(403).json({ success: false, error: err.message });
          return;
        }
        if (err instanceof NotFoundError) {
          res.status(404).json({ success: false, error: err.message });
          return;
        }
        res.status(400).json({
          success: false,
          error: err instanceof Error ? err.message : 'Failed to create approval proposal',
        });
      }
    }
  );

  router.get(
    '/stores/:storeId/proposals',
    authRbac,
    storeIsolation,
    async (req: Request, res: Response) => {
      try {
        const status = typeof req.query.status === 'string' ? req.query.status : undefined;
        const proposals = await sorService.listProposals({
          storeId: req.params.storeId,
          status,
        });
        res.json({ success: true, proposals });
      } catch (err) {
        res.status(500).json({
          success: false,
          error: err instanceof Error ? err.message : 'Failed to fetch proposals',
        });
      }
    }
  );

  router.get(
    '/proposals',
    authRbac,
    requireRbacRoles(outboxService, APPROVER_ROLES, 'proposal:list_all'),
    async (req: Request, res: Response) => {
      try {
        const status = typeof req.query.status === 'string' ? req.query.status : undefined;
        const storeId = typeof req.query.storeId === 'string' ? req.query.storeId : undefined;
        const proposals = await sorService.listProposals({ storeId, status });
        res.json({ success: true, proposals });
      } catch (err) {
        res.status(500).json({
          success: false,
          error: err instanceof Error ? err.message : 'Failed to fetch proposals',
        });
      }
    }
  );

  const handleResolveProposal = (decision: 'APPROVED' | 'REJECTED') => {
    return async (req: Request, res: Response) => {
      try {
        const parsed = ResolveProposalBodySchema.parse(req.body || {});
        const result = await sorService.resolveProposal(
          req.params.id,
          decision,
          {
            id: req.rbacActor!.id,
            role: req.rbacActor!.role,
          },
          parsed.note
        );
        res.json({ success: true, ...result });
      } catch (err) {
        if (err instanceof ForbiddenError) {
          await outboxService.recordAudit({
            actorId: req.rbacActor?.id,
            actorRole: req.rbacActor?.role,
            action: `proposal:${decision.toLowerCase()}`,
            endpoint: req.originalUrl || req.path,
            outcome: 'DENIED',
            statusCode: 403,
            reason: err.message,
          });
          res.status(403).json({ success: false, error: err.message });
          return;
        }
        if (err instanceof NotFoundError) {
          res.status(404).json({ success: false, error: err.message });
          return;
        }
        if (err instanceof ConflictError) {
          res.status(409).json({ success: false, error: err.message });
          return;
        }
        res.status(400).json({
          success: false,
          error: err instanceof Error ? err.message : 'Failed to resolve proposal',
        });
      }
    };
  };

  router.post(
    '/proposals/:id/approve',
    authRbac,
    requireRbacRoles(outboxService, APPROVER_ROLES, 'proposal:approve'),
    handleResolveProposal('APPROVED')
  );

  router.post(
    '/proposals/:id/reject',
    authRbac,
    requireRbacRoles(outboxService, APPROVER_ROLES, 'proposal:reject'),
    handleResolveProposal('REJECTED')
  );

  // ─── Unified MRR & Platform Revenue Summary ───────────────────────────────

  router.get(
    '/analytics/mrr',
    authRbac,
    requireRbacRoles(outboxService, ['super_admin', 'finance'], 'analytics:mrr'),
    async (_req: Request, res: Response) => {
      try {
        const summary = await sorService.getMrrSummary();
        res.json({ success: true, summary });
      } catch (err) {
        res.status(500).json({
          success: false,
          error: err instanceof Error ? err.message : 'Failed to compute MRR summary',
        });
      }
    }
  );

  return router;
}
