import assert from 'assert';
import express from 'express';
import http from 'http';
import { createAppRoutes } from '../src/api/routes/app.routes';
import { OnboardingAgent } from '../src/core/agents/onboarding.agent';
import { EventSource, EventType } from '../src/core/events/types';
import {
  createPhoneProofToken,
  verifyPhoneProof,
} from '../src/core/services/phone-verification.service';

async function runTests() {
  console.log('🔐 Starting Onboarding Phone Proof & Template Confirmation Test Suite...\n');

  // 1. Unit tests for verifyPhoneProof
  console.log('1️⃣ Testing phone proof token verification...');
  const phone = '+919829012345';
  const validToken = createPhoneProofToken(phone);

  assert.strictEqual(verifyPhoneProof(undefined, phone).valid, false, 'Missing token must be rejected');
  assert.strictEqual(verifyPhoneProof('not-a-jwt', phone).valid, false, 'Malformed token must be rejected');
  assert.strictEqual(
    verifyPhoneProof(createPhoneProofToken('+919999999999'), phone).valid,
    false,
    'Mismatched phone token must be rejected'
  );
  assert.strictEqual(
    verifyPhoneProof(createPhoneProofToken(phone, undefined, -10), phone).valid,
    false,
    'Expired token must be rejected'
  );
  assert.strictEqual(
    verifyPhoneProof(`Bearer ${validToken}`, '9829012345').valid,
    true,
    'Valid Bearer token matching last 10 digits must be accepted'
  );
  console.log('   ✓ Phone proof token validation passed');

  // 2. Integration test for POST /api/onboard and POST /api/onboard/template
  console.log('\n2️⃣ Testing POST /api/onboard and POST /api/onboard/template routes...');
  const routedEvents: any[] = [];
  const createdStores: any[] = [];

  const mockEventRouter = {
    route: async (event: any) => {
      routedEvents.push(event);
    },
  } as any;

  const mockPrisma = {
    store: {
      findFirst: async ({ where }: any) =>
        createdStores.find((s) => s.phone === where.phone) ?? null,
      create: async ({ data }: any) => {
        const store = { id: `store_${createdStores.length + 1}`, ...data };
        createdStores.push(store);
        return store;
      },
    },
  } as any;

  const onboardingAgent = new OnboardingAgent(mockPrisma, mockEventRouter);
  let confirmTemplateCalls = 0;
  const originalConfirmTemplate = onboardingAgent.confirmTemplate.bind(onboardingAgent);
  onboardingAgent.confirmTemplate = async (...args) => {
    confirmTemplateCalls += 1;
    return originalConfirmTemplate(...args);
  };

  const app = express();
  app.use(express.json());
  app.use('/api', createAppRoutes(mockEventRouter, mockPrisma, onboardingAgent));

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    // 2a. POST /api/onboard without proof -> 401
    const unauthRes = await fetch(`${baseUrl}/api/onboard`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ phone, storeName: 'Sharma Kirana' }),
    });
    assert.strictEqual(unauthRes.status, 401, 'POST /api/onboard without proof must return 401');
    assert.strictEqual(routedEvents.length, 0, 'Unauthenticated onboard must not route events');
    console.log('   ✓ POST /api/onboard rejects missing phone proof with 401');

    // 2b. POST /api/onboard with valid proof -> 202
    const authRes = await fetch(`${baseUrl}/api/onboard`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${validToken}`,
      },
      body: JSON.stringify({ phone, storeName: 'Sharma Kirana' }),
    });
    assert.strictEqual(authRes.status, 202, 'POST /api/onboard with valid proof must return 202');
    assert.strictEqual(routedEvents.length, 1);
    assert.strictEqual(routedEvents[0].type, EventType.ONBOARD_START);
    console.log('   ✓ POST /api/onboard accepts valid phone proof and routes ONBOARD_START');

    // 2c. POST /api/onboard/template without proof -> 401
    const unauthTplRes = await fetch(`${baseUrl}/api/onboard/template`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ phone, templateKey: 'kirana', storeName: 'Sharma Kirana' }),
    });
    assert.strictEqual(unauthTplRes.status, 401, 'POST /api/onboard/template without proof must return 401');
    console.log('   ✓ POST /api/onboard/template rejects missing phone proof with 401');

    // 2d. POST /api/onboard/template with valid proof -> 200 and invokes confirmTemplate
    const tplRes = await fetch(`${baseUrl}/api/onboard/template`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${validToken}`,
      },
      body: JSON.stringify({ phone, templateKey: 'kirana', storeName: 'Sharma Kirana' }),
    });
    assert.strictEqual(tplRes.status, 200, 'POST /api/onboard/template with valid proof must return 200');
    assert.strictEqual(confirmTemplateCalls, 1, 'OnboardingAgent.confirmTemplate must be invoked');
    assert.strictEqual(createdStores.length, 1, 'Store must be created');
    assert.strictEqual(createdStores[0].name, 'Sharma Kirana');
    assert.strictEqual(
      routedEvents.some((e) => e.type === EventType.STORE_ONBOARDED),
      true,
      'STORE_ONBOARDED event must be emitted'
    );
    console.log('   ✓ POST /api/onboard/template invokes OnboardingAgent.confirmTemplate and emits STORE_ONBOARDED');

    // 3. Test ONBOARD_TEMPLATE_SELECTED event invokes confirmTemplate (with numbered choice "2" -> pharmacy)
    console.log('\n3️⃣ Testing ONBOARD_TEMPLATE_SELECTED event routing to confirmTemplate...');
    const phone2 = '+919811122233';
    await onboardingAgent.process({
      data: {
        id: 'evt_tpl_2',
        type: EventType.ONBOARD_TEMPLATE_SELECTED,
        source: EventSource.WHATSAPP,
        payload: {
          phone: phone2,
          templateKey: '2',
          storeName: 'City Medicos',
        },
      },
    } as any);
    assert.strictEqual(confirmTemplateCalls, 2, 'ONBOARD_TEMPLATE_SELECTED must invoke confirmTemplate');
    assert.strictEqual(createdStores.length, 2, 'Second store must be created');
    assert.strictEqual(createdStores[1].name, 'City Medicos');
    assert.strictEqual(createdStores[1].settings.templateKey, 'pharmacy');
    console.log('   ✓ ONBOARD_TEMPLATE_SELECTED resolves numbered choice and invokes confirmTemplate');
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  console.log('\n🎉 ALL ONBOARDING SECURITY & TEMPLATE WIRING TESTS PASSED!\n');
}

runTests().catch((err) => {
  console.error('❌ Onboarding test failed:', err);
  process.exit(1);
});
