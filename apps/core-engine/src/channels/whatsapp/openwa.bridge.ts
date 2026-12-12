/**
 * DukaanMitra-OS - OpenWA (WhatsApp HTTP API) Gateway Bridge
 * Bridges OpenWA / Baileys self-hosted WhatsApp sessions with DukaanMitra Event Engine & AI Services
 */

import axios from 'axios';
import { PrismaClient } from '@prisma/client';
import { EventRouter } from '../../core/events/event-router';
import { EventType, EventSource } from '../../core/events/types';

export interface OpenWAMessagePayload {
  id: string;
  timestamp: number;
  from: string; // e.g., '919876543210@c.us'
  to: string;
  body: string;
  type: 'chat' | 'audio' | 'voice' | 'image' | 'video' | 'document' | 'location';
  hasMedia?: boolean;
  mediaUrl?: string;
  mimeType?: string;
  sender?: {
    pushname?: string;
    verifiedName?: string;
  };
}

export interface OpenWAWebhookResult {
  handled: boolean;
  deduplicated?: boolean;
  messageId?: string;
  eventType?: EventType;
  error?: string;
}

export const OPENWA_SESSION_PATTERN = /^[a-zA-Z0-9_-]{1,64}$/;

export function validateOpenWaSession(session: string): string {
  if (typeof session !== 'string' || !OPENWA_SESSION_PATTERN.test(session)) {
    throw new Error('Invalid OpenWA session identifier: must match ^[a-zA-Z0-9_-]{1,64}$');
  }
  return session;
}

export class OpenWABridge {
  private openWaUrl: string;
  private prisma: PrismaClient;
  private eventRouter: EventRouter;
  private defaultSession: string;

  constructor(
    prisma: PrismaClient,
    eventRouter: EventRouter,
    openWaUrl: string = process.env.OPENWA_URL || 'http://localhost:2785',
    defaultSession: string = 'default'
  ) {
    this.prisma = prisma;
    this.eventRouter = eventRouter;
    this.openWaUrl = openWaUrl.replace(/\/+$/, '');
    this.defaultSession = validateOpenWaSession(defaultSession);
  }

  private logStructuredError(operation: string, error: unknown, context?: Record<string, unknown>): void {
    console.error(
      JSON.stringify({
        level: 'error',
        component: 'OpenWABridge',
        operation,
        error: error instanceof Error ? error.message : String(error),
        ...(context ? { context } : {}),
        timestamp: new Date().toISOString(),
      })
    );
  }

