import express from 'express';
import { PrismaClient } from '@prisma/client';
import dotenv from 'dotenv';
import path from 'path';

import { EventStore } from './core/events/event-store';
import { EventRouter } from './core/events/event-router';
import { validateRuntimeConfig } from './core/config/runtime-config';
import { OutboxService } from './core/outbox/outbox.service';
import { OutboxWorker } from './core/outbox/outbox-worker';
import { BillParserAgent } from './core/agents/bill-parser.agent';
import { CustomerIntelligenceAgent } from './core/agents/customer-intelligence.agent';
import { ReplyGeneratorAgent } from './core/agents/reply-generator.agent';
import { InventoryAgent } from './core/agents/inventory.agent';
import { OnboardingAgent } from './core/agents/onboarding.agent';
import { VoiceAgent } from './core/agents/voice.agent';
import { OcrAgent } from './core/agents/ocr.agent';
import { VisionAgent } from './core/agents/vision.agent';
import { KnowledgeAgent } from './core/agents/knowledge.agent';
import { createMediaProviders } from './core/providers/media-providers';
import { WhatsAppWebhookHandler } from './channels/whatsapp/webhook.handler';
import { WhatsAppSender } from './channels/whatsapp/sender';
import { createWhatsAppRoutes } from './api/routes/whatsapp.routes';
import { createAppRoutes } from './api/routes/app.routes';
import { createOndcRoutes } from './api/routes/ondc.routes';
import {
  createFirebaseIntegrationRoutes,
  createIntegrationRoutes,
} from './api/routes/integration.routes';
import { createLedgerRoutes } from './api/routes/ledger.routes';
import { LedgerService } from './core/services/ledger.service';
import { ParityService } from './core/services/parity.service';
import {
  createRequireAuth,
  RBAC_ROLES,
  requireRoles,
  TokenVerifier,
} from './api/middleware/auth.middleware';

dotenv.config();

export interface CoreAppOptions {
  prisma?: PrismaClient;
  redisUrl?: string;
  queueMode?: 'redis' | 'postgres' | 'memory';
  allowMemoryStore?: boolean;
  allowMemoryQueue?: boolean;
  tokenVerifier?: TokenVerifier;
}

