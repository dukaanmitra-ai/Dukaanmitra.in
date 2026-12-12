import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { adminAuth, adminDb } from '@/lib/firebase-admin';
import { LedgerService } from '@/lib/modules/ledger/services/ledger-service';
import { normalizePhoneNumber } from '@/lib/modules/ledger/phone';

export const dynamic = 'force-dynamic';

const createLedgerEntrySchema = z.object({
  shopId: z.string().trim().min(1, 'shopId is required'),
  customerPhone: z.string().trim().min(10, 'A valid customer phone number is required'),
  customerName: z.string().trim().max(120).optional(),
  amount: z.coerce.number().positive('Amount must be positive').max(10_000_000, 'Amount exceeds maximum limit'),
  item: z.string().trim().max(240).optional(),
  type: z.enum(['credit', 'payment']),
  source: z.enum(['app', 'manual', 'app-ai', 'whatsapp', 'whatsapp-ai']).default('app'),
  correlationId: z.string().trim().min(1).max(128).optional(),
});

function buildCorsHeaders(request: NextRequest): Record<string, string> {
  const origin = request.headers.get('origin');
  const allowedOrigin = process.env.MITRA_OS_WEB_ORIGIN || origin || '';
  if (!origin) return {};
  if (process.env.MITRA_OS_WEB_ORIGIN && origin !== process.env.MITRA_OS_WEB_ORIGIN) {
    return {};
  }
  return {
    'Access-Control-Allow-Origin': allowedOrigin,
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  };
}

export async function OPTIONS(request: NextRequest) {
  return new NextResponse(null, { status: 204, headers: buildCorsHeaders(request) });
}

export async function POST(request: NextRequest) {
  const corsHeaders = buildCorsHeaders(request);

  try {
    const authHeader = request.headers.get('Authorization') || '';
    const tokenMatch = authHeader.match(/^Bearer\s+(.+)$/i);
    if (!tokenMatch) {
      return NextResponse.json(
        { success: false, message: 'Missing or invalid Authorization header.' },
        { status: 401, headers: corsHeaders }
      );
    }

    let decodedToken;
    try {
      decodedToken = await adminAuth.verifyIdToken(tokenMatch[1]);
    } catch {
      return NextResponse.json(
        { success: false, message: 'Invalid or expired authentication token.' },
        { status: 401, headers: corsHeaders }
      );
    }

    const body = await request.json().catch(() => null);
    const parsed = createLedgerEntrySchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        {
          success: false,
          message: parsed.error.issues[0]?.message || 'Invalid ledger entry payload.',
          issues: parsed.error.issues,
        },
        { status: 400, headers: corsHeaders }
      );
    }

    const { shopId, customerPhone, customerName, amount, item, type, source, correlationId } = parsed.data;

    let normalizedPhone: string;
    try {
      normalizedPhone = normalizePhoneNumber(customerPhone);
    } catch (phoneError) {
      return NextResponse.json(
        {
          success: false,
          message: phoneError instanceof Error ? phoneError.message : 'Invalid customer phone number.',
        },
        { status: 400, headers: corsHeaders }
      );
    }

    // Strict RBAC & tenant isolation check against Firestore user profile
    const userDoc = await adminDb.collection('users').doc(decodedToken.uid).get();
    if (!userDoc.exists) {
      return NextResponse.json(
        { success: false, message: 'User profile not found.' },
        { status: 403, headers: corsHeaders }
      );
    }

    const profile = userDoc.data()!;
    if (profile.status !== 'active') {
      return NextResponse.json(
        { success: false, message: 'User account is not active.' },
        { status: 403, headers: corsHeaders }
      );
    }

    // Enforce session revocation if set on profile
    if (profile.sessionRevokedAt && typeof profile.sessionRevokedAt.toMillis === 'function') {
      const authTimeMs = (decodedToken.auth_time || 0) * 1000;
      if (authTimeMs < profile.sessionRevokedAt.toMillis()) {
        return NextResponse.json(
          { success: false, message: 'Session has been revoked. Please sign in again.' },
          { status: 401, headers: corsHeaders }
        );
      }
    }

    const role = String(profile.role || '');
    const isSuperAdmin = role === 'super_admin';
    const isAssignedShopMember =
      (role === 'owner' || role === 'staff') && profile.shopId === shopId;

    if (!isSuperAdmin && !isAssignedShopMember) {
      return NextResponse.json(
        { success: false, message: 'Forbidden: you do not have permission to write to this shop ledger.' },
        { status: 403, headers: corsHeaders }
      );
    }

    const result = await LedgerService.addEntry(
      {
        id: decodedToken.uid,
        role,
        shopId: profile.shopId,
      },
      shopId,
      {
        customerPhone: normalizedPhone,
        customerName,
        amount,
        item,
        type,
        source,
      },
      correlationId
    );

    return NextResponse.json(
      {
        success: true,
        ...result,
      },
      { status: 201, headers: corsHeaders }
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Failed to create ledger entry.';
    const status = message.includes('Tenant isolation')
      ? 403
      : message.includes('Shop not found')
        ? 404
        : message.includes('locked') || message.includes('expired')
          ? 403
          : 500;

    console.error('[API_ERROR] POST /api/ledger/entries:', error);
    return NextResponse.json(
      { success: false, message },
      { status, headers: corsHeaders }
    );
  }
}
