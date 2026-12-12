import assert from "assert";
import crypto from "crypto";
import express from "express";
import http from "http";
import { createAppRoutes } from "../src/api/routes/app.routes";
import { createWhatsAppRoutes } from "../src/api/routes/whatsapp.routes";
import { createOndcRoutes } from "../src/api/routes/ondc.routes";
import { WhatsAppWebhookHandler } from "../src/channels/whatsapp/webhook.handler";
import { OpenWABridge, validateOpenWaSession } from "../src/channels/whatsapp/openwa.bridge";
import { signMerchantToken } from "../src/api/middleware/auth.middleware";
import { signBecknRequest } from "../src/api/middleware/webhook.middleware";

function hmacSha256Hex(rawBody: string | Buffer, secret: string): string {
  return crypto.createHmac("sha256", secret).update(rawBody).digest("hex");
}

async function runSecurityTests() {
  console.log("🔐 Starting Centralized Auth & Webhook Security Middleware Test Suite...\n");

  // Track whether Prisma or OpenWABridge was touched on rejected requests
  let prismaTouched = false;
  let routedEvents: Array<Record<string, unknown>> = [];
  let updatedProductPatches: Array<Record<string, unknown>> = [];

  const mockProducts: Record<string, Record<string, unknown>> = {
    prod_store_a: {
      id: "prod_store_a",
      storeId: "store_a",
      name: "Atta 5kg",
      sellPrice: 240,
      isActive: true,
    },
    prod_store_b: {
      id: "prod_store_b",
      storeId: "store_b",
      name: "Milk 500ml",
      sellPrice: 28,
      isActive: true,
    },
  };

  const mockStores: Record<string, Record<string, unknown>> = {
    store_a: { id: "store_a", ownerId: "merchant_a", phone: "+919000000001" },
    store_b: { id: "store_b", ownerId: "merchant_b", phone: "+919000000002" },
  };

  const mockPrisma = {
    store: {
      findUnique: async ({ where }: { where: { id: string } }) => {
        prismaTouched = true;
        return mockStores[where.id] ?? null;
      },
    },
    product: {
      findUnique: async ({ where }: { where: { id: string } }) => {
        prismaTouched = true;
        return mockProducts[where.id] ?? null;
      },
      findMany: async ({ where }: { where: { storeId: string } }) => {
        prismaTouched = true;
        return Object.values(mockProducts).filter((p) => p.storeId === where.storeId);
      },
      update: async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
        prismaTouched = true;
        updatedProductPatches.push({ id: where.id, data });
        return { ...mockProducts[where.id], ...data };
      },
    },
    knowledgeDoc: {
      findMany: async () => {
        prismaTouched = true;
        return [];
      },
    },
    annotation: {
      create: async ({ data }: { data: Record<string, unknown> }) => {
        prismaTouched = true;
        return { id: "ann_1", ...data };
      },
    },
    whatsAppMessage: {
      findUnique: async () => {
        prismaTouched = true;
        return null;
      },
      create: async ({ data }: { data: Record<string, unknown> }) => {
        prismaTouched = true;
        return { id: "wa_1", ...data };
      },
    },
    customer: {
      findUnique: async () => {
        prismaTouched = true;
        return null;
      },
      create: async ({ data }: { data: Record<string, unknown> }) => {
        prismaTouched = true;
        return { id: "cust_1", ...data };
      },
    },
    sale: {
      create: async ({ data }: { data: Record<string, unknown> }) => {
        prismaTouched = true;
        return { id: "sale_1", ...data };
      },
    },
  } as never;

  const mockEventRouter = {
    route: async (ev: Record<string, unknown>) => {
      routedEvents.push(ev);
    },
  } as never;

  // Start with unset secrets to verify fail-closed behavior
  delete process.env.JWT_SECRET;
  delete process.env.CORE_ENGINE_JWT_SECRET;
  delete process.env.WHATSAPP_VERIFY_TOKEN;
  delete process.env.WHATSAPP_APP_SECRET;
  delete process.env.OPENWA_WEBHOOK_SECRET;
  delete process.env.ONDC_PUBLIC_KEYS_JSON;
  delete process.env.ONDC_SIGNING_PUBLIC_KEY;

  const app = express();
  app.use(
    express.json({
      verify: (req, _res, buf) => {
        (req as express.Request).rawBody = buf;
      },
    })
  );

  const webhookHandler = new WhatsAppWebhookHandler(mockPrisma, mockEventRouter, "", "");
  app.use("/whatsapp", createWhatsAppRoutes(webhookHandler, mockPrisma, mockEventRouter));
  app.use("/api", createAppRoutes(mockEventRouter, mockPrisma));
  app.use("/ondc", createOndcRoutes(mockPrisma, mockEventRouter));
  app.get("/api/info", (_req, res) => res.json({ name: "DukaanMitra" }));

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${address.port}`;

  try {
    // ─────────────────────────────────────────────────────────────────────────
    // 1. Public health / info / template endpoints remain accessible
    // ─────────────────────────────────────────────────────────────────────────
    const healthRes = await fetch(`${baseUrl}/api/health`);
    assert.strictEqual(healthRes.status, 200, "GET /api/health must be 200");
    const infoRes = await fetch(`${baseUrl}/api/info`);
    assert.strictEqual(infoRes.status, 200, "GET /api/info must be 200");
    const tplRes = await fetch(`${baseUrl}/api/templates`);
    assert.strictEqual(tplRes.status, 200, "GET /api/templates must be 200");
    const ondcHealthRes = await fetch(`${baseUrl}/ondc/health`);
    assert.strictEqual(ondcHealthRes.status, 200, "GET /ondc/health must be 200");
    console.log("✓ 1. Public health, info, and template endpoints remain accessible");

    // ─────────────────────────────────────────────────────────────────────────
    // 2. Fail-closed verification when secrets are UNSET (all 6 proof cases)
    // ─────────────────────────────────────────────────────────────────────────
    prismaTouched = false;
    const verifyDefaultRes = await fetch(
      `${baseUrl}/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=default_verify_token&hub.challenge=dm-canary-verify-1`
    );
    assert.strictEqual(
      verifyDefaultRes.status,
      403,
      "GET /whatsapp/webhook must reject default_verify_token with 403 when unset"
    );

    const openWaSendUnauth = await fetch(`${baseUrl}/whatsapp/openwa/send`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ to: "910000000001", message: "dm-canary-unauth-send" }),
    });
    assert.strictEqual(
      openWaSendUnauth.status,
      401,
      "POST /whatsapp/openwa/send must return 401 without auth"
    );

    const openWaWebhookUnsigned = await fetch(`${baseUrl}/whatsapp/openwa/webhook`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        event: "message",
        session: "default",
        payload: {
          id: "wamid-canary-1",
          timestamp: 1700000000,
          from: "910000000001@c.us",
          to: "store",
          body: "catalog",
          type: "chat",
        },
      }),
    });
    assert.strictEqual(
      openWaWebhookUnsigned.status,
      401,
      "POST /whatsapp/openwa/webhook must return 401 without HMAC"
    );

    const openWaStatusUnauth = await fetch(
      `${baseUrl}/whatsapp/openwa/status?session=canary-session`
    );
    assert.strictEqual(
      openWaStatusUnauth.status,
      401,
      "GET /whatsapp/openwa/status must return 401 without auth"
    );

    const ondcCancelUnsigned = await fetch(`${baseUrl}/ondc/cancel`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        context: { transaction_id: "tx-canary-1", message_id: "msg-canary-1" },
        message: { order_id: "ONDC-CANARY-1", cancellation_reason_id: "001" },
      }),
    });
    assert.strictEqual(
      ondcCancelUnsigned.status,
      401,
      "POST /ondc/cancel must return 401 without Beckn Ed25519 signature"
    );

    const metaWebhookUnsigned = await fetch(`${baseUrl}/whatsapp/webhook`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        object: "whatsapp_business_account",
        entry: [
          {
            changes: [
              {
                field: "messages",
                value: {
                  messages: [
                    {
                      id: "wamid-canary-unsigned",
                      from: "910000000001",
                      type: "text",
                      text: { body: "hello" },
                    },
                  ],
                },
              },
            ],
          },
        ],
      }),
    });
    assert.strictEqual(
      metaWebhookUnsigned.status,
      401,
      "POST /whatsapp/webhook must return 401 without X-Hub-Signature-256"
    );
    assert.strictEqual(
      prismaTouched,
      false,
      "Unsigned webhook requests must be rejected before touching Prisma"
    );

    // Additional unauthenticated API & ONDC sync checks
    for (const [method, path] of [
      ["GET", "/api/stores/store_a/inventory"],
      ["GET", "/api/stores/store_a/low-stock"],
      ["PATCH", "/api/products/prod_store_a"],
      ["POST", "/api/products/prod_store_a/archive"],
      ["POST", "/api/sales"],
      ["POST", "/api/inventory/intent"],
      ["POST", "/api/knowledge"],
      ["GET", "/api/stores/store_a/knowledge"],
      ["POST", "/whatsapp/munim/parse"],
      ["GET", "/whatsapp/munim/health"],
      ["POST", "/ondc/catalog/store_a/sync"],
    ]) {
      const r = await fetch(`${baseUrl}${path}`, {
        method,
        headers: { "Content-Type": "application/json" },
        body: method === "GET" ? undefined : JSON.stringify({}),
      });
      assert.strictEqual(r.status, 401, `${method} ${path} must return 401 unauthenticated`);
    }
    console.log(
      "✓ 2. All unauthenticated & unsigned requests rejected with 401/403 (fail-closed, zero Prisma access)"
    );

    // ─────────────────────────────────────────────────────────────────────────
    // 3. Configure secrets & test valid auth + cross-tenant 403 + mass assignment
    // ─────────────────────────────────────────────────────────────────────────
    const jwtSecret = "test-super-secret-jwt-key-32-chars!!";
    process.env.JWT_SECRET = jwtSecret;

    const tokenStoreA = signMerchantToken({ sub: "merchant_a", storeId: "store_a" }, jwtSecret);
    const expiredToken = signMerchantToken(
      { sub: "merchant_a", storeId: "store_a" },
      jwtSecret,
      -10
    );

    // Expired token -> 401
    const expiredRes = await fetch(`${baseUrl}/api/stores/store_a/inventory`, {
      headers: { Authorization: `Bearer ${expiredToken}` },
    });
    assert.strictEqual(expiredRes.status, 401, "Expired JWT must return 401");

    // Own store -> 200
    const ownInvRes = await fetch(`${baseUrl}/api/stores/store_a/inventory`, {
      headers: { Authorization: `Bearer ${tokenStoreA}` },
    });
    assert.strictEqual(ownInvRes.status, 200, "Own store inventory must return 200");

    // Different store -> 403
    const otherInvRes = await fetch(`${baseUrl}/api/stores/store_b/inventory`, {
      headers: { Authorization: `Bearer ${tokenStoreA}` },
    });
    assert.strictEqual(otherInvRes.status, 403, "Different store inventory must return 403");

    // Different store ONDC sync -> 403, own store -> 200
    const otherSyncRes = await fetch(`${baseUrl}/ondc/catalog/store_b/sync`, {
      method: "POST",
      headers: { Authorization: `Bearer ${tokenStoreA}` },
    });
    assert.strictEqual(otherSyncRes.status, 403, "Different store ONDC sync must return 403");

    const ownSyncRes = await fetch(`${baseUrl}/ondc/catalog/store_a/sync`, {
      method: "POST",
      headers: { Authorization: `Bearer ${tokenStoreA}` },
    });
    assert.strictEqual(ownSyncRes.status, 200, "Own store ONDC sync must return 200");

    // Different merchant's product -> 403
    const otherProdPatch = await fetch(`${baseUrl}/api/products/prod_store_b`, {
      method: "PATCH",
      headers: { Authorization: `Bearer ${tokenStoreA}`, "Content-Type": "application/json" },
      body: JSON.stringify({ sellPrice: 999 }),
    });
    assert.strictEqual(
      otherProdPatch.status,
      403,
      "PATCH on another store product must return 403"
    );

    const otherProdArchive = await fetch(`${baseUrl}/api/products/prod_store_b/archive`, {
      method: "POST",
      headers: { Authorization: `Bearer ${tokenStoreA}` },
    });
    assert.strictEqual(
      otherProdArchive.status,
      403,
      "Archive on another store product must return 403"
    );

    // Mass-assignment attempt on own product -> 400
    const massAssignRes = await fetch(`${baseUrl}/api/products/prod_store_a`, {
      method: "PATCH",
      headers: { Authorization: `Bearer ${tokenStoreA}`, "Content-Type": "application/json" },
      body: JSON.stringify({ sellPrice: 250, storeId: "store_b", currentStock: 99999 }),
    });
    assert.strictEqual(
      massAssignRes.status,
      400,
      "Disallowed fields in PATCH /api/products/:id must return 400"
    );

    // Valid allowlisted product edit -> 200
    updatedProductPatches = [];
    const validPatchRes = await fetch(`${baseUrl}/api/products/prod_store_a`, {
      method: "PATCH",
      headers: { Authorization: `Bearer ${tokenStoreA}`, "Content-Type": "application/json" },
      body: JSON.stringify({ sellPrice: 255, name: "Aashirvaad Atta 5kg" }),
    });
    assert.strictEqual(validPatchRes.status, 200, "Valid allowlisted product edit must return 200");
    assert.deepStrictEqual(updatedProductPatches[0].data, {
      name: "Aashirvaad Atta 5kg",
      sellPrice: 255,
    });

    // Body storeId mismatch on /api/inventory/intent -> 403
    const crossIntentRes = await fetch(`${baseUrl}/api/inventory/intent`, {
      method: "POST",
      headers: { Authorization: `Bearer ${tokenStoreA}`, "Content-Type": "application/json" },
      body: JSON.stringify({ storeId: "store_b", intent: "STOCK_IN", sku: "ATTA", quantity: 5 }),
    });
    assert.strictEqual(crossIntentRes.status, 403, "Cross-store inventory intent must return 403");
    console.log(
      "✓ 3. JWT auth, store/product ownership (403), and Zod field allowlisting verified"
    );

    // ─────────────────────────────────────────────────────────────────────────
    // 4. Meta WhatsApp Cloud API verification & HMAC-SHA256 signature
    // ─────────────────────────────────────────────────────────────────────────
    process.env.WHATSAPP_VERIFY_TOKEN = "real-verify-secret-123";
    process.env.WHATSAPP_APP_SECRET = "meta-app-secret-456";

    const goodVerifyRes = await fetch(
      `${baseUrl}/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=real-verify-secret-123&hub.challenge=challenge-ok`
    );
    assert.strictEqual(goodVerifyRes.status, 200, "Valid verify token must return 200");
    assert.strictEqual(await goodVerifyRes.text(), "challenge-ok");

    const badVerifyRes = await fetch(
      `${baseUrl}/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=wrong-token&hub.challenge=challenge-no`
    );
    assert.strictEqual(badVerifyRes.status, 403, "Invalid verify token must return 403");

    const metaBody = JSON.stringify({
      object: "whatsapp_business_account",
      entry: [
        {
          changes: [
            {
              field: "messages",
              value: {
                messages: [
                  {
                    id: "wamid-signed-1",
                    from: "910000000001",
                    type: "text",
                    text: { body: "hi" },
                  },
                ],
              },
            },
          ],
        },
      ],
    });
    const metaBadSig = await fetch(`${baseUrl}/whatsapp/webhook`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Hub-Signature-256": `sha256=${"0".repeat(64)}`,
      },
      body: metaBody,
    });
    assert.strictEqual(metaBadSig.status, 401, "Invalid Meta HMAC must return 401");

    const metaGoodSig = await fetch(`${baseUrl}/whatsapp/webhook`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Hub-Signature-256": `sha256=${hmacSha256Hex(metaBody, process.env.WHATSAPP_APP_SECRET)}`,
      },
      body: metaBody,
    });
    assert.strictEqual(metaGoodSig.status, 200, "Valid Meta HMAC must return 200");
    console.log("✓ 4. Meta WhatsApp verify token and X-Hub-Signature-256 HMAC-SHA256 verified");

    // ─────────────────────────────────────────────────────────────────────────
    // 5. OpenWA HMAC webhook + session validation
    // ─────────────────────────────────────────────────────────────────────────
    process.env.OPENWA_WEBHOOK_SECRET = "openwa-hmac-secret-789";
    const openWaBody = JSON.stringify({
      event: "session.status",
      session: "store_a_1",
      payload: {},
    });

    const openWaBadSig = await fetch(`${baseUrl}/whatsapp/openwa/webhook`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-OpenWA-Signature": `sha256=${"a".repeat(64)}`,
      },
      body: openWaBody,
    });
    assert.strictEqual(openWaBadSig.status, 401, "Invalid OpenWA HMAC must return 401");

    const openWaGoodSig = await fetch(`${baseUrl}/whatsapp/openwa/webhook`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-OpenWA-Signature": `sha256=${hmacSha256Hex(openWaBody, process.env.OPENWA_WEBHOOK_SECRET)}`,
      },
      body: openWaBody,
    });
    assert.strictEqual(openWaGoodSig.status, 200, "Valid OpenWA HMAC must return 200");

    // OpenWA session validation (path traversal rejected)
    const badSessionRes = await fetch(`${baseUrl}/whatsapp/openwa/status?session=..%2Fadmin`, {
      headers: { Authorization: `Bearer ${tokenStoreA}` },
    });
    assert.strictEqual(badSessionRes.status, 400, "Invalid session traversal must return 400");

    assert.throws(() => validateOpenWaSession("../secret"), /Invalid OpenWA session/);
    assert.throws(() => validateOpenWaSession("a".repeat(65)), /Invalid OpenWA session/);
    assert.throws(() => validateOpenWaSession(""), /Invalid OpenWA session/);
    assert.strictEqual(validateOpenWaSession("store_1-main"), "store_1-main");

    const bridge = new OpenWABridge(mockPrisma, mockEventRouter);
    await assert.rejects(() => bridge.getSessionStatus("../evil"), /Invalid OpenWA session/);
    console.log("✓ 5. OpenWA HMAC webhook verification and strict session validation verified");

    // ─────────────────────────────────────────────────────────────────────────
    // 6. ONDC Beckn Ed25519 signature verification
    // ─────────────────────────────────────────────────────────────────────────
    const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
    const pubPem = publicKey.export({ type: "spki", format: "pem" }).toString();
    const keyId = "buyerapp.ondc.org|key1|ed25519";
    process.env.ONDC_PUBLIC_KEYS_JSON = JSON.stringify({ [keyId]: pubPem });

    const cancelPayload = JSON.stringify({
      context: { transaction_id: "tx-signed-1", message_id: "msg-signed-1" },
      message: { order_id: "ONDC-SIGNED-1", cancellation_reason_id: "001" },
    });
    const validAuthHeader = signBecknRequest(Buffer.from(cancelPayload, "utf8"), privateKey, {
      keyId,
    });

    // Valid signature -> 200
    const ondcValidRes = await fetch(`${baseUrl}/ondc/cancel`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: validAuthHeader },
      body: cancelPayload,
    });
    assert.strictEqual(
      ondcValidRes.status,
      200,
      "Valid Beckn Ed25519 signed request must return 200"
    );

    // Tampered body with same signature -> 401
    const ondcTamperedRes = await fetch(`${baseUrl}/ondc/cancel`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: validAuthHeader },
      body: cancelPayload.replace("ONDC-SIGNED-1", "ONDC-TAMPERED"),
    });
    assert.strictEqual(ondcTamperedRes.status, 401, "Tampered Beckn payload must return 401");

    // Expired signature -> 401
    const expiredBecknHeader = signBecknRequest(Buffer.from(cancelPayload, "utf8"), privateKey, {
      keyId,
      created: Math.floor(Date.now() / 1000) - 600,
      expires: Math.floor(Date.now() / 1000) - 300,
    });
    const ondcExpiredRes = await fetch(`${baseUrl}/ondc/cancel`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: expiredBecknHeader },
      body: cancelPayload,
    });
    assert.strictEqual(ondcExpiredRes.status, 401, "Expired Beckn signature must return 401");
    console.log(
      "✓ 6. ONDC Beckn Ed25519 signature verification (valid, tampered, expired) verified"
    );

    console.log("\n🎉 ALL CENTRALIZED AUTH & WEBHOOK SECURITY TESTS PASSED 100%!");
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

runSecurityTests().catch((err) => {
  console.error("❌ Security test suite failed:", err);
  process.exit(1);
});
