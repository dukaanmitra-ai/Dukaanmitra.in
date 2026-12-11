import express, { Request, Response, Express } from 'express';
import cors from 'cors';
import qrcode from 'qrcode';
import axios from 'axios';
import fs from 'fs';
import path from 'path';

export interface SessionState {
  id: string;
  status: 'CONNECTED' | 'SCAN_QR_CODE' | 'STARTING' | 'STOPPED' | 'FAILED';
  qrCode?: string;
  phone?: string;
  updatedAt?: string;
}

export interface WhatsAppTransport {
  readonly name: string;
  isConfigured(): boolean;
  sendText(to: string, text: string, sessionId: string): Promise<{ id: string; status: string }>;
}

function logStructured(level: 'info' | 'warn' | 'error', operation: string, details: Record<string, unknown>): void {
  const payload = JSON.stringify({
    level,
    component: 'WhatsAppGateway',
    operation,
    ...details,
    timestamp: new Date().toISOString(),
  });
  if (level === 'error') {
    console.error(payload);
  } else if (level === 'warn') {
    console.warn(payload);
  } else {
    console.log(payload);
  }
}

export class MetaCloudApiTransport implements WhatsAppTransport {
  readonly name = 'meta_cloud_api';
  private apiUrl: string;
  private accessToken: string;
  private phoneNumberId: string;

  constructor(
    apiUrl: string = process.env.WHATSAPP_API_URL || 'https://graph.facebook.com/v21.0',
    accessToken: string = process.env.WHATSAPP_ACCESS_TOKEN || '',
    phoneNumberId: string = process.env.WHATSAPP_PHONE_NUMBER_ID || ''
  ) {
    this.apiUrl = apiUrl.replace(/\/+$/, '');
    this.accessToken = accessToken.trim();
    this.phoneNumberId = phoneNumberId.trim();
  }

  isConfigured(): boolean {
    return Boolean(this.accessToken && this.phoneNumberId);
  }

  async sendText(to: string, text: string, _sessionId: string): Promise<{ id: string; status: string }> {
    if (!this.isConfigured()) {
      throw new Error('Meta WhatsApp Cloud API is not configured (set WHATSAPP_ACCESS_TOKEN and WHATSAPP_PHONE_NUMBER_ID)');
    }

    const recipient = to.replace(/@c\.us$/i, '').replace(/[^\d+]/g, '');
    if (!recipient) {
      throw new Error(`Invalid recipient chatId/phone: "${to}"`);
    }

    const response = await axios.post(
      `${this.apiUrl}/${this.phoneNumberId}/messages`,
      {
        messaging_product: 'whatsapp',
        to: recipient,
        type: 'text',
        text: { body: text },
      },
      {
        headers: {
          Authorization: `Bearer ${this.accessToken}`,
          'Content-Type': 'application/json',
        },
        timeout: 15000,
      }
    );

    const providerId = response.data?.messages?.[0]?.id;
    if (!providerId) {
      throw new Error('WhatsApp Cloud API response did not include a message ID');
    }

    return { id: providerId, status: 'SENT' };
  }
}

class FileSessionStore {
  private filePath: string;
  private sessions: Map<string, SessionState> = new Map();

  constructor(sessionDir: string) {
    this.filePath = path.join(sessionDir, 'sessions.json');
    this.load();
  }

