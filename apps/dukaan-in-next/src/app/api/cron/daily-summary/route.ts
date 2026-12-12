import crypto from 'crypto';
import { NextRequest, NextResponse } from 'next/server';
import { runDailySummary } from '@/ai/flows/daily-summary-flow';

export const dynamic = 'force-dynamic';

function isAuthorizedCronRequest(req: NextRequest): boolean {
  const cronSecret = process.env.CRON_SECRET;
  if (!cronSecret) {
    return false;
  }

  const authHeader = req.headers.get('authorization') || '';
  const expected = `Bearer ${cronSecret}`;

  const authBuf = Buffer.from(authHeader, 'utf8');
  const expectedBuf = Buffer.from(expected, 'utf8');

  if (authBuf.length !== expectedBuf.length) {
    return false;
  }

  return crypto.timingSafeEqual(authBuf, expectedBuf);
}

async function handleDailySummaryCron(req: NextRequest) {
  if (!isAuthorizedCronRequest(req)) {
    return NextResponse.json(
      { success: false, error: 'Unauthorized: valid CRON_SECRET bearer token required' },
      { status: 401 }
    );
  }

  try {
    const result = await runDailySummary();
    return NextResponse.json({
      success: true,
      executedAt: new Date().toISOString(),
      result,
    });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : 'Daily summary execution failed';
    console.error('[Cron] Daily summary failed:', error);
    return NextResponse.json({ success: false, error: message }, { status: 500 });
  }
}

/**
 * Daily Merchant Summary & Expired Plan Locking Cron
 * Triggered daily by Vercel Cron with CRON_SECRET bearer authentication.
 */
export async function GET(req: NextRequest) {
  return handleDailySummaryCron(req);
}

export async function POST(req: NextRequest) {
  return handleDailySummaryCron(req);
}
