import assert from 'assert';
import crypto from 'crypto';
import express from 'express';
import http from 'http';
import { EventStore } from '../src/core/events/event-store';
import { EventRouter } from '../src/core/events/event-router';
import { EventType, EventSource } from '../src/core/events/types';
import { createOndcRoutes } from '../src/api/routes/ondc.routes';
import { createAppRoutes } from '../src/api/routes/app.routes';
import { createWhatsAppRoutes } from '../src/api/routes/whatsapp.routes';
import { OnboardingAgent } from '../src/core/agents/onboarding.agent';
import { OnboardingSessionStore } from '../src/core/services/onboarding-session.store';
import { WhatsAppWebhookHandler } from '../src/channels/whatsapp/webhook.handler';
import { signMerchantToken } from '../src/api/middleware/auth.middleware';
import { signBecknRequest } from '../src/api/middleware/webhook.middleware';
import {
  WebhookDispatcherAgent,
  verifyWebhookSignature,
} from '../src/core/agents/webhook-dispatcher.agent';

interface CapturedWebhookCall {
  url: string;
  rawBody: string;
  parsedBody: Record<string, any>;
  headers: Record<string, string>;
}

async function httpJson(
  baseUrl: string,
  method: string,
  path: string,
  body?: any,
  headers: Record<string, string> = {}
): Promise<{ status: number; data: any }> {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...headers,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data: any = text;
  try {
    data = JSON.parse(text);
  } catch {
    // non-json response (e.g. 200 OK text from WhatsApp webhook)
  }
  return { status: res.status, data };
}

