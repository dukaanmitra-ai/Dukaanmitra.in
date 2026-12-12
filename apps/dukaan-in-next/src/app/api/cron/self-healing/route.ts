import { timingSafeEqual } from 'crypto';
import { NextRequest, NextResponse } from 'next/server';
import { runSelfHealing } from '@/ai/flows/self-healing-flow';

export const dynamic = 'force-dynamic';

function isAuthorizedCronRequest(authHeader: string | null, cronSecret: string): boolean {
  if (!authHeader) {
    return false;
  }

  const expectedBuffer = Buffer.from(`Bearer ${cronSecret}`, 'utf8');
  const providedBuffer = Buffer.from(authHeader, 'utf8');

  if (providedBuffer.length !== expectedBuffer.length) {
    return false;
  }

  return timingSafeEqual(providedBuffer, expectedBuffer);
}

/**
 * Platform Self-Healing Cron
 * Expected to be triggered every hour.
 */
export async function GET(request: NextRequest) {
  const cronSecret = process.env.CRON_SECRET;
  if (!cronSecret || cronSecret.trim().length === 0) {
    console.error('[Cron] Self-healing aborted: CRON_SECRET is not configured.');
    return NextResponse.json(
      { success: false, error: 'Server misconfiguration: CRON_SECRET is not set' },
      { status: 500 }
    );
  }

  if (!isAuthorizedCronRequest(request.headers.get('authorization'), cronSecret)) {
    return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });
  }

  try {
    const result = await runSelfHealing();
    return NextResponse.json({ success: true, result });
  } catch (error: any) {
    console.error('[Cron] Self-healing failed:', error);
    return NextResponse.json({ success: false, error: error.message }, { status: 500 });
  }
}
