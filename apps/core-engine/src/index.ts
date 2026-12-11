import express from 'express';
import { PrismaClient } from '@prisma/client';
import dotenv from 'dotenv';
import path from 'path';

import { EventStore } from './core/events/event-store';
import { EventRouter } from './core/events/event-router';
import { BillParserAgent } from './core/agents/bill-parser.agent';
import { CustomerIntelligenceAgent } from './core/agents/customer-intelligence.agent';
import { ReplyGeneratorAgent } from './core/agents/reply-generator.agent';
import { InventoryAgent } from './core/agents/inventory.agent';
import { OnboardingAgent } from './core/agents/onboarding.agent';
import { VoiceAgent } from './core/agents/voice.agent';
import { OcrAgent } from './core/agents/ocr.agent';
import { VisionAgent } from './core/agents/vision.agent';
import { KnowledgeAgent } from './core/agents/knowledge.agent';
import { WhatsAppWebhookHandler } from './channels/whatsapp/webhook.handler';
import { WhatsAppSender } from './channels/whatsapp/sender';
import { createWhatsAppRoutes } from './api/routes/whatsapp.routes';
import { createAppRoutes } from './api/routes/app.routes';
import { createOndcRoutes } from './api/routes/ondc.routes';
import { createSyncRoutes } from './api/routes/sync.routes';
import { createBaazarSyncRoutes } from './api/routes/baazarsync.routes';
import { createIntegrationRoutes } from './api/routes/integration.routes';
import { createLedgerRoutes } from './api/routes/ledger.routes';
import { BaazarSyncClient } from './core/integration/baazarsync.client';
import { SyncService } from './core/integration/sync.service';
import { LedgerService } from './core/services/ledger.service';
import { ParityService } from './core/services/parity.service';
import {
  createRequireAuth,
  FINANCIAL_SIGNOFF_ROLES,
  RBAC_ROLES,
  requireRoles,
  TokenVerifier,
} from './api/middleware/auth.middleware';

dotenv.config();

export interface CoreAppOptions {
  prisma?: PrismaClient;
  redisUrl?: string;
  queueMode?: 'redis' | 'memory';
  tokenVerifier?: TokenVerifier;
  baazarSyncBaseUrl?: string;
}

