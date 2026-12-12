/**
 * DukaanMitra-OS - OpenWA (WhatsApp HTTP API) Gateway Bridge
 * Bridges OpenWA / Baileys self-hosted WhatsApp sessions with DukaanMitra Event Engine & AI Services
 */

import axios from 'axios';
import { PrismaClient } from '@prisma/client';
import { EventRouter } from '../../core/events/event-router';
import { EventType, EventSource } from '../../core/events/types';
import { InventoryService } from '../../core/services/inventory.service';
import { WhatsAppMunimService } from '../../core/agents/whatsapp-munim.agent';

export interface OpenWAMessagePayload {
  id: string;
  timestamp: number;
  from: string; // e.g., '919876543210@c.us'
  to: string;
  body: string;
  type: 'chat' | 'audio' | 'voice' | 'image' | 'video' | 'document' | 'location';
  hasMedia?: boolean;
  mediaUrl?: string;
  sender?: {
    pushname?: string;
    verifiedName?: string;
  };
}

export interface OpenWABridgeOptions {
  sttConfigured?: boolean;
  ocrConfigured?: boolean;
  ocrViaAiServices?: boolean;
  aiServicesToken?: string;
  aiTimeoutMs?: number;
}

export interface OpenWAWebhookResult {
  handled: boolean;
  reply?: string;
  duplicate?: boolean;
}

export const OPENWA_SESSION_PATTERN = /^[a-zA-Z0-9_-]{1,64}$/;

export function validateOpenWaSession(session: string): string {
  if (typeof session !== 'string' || !OPENWA_SESSION_PATTERN.test(session)) {
    throw new Error('Invalid OpenWA session identifier: must match ^[a-zA-Z0-9_-]{1,64}$');
  }
  return session;
}

const CONFIRMATION_REPLY_PATTERN = /^(1|haan|2|nahi)(?:\s+([a-z0-9_-]+))?$/i;

export class OpenWABridge {
  private openWaUrl: string;
  private aiServicesUrl: string;
  private prisma: PrismaClient;
  private eventRouter: EventRouter;
  private inventoryService: InventoryService;
  private munimService: WhatsAppMunimService;
  private defaultSession: string;
  private sttConfigured: boolean;
  private ocrConfigured: boolean;
  private ocrViaAiServices: boolean;
  private aiServicesToken?: string;
  private aiTimeoutMs: number;

  constructor(
    prisma: PrismaClient,
    eventRouter: EventRouter,
    openWaUrl: string = process.env.OPENWA_URL || 'http://localhost:2785',
    aiServicesUrl: string = process.env.AI_SERVICES_URL || 'http://localhost:8000',
    defaultSession: string = 'default',
    options: OpenWABridgeOptions = {}
  ) {
    this.prisma = prisma;
    this.eventRouter = eventRouter;
    this.inventoryService = new InventoryService(prisma);
    this.munimService = new WhatsAppMunimService();
    this.openWaUrl = openWaUrl;
    this.aiServicesUrl = aiServicesUrl;
    this.defaultSession = validateOpenWaSession(defaultSession);
    this.sttConfigured = options.sttConfigured ?? Boolean(process.env.STT_API_URL?.trim());
    this.ocrConfigured = options.ocrConfigured ?? Boolean(process.env.OCR_API_URL?.trim());
    this.ocrViaAiServices = options.ocrViaAiServices ?? (process.env.OCR_USE_AI_SERVICES === 'true');
    this.aiServicesToken = options.aiServicesToken ?? (process.env.AI_SERVICES_TOKEN?.trim() || undefined);
    this.aiTimeoutMs = options.aiTimeoutMs ?? 15_000;
  }

