#!/usr/bin/env python3
"""
Idempotent Backfill Script: Legacy SQLite (`dukaanmitra.db`) & Legacy Firestore (`stores`)
into Canonical Unified PostgreSQL Schema.

Usage:
  DATABASE_URL=postgresql://... python3 packages/shared-db/scripts/backfill-legacy-stores.py \
      --sqlite apps/ai-services/dukaanmitra.db \
      --legacy-stores-json /path/to/legacy_stores_export.json \
      --dry-run
"""
import argparse
import json
import os
import sqlite3
import sys
from pathlib import Path
from typing import Any, Dict, List


def load_sqlite_records(sqlite_path: str) -> Dict[str, List[Dict[str, Any]]]:
    if not os.path.exists(sqlite_path):
        return {}
    conn = sqlite3.connect(sqlite_path)
    conn.row_factory = sqlite3.Row
    tables = [
        "businesses",
        "users",
        "customers",
        "products",
        "ledger_entries",
        "stock_movements",
        "proposals",
        "knowledge",
        "audit_log",
        "company_profiles",
    ]
    data: Dict[str, List[Dict[str, Any]]] = {}
    for table in tables:
        exists = conn.execute(
            "SELECT name FROM sqlite_master WHERE type='table' AND name=?", (table,)
        ).fetchone()
        if exists:
            data[table] = [dict(r) for r in conn.execute(f"SELECT * FROM {table}").fetchall()]
    conn.close()
    return data


def load_legacy_stores_json(json_path: str) -> List[Dict[str, Any]]:
    if not json_path or not os.path.exists(json_path):
        return []
    with open(json_path, "r", encoding="utf-8") as f:
        payload = json.load(f)
    return payload if isinstance(payload, list) else payload.get("stores", [])


def backfill(sqlite_path: str, legacy_stores_json: str, database_url: str, dry_run: bool) -> int:
    sqlite_data = load_sqlite_records(sqlite_path) if sqlite_path else {}
    legacy_stores = load_legacy_stores_json(legacy_stores_json) if legacy_stores_json else []

    summary = {table: len(rows) for table, rows in sqlite_data.items()}
    summary["legacy_firestore_stores"] = len(legacy_stores)
    print(f"[BACKFILL] Discovered records: {json.dumps(summary, indent=2)}")

    if dry_run:
        print("[BACKFILL] Dry-run complete. No writes performed.")
        return 0

    if not database_url:
        print("[BACKFILL] ERROR: DATABASE_URL is required when not running with --dry-run.", file=sys.stderr)
        return 1

    import psycopg

    ddl_path = Path(__file__).resolve().parent.parent / "sql" / "001_unified_postgres_schema.sql"
    with psycopg.connect(database_url) as pg_conn:
        with pg_conn.cursor() as cur:
            cur.execute(ddl_path.read_text(encoding="utf-8"))

            for biz in sqlite_data.get("businesses", []):
                cur.execute(
                    """
                    INSERT INTO businesses (id, name, kind, currency, created_at)
                    VALUES (%s, %s, %s, %s, %s)
                    ON CONFLICT (id) DO NOTHING
                    """,
                    (biz["id"], biz["name"], biz["kind"], biz.get("currency", "INR"), biz["created_at"]),
                )

            for store in legacy_stores:
                store_id = store.get("id")
                if not store_id:
                    continue
                cur.execute(
                    """
                    INSERT INTO businesses (id, name, kind, currency)
                    VALUES (%s, %s, %s, 'INR')
                    ON CONFLICT (id) DO NOTHING
                    """,
                    (store_id, store.get("name", "Migrated Store"), store.get("type", "retail")),
                )

            for cust in sqlite_data.get("customers", []):
                cur.execute(
                    """
                    INSERT INTO customers (id, business_id, name, phone, current_balance, created_at, updated_at)
                    VALUES (%s, %s, %s, %s, %s, %s, %s)
                    ON CONFLICT (id) DO NOTHING
                    """,
                    (
                        cust["id"],
                        cust["business_id"],
                        cust["name"],
                        cust.get("phone"),
                        cust.get("current_balance", 0.0),
                        cust["created_at"],
                        cust["updated_at"],
                    ),
                )

            for entry in sqlite_data.get("ledger_entries", []):
                cur.execute(
                    """
                    INSERT INTO ledger_entries
                      (id, business_id, customer_id, entry_type, amount, notes, idempotency_key, created_at, created_by)
                    VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s)
                    ON CONFLICT (id) DO NOTHING
                    """,
                    (
                        entry["id"],
                        entry["business_id"],
                        entry.get("customer_id"),
                        entry["entry_type"],
                        entry["amount"],
                        entry.get("notes"),
                        entry.get("idempotency_key"),
                        entry["created_at"],
                        entry.get("created_by"),
                    ),
                )

        pg_conn.commit()
    print("[BACKFILL] Idempotent PostgreSQL backfill complete.")
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description="Backfill legacy SQLite & Firestore stores into PostgreSQL.")
    parser.add_argument("--sqlite", default="", help="Path to legacy dukaanmitra.db file")
    parser.add_argument("--legacy-stores-json", default="", help="Path to exported legacy Firestore stores JSON")
    parser.add_argument("--database-url", default=os.getenv("DATABASE_URL", ""), help="Target PostgreSQL DATABASE_URL")
    parser.add_argument("--dry-run", action="store_true", help="Inspect records without writing to PostgreSQL")
    args = parser.parse_args()
    return backfill(args.sqlite, args.legacy_stores_json, args.database_url, args.dry_run)


if __name__ == "__main__":
    raise SystemExit(main())
