import "dotenv/config";
import express from "express";
import path from "path";
import { createServer as createViteServer } from "vite";
import Razorpay from "razorpay";
import compression from "compression";
import crypto from "crypto";
import { createSupportTicketHandler } from "./server/supportTickets";
import {
  extractClientIp,
  handleLeadSubmission,
  recordVerifiedPaymentOnLead,
} from "./lib/leads-service";
import { verifyRazorpaySignature } from "./lib/verifyRazorpaySignature";

async function startServer() {
  const app = express();
  const PORT = Number(process.env.PORT) || 3000;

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

  const CORE_ENGINE_URL = (process.env.CORE_ENGINE_URL || "http://localhost:3001").replace(/\/$/, "");

  // API routes
  app.get("/api/health", (req, res) => {
    res.json({ status: "ok" });
  });

  // Proxy runtime catalog API to core-engine (preserving ETag / 304 / superadmin headers)
  app.all("/api/catalog*", async (req, res) => {
    try {
      const targetUrl = `${CORE_ENGINE_URL}${req.originalUrl}`;
      const forwardHeaders: Record<string, string> = {};
      for (const header of [
        "content-type",
        "authorization",
        "if-none-match",
        "x-admin-role",
        "x-admin-id",
        "x-admin-email",
      ]) {
        const value = req.headers[header];
        if (typeof value === "string") {
          forwardHeaders[header] = value;
        }
      }

      const upstream = await fetch(targetUrl, {
        method: req.method,
        headers: forwardHeaders,
        body:
          req.method !== "GET" && req.method !== "HEAD" && req.body
            ? JSON.stringify(req.body)
            : undefined,
      });

      const etag = upstream.headers.get("etag");
      const cacheControl = upstream.headers.get("cache-control");
      if (etag) res.setHeader("ETag", etag);
      if (cacheControl) res.setHeader("Cache-Control", cacheControl);

      if (upstream.status === 304) {
        return res.status(304).end();
      }

      const contentType = upstream.headers.get("content-type") || "application/json";
      res.status(upstream.status).setHeader("Content-Type", contentType);
      const bodyText = await upstream.text();
      return res.send(bodyText);
    } catch (error) {
      console.error("Catalog proxy error:", error);
      return res.status(503).json({
        success: false,
        error: "Catalog service temporarily unavailable",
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
      const { planId, receipt } = req.body || {};
      if (!planId || typeof planId !== "string") {
        return res.status(400).json({ error: "planId is required" });
      }

      // Fail closed: always verify authoritative INR price from live core-engine catalog
      let catalogRes: globalThis.Response;
      try {
        catalogRes = await fetch(
          `${CORE_ENGINE_URL}/api/catalog/plans/${encodeURIComponent(planId)}`,
          { cache: "no-store" }
        );
      } catch (catalogErr) {
        console.error("Authoritative catalog lookup failed:", catalogErr);
        return res.status(503).json({
          error: "Unable to verify live plan pricing right now. Please try again shortly.",
        });
      }

      if (catalogRes.status === 404) {
        return res.status(400).json({ error: `Unknown planId: ${planId}` });
      }
      if (!catalogRes.ok) {
        return res.status(503).json({
          error: "Unable to verify live plan pricing right now. Please try again shortly.",
        });
      }

      const catalogBody: any = await catalogRes.json();
      const plan = catalogBody?.plan;
      if (!plan || plan.isFree || typeof plan.priceInr !== "number" || plan.priceInr <= 0) {
        return res.status(400).json({ error: "Selected plan does not require paid checkout" });
      }

      const amountInPaise = Math.round(plan.priceInr * 100);

      const instance = new Razorpay({
        key_id: process.env.RAZORPAY_KEY_ID || "",
        key_secret: process.env.RAZORPAY_KEY_SECRET || "",
      });

      const options = {
        amount: amountInPaise,
        currency: "INR",
        receipt: receipt || `receipt_${plan.id}_${Date.now()}`,
        notes: {
          planId: plan.id,
          planName: plan.name,
          catalogVersion: String(catalogBody.version || 1),
        },
      };

      const order = await instance.orders.create(options);
      res.json({
        order_id: order.id,
        amount: order.amount,
        currency: order.currency,
        planId: plan.id,
        planName: plan.name,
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

startServer();
