-- Archive-Before-Prune Retention for public.ingestion_events
-- Date: 2026-04-28
-- Replaces the destructive 90-day DELETE in public.run_db_maintenance() with an
-- atomic archive-then-prune transaction into an append-only archive table.

-- 1. Create append-only archive table mirroring public.ingestion_events
CREATE TABLE IF NOT EXISTS public.ingestion_events_archive (
    id BIGINT PRIMARY KEY,
    event_type TEXT NOT NULL,
    shop_id TEXT NOT NULL,
    source TEXT NOT NULL,
    payload JSONB NOT NULL DEFAULT '{}'::jsonb,
    processed_status TEXT DEFAULT 'pending',
    created_at TIMESTAMPTZ NOT NULL,
    archived_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_ingestion_events_archive_shop_id
    ON public.ingestion_events_archive(shop_id);
CREATE INDEX IF NOT EXISTS idx_ingestion_events_archive_created_at
    ON public.ingestion_events_archive(created_at);
CREATE INDEX IF NOT EXISTS idx_ingestion_events_archive_archived_at
    ON public.ingestion_events_archive(archived_at);

-- Enable Row Level Security on archive table (service role retains access)
ALTER TABLE public.ingestion_events_archive ENABLE ROW LEVEL SECURITY;

-- 2. Enforce append-only immutability on public.ingestion_events_archive
CREATE OR REPLACE FUNCTION public.prevent_ingestion_archive_mutation()
RETURNS TRIGGER AS $$
BEGIN
    RAISE EXCEPTION 'public.ingestion_events_archive is append-only and cannot be modified or deleted';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_ingestion_events_archive_immutable ON public.ingestion_events_archive;
CREATE TRIGGER trg_ingestion_events_archive_immutable
BEFORE UPDATE OR DELETE ON public.ingestion_events_archive
FOR EACH ROW EXECUTE FUNCTION public.prevent_ingestion_archive_mutation();

-- 3. Replace run_db_maintenance() with atomic archive-before-prune retention
CREATE OR REPLACE FUNCTION public.run_db_maintenance()
RETURNS JSONB AS $$
DECLARE
    v_cutoff TIMESTAMPTZ := NOW() - INTERVAL '90 days';
    v_archived_count INTEGER := 0;
    v_pruned_count INTEGER := 0;
    result_log JSONB;
BEGIN
    -- Atomically archive rows older than 90 days before pruning the hot table.
    -- Because a PL/pgSQL function runs inside a single transaction, either both
    -- the archive INSERT and hot-table DELETE commit together or both roll back.
    WITH candidates AS (
        SELECT id, event_type, shop_id, source, payload, processed_status, created_at
        FROM public.ingestion_events
        WHERE created_at < v_cutoff
    ),
    archived AS (
        INSERT INTO public.ingestion_events_archive (
            id, event_type, shop_id, source, payload, processed_status, created_at, archived_at
        )
        SELECT id, event_type, shop_id, source, payload, processed_status, created_at, NOW()
        FROM candidates
        ON CONFLICT (id) DO NOTHING
        RETURNING id
    ),
    pruned AS (
        DELETE FROM public.ingestion_events
        WHERE id IN (
            SELECT id FROM archived
            UNION
            SELECT c.id
            FROM candidates c
            INNER JOIN public.ingestion_events_archive a ON a.id = c.id
        )
        RETURNING id
    )
    SELECT
        (SELECT COUNT(*) FROM archived),
        (SELECT COUNT(*) FROM pruned)
    INTO v_archived_count, v_pruned_count;

    -- Update planner statistics on hot and archive tables (safe inside transaction)
    ANALYZE public.events_silver;
    ANALYZE public.daily_shop_metrics;
    ANALYZE public.ingestion_events;
    ANALYZE public.ingestion_events_archive;

    result_log := jsonb_build_object(
        'status', 'completed',
        'timestamp', NOW(),
        'cutoff', v_cutoff,
        'archived_count', v_archived_count,
        'pruned_count', v_pruned_count,
        'actions', 'archive_bronze, prune_archived_bronze, analyze'
    );

    RETURN result_log;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;
