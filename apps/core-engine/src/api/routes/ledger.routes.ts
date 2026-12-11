import { Router, Response } from 'express';
import { LedgerService, LedgerEntryType } from '../../core/services/ledger.service';
import { ParityService, LegacyBalanceRecord } from '../../core/services/parity.service';
import {
  AuthenticatedRequest,
  FINANCIAL_SIGNOFF_ROLES,
  RBAC_ROLES,
  requireIdempotencyKey,
  requireRoles,
  requireStoreScope,
  TokenVerifier,
  createRequireAuth,
} from '../middleware/auth.middleware';

export function createLedgerRoutes(
  ledgerService: LedgerService,
  parityService: ParityService,
  tokenVerifier?: TokenVerifier
): Router {
  const router = Router();
  const auth = createRequireAuth(tokenVerifier);

  router.use(auth);

  // GET /api/ledger/:storeId — canonical read snapshot for all surfaces
  router.get(
    '/:storeId',
    requireRoles(...RBAC_ROLES),
    requireStoreScope('storeId'),
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const snapshot = await ledgerService.getStoreSnapshot(req.params.storeId);
        res.json({ success: true, ...snapshot });
      } catch (error) {
        res.status(500).json({
          success: false,
          error: error instanceof Error ? error.message : 'Failed to load canonical ledger',
        });
      }
    }
  );

  // POST /api/ledger/:storeId/entries — idempotent canonical ledger write with financial sign-off
  router.post(
    '/:storeId/entries',
    requireRoles(...RBAC_ROLES),
    requireStoreScope('storeId'),
    requireIdempotencyKey,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const {
          customerPhone,
          customerName,
          type,
          amount,
          items,
          note,
          source,
          approvalId,
          metadata,
        } = req.body;

        const validTypes: LedgerEntryType[] = ['sale', 'udhaar', 'credit', 'payment', 'adjustment'];
        if (!validTypes.includes(type)) {
          res.status(400).json({
            success: false,
            error: `Invalid ledger entry type "${type}". Must be one of: ${validTypes.join(', ')}`,
          });
          return;
        }

        const result = await ledgerService.commitLedgerEntry(req.actor!, {
          storeId: req.params.storeId,
          idempotencyKey: req.idempotencyKey!,
          customerPhone,
          customerName,
          type,
          amount: Number(amount),
          items,
          note,
          source,
          approvalId,
          metadata,
        });

        res.status(result.deduplicated ? 200 : 201).json({
          success: true,
          deduplicated: result.deduplicated,
          entry: result.entry,
        });
      } catch (error) {
        const msg = error instanceof Error ? error.message : 'Failed to commit ledger entry';
        const status = msg.startsWith('Forbidden:') ? 403 : 400;
        res.status(status).json({ success: false, error: msg });
      }
    }
  );

  // GET /api/ledger/:storeId/approvals — list recorded durable approvals
  router.get(
    '/:storeId/approvals',
    requireRoles(...RBAC_ROLES),
    requireStoreScope('storeId'),
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const snapshot = await ledgerService.getStoreSnapshot(req.params.storeId);
        res.json({ success: true, approvals: snapshot.approvals });
      } catch (error) {
        res.status(500).json({
          success: false,
          error: error instanceof Error ? error.message : 'Failed to load approvals',
        });
      }
    }
  );

  // POST /api/ledger/:storeId/approvals — record reviewer identity, role, timestamp, outcome
  router.post(
    '/:storeId/approvals',
    requireRoles(...FINANCIAL_SIGNOFF_ROLES),
    requireStoreScope('storeId'),
    requireIdempotencyKey,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const {
          actionType = 'ALERT_ACTION',
          targetId,
          title,
          description,
          outcome = 'APPROVED',
          payload,
          ledgerMutation,
        } = req.body;

        if (!title) {
          res.status(400).json({ success: false, error: 'Approval title is required' });
          return;
        }

        const result = await ledgerService.recordApproval(req.actor!, {
          storeId: req.params.storeId,
          idempotencyKey: req.idempotencyKey!,
          actionType,
          targetId,
          title,
          description,
          outcome,
          payload,
          ledgerMutation,
        });

        res.status(result.deduplicated ? 200 : 201).json({
          success: true,
          deduplicated: result.deduplicated,
          approval: result.approval,
          ledgerEntry: result.ledgerEntry ?? null,
        });
      } catch (error) {
        const msg = error instanceof Error ? error.message : 'Failed to record approval';
        const status = msg.startsWith('Forbidden:') ? 403 : 400;
        res.status(status).json({ success: false, error: msg });
      }
    }
  );

  // POST /api/ledger/:storeId/replay — idempotent batch replay for Android offline queue
  router.post(
    '/:storeId/replay',
    requireRoles(...RBAC_ROLES),
    requireStoreScope('storeId'),
    async (req: AuthenticatedRequest, res: Response) => {
      const mutations = Array.isArray(req.body?.mutations) ? req.body.mutations : [];
      if (mutations.length === 0) {
        res.status(400).json({ success: false, error: 'mutations array must be non-empty' });
        return;
      }

      const results: Array<{
        idempotencyKey: string;
        success: boolean;
        deduplicated?: boolean;
        entryId?: string;
        error?: string;
      }> = [];

      for (const m of mutations) {
        const key = String(m?.idempotencyKey || '').trim();
        if (!key) {
          results.push({
            idempotencyKey: '',
            success: false,
            error: 'Missing idempotencyKey',
          });
          continue;
        }
        try {
          const committed = await ledgerService.commitLedgerEntry(req.actor!, {
            storeId: req.params.storeId,
            idempotencyKey: key,
            customerPhone: m.customerPhone,
            customerName: m.customerName,
            type: m.type || 'sale',
            amount: Number(m.amount),
            items: m.items,
            note: m.note,
            source: m.source || 'ANDROID',
            approvalId: m.approvalId,
            metadata: m.metadata,
          });
          results.push({
            idempotencyKey: key,
            success: true,
            deduplicated: committed.deduplicated,
            entryId: committed.entry.id,
          });
        } catch (error) {
          results.push({
            idempotencyKey: key,
            success: false,
            error: error instanceof Error ? error.message : 'Replay failed',
          });
        }
      }

      const allSucceeded = results.every((r) => r.success);
      res.status(allSucceeded ? 200 : 207).json({
        success: allSucceeded,
        replayed: results.length,
        results,
      });
    }
  );

  // POST /api/ledger/parity-check — automated cross-store parity verification
  router.post(
    '/parity-check',
    requireRoles(...FINANCIAL_SIGNOFF_ROLES),
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const records = (req.body?.records || []) as LegacyBalanceRecord[];
        const tolerance = typeof req.body?.tolerance === 'number' ? req.body.tolerance : 0.01;
        const report = await parityService.checkBalanceParity(records, tolerance);
        res.status(report.isParityAchieved ? 200 : 409).json({
          success: report.isParityAchieved,
          ...report,
        });
      } catch (error) {
        res.status(400).json({
          success: false,
          error: error instanceof Error ? error.message : 'Parity check failed',
        });
      }
    }
  );

  return router;
}
