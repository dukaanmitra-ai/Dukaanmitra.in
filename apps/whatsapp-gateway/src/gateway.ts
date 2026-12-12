import express, { NextFunction, Request, Response } from 'express';
import cors from 'cors';
import crypto from 'crypto';
import qrcode from 'qrcode';
import axios from 'axios';

export interface GatewayConfig {
  port?: number | string;
  coreEngineWebhook?: string;
  apiKey?: string;
  webhookSecret?: string;
  allowedOrigins?: string[];
  nodeEnv?: string;
}

interface SessionState {
  id: string;
  status: 'CONNECTED' | 'SCAN_QR_CODE' | 'STARTING' | 'STOPPED';
  qrCode?: string;
  phone?: string;
}

function timingSafeStringEqual(provided: string, expected: string): boolean {
  const providedBuf = Buffer.from(provided, 'utf8');
  const expectedBuf = Buffer.from(expected, 'utf8');
  if (providedBuf.length !== expectedBuf.length) {
    return false;
  }
  return crypto.timingSafeEqual(providedBuf, expectedBuf);
}

function extractApiKey(req: Request): string {
  const authHeader = req.header('authorization');
  if (authHeader) {
    const match = authHeader.match(/^Bearer\s+(.+)$/i);
    if (match) {
      return match[1].trim();
    }
  }
  const apiKeyHeader = req.header('x-api-key');
  return typeof apiKeyHeader === 'string' ? apiKeyHeader.trim() : '';
}

function parseAllowedOrigins(raw?: string): string[] {
  if (!raw) {
    return [];
  }
  return raw
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);
}

export function createGatewayApp(config: GatewayConfig = {}) {
  const nodeEnv = config.nodeEnv ?? process.env.NODE_ENV ?? 'development';
  const isProduction = nodeEnv === 'production';
  const apiKey = (config.apiKey ?? process.env.OPENWA_API_KEY ?? '').trim();
  const webhookSecret = (config.webhookSecret ?? process.env.OPENWA_WEBHOOK_SECRET ?? '').trim();
  const coreEngineWebhook =
    config.coreEngineWebhook ??
    process.env.CORE_WEBHOOK_URL ??
    'http://localhost:3000/whatsapp/openwa/webhook';
  const allowedOrigins =
    config.allowedOrigins ?? parseAllowedOrigins(process.env.OPENWA_ALLOWED_ORIGINS);

  if (isProduction && !apiKey) {
    throw new Error('OPENWA_API_KEY must be configured when NODE_ENV=production');
  }

  const app = express();

  app.use(
    cors({
      origin: (origin, callback) => {
        if (!origin) {
          return callback(null, false);
        }
        if (allowedOrigins.includes(origin)) {
          return callback(null, true);
        }
        return callback(null, false);
      },
      methods: ['GET', 'POST', 'OPTIONS'],
      allowedHeaders: ['Authorization', 'Content-Type', 'X-API-Key'],
    })
  );
  app.use(express.json());

  const sessions = new Map<string, SessionState>();

  // Initialize default session
  sessions.set('default', {
    id: 'default',
    status: 'SCAN_QR_CODE',
  });

  // Generate initial demo QR code for zero-setup instant merchant testing
  (async () => {
    try {
      const defaultQr = await qrcode.toDataURL('DUKAANMITRA_WHATSAPP_CONNECT_DEMO_QR');
      const def = sessions.get('default');
      if (def) def.qrCode = defaultQr;
    } catch (_e) {
      // Ignore startup demo QR generation errors
    }
  })();

  /**
   * Health check (accessible for container health checks without leaking internal config)
   */
  app.get('/health', (_req: Request, res: Response) => {
    res.json({
      status: 'online',
      gateway: 'DukaanMitra OpenWA Gateway',
      version: '1.0.0',
    });
  });

  /**
   * Shared-secret authentication middleware for all /api/* routes
   */
  const requireApiKey = (req: Request, res: Response, next: NextFunction) => {
    const providedKey = extractApiKey(req);
    if (!apiKey || !providedKey || !timingSafeStringEqual(providedKey, apiKey)) {
      return res.status(401).json({ error: 'Unauthorized' });
    }
    return next();
  };

  /**
   * Disable simulation and test-only endpoints in production
   */
  const blockInProduction = (_req: Request, res: Response, next: NextFunction) => {
    if (isProduction) {
      return res.status(403).json({ error: 'Endpoint disabled in production' });
    }
    return next();
  };

  app.use('/api', requireApiKey);

  /**
   * OpenWA Compatible Session Status Endpoint:
   * GET /api/sessions/:sessionId
   */
  app.get('/api/sessions/:sessionId', (req: Request, res: Response) => {
    const { sessionId } = req.params;
    const session = sessions.get(sessionId) || {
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
    let session = sessions.get(sessionId);
    if (!session) {
      session = { id: sessionId, status: 'SCAN_QR_CODE' };
      sessions.set(sessionId, session);
    }

    try {
      const rawQr = `dukaanmitra:session:${sessionId}:${Date.now()}`;
      const qrDataUrl = await qrcode.toDataURL(rawQr);
      session.qrCode = qrDataUrl;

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
   * Simulate / Trigger WhatsApp Pairing Success (non-production only)
   */
  app.post('/api/sessions/:sessionId/pair-success', blockInProduction, (req: Request, res: Response) => {
    const { sessionId } = req.params;
    const phone = req.body.phone || '919876543210';
    const session = sessions.get(sessionId) || { id: sessionId, status: 'CONNECTED' };
    session.status = 'CONNECTED';
    session.phone = phone;
    session.qrCode = undefined;
    sessions.set(sessionId, session);

    res.json({ success: true, session });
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
   * Simulate Incoming Customer Message (non-production only):
   * Useful for local testing, tests, and CLI demos
   * POST /api/simulate/inbound
   */
  app.post('/api/simulate/inbound', blockInProduction, async (req: Request, res: Response) => {
    const { from = '919876543210@c.us', body, type = 'chat', pushname = 'Demo Customer', mediaUrl } = req.body;

    if (!webhookSecret) {
      return res.status(500).json({
        success: false,
        error: 'OPENWA_WEBHOOK_SECRET is not configured',
      });
    }

    const webhookPayload = {
      event: 'message',
      session: 'default',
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

    const rawBody = JSON.stringify(webhookPayload);
    const signature = crypto
      .createHmac('sha256', webhookSecret)
      .update(rawBody, 'utf8')
      .digest('hex');

    try {
      const coreRes = await axios.post(coreEngineWebhook, rawBody, {
        headers: {
          'Content-Type': 'application/json',
          'X-OpenWA-Signature-256': `sha256=${signature}`,
        },
      });
      res.json({ success: true, deliveredToCore: true, coreResponse: coreRes.data });
    } catch (err: any) {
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
  const PORT = process.env.OPENWA_PORT || 2785;
  const CORE_ENGINE_WEBHOOK =
    process.env.CORE_WEBHOOK_URL || 'http://localhost:3000/whatsapp/openwa/webhook';

  let app: express.Express;
  try {
    app = createGatewayApp();
  } catch (err: any) {
    console.error(`[OpenWA Gateway] Startup aborted: ${err.message}`);
    process.exit(1);
  }

  app.listen(PORT, () => {
    console.log(`🟢 DukaanMitra OpenWA Gateway listening on port ${PORT}`);
    console.log(`📡 Inbound Webhook forwarder target: ${CORE_ENGINE_WEBHOOK}`);
  });
}
