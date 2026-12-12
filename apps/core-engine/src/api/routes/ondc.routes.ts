import { Router, Request, Response } from 'express';
import { PrismaClient } from '@prisma/client';
import { z } from 'zod';
import { EventRouter } from '../../core/events/event-router';
import { OndcService } from '../../core/integration/ondc.service';
import { AuthenticatedRequest, requireRoles } from '../../core/auth/rbac';
import { requireMerchantAuth, requireStoreOwnership } from '../middleware/auth.middleware';
import { verifyBecknSignature } from '../middleware/webhook.middleware';

const StatusUpdateBodySchema = z.object({
  orderId: z.string().min(1).optional(),
  state: z.enum(['Accepted', 'In-Transit', 'Completed', 'Cancelled']).optional(),
  fulfillmentCode: z.string().min(1),
  fulfillmentDesc: z.string().optional(),
  agent: z
    .object({
      name: z.string().optional(),
      phone: z.string().optional(),
    })
    .optional(),
  gps: z.string().optional(),
  paymentStatus: z.enum(['PAID', 'NOT-PAID']).optional(),
  codSettlement: z.boolean().optional(),
});

export function createOndcRoutes(prisma: PrismaClient, eventRouter?: EventRouter): Router {
  const router = Router();
  const ondcService = new OndcService(prisma, eventRouter);
  const becknAuth = verifyBecknSignature();
  const merchantAuth = requireMerchantAuth();
  const storeOwnership = requireStoreOwnership(prisma, 'storeId');

  // 1. ONDC Protocol Discovery
  router.post('/search', becknAuth, async (req: Request, res: Response) => {
    try {
      const response = await ondcService.handleSearch(req.body);
      res.status(200).json(response);
    } catch (err: any) {
      res.status(400).json({ error: err.message || 'Error processing search' });
    }
  });

  // 2. ONDC Selection & Quote
  router.post('/select', becknAuth, (req: Request, res: Response) => {
    try {
      const response = ondcService.handleSelect(req.body);
      res.status(200).json(response);
    } catch (err: any) {
      res.status(400).json({ error: err.message || 'Error processing select' });
    }
  });

  // 3. ONDC Order Initialization
  router.post('/init', becknAuth, (req: Request, res: Response) => {
    try {
      const response = ondcService.handleInit(req.body);
      res.status(200).json(response);
    } catch (err: any) {
      res.status(400).json({ error: err.message || 'Error processing init' });
    }
  });

  // 4. ONDC Order Confirmation
  router.post('/confirm', becknAuth, async (req: Request, res: Response) => {
    try {
      const response = await ondcService.handleConfirm(req.body);
      res.status(200).json(response);
    } catch (err: any) {
      res.status(400).json({ error: err.message || 'Error processing confirm' });
    }
  });

  // 5. ONDC Order Status (reads live persisted fulfillment state)
  router.post('/status', becknAuth, async (req: Request, res: Response) => {
    try {
      const { context, message } = req.body;
      const orderId = message?.order_id;
      if (!orderId) {
        return res.status(400).json({ error: 'message.order_id is required' });
      }
      const response = await ondcService.handleStatus(context, orderId);
      res.status(200).json(response);
    } catch (err: any) {
      const statusCode = err?.statusCode || 400;
      res.status(statusCode).json({ error: err.message || 'Error processing status' });
    }
  });

  // 5b. RBAC-protected delivery status transition (delivery_lead & super_admin only)
  const handleStatusTransition = async (req: AuthenticatedRequest, res: Response) => {
    try {
      const parsed = StatusUpdateBodySchema.parse(req.body);
      const orderId = req.params.orderId || parsed.orderId;
      if (!orderId) {
        return res.status(400).json({ success: false, error: 'orderId is required' });
      }

      const updated = await ondcService.updateDeliveryStatus(
        orderId,
        parsed,
        req.actorRole!,
        req.actorId || req.actorRole!
      );

      res.status(200).json({
        success: true,
        order: {
          id: updated.orderId,
          state: updated.orderState,
          fulfillmentCode: updated.fulfillmentCode,
          fulfillmentDesc: updated.fulfillmentDesc,
          agent:
            updated.agentName || updated.agentPhone
              ? { name: updated.agentName, phone: updated.agentPhone }
              : undefined,
          gps: updated.gps,
          paymentType: updated.paymentType,
          paymentStatus: updated.paymentStatus,
          updatedAt: updated.updatedAt.toISOString(),
        },
      });
    } catch (err: any) {
      const statusCode = err?.statusCode || 400;
      res.status(statusCode).json({ success: false, error: err.message || 'Error updating delivery status' });
    }
  };

  router.patch(
    '/orders/:orderId/status',
    requireRoles('delivery_lead', 'super_admin'),
    handleStatusTransition
  );

  router.post(
    '/status/update',
    requireRoles('delivery_lead', 'super_admin'),
    handleStatusTransition
  );

  // 6. ONDC Order Cancellation
  router.post('/cancel', becknAuth, async (req: Request, res: Response) => {
    try {
      const { context, message } = req.body;
      const orderId = message?.order_id || 'ONDC-DEFAULT';
      const reasonCode = message?.cancellation_reason_id || '001';
      const response = await ondcService.handleCancel(context, orderId, reasonCode);
      res.status(200).json(response);
    } catch (err: any) {
      res.status(400).json({ error: err.message || 'Error processing cancel' });
    }
  });

  // 7. Store Catalog Synchronization
  router.post('/catalog/:storeId/sync', merchantAuth, storeOwnership, async (req: Request, res: Response) => {
    try {
      const syncResult = await ondcService.syncCatalog(req.params.storeId);
      res.status(200).json(syncResult);
    } catch (err: any) {
      res.status(400).json({ error: err.message || 'Error syncing catalog' });
    }
  });

  // 8. ONDC Health & Compliance Verification
  router.get('/health', (_req: Request, res: Response) => {
    res.status(200).json({
      status: 'active',
      network: 'ONDC Bharat Retail',
      protocol: 'Beckn v1.2.0',
      bpp_id: 'bpp.dukaanmitra.in',
      endpoints: ['search', 'select', 'init', 'confirm', 'status', 'cancel'],
      timestamp: new Date().toISOString(),
    });
  });

  return router;
}
