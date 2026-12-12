import { NextResponse } from 'next/server';
import { z } from 'zod';
import { LedgerService } from '@/lib/modules/ledger/services/ledger-service';
import { NextAuthError, verifyNextRequestAuth } from '@/lib/server-auth';
import { canApproveLedger, verifyLedgerApprovalToken } from '@/lib/rbac';

export const dynamic = 'force-dynamic';

const createLedgerEntrySchema = z.object({
  shopId: z.string().trim().min(1, 'shopId is required.'),
  customerPhone: z.string().trim().min(1, 'customerPhone is required.'),
  customerName: z.string().trim().optional(),
  amount: z.coerce.number().positive('Amount must be positive.'),
  item: z.string().trim().optional(),
  type: z.enum(['credit', 'payment']),
  source: z.enum(['app', 'app-ai', 'manual']).default('app'),
  approvalToken: z.string().trim().min(1, 'approvalToken is required.'),
});

export async function POST(request: Request) {
  try {
    const authCtx = await verifyNextRequestAuth(request);

    if (!canApproveLedger(authCtx.role, authCtx.uid)) {
      return NextResponse.json(
        { message: 'Forbidden: Only super_admin or finance users can commit ledger entries.' },
        { status: 403 }
      );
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

    const { shopId, customerPhone, customerName, amount, item, type, source, approvalToken } = validation.data;

    const tokenCheck = verifyLedgerApprovalToken(approvalToken, shopId);
    if (!tokenCheck.valid) {
      return NextResponse.json(
        { message: `Forbidden: ${tokenCheck.reason}` },
        { status: 403 }
      );
    }

    const actor = {
      id: authCtx.uid,
      role: authCtx.role,
      tenantId: authCtx.tenantId ?? undefined,
      shopId: authCtx.tenantId ?? undefined,
    };

    const entryId = await LedgerService.addEntry(
      actor,
      shopId,
      {
        customerPhone,
        customerName,
        amount,
        item,
        type,
        source,
      },
      {
        approvalId: tokenCheck.payload.approvalId,
        approverUid: tokenCheck.payload.approverUid,
        approverRole: tokenCheck.payload.approverRole,
        approvalToken,
      }
    );

    return NextResponse.json({ success: true, entryId }, { status: 201 });
  } catch (error: any) {
    if (error instanceof NextAuthError) {
      return NextResponse.json(
        { message: error.message, code: error.code },
        { status: error.status }
      );
    }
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
