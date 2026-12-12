import "dotenv/config";
import express, { Request, Response, NextFunction } from "express";
import path from "path";
import { createServer as createViteServer } from "vite";
import Razorpay from "razorpay";
import compression from "compression";
import crypto from "crypto";
import { z } from "zod";
import { createSupportTicketHandler } from "./server/supportTickets";
import {
  extractClientIp,
  handleLeadSubmission,
  recordVerifiedPaymentOnLead,
} from "./lib/leads-service";
import { verifyRazorpaySignature } from "./lib/verifyRazorpaySignature";

export const PLAN_DETAILS: Record<"basic" | "pro", { amount: number; name: string }> = {
  basic: { amount: 1999, name: "Basic Plan" },
  pro: { amount: 4999, name: "Pro Plan" },
};

const createOrderSchema = z.object({
  plan: z.enum(["basic", "pro"]),
  receipt: z.string().min(1).max(40).optional(),
});

const verifyPaymentSchema = z.object({
  razorpay_order_id: z.string().min(1),
  razorpay_payment_id: z.string().min(1),
  razorpay_signature: z.string().min(1),
});

export interface AuthenticatedUser {
  uid: string;
  role?: string;
}

interface AuthenticatedRequest extends Request {
  auth?: AuthenticatedUser;
}

export interface OrderRecord {
  orderId: string;
  userId: string;
  plan: "basic" | "pro";
  amount: number;
  currency: string;
  verified: boolean;
  paymentId?: string;
  createdAt: number;
}

export interface CreateAppOptions {
  verifyToken?: (token: string) => Promise<AuthenticatedUser | null> | AuthenticatedUser | null;
  authSecret?: string;
  razorpayFactory?: (keyId: string, keySecret: string) => {
    orders: {
      create: (opts: { amount: number; currency: string; receipt: string; notes?: Record<string, string> }) => Promise<{
        id: string;
        amount: number | string;
        currency: string;
      }>;
    };
  };
  orderStore?: Map<string, OrderRecord>;
}

function base64UrlEncode(input: Buffer | string): string {
  const buf = typeof input === "string" ? Buffer.from(input, "utf8") : input;
  return buf.toString("base64").replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
}

function base64UrlDecode(input: string): string {
  const padded = input.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (input.length % 4)) % 4);
  return Buffer.from(padded, "base64").toString("utf8");
}

export function signBearerToken(
  payload: { sub: string; role?: string; exp?: number },
  secret: string
): string {
  const header = base64UrlEncode(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const nowSec = Math.floor(Date.now() / 1000);
  const body = base64UrlEncode(
    JSON.stringify({
      sub: payload.sub,
      role: payload.role ?? "owner",
      iat: nowSec,
      exp: payload.exp ?? nowSec + 3600,
    })
  );
  const signature = base64UrlEncode(
    crypto.createHmac("sha256", secret).update(`${header}.${body}`).digest()
  );
  return `${header}.${body}.${signature}`;
}

export function verifyHs256Token(token: string, secret: string): AuthenticatedUser | null {
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [headerB64, payloadB64, sigB64] = parts;
  if (!headerB64 || !payloadB64 || !sigB64) return null;

  let header: { alg?: string };
  let payload: Record<string, unknown>;
  try {
    header = JSON.parse(base64UrlDecode(headerB64));
    payload = JSON.parse(base64UrlDecode(payloadB64));
  } catch {
    return null;
  }

  if (header?.alg !== "HS256") return null;

  const expectedSig = base64UrlEncode(
    crypto.createHmac("sha256", secret).update(`${headerB64}.${payloadB64}`).digest()
  );
  const sigBuf = Buffer.from(sigB64, "utf8");
  const expectedBuf = Buffer.from(expectedSig, "utf8");
  if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
    return null;
  }

  const nowSec = Math.floor(Date.now() / 1000);
  if (typeof payload.exp === "number" && payload.exp <= nowSec) {
    return null;
  }

  const uid =
    typeof payload.sub === "string"
      ? payload.sub
      : typeof payload.uid === "string"
        ? payload.uid
        : typeof payload.userId === "string"
          ? payload.userId
          : "";
  if (!uid) return null;

  return {
    uid,
    role: typeof payload.role === "string" ? payload.role : "owner",
  };
}

function timingSafeHexEqual(a: string, b: string): boolean {
  const aBuf = Buffer.from(a, "utf8");
  const bBuf = Buffer.from(b, "utf8");
  if (aBuf.length !== bBuf.length) {
    return false;
  }
  return crypto.timingSafeEqual(aBuf, bBuf);
}

