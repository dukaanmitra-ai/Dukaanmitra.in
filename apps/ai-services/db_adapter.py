"""
Unified PostgreSQL Database Adapter for DukaanMitra AI Services.

- Production / Staging: Uses PostgreSQL via `DATABASE_URL` and initializes the
  canonical schema from `packages/shared-db/sql/001_unified_postgres_schema.sql`.
- Offline Unit Tests: When `DATABASE_URL` is not set and an explicit test DB path
  is provided via `DUKAANMITRA_DB` (or ephemeral temp path), uses an isolated
  SQLite connection without touching `apps/ai-services/dukaanmitra.db`.
"""
import os
import re
import sqlite3
import tempfile
from pathlib import Path
from typing import Any, Optional, Sequence

BASE_DIR = Path(__file__).resolve().parent
SHARED_POSTGRES_DDL = (
    BASE_DIR.parent.parent
    / "packages"
    / "shared-db"
    / "sql"
    / "001_unified_postgres_schema.sql"
)


def is_postgres_configured() -> bool:
    url = os.getenv("DATABASE_URL", "").strip()
    return url.startswith("postgres://") or url.startswith("postgresql://")


def get_database_url() -> str:
    return os.getenv("DATABASE_URL", "").strip()


def translate_qmark_to_pyformat(sql: str) -> str:
    """Translate `?` parameter placeholders to PostgreSQL `%s` placeholders."""
    return re.sub(r"\?", "%s", sql)


class PostgresConnectionWrapper:
    """Thin DB-API wrapper exposing sqlite3-compatible `.execute()` and context manager."""

    def __init__(self, conn: Any):
        self._conn = conn

    def __enter__(self):
        return self

    def __exit__(self, exc_type, exc_val, exc_tb):
        if exc_type is None:
            self._conn.commit()
        else:
            self._conn.rollback()
        self._conn.close()

    def execute(self, sql: str, params: Optional[Sequence[Any]] = None):
        pg_sql = translate_qmark_to_pyformat(sql)
        cur = self._conn.cursor()
        cur.execute(pg_sql, params or ())
        return cur

    def executescript(self, sql_script: str):
        cur = self._conn.cursor()
        cur.execute(sql_script)
        return cur

    def commit(self):
        self._conn.commit()

    def close(self):
        self._conn.close()


def get_connection(db_path: Optional[str] = None):
    """Return a PostgreSQL connection when DATABASE_URL is configured."""
    if is_postgres_configured():
        import psycopg
        from psycopg.rows import dict_row

        conn = psycopg.connect(get_database_url(), row_factory=dict_row)
        return PostgresConnectionWrapper(conn)

    # Offline/unit-test fallback: never default to repository-local dukaanmitra.db
    target = db_path or os.getenv("DUKAANMITRA_DB")
    if not target:
        target = os.path.join(tempfile.gettempdir(), "dukaanmitra_test_ephemeral.db")
    conn = sqlite3.connect(target)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL")
    conn.execute("PRAGMA busy_timeout=5000")
    conn.execute("PRAGMA foreign_keys=ON")
    return conn


def init_postgres_schema(database_url: Optional[str] = None) -> bool:
    """Initialize canonical PostgreSQL tables from packages/shared-db DDL."""
    url = (database_url or get_database_url()).strip()
    if not url:
        raise RuntimeError("DATABASE_URL must be set to initialize PostgreSQL schema.")
    if not SHARED_POSTGRES_DDL.exists():
        raise FileNotFoundError(f"Canonical PostgreSQL DDL not found at {SHARED_POSTGRES_DDL}")

    import psycopg

    ddl_sql = SHARED_POSTGRES_DDL.read_text(encoding="utf-8")
    with psycopg.connect(url) as conn:
        with conn.cursor() as cur:
            cur.execute(ddl_sql)
        conn.commit()
    return True
