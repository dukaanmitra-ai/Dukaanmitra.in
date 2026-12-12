import "dotenv/config";
import express, { Request, Response, NextFunction } from "express";
import path from "path";
import { createServer as createViteServer } from "vite";
import Razorpay from "razorpay";
import compression from "compression";
import crypto from "crypto";
import { initializeApp, getApps } from "firebase/app";
import {
  getFirestore,
  collection,
  addDoc,
  serverTimestamp,
} from "firebase/firestore";
import firebaseConfig from "./firebase-applet-config.json";
import {
  waitlistLeadSchema,
  contactInquirySchema,
  standeeOrderSchema,
  normalizePhone,
} from "./lib/leadSchemas";
import { createSupportTicketHandler } from "./server/supportTickets";
import {
  extractClientIp,
  handleLeadSubmission,
  recordVerifiedPaymentOnLead,
} from "./lib/leads-service";
import { verifyRazorpaySignature } from "./lib/verifyRazorpaySignature";

export interface LeadPersistence {
  saveWaitlistLead: (data: {
    fullName: string;
    phone: string;
    shopName: string;
  }) => Promise<{ id: string }>;
  saveContactInquiry: (data: {
    name: string;
    phone: string;
    message: string;
  }) => Promise<{ id: string }>;
  saveStandeeOrder: (data: {
    shopName: string;
    upiId: string;
    phone: string;
    storeId: string;
  }) => Promise<{ id: string }>;
}

export interface RateLimitConfig {
  windowMs: number;
  maxRequests: number;
}

function getFirestoreDb() {
  const app =
    getApps().length > 0 ? getApps()[0] : initializeApp(firebaseConfig);
  return getFirestore(app, firebaseConfig.firestoreDatabaseId);
}

const defaultPersistence: LeadPersistence = {
  async saveWaitlistLead(data) {
    const db = getFirestoreDb();
    const docRef = await addDoc(collection(db, "waitlist_leads"), {
      fullName: data.fullName,
      phone: data.phone,
      shopName: data.shopName,
      source: "landing_waitlist",
      createdAt: serverTimestamp(),
    });
    return { id: docRef.id };
  },
  async saveContactInquiry(data) {
    const db = getFirestoreDb();
    const docRef = await addDoc(collection(db, "contact_inquiries"), {
      name: data.name,
      phone: data.phone,
      message: data.message,
      source: "contact_page",
      createdAt: serverTimestamp(),
    });
    return { id: docRef.id };
  },
  async saveStandeeOrder(data) {
    const db = getFirestoreDb();
    const docRef = await addDoc(collection(db, "standee_orders"), {
      shopName: data.shopName,
      upiId: data.upiId,
      phone: data.phone,
      storeId: data.storeId,
      status: "requested",
      createdAt: serverTimestamp(),
    });
    return { id: docRef.id };
  },
};

export function createRateLimiter(config: RateLimitConfig) {
  const hits = new Map<string, { count: number; resetAt: number }>();

  return (req: Request, res: Response, next: NextFunction) => {
    const forwarded = req.headers["x-forwarded-for"];
    const clientIp =
      (typeof forwarded === "string" ? forwarded.split(",")[0].trim() : "") ||
      req.ip ||
      req.socket?.remoteAddress ||
      "unknown";
    const key = `${req.path}:${clientIp}`;
    const now = Date.now();

    // Periodically purge expired buckets to bound memory
    if (hits.size > 1000) {
      for (const [k, entry] of hits.entries()) {
        if (entry.resetAt <= now) {
          hits.delete(k);
        }
      }
    }

    const current = hits.get(key);
    if (!current || current.resetAt <= now) {
      hits.set(key, { count: 1, resetAt: now + config.windowMs });
      return next();
    }

    if (current.count >= config.maxRequests) {
      const retryAfterSeconds = Math.max(
        1,
        Math.ceil((current.resetAt - now) / 1000),
      );
      res.setHeader("Retry-After", String(retryAfterSeconds));
      return res.status(429).json({
        error: "Too many requests. Please try again in a few minutes.",
      });
    }

    current.count += 1;
    return next();
  };
}

