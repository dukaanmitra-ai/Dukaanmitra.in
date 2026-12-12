import "dotenv/config";
import express from "express";
import path from "path";
import { createServer as createViteServer } from "vite";
import compression from "compression";
import {
  createAuthenticatedOrder,
  handleRazorpayWebhook,
  verifyAndProvisionPayment,
} from "./lib/server/billingService";
import {
  extractClientIp,
  handleLeadSubmission,
  recordVerifiedPaymentOnLead,
} from "./lib/leads-service";

async function startServer() {
  const app = express();
  const PORT = 3000;

  // Gzip compression for all text-based assets (HTML, CSS, JS, etc.)
  app.use(compression());

  // JSON request body parser with rawBody capture for Razorpay webhook HMAC verification
  app.use(
    express.json({
      verify: (req, _res, buf) => {
        (req as express.Request & { rawBody?: string }).rawBody =
          buf.toString("utf8");
      },
    })
  );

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
    const result = await createAuthenticatedOrder({
      authorizationHeader: req.headers.authorization,
      body: req.body || {},
    });
    res.status(result.status).json(result.body);
  });

  app.post("/api/verify-payment", async (req, res) => {
    const webhookSignature = req.headers["x-razorpay-signature"];
    if (webhookSignature) {
      const rawBody =
        (req as express.Request & { rawBody?: string }).rawBody ??
        JSON.stringify(req.body || {});
      const webhookResult = await handleRazorpayWebhook({
        rawBody,
        signatureHeader: webhookSignature,
      });
      return res.status(webhookResult.status).json(webhookResult.body);
    }

    const body = (req.body || {}) as Record<string, unknown>;
    const result = await verifyAndProvisionPayment({
      authorizationHeader: req.headers.authorization,
      body,
    });

    if (result.status === 200 && typeof body.lead_id === "string" && body.lead_id.trim()) {
      try {
        await recordVerifiedPaymentOnLead({
          leadId: body.lead_id.trim(),
          orderId: String(body.razorpay_order_id || ""),
          paymentId: String(body.razorpay_payment_id || ""),
          planName:
            typeof result.body.planName === "string"
              ? result.body.planName
              : typeof body.plan_name === "string"
                ? body.plan_name
                : undefined,
          amount: typeof body.amount === "number" ? body.amount : undefined,
        });
      } catch (err) {
        console.warn("Could not record verified payment on lead:", err);
      }
    }

    return res.status(result.status).json(result.body);
  });

  app.post("/api/razorpay-webhook", async (req, res) => {
    const rawBody =
      (req as express.Request & { rawBody?: string }).rawBody ??
      JSON.stringify(req.body || {});
    const result = await handleRazorpayWebhook({
      rawBody,
      signatureHeader: req.headers["x-razorpay-signature"],
    });
    return res.status(result.status).json(result.body);
  });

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
        // Force revalidation for HTML, XML sitemaps, and robots.txt files
        const ext = path.extname(filePath);
        if (ext === ".html" || ext === ".xml" || filePath.endsWith("robots.txt")) {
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
