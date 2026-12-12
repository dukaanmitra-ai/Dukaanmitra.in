import { NextRequest, NextResponse } from 'next/server';
import { handleSupabaseIngest } from '@/lib/supabase-ingest';

export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest) {
  const result = await handleSupabaseIngest(request);
  return NextResponse.json(result.body, { status: result.status });
}
