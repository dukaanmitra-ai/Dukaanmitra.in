import { NextRequest, NextResponse } from 'next/server';
import { runSelfHealing } from '@/ai/flows/self-healing-flow';
import { verifyBearerSecret } from '@/lib/auth/verify-request';

export const dynamic = 'force-dynamic';

/**
 * Platform Self-Healing Cron
 * Expected to be triggered every hour with Authorization: Bearer <CRON_SECRET>.
 */
export async function GET(request: NextRequest) {
  const authCheck = verifyBearerSecret(request, process.env.CRON_SECRET, 'CRON_SECRET');
  if (!authCheck.ok) {
    return NextResponse.json(
      { success: false, message: authCheck.message },
      { status: authCheck.status }
    );
  }

  try {
    const result = await runSelfHealing();
    return NextResponse.json({ success: true, result });
  } catch (error: any) {
    console.error('[Cron] Self-healing failed:', error);
    return NextResponse.json({ success: false, error: error.message }, { status: 500 });
  }
}