  private load(): void {
    try {
      if (fs.existsSync(this.filePath)) {
        const raw = fs.readFileSync(this.filePath, 'utf8');
        const parsed = JSON.parse(raw) as Record<string, SessionState>;
        for (const [key, val] of Object.entries(parsed)) {
          this.sessions.set(key, val);
        }
      }
    } catch (err) {
      logStructured('warn', 'session_store_load', {
        filePath: this.filePath,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  private persist(): void {
    try {
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
      const obj: Record<string, SessionState> = {};
      for (const [k, v] of this.sessions.entries()) {
        obj[k] = v;
      }
      fs.writeFileSync(this.filePath, JSON.stringify(obj, null, 2), 'utf8');
    } catch (err) {
      logStructured('error', 'session_store_persist', {
        filePath: this.filePath,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  get(id: string): SessionState | undefined {
    return this.sessions.get(id);
  }

  set(id: string, state: SessionState): void {
    this.sessions.set(id, { ...state, updatedAt: new Date().toISOString() });
    this.persist();
  }

  keys(): string[] {
    return Array.from(this.sessions.keys());
  }
}

export interface GatewayOptions {
  transport?: WhatsAppTransport;
  coreWebhookUrl?: string;
  sessionDataPath?: string;
  port?: number | string;
}

export function createGatewayApp(options: GatewayOptions = {}): Express {
  const app = express();
  const port = options.port ?? process.env.OPENWA_PORT ?? process.env.PORT ?? 2785;
  const coreWebhookUrl =
    options.coreWebhookUrl ??
    process.env.CORE_WEBHOOK_URL ??
    'http://localhost:3000/whatsapp/openwa/webhook';
  const sessionDataPath =
    options.sessionDataPath ??
    process.env.SESSION_DATA_PATH ??
    path.resolve(process.cwd(), 'data', 'sessions');

  const transport: WhatsAppTransport = options.transport ?? new MetaCloudApiTransport();
  const sessionStore = new FileSessionStore(sessionDataPath);

  app.use(cors());
  app.use(express.json());

  const isProduction = () => process.env.NODE_ENV === 'production';

  // Ensure default session exists based on transport readiness
  if (!sessionStore.get('default')) {
    sessionStore.set('default', {
      id: 'default',
      status: transport.isConfigured() ? 'CONNECTED' : 'STOPPED',
    });
  }

  /**
   * Health check & readiness endpoint.
   * Marks unhealthy (HTTP 503) in production when the WhatsApp transport is not configured.
   */
  app.get('/health', (_req: Request, res: Response) => {
    const configured = transport.isConfigured();
    const healthy = configured || !isProduction();

    res.status(healthy ? 200 : 503).json({
      status: healthy ? 'online' : 'unhealthy',
      gateway: 'DukaanMitra WhatsApp Gateway',
      version: '1.0.0',
      port,
      transport: transport.name,
      transportConfigured: configured,
      coreEngineWebhook: coreWebhookUrl,
      activeSessions: sessionStore.keys(),
      ...(healthy ? {} : { error: 'WhatsApp transport is not configured for production' }),
    });
  });

  /**
   * Session status endpoint: GET /api/sessions/:sessionId
   */
  app.get('/api/sessions/:sessionId', (req: Request, res: Response) => {
    const { sessionId } = req.params;
    const stored = sessionStore.get(sessionId);
    if (transport.isConfigured()) {
      const state: SessionState = stored
        ? { ...stored, status: 'CONNECTED' }
        : { id: sessionId, status: 'CONNECTED' };
      return res.json(state);
    }
    const fallback: SessionState = stored || { id: sessionId, status: 'STOPPED' };
    res.json(fallback);
  });

  /**
   * QR code retrieval endpoint: GET /api/:sessionId/auth/qr
   * Disabled in production (never emits dummy QR codes).
   */
  app.get('/api/:sessionId/auth/qr', async (req: Request, res: Response) => {
    if (isProduction()) {
      return res.status(503).json({
        error: 'Dummy QR code generation is disabled in production; configure Meta Cloud API credentials or a real WhatsApp session provider.',
      });
    }

    const { sessionId } = req.params;
    let session = sessionStore.get(sessionId);
    if (!session) {
      session = { id: sessionId, status: 'SCAN_QR_CODE' };
    }

    try {
      const rawQr = `dukaanmitra:dev-session:${sessionId}:${Date.now()}`;
      const qrDataUrl = await qrcode.toDataURL(rawQr);
      session.qrCode = qrDataUrl;
      sessionStore.set(sessionId, session);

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
    } catch (err: any) {
      logStructured('error', 'generate_qr', { sessionId, error: err?.message || String(err) });
      res.status(500).json({ error: 'Failed to generate QR code' });
    }
  });

  /**
   * Non-production pairing simulation helper: POST /api/sessions/:sessionId/pair-success
   */
  app.post('/api/sessions/:sessionId/pair-success', (req: Request, res: Response) => {
    if (isProduction()) {
      return res.status(403).json({ error: 'Pairing simulation is disabled in production' });
    }

    const { sessionId } = req.params;
    const phone = req.body.phone || '919876543210';
    const session: SessionState = {
      ...(sessionStore.get(sessionId) || { id: sessionId, status: 'CONNECTED' }),
      status: 'CONNECTED',
      phone,
      qrCode: undefined,
    };
    sessionStore.set(sessionId, session);
    res.json({ success: true, session });
  });

  /**
   * Outbound text message endpoint: POST /api/sendText
   * Sends via real WhatsApp transport and returns the real provider message ID,
   * or propagates an HTTP error on delivery failure / unconfigured transport.
   */
  app.post('/api/sendText', async (req: Request, res: Response) => {
    const { chatId, text, session: sessionId = 'default' } = req.body || {};
    if (!chatId || !text) {
      return res.status(400).json({ error: 'Missing chatId or text' });
    }

    if (!transport.isConfigured()) {
      if (!isProduction() && process.env.WHATSAPP_TRANSPORT === 'mock') {
        logStructured('warn', 'sendText_dev_mock', { chatId, sessionId });
        return res.json({
          id: `dev_mock_${Date.now()}`,
          status: 'SENT',
          to: chatId,
          text,
          mock: true,
          timestamp: Date.now(),
        });
      }

      const msg = 'WhatsApp transport is not configured; cannot deliver outbound message';
      logStructured('error', 'sendText_unconfigured', { chatId, sessionId, transport: transport.name });
      return res.status(503).json({ error: msg });
    }

    try {
      const result = await transport.sendText(chatId, text, sessionId);
      return res.json({
        id: result.id,
        status: result.status,
        to: chatId,
        text,
        timestamp: Date.now(),
      });
    } catch (err: any) {
      const statusCode = err?.response?.status && err.response.status >= 400 ? 502 : 502;
      const errMsg = err?.response?.data?.error?.message || err?.message || 'WhatsApp delivery failed';
      logStructured('error', 'sendText_failed', {
        chatId,
        sessionId,
        transport: transport.name,
        error: errMsg,
      });
      return res.status(statusCode).json({
        error: errMsg,
        transport: transport.name,
      });
    }
  });

  /**
   * Simulate Incoming Customer Message (strictly gated to non-production).
   * POST /api/simulate/inbound
   */
  app.post('/api/simulate/inbound', async (req: Request, res: Response) => {
    const simAllowed = !isProduction() && process.env.ENABLE_SIMULATE_INBOUND !== 'false';
    if (!simAllowed) {
      return res.status(403).json({
        error: '/api/simulate/inbound is disabled in production (non-production only)',
      });
    }

    const { from = '919876543210@c.us', body, type = 'chat', pushname = 'Demo Customer', mediaUrl } = req.body || {};

    const webhookPayload = {
      event: 'message',
      session: 'default',
      payload: {
        id: `sim_in_${Date.now()}`,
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
      const coreRes = await axios.post(coreWebhookUrl, webhookPayload);
      res.json({ success: true, deliveredToCore: true, coreResponse: coreRes.data });
    } catch (err: any) {
      logStructured('error', 'simulate_inbound_failed', { error: err?.message || String(err) });
      res.status(502).json({
        success: false,
        error: `Core engine webhook failed: ${err.message}`,
        payload: webhookPayload,
      });
    }
  });

  return app;
}

if (require.main === module) {
  const PORT = process.env.OPENWA_PORT || process.env.PORT || 2785;
  const app = createGatewayApp({ port: PORT });
  app.listen(PORT, () => {
    logStructured('info', 'startup', {
      port: PORT,
      nodeEnv: process.env.NODE_ENV || 'development',
      coreWebhookUrl: process.env.CORE_WEBHOOK_URL || 'http://localhost:3000/whatsapp/openwa/webhook',
    });
  });
}
