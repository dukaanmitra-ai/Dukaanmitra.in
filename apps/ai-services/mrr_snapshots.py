"""
Daily MRR Snapshot & Ledger Reconciliation Job for DukaanMitra AI Services.

Reconciles active `shop_subscriptions` against `subscription_events`, `ledger_entries`,
and `sales_log`, writing one immutable row per business per UTC day to
`mrr_daily_snapshots`.

Can be triggered:
- Programmatically via `capture_daily_mrr_snapshot` / `run_daily_snapshot_job`
- On a 24-hour schedule via `DailySnapshotScheduler`
- Via CLI: `python mrr_snapshots.py [db_path] [YYYY-MM-DD]`
"""

import os
import sys
import uuid
import sqlite3
import threading
from datetime import datetime, timezone
from typing import Optional, Dict, Any, List


def utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def utc_today_str() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%d")


def _table_exists(conn: sqlite3.Connection, table_name: str) -> bool:
    row = conn.execute(
        "SELECT name FROM sqlite_master WHERE type='table' AND name=?",
        (table_name,),
    ).fetchone()
    return row is not None


def capture_daily_mrr_snapshot(
    conn: sqlite3.Connection,
    business_id: str,
    snapshot_date: Optional[str] = None,
) -> Dict[str, Any]:
    """
    Reconciles a single business's active subscription against `subscription_events`,
    `ledger_entries`, and `sales_log`, and writes one immutable row to
    `mrr_daily_snapshots` for `(business_id, snapshot_date)`.

    If a snapshot already exists for `(business_id, snapshot_date)`, it is preserved
    without modification (append-only / immutable).
    """
    target_date = snapshot_date or utc_today_str()

    # Immutability guard: never overwrite an existing daily snapshot
    existing = conn.execute(
        "SELECT * FROM mrr_daily_snapshots WHERE business_id=? AND snapshot_date=?",
        (business_id, target_date),
    ).fetchone()
    if existing:
        return {
            "status": "already_exists",
            "snapshot": dict(existing),
        }

    # 1. Inspect active subscription
    sub = None
    if _table_exists(conn, "shop_subscriptions"):
        sub = conn.execute(
            "SELECT * FROM shop_subscriptions WHERE business_id=?",
            (business_id,),
        ).fetchone()

    plan_tier = "free"
    reconciled_mrr = 0.0
    active_plan_count = 0
    reconciliation_status = "reconciled"

    if sub and sub["status"] == "active":
        plan_tier = sub["plan_tier"] or "free"
        sub_fee = float(sub["monthly_fee"] or 0.0)
        if sub_fee > 0.0:
            # Verify paid subscription is backed by a verified billing event linked to ledger_entries
            verified_billing = None
            if _table_exists(conn, "subscription_events") and _table_exists(conn, "ledger_entries"):
                verified_billing = conn.execute(
                    """
                    SELECT se.id, se.ledger_entry_id, le.amount
                    FROM subscription_events se
                    INNER JOIN ledger_entries le ON le.id = se.ledger_entry_id
                    WHERE se.business_id = ?
                      AND se.new_tier = ?
                      AND se.verified = 1
                      AND le.entry_type = 'credit'
                      AND le.amount >= ?
                    ORDER BY se.created_at DESC
                    LIMIT 1
                    """,
                    (business_id, plan_tier, sub_fee),
                ).fetchone()

            if verified_billing:
                reconciled_mrr = round(sub_fee, 2)
                active_plan_count = 1
                reconciliation_status = "reconciled"
            else:
                # Unverified/unpaid subscription must not inflate MRR
                reconciled_mrr = 0.0
                active_plan_count = 0
                reconciliation_status = "unverified_subscription"
        else:
            reconciled_mrr = 0.0
            active_plan_count = 0
            reconciliation_status = "reconciled"

    # 2. Reconcile ledger_entries (collected credits up to and including target_date)
    reconciled_ledger_total = 0.0
    if _table_exists(conn, "ledger_entries"):
        ledger_row = conn.execute(
            """
            SELECT COALESCE(SUM(CASE WHEN entry_type='credit' THEN amount ELSE 0.0 END), 0.0) AS total_credit
            FROM ledger_entries
            WHERE business_id=? AND substr(created_at, 1, 10) <= ?
            """,
            (business_id, target_date),
        ).fetchone()
        if ledger_row:
            reconciled_ledger_total = round(float(ledger_row["total_credit"] or 0.0), 2)

    # 3. Reconcile sales_log (and sales table if present) up to and including target_date
    reconciled_sales_total = 0.0
    if _table_exists(conn, "sales_log"):
        sales_log_row = conn.execute(
            """
            SELECT COALESCE(SUM(total_amount), 0.0) AS total_sales
            FROM sales_log
            WHERE business_id=? AND substr(sale_date, 1, 10) <= ?
            """,
            (business_id, target_date),
        ).fetchone()
        if sales_log_row:
            reconciled_sales_total += float(sales_log_row["total_sales"] or 0.0)

    if _table_exists(conn, "sales"):
        sales_row = conn.execute(
            """
            SELECT COALESCE(SUM(total_amount), 0.0) AS total_sales
            FROM sales
            WHERE business_id=? AND substr(created_at, 1, 10) <= ?
            """,
            (business_id, target_date),
        ).fetchone()
        if sales_row:
            reconciled_sales_total += float(sales_row["total_sales"] or 0.0)

    reconciled_sales_total = round(reconciled_sales_total, 2)

    # 4. Insert immutable snapshot row
    snap_id = "snap_" + str(uuid.uuid4())
    created_at = utc_now_iso()

    conn.execute(
        """
        INSERT OR IGNORE INTO mrr_daily_snapshots (
            id, business_id, snapshot_date, mrr, active_plan_count, plan_tier,
            reconciled_ledger_total, reconciled_sales_total, reconciliation_status, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            snap_id,
            business_id,
            target_date,
            reconciled_mrr,
            active_plan_count,
            plan_tier,
            reconciled_ledger_total,
            reconciled_sales_total,
            reconciliation_status,
            created_at,
        ),
    )

    inserted = conn.execute(
        "SELECT * FROM mrr_daily_snapshots WHERE business_id=? AND snapshot_date=?",
        (business_id, target_date),
    ).fetchone()

    return {
        "status": "created",
        "snapshot": dict(inserted),
    }


def run_daily_snapshot_job(
    db_path: str,
    snapshot_date: Optional[str] = None,
) -> Dict[str, Any]:
    """
    Runs the daily MRR snapshot reconciliation across all businesses in `db_path`.
    """
    target_date = snapshot_date or utc_today_str()
    conn = sqlite3.connect(db_path)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys=ON")

    created = 0
    skipped = 0
    snapshots: List[Dict[str, Any]] = []

    try:
        businesses = conn.execute("SELECT id FROM businesses ORDER BY id ASC").fetchall()
        for biz in businesses:
            res = capture_daily_mrr_snapshot(conn, biz["id"], snapshot_date=target_date)
            if res["status"] == "created":
                created += 1
            else:
                skipped += 1
            snapshots.append(res["snapshot"])
        conn.commit()
    finally:
        conn.close()

    return {
        "snapshot_date": target_date,
        "businesses_processed": len(snapshots),
        "snapshots_created": created,
        "snapshots_skipped": skipped,
        "snapshots": snapshots,
    }


class DailySnapshotScheduler:
    """
    Lightweight background scheduler that runs `run_daily_snapshot_job` once per interval
    (default 86400 seconds = 24 hours).
    """

    def __init__(self, db_path: str, interval_seconds: float = 86400.0):
        self.db_path = db_path
        self.interval_seconds = interval_seconds
        self._stop_event = threading.Event()
        self._thread: Optional[threading.Thread] = None

    def start(self) -> None:
        if self._thread and self._thread.is_alive():
            return
        self._stop_event.clear()
        self._thread = threading.Thread(target=self._run_loop, name="mrr-daily-snapshot-scheduler", daemon=True)
        self._thread.start()

    def stop(self) -> None:
        self._stop_event.set()
        if self._thread:
            self._thread.join(timeout=2.0)

    def _run_loop(self) -> None:
        while not self._stop_event.is_set():
            try:
                run_daily_snapshot_job(self.db_path)
            except Exception as exc:
                print(f"[DailySnapshotScheduler] Snapshot job failed: {exc}")
            self._stop_event.wait(self.interval_seconds)


if __name__ == "__main__":
    default_db = os.getenv(
        "DUKAANMITRA_DB",
        os.path.join(os.path.dirname(os.path.abspath(__file__)), "dukaanmitra.db"),
    )
    cli_db = sys.argv[1] if len(sys.argv) > 1 else default_db
    cli_date = sys.argv[2] if len(sys.argv) > 2 else None
    result = run_daily_snapshot_job(cli_db, snapshot_date=cli_date)
    print(
        f"[MRRSnapshotJob] date={result['snapshot_date']} "
        f"processed={result['businesses_processed']} "
        f"created={result['snapshots_created']} skipped={result['snapshots_skipped']}"
    )