  /**
   * Check connection status of the WhatsApp session
   */
  async getSessionStatus(session: string = this.defaultSession): Promise<{
    status: 'CONNECTED' | 'SCAN_QR_CODE' | 'STARTING' | 'STOPPED' | 'FAILED';
    qrCode?: string;
    error?: string;
  }> {
    const validSession = validateOpenWaSession(session);
    const encodedSession = encodeURIComponent(validSession);
    try {
      const res = await axios.get(`${this.openWaUrl}/api/sessions/${encodedSession}`);
      const status = res.data?.status || 'STOPPED';

      if (status === 'SCAN_QR_CODE') {
        const qrRes = await axios.get(`${this.openWaUrl}/api/${encodedSession}/auth/qr`, {
          params: { format: 'image' },
          responseType: 'arraybuffer',
        });
        const base64 = Buffer.from(qrRes.data, 'binary').toString('base64');
        return {
          status: 'SCAN_QR_CODE',
          qrCode: `data:image/png;base64,${base64}`,
        };
      }

      return { status };
    } catch (error: any) {
      this.logStructuredError('getSessionStatus', error, { session, openWaUrl: this.openWaUrl });
      return {
        status: 'FAILED',
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  /**
   * Send outbound text message to customer via OpenWA gateway
   */
  async sendText(to: string, message: string, session: string = this.defaultSession): Promise<{ id: string; status: string }> {
    const validSession = validateOpenWaSession(session);
    const chatId = to.includes('@c.us') ? to : `${to.replace(/\+/g, '')}@c.us`;
    try {
      const res = await axios.post(`${this.openWaUrl}/api/sendText`, {
        chatId,
        text: message,
        session: validSession,
      });
      const id = res.data?.id;
      if (!id) {
        throw new Error('WhatsApp gateway did not return a provider message ID');
      }
      return { id, status: res.data?.status || 'SENT' };
    } catch (err: any) {
      this.logStructuredError('sendText', err, { to: chatId, session });
      throw err;
    }
  }

  /**
   * Handle incoming OpenWA webhook event.
   * Persists inbound WhatsAppMessage via Prisma, deduplicates by messageId,
   * and dispatches WHATSAPP_MESSAGE_RECEIVED or MEDIA_RECEIVED through EventRouter.
   * Never sends fake confirmation replies.
   */
  async handleWebhook(event: { event: string; session?: string; payload: any }): Promise<OpenWAWebhookResult> {
    const { event: eventName, payload } = event;
    const session = validateOpenWaSession(event.session || this.defaultSession);

    if (eventName !== 'message' && eventName !== 'message.any') {
      return { handled: false };
    }

    const msg: OpenWAMessagePayload = payload || {};
    const messageId = (msg.id || '').trim();
    const fromPhone = (msg.from || '').split('@')[0].trim();
    const customerName = msg.sender?.pushname || msg.sender?.verifiedName || undefined;
    const messageType = msg.type || 'chat';
    const bodyText = (msg.body || '').trim();

    if (!messageId || !fromPhone) {
      const err = new Error('Invalid OpenWA webhook payload: missing message id or sender phone');
      this.logStructuredError('handleWebhook', err, { messageId, fromPhone });
      throw err;
    }

    // 1. Deduplicate by messageId
    const existing = await this.prisma.whatsAppMessage.findUnique({
      where: { messageId },
    });
    if (existing) {
      console.log(`[OpenWABridge] Message ${messageId} already processed; skipping duplicate`);
      return { handled: false, deduplicated: true, messageId };
    }

    const isVoice = messageType === 'voice' || messageType === 'audio';
    const isImage = messageType === 'image';
    const content = bodyText || (isVoice ? '[Voice note]' : isImage ? '[Image]' : `[${messageType}]`);

    try {
      // 2. Persist inbound WhatsAppMessage durably in PostgreSQL before any dispatch
      await this.prisma.whatsAppMessage.create({
        data: {
          messageId,
          phone: fromPhone,
          direction: 'INBOUND',
          content,
          contentType: messageType,
          status: 'RECEIVED',
          metadata: {
            channel: 'OPENWA',
            session,
            ...(customerName ? { pushname: customerName } : {}),
            ...(msg.mediaUrl ? { mediaUrl: msg.mediaUrl } : {}),
          },
        },
      });

      const sharedMetadata = {
        channel: 'OPENWA',
        session,
        ...(customerName ? { customerName } : {}),
      };

      // 3. Route multi-modal media (voice note or bill photo) through MEDIA_RECEIVED
      if (isVoice || isImage) {
        if (!msg.mediaUrl) {
          const failureNotice = isVoice
            ? '⚠️ Maaf kijiye, voice note download nahi ho paaya. Kripya dobara bhejein ya text mein likhein.'
            : '⚠️ Maaf kijiye, bill photo download nahi ho paayi. Kripya saaf photo dobara bhejein.';
          await this.notifyFailureBestEffort(fromPhone, failureNotice, session);
          throw new Error(`Missing mediaUrl for inbound ${messageType} message ${messageId}`);
        }

        await this.eventRouter.route({
          type: EventType.MEDIA_RECEIVED,
          source: EventSource.WHATSAPP,
          payload: {
            phone: fromPhone,
            kind: isVoice ? 'audio' : 'image',
            url: msg.mediaUrl,
            mimeType: msg.mimeType,
            message_id: messageId,
          },
          metadata: sharedMetadata,
        });

        return { handled: true, messageId, eventType: EventType.MEDIA_RECEIVED };
      }

      // 4. Route text messages through WHATSAPP_MESSAGE_RECEIVED
      await this.eventRouter.route({
        type: EventType.WHATSAPP_MESSAGE_RECEIVED,
        source: EventSource.WHATSAPP,
        payload: {
          phone: fromPhone,
          message: bodyText,
          message_id: messageId,
        },
        metadata: sharedMetadata,
      });

      return { handled: true, messageId, eventType: EventType.WHATSAPP_MESSAGE_RECEIVED };
    } catch (err) {
      this.logStructuredError('handleWebhook', err, { messageId, fromPhone, messageType, session });
      if (!String((err as Error)?.message || '').startsWith('Missing mediaUrl')) {
        await this.notifyFailureBestEffort(
          fromPhone,
          '⚠️ Maaf kijiye, aapka message save nahi ho paaya. Kripya thodi der baad dobara koshish karein.',
          session
        );
      }
      throw err;
    }
  }

  private async notifyFailureBestEffort(phone: string, message: string, session: string): Promise<void> {
    try {
      await this.sendText(phone, message, session);
    } catch (notifyErr) {
      this.logStructuredError('notifyFailureBestEffort', notifyErr, { phone, session });
    }
  }
}
