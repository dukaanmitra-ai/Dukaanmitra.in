"""Shared runtime helpers for DukaanMitra AI services."""

import hashlib, hmac, os, sqlite3
from datetime import datetime, timezone
from typing import Callable, Collection, Optional, Union

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
DEFAULT_DB_PATH = os.getenv("DUKAANMITRA_DB", os.path.join(BASE_DIR, "dukaanmitra.db"))

def utc_now() -> str:
    return datetime.now(timezone.utc).isoformat()

def open_db(
    db_path: Optional[str] = None,
    *,
    row_factory: bool = True,
    foreign_keys: bool = True,
    check_same_thread: bool = True,
    wal: bool = True,
    busy_timeout_ms: Optional[int] = 5000,
) -> sqlite3.Connection:
    conn = sqlite3.connect(db_path or DEFAULT_DB_PATH, check_same_thread=check_same_thread)
    if row_factory:
        conn.row_factory = sqlite3.Row
    if wal:
        conn.execute("PRAGMA journal_mode=WAL")
    if busy_timeout_ms is not None:
        conn.execute(f"PRAGMA busy_timeout={int(busy_timeout_ms)}")
    if foreign_keys:
        conn.execute("PRAGMA foreign_keys=ON")
    return conn

def verify_hmac_sha256_signature(raw_body: bytes, signature_header: Optional[str], app_secret: str) -> bool:
    if not app_secret or not signature_header or not signature_header.startswith("sha256="):
        return False
    expected_sig = signature_header.split("sha256=", 1)[1].strip()
    computed = hmac.new(app_secret.encode("utf-8"), raw_body, hashlib.sha256).hexdigest()
    return hmac.compare_digest(expected_sig, computed)

class SecurityPolicyException(Exception):
    def __init__(self, code_or_message: Union[int, str], message: Optional[str] = None):
        if message is None:
            self.code, self.message = 403, str(code_or_message)
        else:
            self.code, self.message = int(code_or_message), message
        super().__init__(self.message)

def ensure_role_allowed(role: str, allowed_roles: Collection[str], error_factory: Callable[[], Exception]) -> None:
    if role not in allowed_roles:
        raise error_factory()
