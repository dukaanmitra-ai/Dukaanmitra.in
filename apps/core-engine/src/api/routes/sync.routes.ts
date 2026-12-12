import { Router, Request, Response } from 'express';
import { PrismaClient } from '@prisma/client';
import { z } from 'zod';
import { OutboxService } from '../../core/outbox/outbox.service';
import { SystemOfRecordService } from '../../core/services/sor.service';
import {
  authenticateRbacActor,
  requireRbacRoles,
  requireTenantIsolation,
} from '../middleware/rbac.middleware';

const BatchLedgerSyncSchema = z.object({
  storeId: z.string().min(1),
  entries: z
    .array(
      z.object({
        customerPhone: z.string().min(3),
        customerName: z.string().optional(),
        entryType: z.enum(['credit', 'payment', 'sale']),
        amount: z.coerce.number().positive(),
        item: z.string().optional(),
        notes: z.string().optional(),
        source: z.string().optional(),
        idempotencyKey: z.string().min(1),
      })
    )
    .max(200),
});

export interface SyncRoutesOptions {
  serviceToken?: string;
  hmacSecret?: string;
  jwtSecret?: string;
}

/**
 * Role-checked synchronization routes for cross-surface convergence
 * (mobile offline sync, storefront snapshot sync, and batch ledger ingest).
 */
export function createSyncRoutes(
  prisma: PrismaClient,
  sorService: SystemOfRecordService,
  outboxService: OutboxService,
  options: SyncRoutesOptions = {}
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

  router.get(
    '/stores/:storeId/snapshot',
    authRbac,
    requireRbacRoles(
      outboxService,
      ['super_admin', 'finance', 'sales_rep', 'delivery_lead', 'client'],
      'sync:snapshot'
    ),
    storeIsolation,
    async (req: Request, res: Response) => {
      try {
        const storeId = req.params.storeId;
        const [store, entries, customers, proposals] = await Promise.all([
          sorService.getStore(storeId),
          sorService.listLedgerEntries(storeId, 50),
          sorService.listStoreCustomers(storeId, { limit: 50 }),
          sorService.listProposals({ storeId, status: 'PENDING' }),
        ]);

        res.json({
          success: true,
          syncedAt: new Date().toISOString(),
          store,
          entries,
          customers,
          pendingProposals: proposals,
        });
      } catch (err) {
        res.status(404).json({
          success: false,
          error: err instanceof Error ? err.message : 'Store sync snapshot failed',
        });
      }
    }
  );

  router.post(
    '/ledger/batch',
    authRbac,
    requireRbacRoles(outboxService, ['super_admin', 'finance', 'client'], 'sync:ledger_batch'),
    storeIsolation,
    async (req: Request, res: Response) => {
      try {
        const parsed = BatchLedgerSyncSchema.parse(req.body);
        const results = [];
        for (const item of parsed.entries) {
          const result = await sorService.recordLedgerEntry(
            {
              storeId: parsed.storeId,
              ...item,
              source: item.source || 'SYNC',
            },
            {
              id: req.rbacActor!.id,
              role: req.rbacActor!.role,
            }
          );
          results.push({
            idempotencyKey: item.idempotencyKey,
            entryId: result.entry.id,
            duplicate: result.duplicate,
          });
        }
        res.status(200).json({
          success: true,
          processed: results.length,
          results,
        });
      } catch (err) {
        res.status(400).json({
          success: false,
          error: err instanceof Error ? err.message : 'Batch ledger sync failed',
        });
      }
    }
  );

  return router;
}
