export const ALLOWED_SUPABASE_TABLES = new Set(['ingestion_events'] as const);
export type AllowedSupabaseTable = 'ingestion_events';

function getSupabaseConfig() {
  const supabaseUrl =
    process.env.SUPABASE_URL ??
    process.env.NEXT_PUBLIC_docs_SUPABASE_URL;

  const supabaseServiceRoleKey =
    process.env.SUPABASE_SERVICE_ROLE_KEY ??
    process.env.docs_SUPABASE_SERVICE_ROLE_KEY ??
    process.env.docs_SUPABASE_SECRET_KEY;

  if (!supabaseUrl || !supabaseServiceRoleKey) {
    throw new Error(
      'Missing Supabase configuration. Set SUPABASE_URL/NEXT_PUBLIC_docs_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY/docs_SUPABASE_SERVICE_ROLE_KEY.'
    );
  }

  return { supabaseUrl, supabaseServiceRoleKey };
}

function assertAllowedTable(table: string): asserts table is AllowedSupabaseTable {
  if (!ALLOWED_SUPABASE_TABLES.has(table as AllowedSupabaseTable)) {
    throw new Error(`Disallowed Supabase table: ${table}`);
  }
}

function getSupabaseRestUrl(table: AllowedSupabaseTable, supabaseUrl: string) {
  assertAllowedTable(table);
  const baseUrl = supabaseUrl.replace(/\/$/, '');
  return `${baseUrl}/rest/v1/${table}`;
}

export async function insertSupabaseRow(
  table: AllowedSupabaseTable,
  row: Record<string, unknown>
) {
  assertAllowedTable(table);
  const { supabaseUrl, supabaseServiceRoleKey } = getSupabaseConfig();

  const response = await fetch(getSupabaseRestUrl(table, supabaseUrl), {
    method: 'POST',
    headers: {
      apikey: supabaseServiceRoleKey,
      Authorization: `Bearer ${supabaseServiceRoleKey}`,
      'Content-Type': 'application/json',
      Prefer: 'return=minimal',
    },
    body: JSON.stringify(row),
    cache: 'no-store',
  });

  if (!response.ok) {
    const text = await response.text();
    throw new Error(`Supabase request failed (${response.status}): ${text}`);
  }
}