function waitForQueue(ms = 60): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function runSuite() {
  console.log('🚀 Starting Delivery Tracking, Interactive Onboarding & n8n Dispatcher Test Suite...\n');

  process.env.DB_MODE = 'memory';
  OnboardingSessionStore.clearMemory();

  // Mock Prisma with in-memory stores for Store, Customer, Sale, WhatsAppMessage
  const storesByPhone = new Map<string, any>();
  const whatsappMessages = new Map<string, any>();
  const mockPrisma: any = {
    customer: {
      findUnique: async () => null,
      create: async (args: any) => ({ id: 'cust_1', ...args.data }),
      update: async (args: any) => ({ id: 'cust_1', ...args.data }),
    },
    sale: {
      create: async (args: any) => ({ id: 'sale_1', ...args.data }),
    },
    store: {
      findFirst: async ({ where }: any) => storesByPhone.get(where.phone) ?? null,
      create: async ({ data }: any) => {
        const store = { id: `store_${storesByPhone.size + 1}`, ...data };
        storesByPhone.set(data.phone, store);
        return store;
      },
    },
    whatsAppMessage: {
      findUnique: async ({ where }: any) => whatsappMessages.get(where.messageId) ?? null,
      create: async ({ data }: any) => {
        whatsappMessages.set(data.messageId, data);
        return data;
      },
    },
  };

  const SIGNING_SECRET = 'test-hmac-secret-2026';
  const capturedWebhooks: CapturedWebhookCall[] = [];
  let failOnceForUrl: string | null = null;
  let transientFailures = 0;

  const eventStore = new EventStore();
  const eventRouter = new EventRouter(eventStore, 'memory');
  const sessionStore = new OnboardingSessionStore(mockPrisma);
  const onboardingAgent = new OnboardingAgent(mockPrisma, eventRouter, sessionStore);
  const webhookDispatcher = new WebhookDispatcherAgent(mockPrisma, {
    baseUrl: 'https://n8n.dukaanmitra.test/webhook',
    signingSecret: SIGNING_SECRET,
    maxRetries: 3,
    retryBaseDelayMs: 10,
    httpSender: async (url, rawBody, headers) => {
      if (failOnceForUrl && url === failOnceForUrl && transientFailures === 0) {
        transientFailures++;
        return { status: 503, data: { error: 'temporary unavailable' } };
      }
      capturedWebhooks.push({
        url,
        rawBody,
        parsedBody: JSON.parse(rawBody),
        headers,
      });
      return { status: 200, data: { ok: true } };
    },
  });

  // Wire queues
  eventRouter.getQueue('onboarding_agent')!.process(async job => {
    await onboardingAgent.process(job);
  });
  eventRouter.getQueue('n8n_dispatcher')!.process(async job => {
    await webhookDispatcher.process(job);
  });

  const outboundMessages: any[] = [];
  eventRouter.getQueue('whatsapp_sender')!.process(async job => {
    outboundMessages.push(job.data);
  });

  const JWT_SECRET = 'test-delivery-dispatcher-jwt-secret!!';
  const WHATSAPP_APP_SECRET = 'test-delivery-dispatcher-wa-secret!!';
  const { publicKey: becknPubKey, privateKey: becknPrivKey } = crypto.generateKeyPairSync('ed25519');
  const becknKeyId = 'buyerapp.ondc.org|key1|ed25519';
  const becknPubPem = becknPubKey.export({ type: 'spki', format: 'pem' }).toString();

  process.env.JWT_SECRET = JWT_SECRET;
  process.env.WHATSAPP_APP_SECRET = WHATSAPP_APP_SECRET;
  process.env.ONDC_PUBLIC_KEYS_JSON = JSON.stringify({ [becknKeyId]: becknPubPem });

  const merchantToken = signMerchantToken({ sub: 'merchant_onboard_test', role: 'merchant' }, JWT_SECRET);
  const merchantHeaders = { Authorization: `Bearer ${merchantToken}` };

  const signOndc = (payload: any): { raw: string; headers: Record<string, string> } => {
    const raw = JSON.stringify(payload);
    return {
      raw,
      headers: { Authorization: signBecknRequest(Buffer.from(raw, 'utf8'), becknPrivKey, { keyId: becknKeyId }) },
    };
  };

  const signMetaWhatsApp = (payload: any): Record<string, string> => {
    const raw = JSON.stringify(payload);
    const sig = crypto.createHmac('sha256', WHATSAPP_APP_SECRET).update(raw, 'utf8').digest('hex');
    return { 'X-Hub-Signature-256': `sha256=${sig}` };
  };

  const webhookHandler = new WhatsAppWebhookHandler(
    mockPrisma,
    eventRouter,
    'verify_token_test',
    WHATSAPP_APP_SECRET,
    sessionStore
  );

  const app = express();
  app.use(
    express.json({
      verify: (req, _res, buf) => {
        (req as express.Request).rawBody = buf;
      },
    })
  );
  app.use('/ondc', createOndcRoutes(mockPrisma, eventRouter));
  app.use('/api', createAppRoutes(eventRouter, mockPrisma, webhookDispatcher));
  app.use('/whatsapp', createWhatsAppRoutes(webhookHandler, mockPrisma, eventRouter));

  const server = http.createServer(app);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${address.port}`;

  try {
    const becknContext = {
      domain: 'nic2004:52110',
      country: 'IND',
      city: 'std:011',
      action: 'confirm',
      core_version: '1.2.0',
      bap_id: 'buyerapp.ondc.org',
      bap_uri: 'https://buyerapp.ondc.org/protocol/v1',
      bpp_id: 'bpp.dukaanmitra.in',
      bpp_uri: 'https://api.dukaanmitra.in/ondc',
      transaction_id: 'txn_live_001',
      message_id: 'msg_live_001',
      timestamp: new Date().toISOString(),
    };

    // ─── Test 1: POST /ondc/confirm persists fulfillment & POST /ondc/status returns live state ─
    console.log('1️⃣ Testing live ONDC fulfillment persistence (confirm -> status)...');
    const confirmPayload = {
      context: becknContext,
      message: {
        order: {
          provider: { id: 'dm_kirana_central_01' },
          items: [{ id: 'sku_atta_5kg', quantity: { count: 2 } }],
          billing: {
            name: 'Priya Mehta',
            phone: '+919811100011',
            address: { city: 'New Delhi', area_code: '110001' },
          },
          fulfillments: [
            {
              id: 'ful_live_01',
              type: 'Delivery',
              end: { location: { gps: '28.6139,77.2090' }, contact: { phone: '+919811100011' } },
            },
          ],
          payment: { type: 'ON-ORDER', status: 'PAID' },
        },
      },
    };
    const confirmRes = await httpJson(
      baseUrl,
      'POST',
      '/ondc/confirm',
      confirmPayload,
      signOndc(confirmPayload).headers
    );
    assert.strictEqual(confirmRes.status, 200);
    const orderId = confirmRes.data.message.order.id;
    assert(orderId.startsWith('ONDC-ORD-'));

    const status1Payload = {
      context: { ...becknContext, action: 'status' },
      message: { order_id: orderId },
    };
    const status1 = await httpJson(
      baseUrl,
      'POST',
      '/ondc/status',
      status1Payload,
      signOndc(status1Payload).headers
    );
    assert.strictEqual(status1.status, 200);
    assert.strictEqual(status1.data.message.order.state, 'Accepted');
    assert.strictEqual(status1.data.message.order.fulfillments[0].state.descriptor.code, 'Order-Accepted');
    assert.strictEqual(status1.data.message.order.fulfillments[0].agent, undefined, 'Must not return hardcoded mock rider');

    // Missing order returns 404
    const missingStatusPayload = {
      context: { ...becknContext, action: 'status' },
      message: { order_id: 'ONDC-ORD-DOES-NOT-EXIST' },
    };
    const missingStatus = await httpJson(
      baseUrl,
      'POST',
      '/ondc/status',
      missingStatusPayload,
      signOndc(missingStatusPayload).headers
    );
    assert.strictEqual(missingStatus.status, 404);
    console.log('   ✓ Live ONDC fulfillment persisted and queried accurately (404 on unknown order)');

    // ─── Test 2: RBAC on status transition + signed n8n dispatch + bounded retry ─
    console.log('\n2️⃣ Testing RBAC status transitions, HMAC-SHA256 signing, RBAC payload filtering & retries...');
    for (const forbiddenRole of ['sales_rep', 'client', 'finance']) {
      const denied = await httpJson(
        baseUrl,
        'PATCH',
        `/ondc/orders/${orderId}/status`,
        { fulfillmentCode: 'Out-for-delivery' },
        { 'x-user-role': forbiddenRole }
      );
      assert.strictEqual(denied.status, 403, `Expected 403 for role ${forbiddenRole}, got ${denied.status}`);
    }

    // Inject one transient 503 failure to verify bounded exponential retry succeeds
    failOnceForUrl = 'https://n8n.dukaanmitra.test/webhook/delivery-status-ops';
    const updateRes = await httpJson(
      baseUrl,
      'PATCH',
      `/ondc/orders/${orderId}/status`,
      {
        fulfillmentCode: 'Out-for-delivery',
        fulfillmentDesc: 'Rider Deepak picked up order',
        agent: { name: 'Deepak Kumar', phone: '+919877766655' },
        gps: '28.6200,77.2150',
      },
      { 'x-user-role': 'delivery_lead', 'x-user-id': 'dl_01' }
    );
    assert.strictEqual(updateRes.status, 200);
    assert.strictEqual(updateRes.data.order.state, 'In-Transit');

    await waitForQueue(120);
    assert.strictEqual(transientFailures, 1, 'Expected 1 transient failure recovered by retry');

    // Verify status endpoint now returns updated live state
    const status2Payload = {
      context: { ...becknContext, action: 'status' },
      message: { order_id: orderId },
    };
    const status2 = await httpJson(
      baseUrl,
      'POST',
      '/ondc/status',
      status2Payload,
      signOndc(status2Payload).headers
    );
    assert.strictEqual(status2.status, 200);
    assert.strictEqual(status2.data.message.order.state, 'In-Transit');
    assert.strictEqual(status2.data.message.order.fulfillments[0].agent.name, 'Deepak Kumar');

    // Verify signed n8n webhooks for delivery_lead and client
    const deliveryCalls = capturedWebhooks.filter(c => c.parsedBody.orderId === orderId);
    assert.strictEqual(deliveryCalls.length, 2, 'Expected delivery_lead + client dispatches');

    const opsCall = deliveryCalls.find(c => c.headers['X-DukaanMitra-Target-Role'] === 'delivery_lead')!;
    const clientCall = deliveryCalls.find(c => c.headers['X-DukaanMitra-Target-Role'] === 'client')!;
    assert(opsCall && clientCall, 'Both delivery_lead and client webhooks must be dispatched');

    // Verify HMAC-SHA256 signatures
    for (const call of [opsCall, clientCall]) {
      assert.strictEqual(
        verifyWebhookSignature(
          call.rawBody,
          call.headers['X-DukaanMitra-Timestamp'],
          call.headers['X-DukaanMitra-Signature'],
          SIGNING_SECRET
        ),
        true,
        'HMAC-SHA256 signature must verify'
      );
    }

    // Verify 5-tier RBAC payload filtering
    assert.strictEqual(opsCall.parsedBody.agentPhone, '+919877766655');
    assert.strictEqual(opsCall.parsedBody.amount, undefined, 'delivery_lead must not receive financial amount');
    assert.strictEqual(clientCall.parsedBody.agentName, 'Deepak Kumar');
    assert.strictEqual(clientCall.parsedBody.agentPhone, undefined, 'client must not receive rider private phone');
    assert.strictEqual(clientCall.parsedBody.buyerPhone, undefined, 'client must not receive internal buyerPhone');
    console.log('   ✓ RBAC 403/200, HMAC-SHA256 signatures, payload filtering & retries verified');

    // ─── Test 3: Idempotency on event replay ──────────────────────────────────
    console.log('\n3️⃣ Testing idempotent webhook delivery on event replay...');
    const deliveryEventId = opsCall.headers['X-DukaanMitra-Event-Id'];
    const countBeforeReplay = capturedWebhooks.length;
    await webhookDispatcher.process({
      data: {
        id: deliveryEventId,
        type: EventType.DELIVERY_STATUS_UPDATED,
        source: EventSource.APP,
        payload: {
          orderId,
          orderState: 'In-Transit',
          fulfillmentCode: 'Out-for-delivery',
          updatedAt: new Date().toISOString(),
        },
      },
    } as any);
    assert.strictEqual(
      capturedWebhooks.length,
      countBeforeReplay,
      'Replaying the same DELIVERY_STATUS_UPDATED eventId must not trigger duplicate webhooks'
    );
    console.log('   ✓ Zero duplicate webhook dispatches on event replay');

    // ─── Test 4: Interactive Onboarding via WhatsApp reply ────────────────────
    console.log('\n4️⃣ Testing interactive onboarding via POST /api/onboard + WhatsApp template reply...');
    const waPhone = '+919900112233';
    const onboardStartWa = await httpJson(
      baseUrl,
      'POST',
      '/api/onboard',
      {
        phone: waPhone,
        storeName: 'Sharma Kirana Mart',
      },
      merchantHeaders
    );
    assert.strictEqual(onboardStartWa.status, 202);
    await waitForQueue(80);

    const pendingWa = await sessionStore.getPending(waPhone);
    assert(pendingWa, 'Pending onboarding session must be persisted when templateKey is omitted');
    assert.strictEqual(pendingWa!.storeName, 'Sharma Kirana Mart');

    // Merchant replies "1" (Kirana) on WhatsApp
    const waReplyPayload = {
      object: 'whatsapp_business_account',
      entry: [
        {
          changes: [
            {
              field: 'messages',
              value: {
                messages: [
                  {
                    id: 'wamid.onboard_choice_001',
                    from: waPhone,
                    type: 'text',
                    text: { body: '1' },
                  },
                ],
              },
            },
          ],
        },
      ],
    };
    const waReplyRes = await httpJson(
      baseUrl,
      'POST',
      '/whatsapp/webhook',
      waReplyPayload,
      signMetaWhatsApp(waReplyPayload)
    );
    assert.strictEqual(waReplyRes.status, 200);
    await waitForQueue(120);

    const createdWaStore = storesByPhone.get(waPhone);
    assert(createdWaStore, 'Store must be created after WhatsApp template selection reply');
    assert.strictEqual(createdWaStore.name, 'Sharma Kirana Mart');
    assert.strictEqual(createdWaStore.settings.templateKey, 'kirana');
    assert.strictEqual(await sessionStore.getPending(waPhone), null, 'Session must be marked COMPLETED');

    // Verify STORE_ONBOARDED triggered sales_rep + delivery_lead webhooks and held finance for approval
    const waStoreWebhooks = capturedWebhooks.filter(c => c.parsedBody.storeId === createdWaStore.id);
    assert.strictEqual(waStoreWebhooks.length, 2, 'sales_rep and delivery_lead must be dispatched immediately; finance must be held');
    const rolesDispatched = waStoreWebhooks.map(c => c.headers['X-DukaanMitra-Target-Role']).sort();
    assert.deepStrictEqual(rolesDispatched, ['delivery_lead', 'sales_rep']);
    console.log('   ✓ WhatsApp interactive onboarding completed store creation & cross-team handoffs');

    // ─── Test 5: Interactive Onboarding via REST POST /api/onboard/confirm ────
    console.log('\n5️⃣ Testing interactive onboarding via POST /api/onboard + POST /api/onboard/confirm...');
    const restPhone = '+919900445566';
    const onboardStartRest = await httpJson(
      baseUrl,
      'POST',
      '/api/onboard',
      {
        phone: restPhone,
        storeName: 'City Care Pharmacy',
      },
      merchantHeaders
    );
    assert.strictEqual(onboardStartRest.status, 202);
    await waitForQueue(80);
    assert(await sessionStore.getPending(restPhone), 'Pending session must exist before confirm');

    const confirmRest = await httpJson(
      baseUrl,
      'POST',
      '/api/onboard/confirm',
      {
        phone: restPhone,
        selection: '2', // pharmacy
      },
      merchantHeaders
    );
    assert.strictEqual(confirmRest.status, 202);
    assert.strictEqual(confirmRest.data.templateKey, 'pharmacy');
    await waitForQueue(120);

    const createdRestStore = storesByPhone.get(restPhone);
    assert(createdRestStore, 'Store must be created after POST /api/onboard/confirm');
    assert.strictEqual(createdRestStore.name, 'City Care Pharmacy');
    assert.strictEqual(createdRestStore.settings.templateKey, 'pharmacy');
    console.log('   ✓ REST /api/onboard/confirm completed store creation & emitted STORE_ONBOARDED');

    // ─── Test 6: High-risk financial approval gate (super_admin only) ─────────
    console.log('\n6️⃣ Testing high-risk financial approval gate (onboarding finance + COD settlement)...');
    // Non-super_admin cannot view or approve pending approvals
    const deniedApprovals = await httpJson(baseUrl, 'GET', '/api/approvals/pending', undefined, {
      'x-user-role': 'finance',
    });
    assert.strictEqual(deniedApprovals.status, 403);

    const pendingApprovalsRes = await httpJson(baseUrl, 'GET', '/api/approvals/pending', undefined, {
      'x-user-role': 'super_admin',
    });
    assert.strictEqual(pendingApprovalsRes.status, 200);
    assert(pendingApprovalsRes.data.approvals.length >= 2, 'Expected held finance approvals for both onboarded stores');

    const targetApproval = pendingApprovalsRes.data.approvals.find(
      (a: any) => a.payload.storeId === createdWaStore.id
    );
    assert(targetApproval, 'Must find pending finance approval for Sharma Kirana Mart');

    // Finance role cannot self-approve
    const selfApprove = await httpJson(
      baseUrl,
      'POST',
      `/api/approvals/${targetApproval.id}/approve`,
      {},
      { 'x-user-role': 'finance' }
    );
    assert.strictEqual(selfApprove.status, 403);

    // Super admin approves -> releases signed finance n8n webhook
    const beforeApproveCount = capturedWebhooks.length;
    const approveRes = await httpJson(
      baseUrl,
      'POST',
      `/api/approvals/${targetApproval.id}/approve`,
      {},
      { 'x-user-role': 'super_admin', 'x-user-id': 'founder_01' }
    );
    assert.strictEqual(approveRes.status, 200);
    assert.strictEqual(approveRes.data.approval.status, 'APPROVED');
    assert.strictEqual(approveRes.data.delivery.status, 'DELIVERED');
    assert.strictEqual(capturedWebhooks.length, beforeApproveCount + 1, 'Approving must dispatch exactly 1 finance webhook');

    const financeCall = capturedWebhooks[capturedWebhooks.length - 1];
    assert.strictEqual(financeCall.headers['X-DukaanMitra-Target-Role'], 'finance');
    assert.strictEqual(
      verifyWebhookSignature(
        financeCall.rawBody,
        financeCall.headers['X-DukaanMitra-Timestamp'],
        financeCall.headers['X-DukaanMitra-Signature'],
        SIGNING_SECRET
      ),
      true
    );

    // Replaying the same STORE_ONBOARDED eventId must not trigger duplicates
    const countAfterApprove = capturedWebhooks.length;
    await webhookDispatcher.process({
      data: {
        id: targetApproval.eventId,
        type: EventType.STORE_ONBOARDED,
        source: EventSource.SYSTEM,
        payload: {
          storeId: createdWaStore.id,
          phone: waPhone,
          storeName: createdWaStore.name,
          templateKey: 'kirana',
        },
      },
    } as any);
    assert.strictEqual(capturedWebhooks.length, countAfterApprove, 'Replaying STORE_ONBOARDED must not duplicate webhooks');

    // COD settlement delivery event also pauses in pending approval until super_admin approves
    const codConfirmPayload = {
      context: becknContext,
      message: {
        order: {
          provider: { id: 'dm_kirana_central_01' },
          items: [{ id: 'sku_oil_1l', quantity: { count: 1 } }],
          billing: { name: 'COD Buyer', phone: '+919822211100', address: { city: 'Delhi', area_code: '110001' } },
          fulfillments: [
            { id: 'ful_cod_1', type: 'Delivery', end: { location: { gps: '28.61,77.20' }, contact: { phone: '+919822211100' } } },
          ],
          payment: { type: 'ON-FULFILLMENT', status: 'NOT-PAID' },
        },
      },
    };
    const codConfirm = await httpJson(
      baseUrl,
      'POST',
      '/ondc/confirm',
      codConfirmPayload,
      signOndc(codConfirmPayload).headers
    );
    const codOrderId = codConfirm.data.message.order.id;
    await httpJson(
      baseUrl,
      'PATCH',
      `/ondc/orders/${codOrderId}/status`,
      { fulfillmentCode: 'Order-delivered', paymentStatus: 'PAID' },
      { 'x-user-role': 'delivery_lead' }
    );
    await waitForQueue(100);
    const codPending = await httpJson(baseUrl, 'GET', '/api/approvals/pending', undefined, {
      'x-user-role': 'super_admin',
    });
    const codApproval = codPending.data.approvals.find((a: any) => a.payload.orderId === codOrderId);
    assert(codApproval, 'COD settlement must be held in pending approval queue');
    assert.strictEqual(codApproval.workflowTarget, 'cod-settlement-finance');
    console.log('   ✓ High-risk financial approvals (onboarding & COD settlement) held until super_admin approval');

    // ─── Test 7: Production EventRouter requires Redis-backed Bull queue ──────
    console.log('\n7️⃣ Testing production EventRouter Redis enforcement...');
    const prevEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    let threwInProd = false;
    try {
      new EventRouter(eventStore, 'memory');
    } catch (err: any) {
      threwInProd = err.message.includes('Redis-backed Bull queues');
    } finally {
      process.env.NODE_ENV = prevEnv;
    }
    assert.strictEqual(threwInProd, true, 'Production EventRouter must reject memory queue mode');
    console.log('   ✓ Production EventRouter strictly enforces Redis-backed Bull queues');

    console.log('\n🎉 ALL DELIVERY TRACKING, INTERACTIVE ONBOARDING & N8N DISPATCHER TESTS PASSED 100%!\n');
  } finally {
    server.close();
    await eventRouter.close();
  }
}

runSuite().catch(err => {
  console.error('❌ Test suite failed:', err);
  process.exit(1);
});
