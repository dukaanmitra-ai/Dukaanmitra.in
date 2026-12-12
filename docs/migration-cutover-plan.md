# Staged Migration & Cutover Plan: Firebase / SQLite → `core-engine` PostgreSQL + Redis

## Overview
DukaanMitra previously persisted business state across four isolated stores:
1. Studio OS Firebase project `amit-ahi` (`apps/mitra-os-web/firebase-applet-config.json`)
2. Consumer App Firebase project `mvp1-aafa3` (`apps/dukaan-in-next/.firebaserc`)
3. `core-engine` PostgreSQL (`apps/core-engine/prisma/schema.prisma`)
4. `ai-services` local SQLite (`apps/ai-services/dukaanmitra.db`)

This plan enables zero-downtime, zero-data-loss cutover for active merchants.

## Phase 1: Schema & Durable Infrastructure Provisioning (Zero Merchant Impact)
1. Deploy PostgreSQL and Redis (AOF enabled) via `docker-compose.yml` or managed cloud equivalents.
2. Run Prisma migrations on `apps/core-engine`:
   ```bash
   cd apps/core-engine
   npx prisma migrate deploy
   ```
3. Verify `GET /api/v1/health` reports `"queueMode": "redis"` and `"durableQueue": true`.

## Phase 2: Historical Backfill (Idempotent)
1. Export active merchant ledger records from Firestore (`amit-ahi`: `stores/*/transactions` and `mvp1-aafa3`: `shops/*/ledger`) and unresolved proposals from `apps/ai-services/dukaanmitra.db`.
2. Replay historical ledger entries into `POST /api/v1/ledger` using deterministic idempotency keys (`backfill:<source_project>:<doc_id>`). Because `LedgerEntry.idempotencyKey` is unique in PostgreSQL, backfill scripts can be re-run safely without duplicating transactions.
3. Replay open `pending_approval` rows from `dukaanmitra.db` into `POST /api/v1/approvals` with idempotency key `backfill:sqlite:<proposal_id>`.

## Phase 3: Stateless AI & Thin Client Cutover
1. Set `AI_STATELESS_MODE=true` and `CORE_ENGINE_URL` on `apps/ai-services`. All Hinglish khata proposals now land directly in `core-engine` PostgreSQL.
2. Deploy updated Studio OS (`apps/mitra-os-web`) and Consumer App (`apps/dukaan-in-next`), which route all ledger reads/writes and approvals through `core-engine` `/api/v1/*` with zero direct browser Firestore writes.
3. Roll out the Windows Desktop (`.exe`) operator client (`apps/desktop-client`) and updated Android APK (`android/`) with push token registration and approval deep linking.

## Phase 4: Verification & Decommissioning
1. Reconcile per-store ledger totals between legacy Firestore exports and `core-engine` `LedgerEntry` rows.
2. Switch legacy Firestore rules for `stores/*/transactions` and `shops/*/ledger` to read-only archival mode for 14 days, then archive snapshots and retire legacy write paths.
