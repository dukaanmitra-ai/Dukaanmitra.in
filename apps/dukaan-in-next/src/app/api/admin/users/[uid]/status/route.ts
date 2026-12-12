import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { requireSuperAdmin } from '@/lib/modules/auth/server/require-super-admin';
import { AuthService } from '@/lib/modules/auth/services/auth-service';

const updateStatusSchema = z.object({
  status: z.enum(['active', 'pending', 'suspended']),
});

export async function PATCH(
  request: NextRequest,
  context: { params: { uid: string } }
) {
  const authCheck = await requireSuperAdmin(request);
  if (!authCheck.ok) {
    return authCheck.response;
  }

  const targetUid = context.params?.uid?.trim();
  if (!targetUid) {
    return NextResponse.json({ error: 'Target user ID is required.' }, { status: 400 });
  }

  if (targetUid === authCheck.actor.uid) {
    return NextResponse.json(
      { error: 'SuperAdmins cannot modify their own status.' },
      { status: 400 }
    );
  }

  const body = await request.json().catch(() => null);
  const parsed = updateStatusSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'Invalid status value.', details: parsed.error.flatten() },
      { status: 400 }
    );
  }

  try {
    const result = await AuthService.updateStatus(
      { id: authCheck.actor.uid, role: authCheck.actor.role },
      targetUid,
      parsed.data.status,
      authCheck.actor.metadata
    );

    return NextResponse.json(
      {
        success: true,
        targetUid,
        status: parsed.data.status,
        auditLogId: result.auditLogId,
      },
      { status: 200 }
    );
  } catch (error: any) {
    if (error?.message === 'User not found') {
      return NextResponse.json({ error: 'User not found.' }, { status: 404 });
    }
    console.error('[API_ERROR] PATCH /api/admin/users/[uid]/status', error);
    return NextResponse.json(
      { error: 'Failed to update user status.' },
      { status: 500 }
    );
  }
}