export function createCoreApp(options: CoreAppOptions = {}) {
  const app = express();

  app.use((req, res, next) => {
    res.header('Access-Control-Allow-Origin', process.env.CORS_ORIGIN || '*');
    res.header(
      'Access-Control-Allow-Headers',
      'Origin, X-Requested-With, Content-Type, Accept, Authorization, Idempotency-Key, X-Idempotency-Key, X-Service-Token, X-DukaanMitra-Signature, X-Actor-Id, X-Actor-Role'
    );
    res.header('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
    if (req.method === 'OPTIONS') {
      res.sendStatus(204);
      return;
    }
    next();
  });

  app.use(
    express.json({
      limit: '2mb',
      verify: (req, _res, buf) => {
        (req as express.Request).rawBody = buf;
      },
    })
  );
  app.use(express.static(path.join(__dirname, '../public')));

  const prisma = options.prisma ?? new PrismaClient();
  const useMemoryQueue = options.allowMemoryQueue ?? options.queueMode === 'memory';
  const eventStore = new EventStore(prisma, {
    allowMemory: options.allowMemoryStore,
  });
  const redisUrl =
    options.redisUrl ??
    (useMemoryQueue ? 'memory' : process.env.REDIS_URL || undefined);
  const eventRouter = new EventRouter(eventStore, redisUrl, {
    allowMemoryQueue: useMemoryQueue,
    queueMode: options.queueMode,
  });
  const outboxService = new OutboxService(prisma);
  const outboxWorker = new OutboxWorker(prisma);

  // ─── Agent manager ──────────────────────────────────────────
  const billParserAgent = new BillParserAgent(prisma, eventRouter);
  const customerIntelligenceAgent = new CustomerIntelligenceAgent(prisma, eventRouter);
  const replyGeneratorAgent = new ReplyGeneratorAgent(prisma, eventRouter);
  const inventoryAgent = new InventoryAgent(prisma, eventRouter);
  const onboardingAgent = new OnboardingAgent(prisma, eventRouter);
  const knowledgeAgent = new KnowledgeAgent(prisma, eventRouter);

  // Multi-modal providers are environment-driven adapters; null = "not configured yet".
  const { sttProvider, ocrProvider } = createMediaProviders();
  const detectorProvider = null as ConstructorParameters<typeof VisionAgent>[2];
  const voiceAgent = sttProvider ? new VoiceAgent(prisma, eventRouter, sttProvider) : null;
  const ocrAgent = ocrProvider ? new OcrAgent(prisma, eventRouter, ocrProvider) : null;
  const visionAgent = detectorProvider ? new VisionAgent(prisma, eventRouter, detectorProvider) : null;

  const whatsappSender = new WhatsAppSender(
    prisma,
    eventStore,
    process.env.WHATSAPP_API_URL || 'https://graph.facebook.com/v18.0',
    process.env.WHATSAPP_ACCESS_TOKEN || '',
    process.env.WHATSAPP_PHONE_NUMBER_ID || ''
  );

  const whatsappVerifyToken = (process.env.WHATSAPP_VERIFY_TOKEN || '').trim();
  const whatsappAppSecret = (process.env.WHATSAPP_APP_SECRET || '').trim();
  if (!whatsappVerifyToken) {
    console.warn('[Security] WHATSAPP_VERIFY_TOKEN is unset — GET /whatsapp/webhook will fail closed with 403.');
  }
  if (!whatsappAppSecret) {
    console.warn('[Security] WHATSAPP_APP_SECRET is unset — POST /whatsapp/webhook will fail closed with 401.');
  }

  const webhookHandler = new WhatsAppWebhookHandler(
    prisma,
    eventRouter,
    whatsappVerifyToken,
    whatsappAppSecret
  );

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

  const voiceQueue = voiceAgent ? eventRouter.getQueue('voice_agent') : null;
  if (voiceQueue && voiceAgent) {
    voiceQueue.process(async (job) => { await voiceAgent.process(job); });
  }

  const ocrQueue = ocrAgent ? eventRouter.getQueue('ocr_agent') : null;
  if (ocrQueue && ocrAgent) {
    ocrQueue.process(async (job) => { await ocrAgent.process(job); });
  }

  const visionQueue = visionAgent ? eventRouter.getQueue('vision_agent') : null;
  if (visionQueue && visionAgent) {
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

  // Mounted authenticated inbound integration routes:
  // - /integrations: HMAC/service-token transactional outbox & n8n approval checkpoints
  // - /integration: Firebase RBAC + Idempotency-Key inbound event bus
  app.use('/integrations', createIntegrationRoutes(eventRouter, outboxService));
  app.use(
    '/integration',
    auth,
    requireRoles(...RBAC_ROLES),
    createFirebaseIntegrationRoutes(eventRouter)
  );

  app.get('/api/info', (_req, res) => {
    res.json({
      name: 'DukaanMitra',
      version: '1.0.0',
      queueMode: eventRouter.getQueueMode(),
      description: 'Event-driven AI business manager and canonical ledger hub for every business type.',
    });
  });

  return {
    app,
    eventRouter,
    eventStore,
    outboxService,
    outboxWorker,
    prisma,
    ledgerService,
    parityService,
  };
}

const PORT = process.env.PORT || 3000;

if (require.main === module) {
  let runtimeConfig;
  try {
    runtimeConfig = validateRuntimeConfig(process.env);
  } catch (err) {
    console.error(
      `❌ [Startup Configuration Error] ${err instanceof Error ? err.message : String(err)}`
    );
    process.exit(1);
  }

  const { app, eventRouter, outboxWorker, prisma } = createCoreApp({
    redisUrl: runtimeConfig.redisUrl,
    allowMemoryStore: runtimeConfig.useMemoryStore,
    allowMemoryQueue: runtimeConfig.useMemoryQueue,
  });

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

  if (!runtimeConfig.useMemoryStore) {
    outboxWorker.start();
  }

  const server = app.listen(PORT, () => {
    console.log(`🚀 DukaanMitra server running on port ${PORT} (queueMode=${eventRouter.getQueueMode()})`);
    console.log(`📱 Web UI: http://localhost:${PORT}`);
    console.log(`📱 WhatsApp webhook: http://localhost:${PORT}/whatsapp/webhook`);
    console.log(`🔌 API endpoint: http://localhost:${PORT}/api`);
    console.log(`📒 Canonical Ledger Hub: http://localhost:${PORT}/api/ledger`);
    console.log(`🔄 Integration: http://localhost:${PORT}/integration`);
    console.log(`🔁 Integrations (Outbox): http://localhost:${PORT}/integrations`);
  });

  process.on('SIGTERM', async () => {
    console.log('Shutting down gracefully...');
    outboxWorker.stop();
    server.close(async () => {
      await eventRouter.close();
      await prisma.$disconnect();
      process.exit(0);
    });
  });
}