export function createApp(options?: {
  persistence?: LeadPersistence;
  rateLimit?: RateLimitConfig;
}) {
  const app = express();
  const persistence = options?.persistence ?? defaultPersistence;
  const leadRateLimiter = createRateLimiter(
    options?.rateLimit ?? { windowMs: 15 * 60 * 1000, maxRequests: 10 },
  );

  // Gzip compression for all text-based assets (HTML, CSS, JS, etc.)
  app.use(compression());

  // JSON request body parser
  app.use(express.json({ limit: "64kb" }));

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

  // API routes
  app.get("/api/health", (req, res) => {
    res.json({ status: "ok" });
  });

  app.post("/api/waitlist", leadRateLimiter, async (req, res) => {
    const parsed = waitlistLeadSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        error: parsed.error.issues[0]?.message || "Invalid waitlist input.",
        issues: parsed.error.issues,
      });
    }

    try {
      const result = await persistence.saveWaitlistLead({
        fullName: parsed.data.fullName,
        phone: normalizePhone(parsed.data.phone),
        shopName: parsed.data.shopName,
      });
      return res.status(201).json({
        id: result.id,
        status: "created",
        message: "You are on the DukaanMitra waitlist!",
      });
    } catch (error) {
      console.error("Waitlist persistence error:", error);
      return res.status(500).json({
        error: "Unable to save your waitlist spot right now. Please try again.",
      });
    }
  });

  app.post("/api/contact", leadRateLimiter, async (req, res) => {
    const parsed = contactInquirySchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        error: parsed.error.issues[0]?.message || "Invalid contact inquiry.",
        issues: parsed.error.issues,
      });
    }

    try {
      const result = await persistence.saveContactInquiry({
        name: parsed.data.name,
        phone: normalizePhone(parsed.data.phone),
        message: parsed.data.message,
      });
      return res.status(201).json({
        id: result.id,
        status: "created",
        message: "Inquiry received. We will connect with you on WhatsApp shortly.",
      });
    } catch (error) {
      console.error("Contact inquiry persistence error:", error);
      return res.status(500).json({
        error: "Unable to submit your inquiry right now. Please try again.",
      });
    }
  });

  app.post("/api/standee-orders", leadRateLimiter, async (req, res) => {
    const parsed = standeeOrderSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        error: parsed.error.issues[0]?.message || "Invalid standee order.",
        issues: parsed.error.issues,
      });
    }

    try {
      const result = await persistence.saveStandeeOrder({
        shopName: parsed.data.shopName,
        upiId: parsed.data.upiId,
        phone: normalizePhone(parsed.data.phone),
        storeId: parsed.data.storeId,
      });
      return res.status(201).json({
        id: result.id,
        status: "created",
        message: "Acrylic standee order request submitted.",
      });
    } catch (error) {
      console.error("Standee order persistence error:", error);
      return res.status(500).json({
        error: "Unable to submit your acrylic standee request right now. Please try again.",
      });
    }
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

  app.post("/api/create-order", async (req, res) => {
    try {
      const { amount, currency = "INR", receipt } = req.body;
      if (!amount || amount < 100) {
        return res.status(400).json({ error: "Amount must be at least 100 paise" });
      }

      const instance = new Razorpay({
        key_id: process.env.RAZORPAY_KEY_ID || "",
        key_secret: process.env.RAZORPAY_KEY_SECRET || "",
      });

      const options = {
        amount,
        currency,
        receipt: receipt || `receipt_${Date.now()}`,
      };

      const order = await instance.orders.create(options);
      res.json({
        order_id: order.id,
        amount: order.amount,
        currency: order.currency,
      });
    } catch (error) {
      console.error("Razorpay create-order error:", error);
      res.status(500).json({ error: "Failed to create order" });
    }
  });

  app.post("/api/create-subscription", async (req, res) => {
    try {
      const { storeId = "default-store", planKey = "merchant_pro" } = req.body;
      const coreEngineUrl = process.env.CORE_ENGINE_URL;

      if (coreEngineUrl) {
        const upstream = await fetch(
          `${coreEngineUrl}/api/stores/${encodeURIComponent(storeId)}/subscription/checkout`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ planKey }),
          }
        );
        const data = await upstream.json();
        return res.status(upstream.status).json(data);
      }

      const keyId = process.env.RAZORPAY_KEY_ID || "";
      const keySecret = process.env.RAZORPAY_KEY_SECRET || "";
      if (keyId && keySecret && !keyId.startsWith("rzp_test_dummy")) {
        const instance = new Razorpay({ key_id: keyId, key_secret: keySecret });
        const planId =
          planKey === "growth_supply"
            ? process.env.RAZORPAY_PLAN_GROWTH_SUPPLY || "plan_growth_supply"
            : process.env.RAZORPAY_PLAN_MERCHANT_PRO || "plan_merchant_pro";
        const sub = await (instance.subscriptions as any).create({
          plan_id: planId,
          total_count: 120,
          customer_notify: 1,
          notes: { storeId, planKey },
        });
        return res.json({
          subscription_id: sub.id,
          key_id: keyId,
          planKey,
        });
      }

      return res.json({
        subscription_id: `sub_${crypto.randomBytes(8).toString("hex")}`,
        key_id: keyId || "rzp_test_dummy",
        planKey,
      });
    } catch (error) {
      console.error("Razorpay create-subscription error:", error);
      res.status(500).json({ error: "Failed to create subscription" });
    }
  });

  app.post("/api/verify-payment", async (req, res) => {
    try {
      const body = req.body && typeof req.body === "object" ? req.body : {};
      const {
        storeId,
        planKey,
        razorpay_subscription_id,
        razorpay_payment_id,
        razorpay_signature,
      } = body;

      const coreEngineUrl = process.env.CORE_ENGINE_URL;
      if (
        coreEngineUrl &&
        typeof storeId === "string" &&
        storeId.trim() &&
        typeof razorpay_subscription_id === "string" &&
        razorpay_subscription_id.trim() &&
        typeof razorpay_payment_id === "string" &&
        razorpay_payment_id.trim() &&
        typeof razorpay_signature === "string" &&
        razorpay_signature.trim()
      ) {
        const upstream = await fetch(
          `${coreEngineUrl}/api/stores/${encodeURIComponent(storeId)}/subscription/verify`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              planKey,
              razorpay_subscription_id,
              razorpay_payment_id,
              razorpay_signature,
            }),
          }
        );
        const data = await upstream.json();
        return res.status(upstream.status).json(data);
      }

      const result = verifyRazorpaySignature(req.body, process.env.RAZORPAY_KEY_SECRET);

      if ("error" in result) {
        return res.status(result.status).json({ success: false, error: result.error });
      }

      const {
        razorpay_order_id,
        lead_id,
        plan_name,
        amount,
      } = body as Record<string, unknown>;

      if (typeof lead_id === "string" && lead_id.trim()) {
        await recordVerifiedPaymentOnLead({
          leadId: lead_id.trim(),
          orderId: String(razorpay_order_id || razorpay_subscription_id || ""),
          paymentId: String(razorpay_payment_id || ""),
          planName: typeof plan_name === "string" ? plan_name : undefined,
          amount: typeof amount === "number" ? amount : undefined,
        });
      }

      return res.status(result.status).json({
        success: true,
        message: result.message,
        ...(result.subscription_id ? { subscription_id: result.subscription_id } : {}),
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

if (process.env.NODE_ENV !== "test" && !process.env.VITEST) {
  startServer();
}
