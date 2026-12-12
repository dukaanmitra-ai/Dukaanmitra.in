import assert from 'assert';
import express from 'express';
import http from 'http';
import {
  authenticateFirebaseToken,
  computeHmacSignature,
  verifyHmacWebhook,
  type AuthenticatedRequest,
  type ClaimsSyncPayload,
  type TokenVerifier,
} from '../src/api/middleware/rbac.middleware';
import { createAppRoutes } from '../src/api/routes/app.routes';

const TEST_TOKENS: Record<string, Record<string, unknown>> = {
  tok_super_admin: {
    uid: 'uid_super',
    email: 'super@dukaanmitra.in',
    email_verified: true,
    role: 'super_admin',
    shop_id: 'shop_A',
    status: 'active',
  },
  tok_sales_rep_a: {
    uid: 'uid_sales_a',
    email: 'sales@dukaanmitra.in',
    email_verified: true,
    role: 'sales_rep',
    shop_id: 'shop_A',
    status: 'active',
  },
  tok_delivery_a: {
    uid: 'uid_delivery_a',
    email: 'delivery@dukaanmitra.in',
    email_verified: true,
    role: 'delivery_lead',
    shop_id: 'shop_A',
    status: 'active',
  },
  tok_finance_a: {
    uid: 'uid_finance_a',
    email: 'finance@dukaanmitra.in',
    email_verified: true,
    role: 'finance',
    shop_id: 'shop_A',
    status: 'active',
  },
  tok_client_a: {
    uid: 'uid_client_a',
    email: 'client@dukaanmitra.in',
    email_verified: true,
    role: 'client',
    shop_id: 'shop_A',
    status: 'active',
  },
  tok_suspended: {
    uid: 'uid_suspended',
    email: 'suspended@dukaanmitra.in',
    email_verified: true,
    role: 'client',
    shop_id: 'shop_A',
    status: 'suspended',
  },
  tok_legacy_owner: {
    uid: 'uid_legacy',
    email: 'legacy@dukaanmitra.in',
    email_verified: true,
    role: 'owner',
    shop_id: 'shop_A',
    status: 'active',
  },
};

const mockVerifier: TokenVerifier = async (token: string) => {
  if (token === 'tok_revoked') {
    const err: any = new Error('Firebase ID token has been revoked.');
    err.code = 'auth/id-token-revoked';
    throw err;
  }
  const claims = TEST_TOKENS[token];
  if (!claims) {
    throw new Error('Invalid token');
  }
  return claims;
};

