import crypto from 'crypto';
import { NextRequest } from 'next/server';
import { cert, getApps, initializeApp, applicationDefault } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';

export type VerifiedActorContext = {
  userId: string;
  email?: string;
  shopId: string;
  role: string;
};

export type AuthVerificationResult =
  | { ok: true; context: VerifiedActorContext }
  | { ok: false; status: 401 | 403; message: string };

const ALLOWED_DECISION_ROLES = new Set(['owner', 'manager', 'super_admin']);
const BLOCKED_DECISION_ROLES = new Set(['bot', 'ai', 'system']);

function ensureFirebaseAdminInitialized() {
  if (getApps().length > 0) {
    return;
  }
  if (process.env.FIREBASE_SERVICE_ACCOUNT_KEY) {
    const serviceAccount = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT_KEY);
    initializeApp({ credential: cert(serviceAccount) });
    return;
  }
  initializeApp({ credential: applicationDefault() });
}

export function getLazyAdminDb() {
  ensureFirebaseAdminInitialized();
  return getFirestore();
}

export function getLazyAdminAuth() {
  ensureFirebaseAdminInitialized();
  return getAuth();
}

export function signHmacSha256(rawBody: string, secret: string): string {
  const digest = crypto.createHmac('sha256', secret).update(rawBody, 'utf8').digest('hex');
  return `sha256=${digest}`;
}

export function buildSignedProxyHeaders(ctx: VerifiedActorContext): Record<string, string> {
  const secret = process.env.AI_SERVICES_PROXY_SECRET || process.env.APP_SECRET || 'dev-only-change-me';
  const canonical = `${ctx.userId}:${ctx.shopId}:${ctx.role}`;
  return {
    'Content-Type': 'application/json',
    'X-Verified-User-Id': ctx.userId,
    'X-Verified-Shop-Id': ctx.shopId,
    'X-Verified-Role': ctx.role,
    'X-Proxy-Signature': signHmacSha256(canonical, secret),
  };
}

export function getAiServicesBaseUrl(): string | null {
  const raw = (process.env.AI_SERVICES_URL || '').trim();
  return raw ? raw.replace(/\/+$/, '') : null;
}

export function enforceDecisionRole(role: string): { allowed: true } | { allowed: false; message: string } {
  const normalized = (role || '').toLowerCase();
  if (BLOCKED_DECISION_ROLES.has(normalized)) {
    return {
      allowed: false,
      message: 'Security Policy Violation: System or AI bot role cannot approve or reject proposals.',
    };
  }
  if (!ALLOWED_DECISION_ROLES.has(normalized)) {
    return {
      allowed: false,
      message: `Role '${role || 'unknown'}' is not authorized to approve or reject proposals.`,
    };
  }
  return { allowed: true };
}

export function enforceShopAccess(
  verifiedRole: string,
  verifiedShopId: string,
  requestedShopId?: string | null
): { allowed: true; targetShopId: string } | { allowed: false; message: string } {
  const normalizedRole = (verifiedRole || '').toLowerCase();
  if (normalizedRole === 'super_admin') {
    if (requestedShopId && requestedShopId !== 'all') {
      return { allowed: true, targetShopId: requestedShopId };
    }
    return { allowed: true, targetShopId: requestedShopId === 'all' ? 'all' : verifiedShopId || 'all' };
  }

  if (!verifiedShopId) {
    return { allowed: false, message: 'Access denied: Authenticated user has no active shop membership.' };
  }

  if (requestedShopId && requestedShopId !== verifiedShopId) {
    return {
      allowed: false,
      message: `Access denied: User is not authorized for shop '${requestedShopId}'.`,
    };
  }

  return { allowed: true, targetShopId: verifiedShopId };
}

export async function verifyProposalRequestAuth(
  request: NextRequest,
  options: { requestedShopId?: string | null; requireDecisionRole?: boolean } = {}
): Promise<AuthVerificationResult> {
  const authHeader = request.headers.get('authorization') || '';
  if (!authHeader.startsWith('Bearer ')) {
    return { ok: false, status: 401, message: 'Missing or invalid Bearer token.' };
  }

  const idToken = authHeader.slice(7).trim();
  if (!idToken) {
    return { ok: false, status: 401, message: 'Empty Bearer token.' };
  }

  let decoded: { uid: string; email?: string; role?: unknown; shopId?: unknown };
  try {
    decoded = await getLazyAdminAuth().verifyIdToken(idToken);
  } catch {
    return { ok: false, status: 401, message: 'Invalid or expired Firebase ID token.' };
  }

  let role = typeof decoded.role === 'string' ? decoded.role : '';
  let shopId = typeof decoded.shopId === 'string' ? decoded.shopId : '';

  try {
    const db = getLazyAdminDb();
    const userDoc = await db.collection('users').doc(decoded.uid).get();
    if (userDoc.exists) {
      const data = userDoc.data() || {};
      if (typeof data.role === 'string' && data.role) {
        role = data.role;
      }
      if (typeof data.shopId === 'string' && data.shopId) {
        shopId = data.shopId;
      }
    }

    // Verify shop membership document when a non-super-admin has a shopId
    if (role !== 'super_admin' && shopId) {
      const shopDoc = await db.collection('shops').doc(shopId).get();
      if (shopDoc.exists) {
        const shopData = shopDoc.data() || {};
        const isOwner = shopData.owner_id === decoded.uid;
        const members = Array.isArray(shopData.member_ids) ? shopData.member_ids : [];
        const isMember = isOwner || members.includes(decoded.uid) || userDoc.exists;
        if (!isMember) {
          return { ok: false, status: 403, message: 'Access denied: Shop membership could not be verified.' };
        }
      }
    }
  } catch {
    return { ok: false, status: 403, message: 'Access denied: Unable to verify shop membership.' };
  }

  if (options.requireDecisionRole) {
    const roleCheck = enforceDecisionRole(role);
    if (!roleCheck.allowed) {
      return { ok: false, status: 403, message: roleCheck.message };
    }
  }

  const shopCheck = enforceShopAccess(role, shopId, options.requestedShopId);
  if (!shopCheck.allowed) {
    return { ok: false, status: 403, message: shopCheck.message };
  }

  return {
    ok: true,
    context: {
      userId: decoded.uid,
      email: decoded.email,
      shopId: shopCheck.targetShopId,
      role: role || 'viewer',
    },
  };
}

export async function dispatchSignedN8nWebhook(
  eventId: string,
  eventType: string,
  payload: Record<string, unknown>
): Promise<{ status: 'processed' | 'retry_pending' | 'failed'; error?: string }> {
  const webhookUrl = (process.env.N8N_WEBHOOK_URL || '').trim();
  if (!webhookUrl) {
    return { status: 'retry_pending', error: 'N8N_WEBHOOK_URL is not configured' };
  }

  const secret = process.env.N8N_WEBHOOK_SECRET || process.env.APP_SECRET || 'dev-only-change-me';
  const rawBody = JSON.stringify({
    event_id: eventId,
    event_type: eventType,
    payload,
    timestamp: new Date().toISOString(),
  });

  try {
    const res = await fetch(webhookUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-DukaanMitra-Signature': signHmacSha256(rawBody, secret),
        'X-Idempotency-Key': eventId,
        'X-Event-Type': eventType,
      },
      body: rawBody,
    });
    if (res.ok) {
      return { status: 'processed' };
    }
    return { status: 'retry_pending', error: `HTTP ${res.status}` };
  } catch (err: unknown) {
    return {
      status: 'retry_pending',
      error: err instanceof Error ? err.message : 'Network error',
    };
  }
}
