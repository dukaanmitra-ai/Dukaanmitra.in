import express from 'express';
import { PrismaClient } from '@prisma/client';
import dotenv from 'dotenv';
import path from 'path';

import { EventStore } from './core/events/event-store';
import { EventRouter } from './core/events/event-router';
import { N8nDispatcher } from './core/events/n8n-dispatcher';
import { EventType } from './core/events/types';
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
import { createV1Routes } from './api/routes/v1.routes';
import { createIntegrationRoutes } from './api/routes/integration.routes';
import { AuditService } from './core/services/audit.service';
import { N8nDispatcherService } from './core/services/n8n-dispatcher.service';
import { PushService } from './core/services/push.service';
import { ApprovalService } from './core/services/approval.service';

dotenv.config();

let runtimeConfig;
try {
  runtimeConfig = validateRuntimeConfig(process.env);
} catch (err) {
  console.error(
    `❌ [Startup Configuration Error] ${err instanceof Error ? err.message : String(err)}`
  );
  process.exit(1);
}

const app = express();
const PORT = process.env.PORT || 3000;

app.use(
  express.json({
    limit: '2mb',
    verify: (req, _res, buf) => {
      (req as express.Request).rawBody = buf;
    },
  })
);
app.use((req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', process.env.CORS_ORIGIN || '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PATCH,PUT,DELETE,OPTIONS');
  res.setHeader(
    'Access-Control-Allow-Headers',
    'Content-Type,Authorization,Idempotency-Key,X-Idempotency-Key,X-Actor-Id,X-Actor-Role,X-Store-Id,X-Client-Source,x-staff-token,x-staff-id,x-razorpay-signature'
  );
  if (req.method === 'OPTIONS') {
    return res.sendStatus(204);
  }
  next();
});
app.use(express.static(path.join(__dirname, '../public')));

const prisma = new PrismaClient();
const eventStore = new EventStore(prisma, {
  allowMemory: runtimeConfig.useMemoryStore,
});
const eventRouter = new EventRouter(eventStore, runtimeConfig.redisUrl, {
  allowMemoryQueue: runtimeConfig.useMemoryQueue,
});
const outboxService = new OutboxService(prisma);
const outboxWorker = new OutboxWorker(prisma);

const auditService = new AuditService(prisma);
const n8nDispatcher = new N8nDispatcherService(prisma);
const pushService = new PushService(prisma);
const approvalService = new ApprovalService(prisma, auditService, n8nDispatcher, pushService, eventRouter);

// ─── Agent manager ──────────────────────────────────────────
// All agents are internal in-process workers managed by the core system itself.
// No MCP servers for ordinary business flows — MCP is reserved ONLY for serious
// external integrations (e.g. a payment-gateway bridge) if ever needed.
const billParserAgent = new BillParserAgent(prisma, eventRouter);
const customerIntelligenceAgent = new CustomerIntelligenceAgent(prisma, eventRouter);
const replyGeneratorAgent = new ReplyGeneratorAgent(prisma, eventRouter);
const inventoryAgent = new InventoryAgent(prisma, eventRouter);
const onboardingAgent = new OnboardingAgent(prisma, eventRouter);
const knowledgeAgent = new KnowledgeAgent(prisma, eventRouter);

// Multi-modal providers are environment-driven adapters; null = "not configured yet".
// Agents and their queues are only instantiated when a live provider is configured.
const { sttProvider, ocrProvider } = createMediaProviders();
const detectorProvider = null as ConstructorParameters<typeof VisionAgent>[2];
const voiceAgent = sttProvider
  ? new VoiceAgent(prisma, eventRouter, sttProvider)
  : null;
const ocrAgent = ocrProvider
  ? new OcrAgent(prisma, eventRouter, ocrProvider)
  : null;
const visionAgent = detectorProvider
  ? new VisionAgent(prisma, eventRouter, detectorProvider)
  : null;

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

const n8nBridgeDispatcher = new N8nDispatcher(eventStore);
const N8N_BRIDGE_EVENTS = new Set<EventType>([
  EventType.N8N_WEBHOOK_DISPATCH,
  EventType.WORKFLOW_TRIGGERED,
  EventType.LEDGER_PROPOSAL_APPROVED,
  EventType.MRR_FORECAST_VARIANCE,
]);
const n8nDispatcherQueue = eventRouter.getQueue('n8n_dispatcher');
if (n8nDispatcherQueue) {
  n8nDispatcherQueue.process(async (job) => {
    if (N8N_BRIDGE_EVENTS.has(job.data.type)) {
      await n8nBridgeDispatcher.dispatch(job.data);
    } else {
      await n8nDispatcher.process(job);
    }
  });
}

app.use(
  '/whatsapp',
  createWhatsAppRoutes(webhookHandler, prisma, eventRouter, {
    sttConfigured: Boolean(sttProvider),
    ocrConfigured: Boolean(ocrProvider),
  })
);
app.use('/api/v1', createV1Routes({ approvalService, auditService, n8nDispatcher, pushService, eventRouter }));
app.use('/api', createAppRoutes(eventRouter, prisma));
app.use('/api/integration', createIntegrationRoutes(eventRouter));
app.use('/ondc', createOndcRoutes(prisma, eventRouter));
app.use('/integrations', createIntegrationRoutes(eventRouter, outboxService));

app.get('/api/info', (req, res) => {
  res.json({
    name: 'DukaanMitra',
    version: '1.0.0',
    description: 'Event-driven AI business manager for every business type — pre-generated editable inventory, multi-modal capture (voice/photo/OCR/detection/annotation), store knowledge base, UPI-simple onboarding. All agents internal; no MCP except serious external integrations.',
  });
});

if (!runtimeConfig.useMemoryStore) {
  outboxWorker.start();
}

const server = app.listen(PORT, () => {
  console.log(`🚀 DukaanMitra server running on port ${PORT}`);
  console.log(`📱 Web UI: http://localhost:${PORT}`);
  console.log(`📱 WhatsApp webhook: http://localhost:${PORT}/whatsapp/webhook`);
  console.log(`🔌 API endpoint: http://localhost:${PORT}/api`);
  console.log(`🔁 Integrations endpoint: http://localhost:${PORT}/integrations`);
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

export { app, eventRouter, outboxService, outboxWorker, prisma };