async function runTests() {
  console.log('🔐 Starting Core Engine 5-Tier RBAC & HMAC Webhook Middleware Suite...\n');

  const syncedClaims: ClaimsSyncPayload[] = [];
  const app = express();
  app.use(
    express.json({
      verify: (req, _res, buf) => {
        (req as AuthenticatedRequest).rawBody = buf;
      },
    })
  );

  const mockEventRouter: any = {
    route: async () => undefined,
  };
  const mockPrisma: any = {
    knowledgeDoc: {
      findMany: async () => [],
    },
    product: {
      findMany: async () => [],
    },
  };

  app.use(
    '/whatsapp',
    verifyHmacWebhook({
      secretEnvVar: 'WHATSAPP_APP_SECRET',
      headerNames: ['x-hub-signature-256'],
      allowGetVerification: true,
      secretOverride: 'wa_test_secret_123',
    }),
    (_req, res) => res.status(200).json({ ok: true, channel: 'whatsapp' })
  );

  app.use(
    '/ondc',
    verifyHmacWebhook({
      secretEnvVar: 'ONDC_WEBHOOK_SECRET',
      headerNames: ['x-ondc-signature', 'x-hub-signature-256'],
      secretOverride: 'ondc_test_secret_456',
    }),
    (_req, res) => res.status(200).json({ ok: true, channel: 'ondc' })
  );

  app.use(
    '/api',
    authenticateFirebaseToken(mockVerifier),
    createAppRoutes(mockEventRouter, mockPrisma, {
      claimsSyncFn: async (payload) => {
        syncedClaims.push(payload);
      },
    })
  );

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    // 1. Unauthenticated requests to /api/* must return 401
    {
      const res = await fetch(`${baseUrl}/api/templates`);
      assert.strictEqual(res.status, 401, 'Unauthenticated /api/templates must return 401');
      const res2 = await fetch(`${baseUrl}/api/stores/shop_A/knowledge`);
      assert.strictEqual(res2.status, 401, 'Unauthenticated /api/stores/:id/knowledge must return 401');
      console.log('✓ 1. Unauthenticated /api/* requests rejected with 401');
    }

    // 2. Revoked & invalid tokens return 401; suspended & legacy-unmigrated role return 403
    {
      const resRevoked = await fetch(`${baseUrl}/api/templates`, {
        headers: { Authorization: 'Bearer tok_revoked' },
      });
      assert.strictEqual(resRevoked.status, 401, 'Revoked token must return 401');

      const resSuspended = await fetch(`${baseUrl}/api/templates`, {
        headers: { Authorization: 'Bearer tok_suspended' },
      });
      assert.strictEqual(resSuspended.status, 403, 'Suspended user must return 403');

      const resLegacy = await fetch(`${baseUrl}/api/templates`, {
        headers: { Authorization: 'Bearer tok_legacy_owner' },
      });
      assert.strictEqual(resLegacy.status, 403, 'Unmigrated legacy role claim must return 403');
      console.log('✓ 2. Revoked (401), suspended (403), and unmigrated role claims (403) enforced');
    }

    // 3. Cross-tenant isolation across non-super_admin roles
    {
      for (const token of ['tok_client_a', 'tok_sales_rep_a', 'tok_delivery_a', 'tok_finance_a']) {
        const res = await fetch(`${baseUrl}/api/stores/shop_B/knowledge`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        assert.strictEqual(res.status, 403, `${token} must be denied cross-tenant shop_B access`);
      }
      const resSuper = await fetch(`${baseUrl}/api/stores/shop_B/knowledge`, {
        headers: { Authorization: 'Bearer tok_super_admin' },
      });
      assert.strictEqual(resSuper.status, 200, 'super_admin must be allowed cross-tenant access');
      console.log('✓ 3. Cross-tenant isolation enforced for all 4 tenant-scoped tiers; super_admin allowed');
    }

    // 4. 5-tier role permission boundaries
    {
      // Finance endpoint: finance & super_admin allowed; sales_rep, delivery_lead, client denied
      assert.strictEqual(
        (await fetch(`${baseUrl}/api/finance/shop_A/ledger`, { headers: { Authorization: 'Bearer tok_finance_a' } })).status,
        200
      );
      assert.strictEqual(
        (await fetch(`${baseUrl}/api/finance/shop_A/ledger`, { headers: { Authorization: 'Bearer tok_super_admin' } })).status,
        200
      );
      for (const denied of ['tok_sales_rep_a', 'tok_delivery_a', 'tok_client_a']) {
        const r = await fetch(`${baseUrl}/api/finance/shop_A/ledger`, {
          headers: { Authorization: `Bearer ${denied}` },
        });
        assert.strictEqual(r.status, 403, `${denied} must be denied finance:read`);
      }

      // Delivery dispatch: delivery_lead & super_admin allowed; finance, sales_rep, client denied
      assert.strictEqual(
        (await fetch(`${baseUrl}/api/delivery/shop_A/dispatch`, { method: 'POST', headers: { Authorization: 'Bearer tok_delivery_a' } })).status,
        200
      );
      for (const denied of ['tok_finance_a', 'tok_sales_rep_a', 'tok_client_a']) {
        const r = await fetch(`${baseUrl}/api/delivery/shop_A/dispatch`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${denied}` },
        });
        assert.strictEqual(r.status, 403, `${denied} must be denied delivery:write`);
      }

      // Admin claims sync: ONLY super_admin allowed
      for (const denied of ['tok_finance_a', 'tok_sales_rep_a', 'tok_delivery_a', 'tok_client_a']) {
        const r = await fetch(`${baseUrl}/api/admin/users/target_u1/claims`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${denied}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ role: 'finance', shop_id: 'shop_A', status: 'active' }),
        });
        assert.strictEqual(r.status, 403, `${denied} must be denied admin claims sync`);
      }
      const rAdmin = await fetch(`${baseUrl}/api/admin/users/target_u1/claims`, {
        method: 'POST',
        headers: {
          Authorization: 'Bearer tok_super_admin',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ role: 'finance', shop_id: 'shop_A', status: 'active' }),
      });
      assert.strictEqual(rAdmin.status, 200, 'super_admin must be allowed to sync claims');
      assert.strictEqual(syncedClaims.length, 1);
      assert.strictEqual(syncedClaims[0].role, 'finance');
      console.log('✓ 4. All 5-tier role permission boundaries & admin claims provisioning verified');
    }

    // 5. HMAC webhook signature verification on /whatsapp and /ondc
    {
      const waBody = JSON.stringify({ object: 'whatsapp_business_account', entry: [] });
      const waSig = computeHmacSignature(waBody, 'wa_test_secret_123');

      const waMissing = await fetch(`${baseUrl}/whatsapp/webhook`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: waBody,
      });
      assert.strictEqual(waMissing.status, 401, 'WhatsApp POST without HMAC must return 401');

      const waTampered = await fetch(`${baseUrl}/whatsapp/webhook`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Hub-Signature-256': 'sha256=deadbeef' },
        body: waBody,
      });
      assert.strictEqual(waTampered.status, 401, 'WhatsApp POST with bad HMAC must return 401');

      const waValid = await fetch(`${baseUrl}/whatsapp/webhook`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Hub-Signature-256': waSig },
        body: waBody,
      });
      assert.strictEqual(waValid.status, 200, 'WhatsApp POST with valid HMAC must succeed');

      // ONDC HMAC verification
      const ondcBody = JSON.stringify({ context: { action: 'search' } });
      const ondcSig = computeHmacSignature(ondcBody, 'ondc_test_secret_456');

      const ondcMissing = await fetch(`${baseUrl}/ondc/search`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: ondcBody,
      });
      assert.strictEqual(ondcMissing.status, 401, 'ONDC POST without HMAC must return 401');

      const ondcValid = await fetch(`${baseUrl}/ondc/search`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-ONDC-Signature': ondcSig },
        body: ondcBody,
      });
      assert.strictEqual(ondcValid.status, 200, 'ONDC POST with valid HMAC must succeed');
      console.log('✓ 5. HMAC-SHA256 webhook signature enforcement verified for /whatsapp and /ondc');
    }

    console.log('\n🎉 All Core Engine 5-Tier RBAC & HMAC Webhook checks PASSED!');
  } finally {
    server.close();
  }
}

runTests().catch((err) => {
  console.error('❌ RBAC test suite failed:', err);
  process.exit(1);
});
