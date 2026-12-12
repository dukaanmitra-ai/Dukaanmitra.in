import { NextRequest, NextResponse } from 'next/server';
import { runSelfHealing } from '@/ai/flows/self-healing-flow';
import { verifyCronSecret } from '@/lib/api-auth';

export const dynamic = 'force-dynamic';

/**
 * Platform Self-Healing Cron
 * Expected to be triggered every hour.
 */
export async function GET(request: NextRequest) {
  const cronAuth = verifyCronSecret(request);
  if (!cronAuth.ok) {
    return cronAuth.response;
  }

  try {
    const result = await runSelfHealing();
    return NextResponse.json({ success: true, result });
  } catch (error: any) {
    console.error('[Cron] Self-healing failed:', error);
    return NextResponse.json({ success: false, error: error.message }, { status: 500 });
  }
}
