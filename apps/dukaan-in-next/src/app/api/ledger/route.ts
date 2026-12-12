import { NextResponse } from 'next/server';
import { auth } from 'firebase-admin';
import { z } from 'zod';
import { adminDb } from '@/lib/firebase-admin';
import { executeAction } from '@/lib/services/action-engine';
import type { UserProfile } from '@/docs/backend-types';

export const dynamic = 'force-dynamic';

const createLedgerEntrySchema = z.object({
  shopId: z.string().trim().min(1, 'shopId is required.'),
  customerPhone: z.string().trim().min(1, 'customerPhone is required.'),
  customerName: z.string().trim().optional(),
  amount: z.coerce.number().positive('Amount must be positive.'),
  item: z.string().trim().optional(),
  type: z.enum(['credit', 'payment']),
  source: z.enum(['app', 'app-ai', 'manual']).default('app'),
  proposalId: z.string().trim().min(1).optional(),
});

const ALLOWED_LEDGER_ROLES = new Set<UserProfile['role']>([
  'owner',
  'staff',
  'super_admin',
  'finance',
]);

export async function POST(request: Request) {
  try {
    const authHeader = request.headers.get('Authorization') || request.headers.get('authorization');
    const idToken = authHeader?.startsWith('Bearer ') ? authHeader.slice('Bearer '.length).trim() : null;

    if (!idToken) {
      return NextResponse.json({ message: 'Unauthorized' }, { status: 401 });
    }

    let decodedToken: auth.DecodedIdToken;
    try {
      decodedToken = await auth().verifyIdToken(idToken);
    } catch {
      return NextResponse.json({ message: 'Unauthorized: Invalid or expired token.' }, { status: 401 });
    }

    const userDoc = await adminDb.collection('users').doc(decodedToken.uid).get();
    if (!userDoc.exists) {
      return NextResponse.json({ message: 'Forbidden: User profile not found.' }, { status: 403 });
    }

    const userProfile = userDoc.data() as Partial<UserProfile>;
    if (userProfile.status !== 'active') {
      return NextResponse.json({ message: 'Forbidden: User account is not active.' }, { status: 403 });
    }

    if (!userProfile.role || !ALLOWED_LEDGER_ROLES.has(userProfile.role)) {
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

    const { shopId, customerPhone, customerName, amount, item, type, proposalId } = validation.data;

    if (userProfile.role !== 'super_admin' && userProfile.shopId !== shopId) {
      return NextResponse.json(
        { message: 'Forbidden: You do not have permission to write to this shop.' },
        { status: 403 }
      );
    }

    const actor = {
      id: decodedToken.uid,
      role: userProfile.role,
      shopId: userProfile.shopId,
    };

    const result = await executeAction(
      {
        type: 'ADD_LEDGER_ENTRY',
        payload: {
          shopId,
          customerPhone,
          transaction: {
            customer_name: customerName,
            amount,
            items: item,
            type,
          },
        },
      },
      actor,
      undefined,
      proposalId
    );

    if (!result.success) {
      return NextResponse.json(
        { success: false, message: result.message || 'Failed to record ledger entry.' },
        { status: result.statusCode ?? 400 }
      );
    }

    return NextResponse.json(result, { status: result.status === 'pending_approval' ? 202 : 201 });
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
