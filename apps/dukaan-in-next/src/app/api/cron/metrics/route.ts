import crypto from 'crypto';
import { NextResponse } from 'next/server';
import { runGlobalMetrics } from '@/ai/flows/metrics-aggregator-flow';

export const dynamic = 'force-dynamic';

function isAuthorizedCronRequest(request: Request): boolean {
  const cronSecret = process.env.CRON_SECRET;
  if (!cronSecret) {
    return false;
  }

  const authHeader = request.headers.get('authorization');
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return false;
  }

  const providedToken = authHeader.slice('Bearer '.length);
  const expectedBuf = Buffer.from(cronSecret, 'utf8');
  const providedBuf = Buffer.from(providedToken, 'utf8');

  if (expectedBuf.length !== providedBuf.length) {
    return false;
  }

  return crypto.timingSafeEqual(expectedBuf, providedBuf);
}

/**
 * Platform Global Metrics Aggregation Cron
 * Scheduled via apps/dukaan-in-next/vercel.json and protected by CRON_SECRET.
 */
export async function GET(request: Request) {
  if (!isAuthorizedCronRequest(request)) {
    return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });
  }

  try {
    const result = await runGlobalMetrics();
    return NextResponse.json({ success: true, result });
  } catch (error: any) {
    console.error('[Cron] Global metrics aggregation failed:', error);
    return NextResponse.json(
      { success: false, error: error?.message || 'Failed to aggregate global metrics' },
      { status: 500 }
    );
  }
}
