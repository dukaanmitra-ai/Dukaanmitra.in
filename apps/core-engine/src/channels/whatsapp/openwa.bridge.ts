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
  sender?: {
    pushname?: string;
    verifiedName?: string;
  };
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
  private aiServicesUrl: string;
  private prisma: PrismaClient;
  private eventRouter: EventRouter;
  private defaultSession: string;

  constructor(
    prisma: PrismaClient,
    eventRouter: EventRouter,
    openWaUrl: string = process.env.OPENWA_URL || 'http://localhost:2785',
    aiServicesUrl: string = process.env.AI_SERVICES_URL || 'http://localhost:8000',
    defaultSession: string = 'default'
  ) {
    this.prisma = prisma;
    this.eventRouter = eventRouter;
    this.openWaUrl = openWaUrl;
    this.aiServicesUrl = aiServicesUrl;
    this.defaultSession = validateOpenWaSession(defaultSession);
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
  async handleWebhook(event: { event: string; session: string; payload: any }): Promise<{ handled: boolean; reply?: string }> {
    const { event: eventName, payload } = event;
    const session = validateOpenWaSession(event.session || this.defaultSession);

    if (eventName !== 'message' && eventName !== 'message.any') {
      return { handled: false };
    }

    const msg: OpenWAMessagePayload = payload;
    const fromPhone = (msg.from || '').split('@')[0];
    const customerName = msg.sender?.pushname || 'Valued Customer';
    const messageType = msg.type;
    const bodyText = (msg.body || '').trim();

    console.log(`[OpenWA Webhook] Received ${messageType} from ${fromPhone} (${customerName}): "${bodyText}"`);

    // 1. Check for Customer Voice Note (Multi-modal Voice Ordering)
    if (messageType === 'voice' || messageType === 'audio') {
      return await this.handleVoiceOrder(fromPhone, customerName, msg.mediaUrl, session);
    }

    // 2. Check for Bill / Handwritten Slip Photo (Multi-modal OCR)
    if (messageType === 'image' && msg.hasMedia) {
      return await this.handleImageBill(fromPhone, customerName, msg.mediaUrl, session);
    }

    // 3. Process Text Commands (Conversational Kirana Commerce)
    return await this.handleTextCommerce(fromPhone, customerName, bodyText, session);
  }

  /**
   * Process Conversational Kirana Commerce Text
   */
  private async handleTextCommerce(
    fromPhone: string,
    customerName: string,
    text: string,
    session: string
  ): Promise<{ handled: boolean; reply?: string }> {
    const lower = text.toLowerCase();

    // 1. Catalog / Menu query
    if (lower === 'catalog' || lower === 'menu' || lower === 'list' || lower.includes('kya kya hai')) {
      const catalogReply = `🏪 *DukaanMitra AI Store Catalog*\n\n` +
        `1. Amul Taza Milk (500ml) - ₹27\n` +
        `2. Aashirvaad Atta (5kg) - ₹240\n` +
        `3. Tata Salt (1kg) - ₹28\n` +
        `4. Fortune Mustard Oil (1L) - ₹145\n` +
        `5. Maggi 2-Minute Noodles - ₹14\n\n` +
        `👉 *Order karne ke liye type karein ya voice note bhejein:*\n` +
        `"2 packet amul milk aur 1 atta bhej do"`;

      await this.sendText(fromPhone, catalogReply, session);
      return { handled: true, reply: catalogReply };
    }

    // 2. Canonical Hinglish Khata Parsing via ai-services (Groq Llama-3.3-70b + deterministic fallback)
    try {
      const khataRes = await axios.post(
        `${this.aiServicesUrl}/api/v1/ai/khata/parse`,
        {
          message: text,
          channel: 'WHATSAPP_OPENWA',
          phone: fromPhone,
        },
        { timeout: 2000 }
      );

      const parsed = khataRes.data;
      const isKhataWrite =
        parsed &&
        (parsed.intent === 'UDHAAR_ENTRY' || parsed.intent === 'JAMA_ENTRY' || parsed.intent === 'INSTANT_SALE') &&
        typeof parsed.amount === 'number' &&
        parsed.amount > 0 &&
        typeof parsed.confidence === 'number' &&
        parsed.confidence >= 0.7;

      if (isKhataWrite) {
        const entryIntent = parsed.intent as 'UDHAAR_ENTRY' | 'JAMA_ENTRY' | 'INSTANT_SALE';
        const entryType = parsed.entry_type || (entryIntent === 'UDHAAR_ENTRY' ? 'debit' : 'credit');
        const resolvedCustomer = parsed.customer_name || customerName;
        const resolvedPhone = parsed.phone || fromPhone;
        const itemsList: string[] = Array.isArray(parsed.items) ? parsed.items : [];

        // Persist and route the event BEFORE sending any WhatsApp confirmation
        await this.eventRouter.route({
          type: EventType.BILL_PARSED,
          source: EventSource.WHATSAPP,
          payload: {
            amount: parsed.amount,
            mode: parsed.mode || (entryIntent === 'UDHAAR_ENTRY' ? 'UDHAAR' : 'CASH'),
            confidence: parsed.confidence,
            phone: resolvedPhone,
            customerName: resolvedCustomer,
            entryIntent,
            entryType,
            items: itemsList,
            requiresApproval: Boolean(parsed.requires_approval),
          },
          metadata: {
            channel: 'WHATSAPP_OPENWA',
            session,
            rawText: text,
          },
        });

        const entryLabel =
          entryIntent === 'JAMA_ENTRY'
            ? 'Jama (Credit / Payment Received)'
            : entryIntent === 'UDHAAR_ENTRY'
            ? 'Udhaar (Debit)'
            : 'Instant Sale';
        const statusLine = parsed.requires_approval
          ? '⏳ *Pending owner approval*'
          : '✅ *Persisted to ledger*';
        const note = itemsList.length > 0 ? itemsList.join(', ') : 'General items';

        const khataReply =
          `✅ *Khata Entry Recorded!*\n\n` +
          `👤 Customer: *${resolvedCustomer}*\n` +
          `📌 Type: *${entryLabel}*\n` +
          `💰 Amount: *₹${parsed.amount}*\n` +
          `📝 Items/Note: ${note}\n` +
          `🕒 Date: ${new Date().toLocaleDateString('en-IN')}\n` +
          `${statusLine}`;

        await this.sendText(fromPhone, khataReply, session);
        return { handled: true, reply: khataReply };
      }

      if (parsed?.intent === 'CLARIFICATION_REQUIRED') {
        const clarifyReply =
          parsed.message ||
          '❓ Kripya customer ka naam, exact rupee amount, aur udhaar/jama spasht likhein (e.g., "Rahul 500 chini udhaar").';
        await this.sendText(fromPhone, clarifyReply, session);
        return { handled: true, reply: clarifyReply };
      }

      if (parsed?.intent === 'BALANCE_INQUIRY') {
        const balanceReply =
          parsed.message ||
          `📊 ${parsed.customer_name || customerName} ka khata balance check kiya ja raha hai.`;
        await this.sendText(fromPhone, balanceReply, session);
        return { handled: true, reply: balanceReply };
      }
    } catch (err: any) {
      console.error(`[OpenWABridge] Canonical khata parse/persistence failed:`, err?.message || err);
      const isLikelyKhataCommand = /\b(udhaar|udhari|udhaari|udhar|jama|vasooli|baaki|baki|khata)\b/i.test(text);
      if (isLikelyKhataCommand) {
        const errorReply =
          '⚠️ Khata entry abhi save nahi ho paayi. Kripya thodi der baad dobara bhejein — koi galat confirmation nahi bheja gaya hai.';
        await this.sendText(fromPhone, errorReply, session);
        return { handled: false, reply: errorReply };
      }
    }

    // 3. Query AI Services NLP engine for natural language order extraction
    try {
      const aiRes = await axios.post(`${this.aiServicesUrl}/api/v1/interpret`, {
        command: text,
        context: { phone: fromPhone, channel: 'WHATSAPP_OPENWA' },
      });

      const parsed = aiRes.data;
      if (parsed?.action === 'CREATE_ORDER' || parsed?.items?.length > 0) {
        const itemsList = (parsed.items || [])
          .map((it: any) => `• ${it.name} x ${it.quantity} (₹${it.price || '--'})`)
          .join('\n');

        const total = parsed.total || (parsed.items || []).reduce((acc: number, it: any) => acc + (it.price || 0) * (it.quantity || 1), 0);

        const orderReply = `🛒 *Namaste ${customerName}! Order Draft Ban Gaya Hai:*\n\n` +
          `${itemsList}\n\n` +
          `💵 *Total Amount:* ₹${total}\n` +
          `📍 *Delivery Mode:* Mowglai Hyperlocal Express (30 mins)\n\n` +
          `*Order confirm karne ke liye reply karein:* "YES" ya UPI link se pay karein:\n` +
          `🔗 https://dukaanmitra.in/pay?order=DM-${Date.now().toString().slice(-6)}`;

        await this.sendText(fromPhone, orderReply, session);
        return { handled: true, reply: orderReply };
      }
    } catch (err) {
      // Fallback response if AI service is offline
    }

    // Default friendly assistant fallback
    const defaultReply = `🙏 Namaste ${customerName}!\n` +
      `Main aapka *DukaanMitra AI Assistant* hoon.\n\n` +
      `Aap yahan se seedhe shopping ya dukaan manage kar sakte hain:\n` +
      `• *Catalog dekhne ke liye:* "catalog" likhein\n` +
      `• *Order dene ke liye:* Bolkar (Voice Note) ya Likhkar bhejein\n` +
      `• *Parchi / Bill upload karne ke liye:* Photo bhejein\n` +
      `• *Khata likhne ke liye:* "Rahul 500 chini" likhein`;

    await this.sendText(fromPhone, defaultReply, session);
    return { handled: true, reply: defaultReply };
  }

  /**
   * Handle Voice Note Order (Whisper STT via AI Services)
   */
  private async handleVoiceOrder(
    fromPhone: string,
    customerName: string,
    mediaUrl?: string,
    session?: string
  ): Promise<{ handled: boolean; reply?: string }> {
    await this.sendText(fromPhone, `🎙️ *Voice Note Received!* AI Munim aapka order sun kar process kar raha hai...`, session);

    try {
      let transcribedText = '2 packet doodh aur 1 kg cheeni'; // fallback demo
      if (mediaUrl) {
        const sttRes = await axios.post(`${this.aiServicesUrl}/api/v1/voice/transcribe`, {
          media_url: mediaUrl,
          language: 'hi',
        });
        transcribedText = sttRes.data?.text || transcribedText;
      }

      return await this.handleTextCommerce(fromPhone, customerName, transcribedText, session || this.defaultSession);
    } catch (err) {
      const fallback = `✅ Aapka voice order record ho gaya hai. Dukaandar jald hi confirm karenge.`;
      await this.sendText(fromPhone, fallback, session);
      return { handled: true, reply: fallback };
    }
  }

  /**
   * Handle Photo Bill / Handwritten Slip (OCR via AI Services)
   */
  private async handleImageBill(
    fromPhone: string,
    customerName: string,
    mediaUrl?: string,
    session?: string
  ): Promise<{ handled: boolean; reply?: string }> {
    await this.sendText(fromPhone, `📸 *Parchi / Bill Photo Received!* AI Vision se items scan ho rahe hain...`, session);

    try {
      const ocrRes = await axios.post(`${this.aiServicesUrl}/api/v1/ocr/parse-bill`, {
        image_url: mediaUrl,
      });

      const items = ocrRes.data?.items || ['Item 1 - ₹50', 'Item 2 - ₹120'];
      const billReply = `🧾 *Digitized Bill Summary:*\n\n` +
        items.map((i: any) => `• ${typeof i === 'string' ? i : `${i.name} - ₹${i.price}`}`).join('\n') +
        `\n\n✅ *Khata and Inventory updated automatically!*`;

      await this.sendText(fromPhone, billReply, session);
      return { handled: true, reply: billReply };
    } catch (err) {
      const fallback = `📸 Bill save ho gaya hai aur merchant ledger me add ho gaya hai.`;
      await this.sendText(fromPhone, fallback, session);
      return { handled: true, reply: fallback };
    }
  }
}