export function createApp(options: CreateAppOptions = {}) {
  const app = express();
  const orderStore = options.orderStore ?? new Map<string, OrderRecord>();

  // Gzip compression for all text-based assets (HTML, CSS, JS, etc.)
  app.use(compression());

  // JSON request body parser
  app.use(express.json());

  // Security headers and crawl optimization
  app.use((req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "SAMEORIGIN");
    res.setHeader("X-XSS-Protection", "1; mode=block");
    next();
  });

  // WWW to non-WWW redirect & SSL enforcement (Canonical Host redirect)
  app.use((req, res, next) => {
    const host = req.headers.host || "";
    const isWww = host.startsWith("www.");
    const isHttp = req.headers["x-forwarded-proto"] === "http";

    if (isWww || isHttp) {
      const cleanHost = isWww ? host.slice(4) : host;
      if (host.includes("dukaanmitra.in")) {
        return res.redirect(301, `https://${cleanHost}${req.originalUrl}`);
      }
    }
    next();
  });

  const requireAuth = async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    const authHeader = req.headers.authorization;
    if (!authHeader || typeof authHeader !== "string") {
      return res.status(401).json({ error: "Unauthorized" });
    }
    const match = authHeader.match(/^Bearer\s+(\S+)$/i);
    if (!match || !match[1]) {
      return res.status(401).json({ error: "Unauthorized" });
    }

    const token = match[1].trim();
    try {
      let user: AuthenticatedUser | null = null;
      if (options.verifyToken) {
        user = await options.verifyToken(token);
      } else {
        const secret = (options.authSecret ?? process.env.AUTH_JWT_SECRET ?? process.env.APP_SECRET ?? "").trim();
        if (!secret) {
          return res.status(500).json({ error: "Authentication secret is not configured" });
        }
        user = verifyHs256Token(token, secret);
      }

      if (!user) {
        return res.status(401).json({ error: "Unauthorized" });
      }
      req.auth = user;
      return next();
    } catch {
      return res.status(401).json({ error: "Unauthorized" });
    }
  };

  // Public health endpoint
  app.get("/api/health", (_req, res) => {
    res.json({ status: "ok" });
  });

  app.post("/api/leads", async (req, res) => {
    const clientIp = extractClientIp(
      req.headers as Record<string, string | string[] | undefined>,
      req.socket?.remoteAddress
    );
    const result = await handleLeadSubmission(req.body, clientIp);
    if (result.headers) {
      for (const [key, value] of Object.entries(result.headers)) {
        res.setHeader(key, value);
      }
    }
    return res.status(result.statusCode).json(result.body);
  });

  app.post("/api/create-order", requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const keyId = (process.env.RAZORPAY_KEY_ID || "").trim();
      const keySecret = (process.env.RAZORPAY_KEY_SECRET || "").trim();
      if (!keyId || !keySecret) {
        return res.status(500).json({ error: "Payment gateway is not configured" });
      }

      const parsed = createOrderSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: "Invalid plan selection. Expected 'basic' or 'pro'." });
      }

      const { plan, receipt } = parsed.data;
      const planInfo = PLAN_DETAILS[plan];
      const amountInPaise = planInfo.amount * 100;
      const userId = req.auth!.uid;

      const instance = options.razorpayFactory
        ? options.razorpayFactory(keyId, keySecret)
        : new Razorpay({
            key_id: keyId,
            key_secret: keySecret,
          });

      const order = await instance.orders.create({
        amount: amountInPaise,
        currency: "INR",
        receipt: receipt || `receipt_${Date.now()}`,
        notes: { userId, plan },
      });

      orderStore.set(order.id, {
        orderId: order.id,
        userId,
        plan,
        amount: amountInPaise,
        currency: order.currency || "INR",
        verified: false,
        createdAt: Date.now(),
      });

      return res.json({
        order_id: order.id,
        amount: amountInPaise,
        currency: order.currency || "INR",
        plan,
      });
    } catch (error) {
      console.error("Razorpay create-order error:", error);
      return res.status(500).json({ error: "Failed to create order" });
    }
  });

  app.post("/api/create-subscription", requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const { storeId = "default-store", planKey = "merchant_pro" } = req.body || {};
      const coreEngineUrl = process.env.CORE_ENGINE_URL;

      if (coreEngineUrl) {
        const upstream = await fetch(
          `${coreEngineUrl}/api/stores/${encodeURIComponent(storeId)}/subscription/checkout`,
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              ...(req.headers.authorization ? { Authorization: req.headers.authorization } : {}),
            },
            body: JSON.stringify({ planKey }),
          }
        );
        const data = await upstream.json();
        return res.status(upstream.status).json(data);
      }

      const keyId = (process.env.RAZORPAY_KEY_ID || "").trim();
      const keySecret = (process.env.RAZORPAY_KEY_SECRET || "").trim();
      if (!keyId || !keySecret) {
        return res.status(500).json({ error: "Payment gateway is not configured" });
      }
      const instance = new Razorpay({ key_id: keyId, key_secret: keySecret });
      const planId =
        planKey === "growth_supply"
          ? process.env.RAZORPAY_PLAN_GROWTH_SUPPLY || "plan_growth_supply"
          : process.env.RAZORPAY_PLAN_MERCHANT_PRO || "plan_merchant_pro";
      const sub = await (instance.subscriptions as any).create({
        plan_id: planId,
        total_count: 120,
        customer_notify: 1,
        notes: { storeId, planKey, userId: req.auth!.uid },
      });
      return res.json({
        subscription_id: sub.id,
        key_id: keyId,
        planKey,
      });
    } catch (error) {
      console.error("Razorpay create-subscription error:", error);
      res.status(500).json({ error: "Failed to create subscription" });
    }
  });

  app.post("/api/verify-payment", requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const body = req.body && typeof req.body === "object" ? (req.body as Record<string, unknown>) : {};
      const {
        storeId,
        planKey,
        razorpay_subscription_id,
        razorpay_payment_id: subPaymentId,
        razorpay_signature: subSignature,
      } = body;

      const coreEngineUrl = process.env.CORE_ENGINE_URL;
      if (
        coreEngineUrl &&
        typeof storeId === "string" &&
        storeId.trim() &&
        typeof razorpay_subscription_id === "string" &&
        razorpay_subscription_id.trim() &&
        typeof subPaymentId === "string" &&
        subPaymentId.trim() &&
        typeof subSignature === "string" &&
        subSignature.trim()
      ) {
        const upstream = await fetch(
          `${coreEngineUrl}/api/stores/${encodeURIComponent(storeId)}/subscription/verify`,
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              ...(req.headers.authorization ? { Authorization: req.headers.authorization } : {}),
            },
            body: JSON.stringify({
              planKey,
              razorpay_subscription_id,
              razorpay_payment_id: subPaymentId,
              razorpay_signature: subSignature,
            }),
          }
        );
        const data = await upstream.json();
        return res.status(upstream.status).json(data);
      }

      const secret = (process.env.RAZORPAY_KEY_SECRET || "").trim();
      if (!secret) {
        return res.status(500).json({ success: false, error: "Payment gateway secret is not configured" });
      }

      const parsed = verifyPaymentSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ success: false, error: "Missing required fields" });
      }

      const { razorpay_order_id, razorpay_payment_id, razorpay_signature } = parsed.data;
      const userId = req.auth!.uid;

      const orderRecord = orderStore.get(razorpay_order_id);
      if (!orderRecord || orderRecord.userId !== userId) {
        return res.status(403).json({
          success: false,
          error: "Order is not associated with the authenticated user",
        });
      }

      const result = verifyRazorpaySignature(
        {
          razorpay_order_id,
          razorpay_payment_id,
          razorpay_signature: razorpay_signature.trim(),
        },
        secret
      );

      if (!result.ok) {
        return res.status(result.status).json({ success: false, error: result.error });
      }

      orderRecord.verified = true;
      orderRecord.paymentId = razorpay_payment_id;

      const { lead_id, plan_name } = body;
      if (typeof lead_id === "string" && lead_id.trim()) {
        await recordVerifiedPaymentOnLead({
          leadId: lead_id.trim(),
          orderId: razorpay_order_id,
          paymentId: razorpay_payment_id,
          planName: typeof plan_name === "string" ? plan_name : PLAN_DETAILS[orderRecord.plan].name,
          amount: orderRecord.amount,
        });
      }

      return res.status(result.status).json({
        success: true,
        message: result.message,
        order_id: razorpay_order_id,
        plan: orderRecord.plan,
        user_id: userId,
      });
    } catch (error) {
      console.error("Razorpay verify-payment error:", error);
      return res.status(500).json({ success: false, error: "Verification failed" });
    }
  });

  app.post("/api/support-tickets", createSupportTicketHandler());

  return app;
}