  /**
   * Check connection status of the WhatsApp session
   */
  async getSessionStatus(session: string = this.defaultSession): Promise<{
    status: 'CONNECTED' | 'SCAN_QR_CODE' | 'STARTING' | 'STOPPED' | 'FAILED';
    qrCode?: string;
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
      // Fallback if session is starting or endpoint differs
      return { status: 'STOPPED' };
    }
  }

  /**
   * Send outbound text message to customer via OpenWA
   */
  async sendText(to: string, message: string, session: string = this.defaultSession): Promise<boolean> {
    const validSession = validateOpenWaSession(session);
    try {
      const chatId = to.includes('@c.us') ? to : `${to.replace(/\+/g, '')}@c.us`;
      await axios.post(`${this.openWaUrl}/api/sendText`, {
        chatId,
        text: message,
        session: validSession,
      });
      return true;
    } catch (err: any) {
      console.error(`[OpenWABridge] Failed to send WhatsApp message to ${to}:`, err.message);
      return false;
    }
  }

  /**
   * Handle incoming OpenWA webhook event
   */
  async handleWebhook(event: { event: string; session: string; payload: any }): Promise<OpenWAWebhookResult> {
    const { event: eventName, payload } = event;
    const session = validateOpenWaSession(event.session || this.defaultSession);

    if (eventName !== 'message' && eventName !== 'message.any') {
      return { handled: false };
    }

    const msg: OpenWAMessagePayload = payload || {};
    const fromPhone = (msg.from || '').split('@')[0];
    const customerName = msg.sender?.pushname || 'Valued Customer';
    const messageType = msg.type || 'chat';
    const bodyText = (msg.body || '').trim();
    const messageId = msg.id || `openwa_${fromPhone}_${msg.timestamp || Date.now()}`;

    // Deduplicate inbound webhook deliveries (matches WhatsAppWebhookHandler idempotency pattern)
    if (this.prisma?.whatsAppMessage?.findUnique) {
      const existing = await this.prisma.whatsAppMessage.findUnique({
        where: { messageId },
      });
      if (existing) {
        console.log(`[OpenWA Webhook] Message ${messageId} already processed`);
        return { handled: false, duplicate: true };
      }
    }

    if (this.prisma?.whatsAppMessage?.create) {
      try {
        await this.prisma.whatsAppMessage.create({
          data: {
            messageId,
            phone: fromPhone,
            direction: 'INBOUND',
            content: this.extractInboundContent(bodyText, messageType),
            contentType: messageType,
            status: 'RECEIVED',
            metadata: {
              channel: 'WHATSAPP_OPENWA',
              session,
              hasMedia: Boolean(msg.hasMedia),
              mediaUrl: msg.mediaUrl,
            },
          },
        });
      } catch (err: any) {
        if (err?.code === 'P2002') {
          console.log(`[OpenWA Webhook] Concurrent duplicate message ${messageId} ignored`);
          return { handled: false, duplicate: true };
        }
        throw err;
      }
    }

    console.log(`[OpenWA Webhook] Received ${messageType} from ${fromPhone} (${customerName}): "${bodyText}"`);

    const store = await this.resolveStoreForPhone(fromPhone);

    // 1. Check for Customer Voice Note (Multi-modal Voice Ordering)
    if (messageType === 'voice' || messageType === 'audio') {
      return await this.handleVoiceOrder(fromPhone, msg.mediaUrl, session, messageId, store);
    }

    // 2. Check for Bill / Handwritten Slip Photo (Multi-modal OCR)
    if (messageType === 'image' && (msg.hasMedia || Boolean(msg.mediaUrl))) {
      return await this.handleImageBill(fromPhone, msg.mediaUrl, session, messageId, store);
    }

    // 3. Process Text Commands (Conversational Kirana Commerce)
    return await this.handleTextCommerce(fromPhone, customerName, bodyText, session, messageId, store);
  }

  private extractInboundContent(bodyText: string, messageType: string): string {
    if (bodyText) return bodyText;
    switch (messageType) {
      case 'voice':
      case 'audio':
        return '[Voice note]';
      case 'image':
        return '[Image]';
      case 'video':
        return '[Video]';
      case 'document':
        return '[Document]';
      default:
        return `[${messageType || 'chat'}]`;
    }
  }

  private async resolveStoreForPhone(phone: string): Promise<{ id: string; name: string; phone: string } | null> {
    if (!phone || !this.prisma?.store) return null;
    const stripped = phone.replace(/^\+/, '');
    const candidates = Array.from(new Set([phone, stripped, `+${stripped}`].filter(Boolean)));

    if (typeof this.prisma.store.findFirst === 'function') {
      const store = await this.prisma.store.findFirst({
        where: { phone: { in: candidates } },
      });
      return store ? { id: store.id, name: store.name, phone: store.phone } : null;
    }

    if (typeof this.prisma.store.findUnique === 'function') {
      for (const candidate of candidates) {
        const store = await this.prisma.store.findUnique({ where: { phone: candidate } });
        if (store) {
          return { id: store.id, name: store.name, phone: store.phone };
        }
      }
    }

    return null;
  }

  /**
   * Process Conversational Kirana Commerce Text
   */
  private async handleTextCommerce(
    fromPhone: string,
    customerName: string,
    text: string,
    session: string,
    messageId: string,
    store: { id: string; name: string; phone: string } | null
  ): Promise<OpenWAWebhookResult> {
    const lower = text.toLowerCase();

    // 1. Catalog / Menu query (live Prisma InventoryService.stockSnapshot)
    if (lower === 'catalog' || lower === 'menu' || lower === 'list' || lower.includes('kya kya hai')) {
      if (!store) {
        const setupReply =
          `🏪 *Store Setup Required*\n\n` +
          `Aapka WhatsApp number abhi kisi DukaanMitra store se linked nahi hai.\n` +
          `Live catalog aur inventory manage karne ke liye kripya DukaanMitra app mein apna store setup/onboard karein.`;
        await this.sendText(fromPhone, setupReply, session);
        return { handled: true, reply: setupReply };
      }

      try {
        const products = await this.inventoryService.stockSnapshot(store.id);
        if (!products || products.length === 0) {
          const emptyReply =
            `🏪 *${store.name} — Store Catalog*\n\n` +
            `Abhi aapke store mein koi active items listed nahi hain.\n` +
            `DukaanMitra app se products add karein ya bill photo bhejkar inventory update karein.`;
          await this.sendText(fromPhone, emptyReply, session);
          return { handled: true, reply: emptyReply };
        }

        const itemLines = products.map((product, index) => {
          const unitLabel = product.unit ? ` (${product.unit})` : '';
          const stockLabel = product.isService ? '' : ` [Stock: ${product.currentStock}]`;
          return `${index + 1}. ${product.name}${unitLabel} - ₹${product.sellPrice}${stockLabel}`;
        });

        const catalogReply =
          `🏪 *${store.name} — Store Catalog*\n\n` +
          `${itemLines.join('\n')}\n\n` +
          `👉 *Order karne ke liye type karein ya voice note bhejein.*`;

        await this.sendText(fromPhone, catalogReply, session);
        return { handled: true, reply: catalogReply };
      } catch (err: any) {
        console.error(`[OpenWABridge] Failed to load catalog for store ${store.id}:`, err?.message || err);
        const errorReply = `⚠️ Store catalog load karne mein samasya aayi. Kripya thodi der baad dobara koshish karein.`;
        await this.sendText(fromPhone, errorReply, session);
        return { handled: true, reply: errorReply };
      }
    }

    // 2. Maker-checker confirmation replies ("1", "HAAN", "2", "NAHI")
    if (CONFIRMATION_REPLY_PATTERN.test(text)) {
      try {
        await this.eventRouter.route({
          type: EventType.WHATSAPP_MESSAGE_RECEIVED,
          source: EventSource.WHATSAPP,
          payload: {
            phone: fromPhone,
            message: text,
            message_id: messageId,
          },
          metadata: {
            channel: 'WHATSAPP_OPENWA',
            session,
            storeId: store?.id,
          },
        });
        const reply = `✅ Aapka confirmation response receive ho gaya hai aur process kiya ja raha hai.`;
        await this.sendText(fromPhone, reply, session);
        return { handled: true, reply };
      } catch (err: any) {
        console.error(`[OpenWABridge] Failed to route confirmation reply:`, err?.message || err);
        const errorReply = `⚠️ Confirmation process karne mein samasya aayi. Kripya thodi der baad dobara koshish karein.`;
        await this.sendText(fromPhone, errorReply, session);
        return { handled: true, reply: errorReply };
      }
    }

    // 3a. Canonical Hinglish Khata Parsing via ai-services (Groq Llama-3.3-70b + deterministic fallback)
    let canonicalParsed: any = null;
    try {
      const headers = this.aiServicesToken
        ? { Authorization: `Bearer ${this.aiServicesToken}` }
        : undefined;
      const khataRes = await axios.post(
        `${this.aiServicesUrl}/api/v1/ai/khata/parse`,
        {
          message: text,
          channel: 'WHATSAPP_OPENWA',
          phone: fromPhone,
        },
        { timeout: 2000, headers }
      );
      canonicalParsed = khataRes.data;
    } catch (err: any) {
      console.warn(
        `[OpenWABridge] Canonical khata parser unavailable, falling back to local WhatsAppMunimService:`,
        err?.message || err
      );
    }

    if (canonicalParsed) {
      const isKhataWrite =
        (canonicalParsed.intent === 'UDHAAR_ENTRY' ||
          canonicalParsed.intent === 'JAMA_ENTRY' ||
          canonicalParsed.intent === 'INSTANT_SALE') &&
        typeof canonicalParsed.amount === 'number' &&
        canonicalParsed.amount > 0 &&
        typeof canonicalParsed.confidence === 'number' &&
        canonicalParsed.confidence >= 0.7;

      if (isKhataWrite) {
        const entryIntent = canonicalParsed.intent as 'UDHAAR_ENTRY' | 'JAMA_ENTRY' | 'INSTANT_SALE';
        const entryType = canonicalParsed.entry_type || (entryIntent === 'UDHAAR_ENTRY' ? 'debit' : 'credit');
        const resolvedCustomer = canonicalParsed.customer_name || customerName;
        const resolvedPhone = canonicalParsed.phone || fromPhone;
        const itemsList: string[] = Array.isArray(canonicalParsed.items) ? canonicalParsed.items : [];

        try {
          // Persist and route the event BEFORE sending any WhatsApp confirmation
          await this.eventRouter.route({
            type: EventType.BILL_PARSED,
            source: EventSource.WHATSAPP,
            payload: {
              amount: canonicalParsed.amount,
              mode: canonicalParsed.mode || (entryIntent === 'UDHAAR_ENTRY' ? 'UDHAAR' : 'CASH'),
              confidence: canonicalParsed.confidence,
              phone: resolvedPhone,
              customerName: resolvedCustomer,
              entryIntent,
              entryType,
              intent: entryIntent,
              items: itemsList,
              requiresApproval: Boolean(canonicalParsed.requires_approval),
              requiresConfirmation: Boolean(canonicalParsed.requires_approval),
              originalMessageId: messageId,
            },
            metadata: {
              channel: 'WHATSAPP_OPENWA',
              session,
              storeId: store?.id,
              rawText: text,
            },
          });

          const entryLabel =
            entryIntent === 'JAMA_ENTRY'
              ? 'Jama (Credit / Payment Received)'
              : entryIntent === 'UDHAAR_ENTRY'
                ? 'Udhaar (Debit)'
                : 'Instant Sale';
          const statusLine = canonicalParsed.requires_approval
            ? '⏳ *Pending owner approval*'
            : '✅ *Persisted to ledger*';
          const note = itemsList.length > 0 ? itemsList.join(', ') : 'General items';

          const khataReply =
            `✅ *Khata Entry Recorded!*\n\n` +
            `👤 Customer: *${resolvedCustomer}*\n` +
            `📌 Type: *${entryLabel}*\n` +
            `💰 Amount: *₹${canonicalParsed.amount}*\n` +
            `📝 Items/Note: ${note}\n` +
            `🕒 Date: ${new Date().toLocaleDateString('en-IN')}\n` +
            `${statusLine}`;

          await this.sendText(fromPhone, khataReply, session);
          return { handled: true, reply: khataReply };
        } catch (err: any) {
          console.error(`[OpenWABridge] Canonical khata persistence failed:`, err?.message || err);
          const errorReply =
            '⚠️ Khata entry abhi save nahi ho paayi. Kripya thodi der baad dobara bhejein — koi galat confirmation nahi bheja gaya hai.';
          await this.sendText(fromPhone, errorReply, session);
          return { handled: false, reply: errorReply };
        }
      }

      if (canonicalParsed.intent === 'CLARIFICATION_REQUIRED') {
        const clarifyReply =
          canonicalParsed.message ||
          '❓ Kripya customer ka naam, exact rupee amount, aur udhaar/jama spasht likhein (e.g., "Rahul 500 chini udhaar").';
        await this.sendText(fromPhone, clarifyReply, session);
        return { handled: true, reply: clarifyReply };
      }

      if (canonicalParsed.intent === 'BALANCE_INQUIRY') {
        const balanceReply =
          canonicalParsed.message ||
          `📊 ${canonicalParsed.customer_name || customerName} ka khata balance check kiya ja raha hai.`;
        await this.sendText(fromPhone, balanceReply, session);
        return { handled: true, reply: balanceReply };
      }
    }

    // 3b. Local fallback: Kirana Khata / Munim entries parsed via WhatsAppMunimService and persisted via EventRouter
    const parsedMunim = this.munimService.parseMunimMessage(text);
    if (
      (parsedMunim.intent === 'UDHAAR_ENTRY' ||
        parsedMunim.intent === 'JAMA_ENTRY' ||
        parsedMunim.intent === 'INSTANT_SALE') &&
      parsedMunim.amount &&
      parsedMunim.amount > 0
    ) {
      const proposalId = `prop_${messageId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 12) || Date.now()}`;
      try {
        await this.eventRouter.route({
          type: EventType.BILL_PARSED,
          source: EventSource.WHATSAPP,
          payload: {
            amount: parsedMunim.amount,
            mode: parsedMunim.mode,
            confidence: parsedMunim.confidence,
            phone: fromPhone,
            customerName: parsedMunim.customerName,
            entryIntent: parsedMunim.intent,
            entryType: parsedMunim.intent === 'UDHAAR_ENTRY' ? 'debit' : 'credit',
            intent: parsedMunim.intent,
            requiresApproval: Boolean(parsedMunim.requiresConfirmation),
            requiresConfirmation: Boolean(parsedMunim.requiresConfirmation),
            originalMessageId: messageId,
          },
          metadata: {
            channel: 'WHATSAPP_OPENWA',
            session,
            storeId: store?.id,
            ...(parsedMunim.requiresConfirmation ? { proposalId } : {}),
          },
        });

        if (parsedMunim.requiresConfirmation) {
          const confirmSlip = this.munimService.generateConfirmationSlip(proposalId, parsedMunim);
          await this.sendText(fromPhone, confirmSlip, session);
          return { handled: true, reply: confirmSlip };
        }

        const entryLabel =
          parsedMunim.intent === 'UDHAAR_ENTRY'
            ? 'Udhaar Entry'
            : parsedMunim.intent === 'JAMA_ENTRY'
              ? 'Jama Settlement'
              : 'Sale Entry';

        const khataReply =
          `✅ *${entryLabel} Queued for Ledger!*\n\n` +
          (parsedMunim.customerName ? `👤 Customer: *${parsedMunim.customerName}*\n` : '') +
          `💰 Amount: *₹${parsedMunim.amount}*\n` +
          `💳 Mode: *${parsedMunim.mode}*\n` +
          `🕒 Date: ${new Date().toLocaleDateString('en-IN')}`;

        await this.sendText(fromPhone, khataReply, session);
        return { handled: true, reply: khataReply };
      } catch (err: any) {
        console.error(`[OpenWABridge] Failed to route khata entry:`, err?.message || err);
        const errorReply = `⚠️ Khata entry save karne mein samasya aayi. Kripya thodi der baad dobara koshish karein.`;
        await this.sendText(fromPhone, errorReply, session);
        return { handled: true, reply: errorReply };
      }
    }

    // 4. Query AI Services (/api/v1/ai/command) for natural language command handling
    try {
      const headers = this.aiServicesToken
        ? { Authorization: `Bearer ${this.aiServicesToken}` }
        : undefined;
      const aiRes = await axios.post(
        `${this.aiServicesUrl}/api/v1/ai/command`,
        {
          message: text,
          locale: 'hi-IN',
          channel: 'whatsapp',
          shopId: store?.id,
        },
        {
          timeout: this.aiTimeoutMs,
          headers,
        }
      );

      const parsed = aiRes.data;
      if (parsed?.action === 'CREATE_ORDER' || (Array.isArray(parsed?.items) && parsed.items.length > 0)) {
        const itemsList = (parsed.items || [])
          .map((it: any) => `• ${it.name} x ${it.quantity} (₹${it.price || '--'})`)
          .join('\n');

        const total =
          parsed.total ||
          (parsed.items || []).reduce((acc: number, it: any) => acc + (it.price || 0) * (it.quantity || 1), 0);

        const orderReply =
          `🛒 *Namaste ${customerName}! Order Draft Ban Gaya Hai:*\n\n` +
          `${itemsList}\n\n` +
          `💵 *Total Amount:* ₹${total}\n\n` +
          `*Order confirm karne ke liye reply karein:* "HAAN" ya "YES"`;

        await this.sendText(fromPhone, orderReply, session);
        return { handled: true, reply: orderReply };
      }

      const aiReply = parsed?.reply || parsed?.message;
      if (typeof aiReply === 'string' && aiReply.trim().length > 0) {
        await this.sendText(fromPhone, aiReply, session);
        return { handled: true, reply: aiReply };
      }
    } catch (err: any) {
      console.error(`[OpenWABridge] AI Services command request failed:`, err?.message || err);
      const retryReply =
        `⚠️ AI Assistant abhi uplabdh nahi hai ya request fail ho gayi.\n` +
        `Kripya thodi der baad dobara koshish karein, ya "catalog" likhkar store items dekhein.`;
      await this.sendText(fromPhone, retryReply, session);
      return { handled: true, reply: retryReply };
    }

    // Default friendly assistant fallback when AI returns an empty/unmatched response
    const defaultReply =
      `🙏 Namaste ${customerName}!\n` +
      `Main aapka *DukaanMitra AI Assistant* hoon.\n\n` +
      `Aap yahan se seedhe shopping ya dukaan manage kar sakte hain:\n` +
      `• *Catalog dekhne ke liye:* "catalog" likhein\n` +
      `• *Order dene ke liye:* Bolkar (Voice Note) ya Likhkar bhejein\n` +
      `• *Parchi / Bill upload karne ke liye:* Photo bhejein\n` +
      `• *Khata likhne ke liye:* "Rahul ko 500 udhaar diya" likhein`;

    await this.sendText(fromPhone, defaultReply, session);
    return { handled: true, reply: defaultReply };
  }

  /**
   * Handle Voice Note Order via EventRouter (MEDIA_RECEIVED -> voice_agent)
   */
  private async handleVoiceOrder(
    fromPhone: string,
    mediaUrl: string | undefined,
    session: string,
    messageId: string,
    store: { id: string; name: string; phone: string } | null
  ): Promise<OpenWAWebhookResult> {
    if (!mediaUrl) {
      const missingMediaReply =
        `⚠️ Aapka voice note audio load nahi ho paaya. Kripya dobara bhejein ya apna message text mein likhein.`;
      await this.sendText(fromPhone, missingMediaReply, session);
      return { handled: true, reply: missingMediaReply };
    }

    try {
      await this.eventRouter.route({
        type: EventType.MEDIA_RECEIVED,
        source: EventSource.WHATSAPP,
        payload: {
          phone: fromPhone,
          storeId: store?.id,
          kind: 'audio',
          url: mediaUrl,
          message_id: messageId,
        },
        metadata: {
          channel: 'WHATSAPP_OPENWA',
          session,
        },
      });

      const reply = this.sttConfigured
        ? `🎙️ *Voice Note Received!* Aapka voice note processing ke liye queue kar diya gaya hai. Transcription poora hone par update milega.`
        : `🎙️ *Voice Note Received!* Voice transcription abhi unavailable hai, isliye aapka voice note queue kar diya gaya hai. Turant madad ke liye kripya text message bhejein.`;

      await this.sendText(fromPhone, reply, session);
      return { handled: true, reply };
    } catch (err: any) {
      console.error(`[OpenWABridge] Failed to route voice note:`, err?.message || err);
      const errorReply = `⚠️ Voice note process karne mein samasya aayi. Kripya thodi der baad dobara koshish karein ya text mein likhein.`;
      await this.sendText(fromPhone, errorReply, session);
      return { handled: true, reply: errorReply };
    }
  }

  /**
   * Handle Photo Bill / Handwritten Slip via EventRouter (MEDIA_RECEIVED) and optional AI Services /api/uploads
   */
  private async handleImageBill(
    fromPhone: string,
    mediaUrl: string | undefined,
    session: string,
    messageId: string,
    store: { id: string; name: string; phone: string } | null
  ): Promise<OpenWAWebhookResult> {
    if (!mediaUrl) {
      const missingMediaReply =
        `⚠️ Aapki bill photo load nahi ho paayi. Kripya photo dobara bhejein.`;
      await this.sendText(fromPhone, missingMediaReply, session);
      return { handled: true, reply: missingMediaReply };
    }

    try {
      await this.eventRouter.route({
        type: EventType.MEDIA_RECEIVED,
        source: EventSource.WHATSAPP,
        payload: {
          phone: fromPhone,
          storeId: store?.id,
          kind: 'image',
          url: mediaUrl,
          message_id: messageId,
        },
        metadata: {
          channel: 'WHATSAPP_OPENWA',
          session,
        },
      });
    } catch (err: any) {
      console.error(`[OpenWABridge] Failed to route image media event:`, err?.message || err);
      const errorReply = `⚠️ Bill photo queue karne mein samasya aayi. Kripya thodi der baad dobara koshish karein.`;
      await this.sendText(fromPhone, errorReply, session);
      return { handled: true, reply: errorReply };
    }

    if (this.ocrViaAiServices) {
      try {
        const extractedText = await this.uploadBillToAiServices(mediaUrl);
        if (extractedText && !extractedText.startsWith('OCR is not configured')) {
          const billReply =
            `🧾 *Bill Photo Scanned (Review Required):*\n\n` +
            `${extractedText.slice(0, 1000)}\n\n` +
            `ℹ️ Kripya details verify karein; live ledger update karne ke liye confirm ya entry bhejein.`;
          await this.sendText(fromPhone, billReply, session);
          return { handled: true, reply: billReply };
        }

        const unavailableReply =
          `📸 *Bill Photo Queued!* AI OCR abhi configured/unavailable hai, isliye auto-scan nahi ho paaya. Kripya bill details text mein bhejein.`;
        await this.sendText(fromPhone, unavailableReply, session);
        return { handled: true, reply: unavailableReply };
      } catch (err: any) {
        console.error(`[OpenWABridge] AI Services bill upload failed:`, err?.message || err);
        const errorReply =
          `⚠️ Bill photo scan karne mein samasya aayi (AI service error). Kripya thodi der baad dobara koshish karein.`;
        await this.sendText(fromPhone, errorReply, session);
        return { handled: true, reply: errorReply };
      }
    }

    const reply = this.ocrConfigured
      ? `📸 *Parchi / Bill Photo Received!* Aapki photo OCR processing ke liye queue kar di gayi hai.`
      : `📸 *Parchi / Bill Photo Received!* Photo OCR abhi unavailable hai, isliye aapki photo queue kar di gayi hai. Turant entry ke liye kripya text mein likhkar bhejein.`;

    await this.sendText(fromPhone, reply, session);
    return { handled: true, reply };
  }

  private async uploadBillToAiServices(mediaUrl: string): Promise<string> {
    const mediaRes = await axios.get(mediaUrl, {
      responseType: 'arraybuffer',
      timeout: this.aiTimeoutMs,
    });

    const contentType = String(mediaRes.headers?.['content-type'] || 'image/jpeg').split(';')[0].trim();
    const extByMime: Record<string, string> = {
      'image/png': '.png',
      'image/jpeg': '.jpg',
      'image/jpg': '.jpg',
      'image/webp': '.webp',
      'application/pdf': '.pdf',
    };
    const urlExtMatch = mediaUrl.split('?')[0].match(/\.(png|jpg|jpeg|webp|pdf)$/i);
    const ext = urlExtMatch ? `.${urlExtMatch[1].toLowerCase()}` : (extByMime[contentType] || '.jpg');
    const filename = `openwa-bill${ext}`;

    const formData = new FormData();
    const blob = new Blob([mediaRes.data], { type: contentType });
    formData.append('file', blob, filename);

    const uploadRes = await axios.post(`${this.aiServicesUrl}/api/uploads`, formData, {
      timeout: this.aiTimeoutMs,
    });

    return String(uploadRes.data?.extracted_text || '').trim();
  }
}
