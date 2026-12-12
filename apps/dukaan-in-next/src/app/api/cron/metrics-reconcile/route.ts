import { NextRequest, NextResponse } from 'next/server';
import { runGlobalMetrics } from '@/ai/flows/metrics-aggregator-flow';
import { verifyCronSecret } from '@/lib/internal-auth';

export const dynamic = 'force-dynamic';

/**
 * Protected Global Metrics Reconciliation Cron
 * Reconciles `metrics/global` across all shops using cursor pagination.
 */
async function handleReconcile(request: NextRequest) {
  const authResult = verifyCronSecret(request.headers);
  if (!authResult.ok) {
    return NextResponse.json(
      { success: false, error: authResult.message },
      { status: authResult.status }
    );
  }

  try {
    const result = await runGlobalMetrics();
    return NextResponse.json({ success: true, result });
  } catch (error: any) {
    console.error('[Cron] Metrics reconciliation failed:', error);
    return NextResponse.json(
      { success: false, error: error?.message || 'Metrics reconciliation failed' },
      { status: 500 }
    );
  }
}

export async function GET(request: NextRequest) {
  return handleReconcile(request);
}

export async function POST(request: NextRequest) {
  return handleReconcile(request);
}
