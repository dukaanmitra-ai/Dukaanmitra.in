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

dotenv.config();

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.json());
app.use(express.static(path.join(__dirname, '../public')));

const prisma = new PrismaClient();
const eventStore = new EventStore(prisma);
const redisUrl = process.env.REDIS_URL || 'memory';
const eventRouter = new EventRouter(eventStore, redisUrl);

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

// Multi-modal agents (Voice, OCR, Vision) are decoupled until live STT, OCR,
// and object-detection providers are configured via environment adapters.
const multimodalProviders = {
  stt: null as ConstructorParameters<typeof VoiceAgent>[2],
  ocr: null as ConstructorParameters<typeof OcrAgent>[2],
  detector: null as ConstructorParameters<typeof VisionAgent>[2],
};

const voiceAgent = multimodalProviders.stt
  ? new VoiceAgent(prisma, eventRouter, multimodalProviders.stt)
  : null;
const ocrAgent = multimodalProviders.ocr
  ? new OcrAgent(prisma, eventRouter, multimodalProviders.ocr)
  : null;
const visionAgent = multimodalProviders.detector
  ? new VisionAgent(prisma, eventRouter, multimodalProviders.detector)
  : null;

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

app.use('/whatsapp', createWhatsAppRoutes(webhookHandler, prisma, eventRouter));
app.use('/api', createAppRoutes(eventRouter, prisma));
app.use('/ondc', createOndcRoutes(prisma, eventRouter));

app.get('/api/info', (req, res) => {
  res.json({
    name: 'DukaanMitra',
    version: '1.0.0',
    description: 'Event-driven AI business manager for every business type — pre-generated editable inventory, multi-modal capture (voice/photo/OCR/detection/annotation), store knowledge base, UPI-simple onboarding. All agents internal; no MCP except serious external integrations.',
  });
});

const server = app.listen(PORT, () => {
  console.log(`🚀 DukaanMitra server running on port ${PORT}`);
  console.log(`📱 Web UI: http://localhost:${PORT}`);
  console.log(`📱 WhatsApp webhook: http://localhost:${PORT}/whatsapp/webhook`);
  console.log(`🔌 API endpoint: http://localhost:${PORT}/api`);
});

process.on('SIGTERM', async () => {
  console.log('Shutting down gracefully...');
  server.close(async () => {
    await prisma.$disconnect();
    process.exit(0);
  });
});

export { app, eventRouter, prisma };