async function startServer() {
  const app = createApp();
  const PORT = Number(process.env.PORT) || 3000;

  // Vite middleware for development
  if (process.env.NODE_ENV !== "production") {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), "dist");
    
    // Serve static files with intelligent cache control
    app.use(express.static(distPath, {
      maxAge: "1y",
      immutable: true,
      setHeaders: (res, filePath) => {
        // Force revalidation for HTML, XML sitemaps, robots.txt, service worker, and PWA manifest
        const ext = path.extname(filePath);
        const baseName = path.basename(filePath);
        if (
          ext === ".html" ||
          ext === ".xml" ||
          baseName === "robots.txt" ||
          baseName === "sw.js" ||
          baseName === "manifest.json" ||
          baseName === "manifest.webmanifest"
        ) {
          res.setHeader("Cache-Control", "public, max-age=0, must-revalidate");
        } else {
          // Cache fingerprinted and static assets (images, js, css, etc.) immutably
          res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
        }
      }
    }));

    // Handle SPA fallback. Prevent files with file extensions (e.g. .png, .js, .css, .json)
    // that don't exist from falling back to index.html with a 200 OK status.
    app.get("*", (req, res) => {
      const ext = path.extname(req.path);
      if (ext && ext !== ".html") {
        return res.status(404).send("Not Found");
      }
      res.sendFile(path.join(distPath, "index.html"));
    });
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`Server running on http://localhost:${PORT}`);
  });
}

if (!process.env.VITEST) {
  startServer();
}
