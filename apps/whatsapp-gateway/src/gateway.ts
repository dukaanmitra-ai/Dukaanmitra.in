import express, { Request, Response } from 'express';
import cors from 'cors';
import qrcode from 'qrcode';
import axios from 'axios';
import { PersistentSessionStore, SessionState, SessionStoreOptions } from './session-store';

export interface GatewayOptions {
  port?: number | string;
  coreWebhookUrl?: string;
  sessionStoreOptions?: SessionStoreOptions;
}

export async function createGatewayApp(options: GatewayOptions = {}) {
  const app = express();
  const PORT = options.port ?? process.env.OPENWA_PORT ?? 2785;
  const CORE_ENGINE_WEBHOOK =
    options.coreWebhookUrl ||
    process.env.CORE_WEBHOOK_URL ||
    'http://localhost:3000/whatsapp/openwa/webhook';

  app.use(cors());
  app.use(express.json());

  const sessionStore = new PersistentSessionStore(options.sessionStoreOptions);
  await sessionStore.init();

  // Initialize default session only if not already restored from persistent storage
  if (!sessionStore.has('default')) {
    let defaultQr: string | undefined;
    try {
      defaultQr = await qrcode.toDataURL('DUKAANMITRA_WHATSAPP_CONNECT_DEMO_QR');
    } catch {
      defaultQr = undefined;
    }
    await sessionStore.set('default', {
      id: 'default',
      status: 'SCAN_QR_CODE',
      qrCode: defaultQr,
    });
  }

  /**
   * Health check & Info
   */
  app.get('/health', (_req: Request, res: Response) => {
    res.json({
      status: 'online',
      gateway: 'DukaanMitra OpenWA Gateway',
      version: '1.1.0',
      port: PORT,
      coreEngineWebhook: CORE_ENGINE_WEBHOOK,
      activeSessions: sessionStore.keys(),
      persistentStorage: true,
    });
  });

  /**
   * OpenWA Compatible Session Status Endpoint:
   * GET /api/sessions/:sessionId
   */
  app.get('/api/sessions/:sessionId', (req: Request, res: Response) => {
    const { sessionId } = req.params;
    const session = sessionStore.get(sessionId) || {
      id: sessionId,
      status: 'STOPPED',
    };
    res.json(session);
  });

  /**
   * OpenWA Compatible QR Code Retrieval Endpoint:
   * GET /api/:sessionId/auth/qr
   */
  app.get('/api/:sessionId/auth/qr', async (req: Request, res: Response) => {
    const { sessionId } = req.params;
    const existing = sessionStore.get(sessionId);
    const session: SessionState = existing
      ? { ...existing }
      : { id: sessionId, status: 'SCAN_QR_CODE' };

    try {
      const rawQr = `dukaanmitra:session:${sessionId}:${Date.now()}`;
      const qrDataUrl = await qrcode.toDataURL(rawQr);
      session.qrCode = qrDataUrl;
      await sessionStore.set(sessionId, session);

      if (req.query.format === 'image') {
        const base64Data = qrDataUrl.replace(/^data:image\/png;base64,/, '');
        const img = Buffer.from(base64Data, 'base64');
        res.writeHead(200, {
          'Content-Type': 'image/png',
          'Content-Length': img.length,
        });
        return res.end(img);
      }

      res.json({ qr: qrDataUrl });
    } catch (_err: any) {
      res.status(500).json({ error: 'Failed to generate QR code' });
    }
  });

  /**
   * Simulate / Trigger WhatsApp Pairing Success (persisted across restarts)
   */
  app.post('/api/sessions/:sessionId/pair-success', async (req: Request, res: Response) => {
    const { sessionId } = req.params;
    const phone = req.body.phone || '919876543210';
    const storeId = req.body.storeId;
    const existing = sessionStore.get(sessionId) || { id: sessionId, status: 'CONNECTED' as const };
    const updated = await sessionStore.set(sessionId, {
      ...existing,
      status: 'CONNECTED',
      phone,
      storeId: storeId || existing.storeId,
      qrCode: undefined,
    });

    res.json({ success: true, session: updated });
  });

  /**
   * OpenWA Compatible Send Text Message Endpoint:
   * POST /api/sendText
   */
  app.post('/api/sendText', (req: Request, res: Response) => {
    const { chatId, text, session: sessionId = 'default' } = req.body;
    if (!chatId || !text) {
      return res.status(400).json({ error: 'Missing chatId or text' });
    }

    console.log(`[OpenWA Gateway] Outbound message to ${chatId} (Session: ${sessionId}): "${text}"`);
    res.json({
      id: `wamid_DM_${Date.now()}`,
      status: 'SENT',
      to: chatId,
      text,
      timestamp: Date.now(),
    });
  });

  /**
   * Simulate Incoming Customer Message:
   * POST /api/simulate/inbound
   */
  app.post('/api/simulate/inbound', async (req: Request, res: Response) => {
    const {
      from = '919876543210@c.us',
      body,
      type = 'chat',
      pushname = 'Demo Customer',
      mediaUrl,
      session: sessionId = 'default',
    } = req.body;

    const webhookPayload = {
      event: 'message',
      session: sessionId,
      payload: {
        id: `wamid_IN_${Date.now()}`,
        timestamp: Math.floor(Date.now() / 1000),
        from,
        to: '918888888888@c.us',
        body,
        type,
        hasMedia: type !== 'chat',
        mediaUrl,
        sender: { pushname },
      },
    };

    try {
      const coreRes = await axios.post(CORE_ENGINE_WEBHOOK, webhookPayload);
      res.json({ success: true, deliveredToCore: true, coreResponse: coreRes.data });
    } catch (err: any) {
      res.status(502).json({
        success: false,
        error: `Core engine webhook failed: ${err.message}`,
        payload: webhookPayload,
      });
    }
  });

  return { app, sessionStore, PORT, CORE_ENGINE_WEBHOOK };
}

if (require.main === module) {
  createGatewayApp().then(({ app, sessionStore, PORT, CORE_ENGINE_WEBHOOK }) => {
    const server = app.listen(PORT, () => {
      console.log(`🟢 DukaanMitra OpenWA Gateway listening on port ${PORT}`);
      console.log(`📡 Inbound Webhook forwarder target: ${CORE_ENGINE_WEBHOOK}`);
      console.log(`💾 Restored persisted sessions: ${sessionStore.keys().join(', ')}`);
      console.log(`📱 QR Pairing URL: http://localhost:${PORT}/api/default/auth/qr?format=image`);
    });

    process.on('SIGTERM', async () => {
      server.close(async () => {
        await sessionStore.close();
        process.exit(0);
      });
    });
  });
}
