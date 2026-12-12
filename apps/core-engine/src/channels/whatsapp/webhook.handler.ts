import { Request, Response } from 'express';
import { PrismaClient } from '@prisma/client';
import { EventRouter } from '../../core/events/event-router';
import { EventType, EventSource } from '../../core/events/types';
import { OnboardingSessionStore } from '../../core/services/onboarding-session.store';
import { timingSafeEqualString, verifyHmacSha256Hex } from '../../api/middleware/auth.middleware';

export class WhatsAppWebhookHandler {
  private prisma: PrismaClient;
  private eventRouter: EventRouter;
  private verifyToken: string;
  private appSecret: string;
  private sessionStore: OnboardingSessionStore;

  constructor(
    prisma: PrismaClient,
    eventRouter: EventRouter,
    verifyToken: string = '',
    appSecret: string = process.env.WHATSAPP_APP_SECRET || '',
    sessionStore?: OnboardingSessionStore
  ) {
    this.prisma = prisma;
    this.eventRouter = eventRouter;
    this.verifyToken = (verifyToken || '').trim();
    this.appSecret = (appSecret || '').trim();
    this.sessionStore = sessionStore ?? new OnboardingSessionStore(prisma);
  }

  public getAppSecret(): string {
    return this.appSecret || (process.env.WHATSAPP_APP_SECRET || '').trim();
  }

  async handleVerification(req: Request, res: Response): Promise<void> {
    const mode = req.query['hub.mode'];
    const token = req.query['hub.verify_token'];
    const challenge = req.query['hub.challenge'];

    const expectedToken = this.verifyToken || (process.env.WHATSAPP_VERIFY_TOKEN || '').trim();
    if (!expectedToken) {
      console.error('Webhook verification rejected: WHATSAPP_VERIFY_TOKEN is not configured');
      res.sendStatus(403);
      return;
    }

    if (
      mode === 'subscribe' &&
      typeof token === 'string' &&
      token.length > 0 &&
      timingSafeEqualString(token, expectedToken)
    ) {
      console.log('Webhook verified successfully');
      res.status(200).send(challenge);
    } else {
      console.error('Webhook verification failed');
      res.sendStatus(403);
    }
  }

  async handleIncoming(req: Request, res: Response): Promise<void> {
    const appSecret = this.getAppSecret();
    if (!appSecret) {
      console.error('Webhook rejected: WHATSAPP_APP_SECRET is not configured');
      res.sendStatus(401);
      return;
    }

    if (!req.rawBody || !Buffer.isBuffer(req.rawBody)) {
      console.error('Webhook rejected: missing raw request body for signature verification');
      res.sendStatus(401);
      return;
    }

    const signatureHeader = req.header('x-hub-signature-256');
    if (!signatureHeader || !signatureHeader.startsWith('sha256=')) {
      console.error('Webhook rejected: missing or malformed X-Hub-Signature-256 header');
      res.sendStatus(401);
      return;
    }

    const providedHex = signatureHeader.slice('sha256='.length).trim();
    if (!verifyHmacSha256Hex(req.rawBody, appSecret, providedHex)) {
      console.error('Webhook rejected: invalid X-Hub-Signature-256 signature');
      res.sendStatus(401);
      return;
    }

    const body = req.body;

    if (body.object !== 'whatsapp_business_account') {
      res.sendStatus(404);
      return;
    }

    try {
      for (const entry of body.entry || []) {
        for (const change of entry.changes || []) {
          if (change.field !== 'messages') continue;

          const value = change.value;
          
          for (const message of value.messages || []) {
            await this.processMessage(message, value);
          }
        }
      }

      res.sendStatus(200);
    } catch (error) {
      console.error('Error processing webhook:', error);
      res.sendStatus(500);
    }
  }

  private async processMessage(message: any, value: any): Promise<void> {
    const messageId = message.id;
    const phone = message.from;
    const messageType = message.type;

    const existing = await this.prisma.whatsAppMessage.findUnique({
      where: { messageId },
    });

    if (existing) {
      console.log(`Message ${messageId} already processed`);
      return;
    }

    await this.prisma.whatsAppMessage.create({
      data: {
        messageId,
        phone,
        direction: 'INBOUND',
        content: this.extractContent(message, messageType),
        contentType: messageType,
        status: 'RECEIVED',
      },
    });

    // Media messages (photo / voice note) go through the multi-modal pipeline:
    // MEDIA_RECEIVED → OcrAgent + VisionAgent (image) / VoiceAgent (audio).
    if (messageType === 'image' || messageType === 'audio' || messageType === 'video') {
      const mediaObj = message[messageType] ?? {};
      await this.eventRouter.route({
        type: EventType.MEDIA_RECEIVED,
        source: EventSource.WHATSAPP,
        payload: {
          phone,
          kind: messageType === 'audio' ? 'audio' : 'image',
          url: mediaObj.id ?? '',              // provider media id; resolved to URL by the agent's provider
          mimeType: mediaObj.mime_type,
          message_id: messageId,
        },
      });
      return;
    }

    const textContent = this.extractContent(message, messageType);

    if (messageType === 'text') {
      const pendingSession = await this.sessionStore.getPending(phone);
      if (pendingSession) {
        await this.eventRouter.route({
          type: EventType.ONBOARD_TEMPLATE_SELECTED,
          source: EventSource.WHATSAPP,
          payload: {
            phone,
            selection: textContent.trim(),
            storeName: pendingSession.storeName ?? undefined,
            message_id: messageId,
          },
        });
        return;
      }
    }

    await this.eventRouter.route({
      type: EventType.WHATSAPP_MESSAGE_RECEIVED,
      source: EventSource.WHATSAPP,
      payload: {
        phone,
        message: textContent,
        image: messageType === 'image' ? message.image?.id : undefined,
        message_id: messageId,
      },
    });
  }

  private extractContent(message: any, type: string): string {
    switch (type) {
      case 'text':
        return message.text?.body || '';
      case 'image':
        return message.image?.caption || '[Image]';
      case 'audio':
        return message.audio?.voice ? '[Voice note]' : '[Audio]';
      case 'document':
        return message.document?.filename || '[Document]';
      default:
        return `[${type}]`;
    }
  }
}
