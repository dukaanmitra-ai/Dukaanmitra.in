import { NextResponse } from 'next/server';
import { z } from 'zod';
import { adminAuth, adminDb } from '@/lib/firebase-admin';
import { LedgerService } from '@/lib/modules/ledger/services/ledger-service';
import type { UserProfile } from '@/docs/backend-types';
import {
  type CanonicalRole,
  hasDukaanPermission,
  hasShopAccess,
  isCanonicalRole,
  isSessionRevoked,
} from '@/lib/security/rbac';

export const dynamic = 'force-dynamic';

const createLedgerEntrySchema = z.object({
  shopId: z.string().trim().min(1, 'shopId is required.'),
  customerPhone: z.string().trim().min(1, 'customerPhone is required.'),
  customerName: z.string().trim().optional(),
  amount: z.coerce.number().positive('Amount must be positive.'),
  item: z.string().trim().optional(),
  type: z.enum(['credit', 'payment']),
  source: z.enum(['app', 'app-ai', 'manual']).default('app'),
});

export async function POST(request: Request) {
  try {
    const authHeader = request.headers.get('Authorization') || request.headers.get('authorization');
    const idToken = authHeader?.startsWith('Bearer ') ? authHeader.slice('Bearer '.length).trim() : null;

    if (!idToken) {
      return NextResponse.json({ message: 'Unauthorized' }, { status: 401 });
    }

    let decodedToken: Record<string, unknown> & {
      uid?: string;
      auth_time?: number;
      iat?: number;
      role?: unknown;
      tenantIds?: unknown;
      sessionRevokedAt?: unknown;
    };
    try {
      decodedToken = (await adminAuth.verifyIdToken(idToken, true)) as unknown as Record<string, unknown> & {
        uid?: string;
        auth_time?: number;
        iat?: number;
        role?: unknown;
        tenantIds?: unknown;
        sessionRevokedAt?: unknown;
      };
    } catch {
      return NextResponse.json({ message: 'Unauthorized: Invalid or expired token.' }, { status: 401 });
    }

    if (!decodedToken?.uid) {
      return NextResponse.json({ message: 'Unauthorized' }, { status: 401 });
    }

    const userDoc = await adminDb.collection('users').doc(decodedToken.uid).get();
    if (!userDoc.exists) {
      return NextResponse.json({ message: 'Forbidden: User profile not found.' }, { status: 403 });
    }

    const userProfile = userDoc.data() as Partial<UserProfile>;
    const tokenTimestamp = decodedToken.auth_time ?? decodedToken.iat;
    if (
      isSessionRevoked(tokenTimestamp, decodedToken.sessionRevokedAt) ||
      isSessionRevoked(tokenTimestamp, userProfile.sessionRevokedAt)
    ) {
      return NextResponse.json({ message: 'Unauthorized: Session has been revoked.' }, { status: 401 });
    }

    if (userProfile.status !== 'active') {
      return NextResponse.json({ message: 'Forbidden: User account is not active.' }, { status: 403 });
    }

    const verifiedRole: CanonicalRole | null = isCanonicalRole(decodedToken.role)
      ? decodedToken.role
      : isCanonicalRole(userProfile.role)
        ? userProfile.role
        : null;

    if (!verifiedRole || !hasDukaanPermission('ledger:write', verifiedRole)) {
      return NextResponse.json({ message: 'Forbidden: Insufficient permissions.' }, { status: 403 });
    }

    const body = await request.json().catch(() => null);
    const validation = createLedgerEntrySchema.safeParse(body);
    if (!validation.success) {
      return NextResponse.json(
        {
          message: validation.error.issues[0]?.message || 'Invalid ledger entry payload.',
          issues: validation.error.issues,
        },
        { status: 400 }
      );
    }

    const { shopId, customerPhone, customerName, amount, item, type, source } = validation.data;

    if (
      !hasShopAccess(verifiedRole, shopId, {
        claimTenantIds: decodedToken.tenantIds,
        profileTenantIds: userProfile.tenantIds,
        profileShopId: userProfile.shopId,
      })
    ) {
      return NextResponse.json(
        { message: 'Forbidden: You do not have permission to write to this shop.' },
        { status: 403 }
      );
    }

    const mergedTenantIds = Array.from(
      new Set(
        [
          ...(Array.isArray(decodedToken.tenantIds) ? decodedToken.tenantIds : []),
          ...(Array.isArray(userProfile.tenantIds) ? userProfile.tenantIds : []),
          ...(userProfile.shopId ? [userProfile.shopId] : []),
        ].filter((id): id is string => typeof id === 'string' && id.trim().length > 0)
      )
    );

    const actor = {
      id: decodedToken.uid,
      role: verifiedRole,
      shopId: userProfile.shopId,
      tenantIds: mergedTenantIds,
    };

    const entryId = await LedgerService.addEntry(actor, shopId, {
      customerPhone,
      customerName,
      amount,
      item,
      type,
      source,
    });

    return NextResponse.json({ success: true, entryId }, { status: 201 });
  } catch (error: any) {
    const message: string = error?.message || 'Internal server error';

    if (message.includes('Subscription expired or locked')) {
      return NextResponse.json(
        {
          message: 'Your shop subscription is locked or suspended. Please renew your subscription to record ledger entries.',
        },
        { status: 403 }
      );
    }

    if (message.includes('Tenant isolation violation')) {
      return NextResponse.json(
        { message: 'Forbidden: You do not have permission to write to this shop.' },
        { status: 403 }
      );
    }

    if (message.includes('Shop not found')) {
      return NextResponse.json({ message: 'Shop not found.' }, { status: 404 });
    }

    console.error('[/api/ledger] Error:', error);
    return NextResponse.json({ message: 'Failed to record ledger entry.' }, { status: 500 });
  }
}