export function createCoreApp(options: CoreAppOptions = {}) {
  const app = express();

  app.use((req, res, next) => {
    res.header('Access-Control-Allow-Origin', process.env.CORS_ORIGIN || '*');
    res.header(
      'Access-Control-Allow-Headers',
      'Origin, X-Requested-With, Content-Type, Accept, Authorization, Idempotency-Key, X-Idempotency-Key'
    );
    res.header('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
    if (req.method === 'OPTIONS') {
      res.sendStatus(204);
      return;
    }
    next();
  });

  app.use(express.json());
  app.use(express.static(path.join(__dirname, '../public')));

  const prisma = options.prisma ?? new PrismaClient();
  const eventStore = new EventStore(prisma);
  const redisUrl = options.redisUrl ?? process.env.REDIS_URL ?? 'redis://localhost:6379';
  const eventRouter = new EventRouter(eventStore, redisUrl, options.queueMode);

  // ─── Agent manager ──────────────────────────────────────────
  const billParserAgent = new BillParserAgent(prisma, eventRouter);
  const customerIntelligenceAgent = new CustomerIntelligenceAgent(prisma, eventRouter);
  const replyGeneratorAgent = new ReplyGeneratorAgent(prisma, eventRouter);
  const inventoryAgent = new InventoryAgent(prisma, eventRouter);
  const onboardingAgent = new OnboardingAgent(prisma, eventRouter);
  const knowledgeAgent = new KnowledgeAgent(prisma, eventRouter);

  const sttProvider = null;
  const ocrProvider = null;
  const detectorProvider = null;
  const voiceAgent = new VoiceAgent(prisma, eventRouter, sttProvider);
  const ocrAgent = new OcrAgent(prisma, eventRouter, ocrProvider);
  const visionAgent = new VisionAgent(prisma, eventRouter, detectorProvider);

  const whatsappSender = new WhatsAppSender(
    prisma,
    eventStore,
    process.env.WHATSAPP_API_URL || 'https://graph.facebook.com/v18.0',
    process.env.WHATSAPP_ACCESS_TOKEN || '',
    process.env.WHATSAPP_PHONE_NUMBER_ID || ''
  );

  const webhookHandler = new WhatsAppWebhookHandler(
    prisma,
    eventRouter,
    process.env.WHATSAPP_VERIFY_TOKEN || 'default_verify_token'
  );

  const baazarSyncClient = new BaazarSyncClient({
    baseUrl: options.baazarSyncBaseUrl || process.env.BAAZARSYNC_URL || 'http://localhost:4000',
    apiKey: process.env.BAAZARSYNC_API_KEY,
    bearerToken: process.env.BAAZARSYNC_TOKEN,
  });
  const syncService = new SyncService(prisma, baazarSyncClient);
  const ledgerService = new LedgerService(prisma, eventRouter);
  const parityService = new ParityService(ledgerService);

  const auth = createRequireAuth(options.tokenVerifier);

  const billParserQueue = eventRouter.getQueue('bill_parser');
  if (billParserQueue) {
    billParserQueue.process(async (job) => {
      await billParserAgent.process(job);
    });
  }

  const customerIntelligenceQueue = eventRouter.getQueue('customer_intelligence');
  if (customerIntelligenceQueue) {
    customerIntelligenceQueue.process(async (job) => {
      await customerIntelligenceAgent.process(job);
    });
  }

  const replyGeneratorQueue = eventRouter.getQueue('reply_generator');
  if (replyGeneratorQueue) {
    replyGeneratorQueue.process(async (job) => {
      await replyGeneratorAgent.process(job);
    });
  }

  const whatsappSenderQueue = eventRouter.getQueue('whatsapp_sender');
  if (whatsappSenderQueue) {
    whatsappSenderQueue.process(async (job) => {
      await whatsappSender.process(job);
    });
  }

  const voiceQueue = eventRouter.getQueue('voice_agent');
  if (voiceQueue) {
    voiceQueue.process(async (job) => { await voiceAgent.process(job); });
  }

  const ocrQueue = eventRouter.getQueue('ocr_agent');
  if (ocrQueue) {
    ocrQueue.process(async (job) => { await ocrAgent.process(job); });
  }

  const visionQueue = eventRouter.getQueue('vision_agent');
  if (visionQueue) {
    visionQueue.process(async (job) => { await visionAgent.process(job); });
  }

  const inventoryQueue = eventRouter.getQueue('inventory_agent');
  if (inventoryQueue) {
    inventoryQueue.process(async (job) => { await inventoryAgent.process(job); });
  }

  const onboardingQueue = eventRouter.getQueue('onboarding_agent');
  if (onboardingQueue) {
    onboardingQueue.process(async (job) => { await onboardingAgent.process(job); });
  }

  const knowledgeQueue = eventRouter.getQueue('knowledge_agent');
  if (knowledgeQueue) {
    knowledgeQueue.process(async (job) => { await knowledgeAgent.process(job); });
  }

  const ledgerWorkflowQueue = eventRouter.getQueue('ledger_workflow');
  if (ledgerWorkflowQueue) {
    ledgerWorkflowQueue.process(async (job) => {
      if (job.data.id) {
        await eventStore.updateStatus(job.data.id, 'COMPLETED' as any);
      }
    });
  }

  app.use('/whatsapp', createWhatsAppRoutes(webhookHandler, prisma, eventRouter));
  app.use('/api/ledger', createLedgerRoutes(ledgerService, parityService, options.tokenVerifier));
  app.use('/api', createAppRoutes(eventRouter, prisma));
  app.use('/ondc', createOndcRoutes(prisma, eventRouter));

  // Mounted authenticated sync, BaazarSync, and inbound integration routes
  app.use(
    '/sync',
    auth,
    requireRoles(...FINANCIAL_SIGNOFF_ROLES, 'delivery_lead'),
    createSyncRoutes(syncService)
  );
  app.use(
    '/baazarsync',
    auth,
    requireRoles(...RBAC_ROLES),
    createBaazarSyncRoutes(baazarSyncClient)
  );
  app.use(
    '/integration',
    auth,
    requireRoles(...RBAC_ROLES),
    createIntegrationRoutes(eventRouter)
  );

  app.get('/api/info', (_req, res) => {
    res.json({
      name: 'DukaanMitra',
      version: '1.0.0',
      queueMode: eventRouter.getQueueMode(),
      description: 'Event-driven AI business manager and canonical ledger hub for every business type.',
    });
  });

  return { app, eventRouter, eventStore, prisma, ledgerService, parityService, syncService };
}

const PORT = process.env.PORT || 3000;

if (require.main === module) {
  const { app, eventRouter, prisma } = createCoreApp();

  eventRouter
    .recoverPendingEvents()
    .then((recovered) => {
      if (recovered > 0) {
        console.log(`♻️ Recovered ${recovered} pending/in-flight event(s) from durable store`);
      }
    })
    .catch((err) => {
      console.warn('Event recovery notice:', err instanceof Error ? err.message : err);
    });

  const server = app.listen(PORT, () => {
    console.log(`🚀 DukaanMitra server running on port ${PORT} (queueMode=${eventRouter.getQueueMode()})`);
    console.log(`📱 Web UI: http://localhost:${PORT}`);
    console.log(`📱 WhatsApp webhook: http://localhost:${PORT}/whatsapp/webhook`);
    console.log(`🔌 API endpoint: http://localhost:${PORT}/api`);
    console.log(`📒 Canonical Ledger Hub: http://localhost:${PORT}/api/ledger`);
    console.log(`🔄 Sync & Integration: http://localhost:${PORT}/sync | /baazarsync | /integration`);
  });

  process.on('SIGTERM', async () => {
    console.log('Shutting down gracefully...');
    server.close(async () => {
      await eventRouter.close();
      await prisma.$disconnect();
      process.exit(0);
    });
  });
}
