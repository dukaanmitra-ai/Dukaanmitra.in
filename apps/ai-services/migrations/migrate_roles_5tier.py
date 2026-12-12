"""
Idempotent SQLite migration script: migrates `users`, `auth_tokens`, and `channel_links`
from legacy 4-role / 12-role schemas to the canonical 5-tier RBAC schema:
  ('super_admin', 'sales_rep', 'delivery_lead', 'finance', 'client')

Safe to run repeatedly without data loss or duplicate rows.
"""

from __future__ import annotations

import argparse
import os
import sqlite3
import sys
from pathlib import Path
from typing import Any, Dict, Optional

_AI_SERVICES_DIR = str(Path(__file__).resolve().parents[1])
if _AI_SERVICES_DIR not in sys.path:
    sys.path.insert(0, _AI_SERVICES_DIR)

from rbac_bridge import CANONICAL_ROLES, is_canonical_role, map_legacy_role

CANONICAL_CHECK_SQL = (
    "CHECK(role IN ('super_admin','sales_rep','delivery_lead','finance','client'))"
)


def _needs_users_table_migration(conn: sqlite3.Connection) -> bool:
    row = conn.execute(
        "SELECT sql FROM sqlite_master WHERE type='table' AND name='users'"
    ).fetchone()
    if not row or not row[0]:
        return False
    ddl = row[0]
    return not all(f"'{r}'" in ddl for r in CANONICAL_ROLES)


def migrate_sqlite_roles(
    db_path: str,
    *,
    franchise_admin_target: str = "delivery_lead",
) -> Dict[str, Any]:
    """
    Idempotently migrates a SQLite database at `db_path` to the 5-tier RBAC schema.
    Returns migration statistics.
    """
    if franchise_admin_target not in ("delivery_lead", "super_admin"):
        raise ValueError("franchise_admin_target must be 'delivery_lead' or 'super_admin'")

    conn = sqlite3.connect(db_path)
    conn.row_factory = sqlite3.Row
    stats: Dict[str, Any] = {
        "db_path": db_path,
        "users_table_rebuilt": False,
        "users_migrated": 0,
        "auth_tokens_migrated": 0,
        "channel_links_migrated": 0,
        "unmapped_roles": [],
    }

    try:
        conn.execute("PRAGMA foreign_keys=OFF")

        # 1. Migrate `users` table constraint and rows
        users_exists = conn.execute(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name='users'"
        ).fetchone()
        if users_exists:
            needs_rebuild = _needs_users_table_migration(conn)
            rows = conn.execute(
                "SELECT id, business_id, display_name, role, created_at FROM users"
            ).fetchall()

            mapped_rows = []
            for r in rows:
                old_role = r["role"]
                if is_canonical_role(old_role):
                    new_role = old_role
                else:
                    new_role = map_legacy_role(
                        old_role, franchise_admin_target=franchise_admin_target
                    )
                    if not new_role:
                        stats["unmapped_roles"].append({"table": "users", "id": r["id"], "role": old_role})
                        # Fail-safe fallback for legacy non-mapped rows during migration: lowest-privilege read tier
                        new_role = "sales_rep"
                    stats["users_migrated"] += 1
                mapped_rows.append(
                    (r["id"], r["business_id"], r["display_name"], new_role, r["created_at"])
                )

            if needs_rebuild:
                with conn:
                    conn.execute("DROP TABLE IF EXISTS users_5tier_new")
                    conn.execute(
                        f"""
                        CREATE TABLE users_5tier_new(
                          id TEXT PRIMARY KEY,
                          business_id TEXT NOT NULL,
                          display_name TEXT NOT NULL,
                          role TEXT NOT NULL {CANONICAL_CHECK_SQL},
                          created_at TEXT NOT NULL,
                          FOREIGN KEY(business_id) REFERENCES businesses(id)
                        )
                        """
                    )
                    conn.executemany(
                        "INSERT INTO users_5tier_new VALUES(?,?,?,?,?)",
                        mapped_rows,
                    )
                    conn.execute("DROP TABLE users")
                    conn.execute("ALTER TABLE users_5tier_new RENAME TO users")
                stats["users_table_rebuilt"] = True
            elif stats["users_migrated"] > 0:
                with conn:
                    for row_tuple in mapped_rows:
                        conn.execute(
                            "UPDATE users SET role=? WHERE id=?",
                            (row_tuple[3], row_tuple[0]),
                        )

        # 2. Migrate `auth_tokens` rows if table exists
        tokens_exists = conn.execute(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name='auth_tokens'"
        ).fetchone()
        if tokens_exists:
            token_rows = conn.execute("SELECT token, role FROM auth_tokens").fetchall()
            updates = []
            for tr in token_rows:
                old_role = tr["role"]
                if not is_canonical_role(old_role):
                    new_role = map_legacy_role(
                        old_role, franchise_admin_target=franchise_admin_target
                    )
                    if new_role:
                        updates.append((new_role, tr["token"]))
                    else:
                        stats["unmapped_roles"].append(
                            {"table": "auth_tokens", "id": tr["token"], "role": old_role}
                        )
            if updates:
                with conn:
                    conn.executemany("UPDATE auth_tokens SET role=? WHERE token=?", updates)
                stats["auth_tokens_migrated"] = len(updates)

        # 3. Migrate `channel_links` rows if table exists
        links_exists = conn.execute(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name='channel_links'"
        ).fetchone()
        if links_exists:
            link_rows = conn.execute("SELECT id, role FROM channel_links").fetchall()
            updates = []
            for lr in link_rows:
                old_role = lr["role"]
                if not is_canonical_role(old_role):
                    new_role = map_legacy_role(
                        old_role, franchise_admin_target=franchise_admin_target
                    )
                    if new_role:
                        updates.append((new_role, lr["id"]))
                    else:
                        stats["unmapped_roles"].append(
                            {"table": "channel_links", "id": lr["id"], "role": old_role}
                        )
            if updates:
                with conn:
                    conn.executemany("UPDATE channel_links SET role=? WHERE id=?", updates)
                stats["channel_links_migrated"] = len(updates)

        conn.execute("PRAGMA foreign_keys=ON")
        fk_errors = conn.execute("PRAGMA foreign_key_check").fetchall()
        if fk_errors:
            raise RuntimeError(f"Foreign key integrity check failed after migration: {fk_errors}")
    finally:
        conn.close()

    return stats


def main(argv: Optional[list] = None) -> int:
    parser = argparse.ArgumentParser(description="Migrate SQLite users/tokens to 5-tier RBAC")
    parser.add_argument(
        "--db",
        default=os.getenv("DUKAANMITRA_DB", str(Path(__file__).resolve().parents[1] / "dukaanmitra.db")),
        help="Path to SQLite database file",
    )
    parser.add_argument(
        "--franchise-admin-target",
        choices=["delivery_lead", "super_admin"],
        default="delivery_lead",
        help="Explicit migration target for legacy 'franchise_admin' role",
    )
    args = parser.parse_args(argv)
    result = migrate_sqlite_roles(args.db, franchise_admin_target=args.franchise_admin_target)
    print(result)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
