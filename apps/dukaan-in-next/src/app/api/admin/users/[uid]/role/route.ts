import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { requireSuperAdmin } from '@/lib/modules/auth/server/require-super-admin';
import { AuthService } from '@/lib/modules/auth/services/auth-service';

const updateRoleSchema = z.object({
  role: z.enum(['owner', 'staff', 'franchise_admin', 'super_admin']),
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
      { error: 'SuperAdmins cannot modify their own role.' },
      { status: 400 }
    );
  }

  const body = await request.json().catch(() => null);
  const parsed = updateRoleSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'Invalid role value.', details: parsed.error.flatten() },
      { status: 400 }
    );
  }

  try {
    const result = await AuthService.updateRole(
      { id: authCheck.actor.uid, role: authCheck.actor.role },
      targetUid,
      parsed.data.role,
      authCheck.actor.metadata
    );

    return NextResponse.json(
      {
        success: true,
        targetUid,
        role: parsed.data.role,
        auditLogId: result.auditLogId,
      },
      { status: 200 }
    );
  } catch (error: any) {
    if (error?.message === 'User not found') {
      return NextResponse.json({ error: 'User not found.' }, { status: 404 });
    }
    console.error('[API_ERROR] PATCH /api/admin/users/[uid]/role', error);
    return NextResponse.json(
      { error: 'Failed to update user role.' },
      { status: 500 }
    );
  }
}
