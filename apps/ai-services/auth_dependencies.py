"""
Shared FastAPI Authentication, Tenant Isolation & RBAC Dependencies
Extracted from superintelligence.py so all AI services (Superintelligence, Sandbox, MCP, Extensions)
enforce identical server-side Bearer token verification, shop membership, and role checks.
"""
import json
import os
import sqlite3
import uuid
from datetime import datetime, timezone
from typing import Any, Dict, Optional, Set
from fastapi import Header, HTTPException

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
DEFAULT_DB_PATH = os.path.join(BASE_DIR, "dukaanmitra.db")


def utc_now() -> str:
    return datetime.now(timezone.utc).isoformat()


def parse_iso(ts_str: str) -> datetime:
    return datetime.fromisoformat(ts_str)


def get_auth_db_path() -> str:
    return os.getenv("DUKAANMITRA_DB", DEFAULT_DB_PATH)


def get_auth_db(db_path: Optional[str] = None) -> sqlite3.Connection:
    conn = sqlite3.connect(db_path or get_auth_db_path())
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys=ON")
    return conn


class AuthContext:
    def __init__(self, user_id: str, business_id: str, role: str):
        self.user_id = user_id
        self.business_id = business_id
        self.role = role


class SecurityPolicyException(Exception):
    def __init__(self, code: int, message: str):
        super().__init__(message)
        self.code = code
        self.message = message


def log_security_audit(
    conn: sqlite3.Connection,
    business_id: str,
    actor_id: Optional[str],
    action: str,
    entity_type: str,
    entity_id: Optional[str],
    details: Dict[str, Any],
) -> None:
    """Best-effort security audit logging; never masks 401/403 responses."""
    try:
        conn.execute(
            "INSERT INTO audit_log (id, business_id, actor_id, action, entity_type, entity_id, details_json, created_at) VALUES(?,?,?,?,?,?,?,?)",
            (
                str(uuid.uuid4()),
                business_id,
                actor_id,
                action,
                entity_type,
                entity_id,
                json.dumps(details, ensure_ascii=False),
                utc_now(),
            ),
        )
        conn.commit()
    except Exception:
        pass


def verify_token(conn: sqlite3.Connection, auth_header: Optional[str]) -> AuthContext:
    """Verifies Bearer token, checks expiration and returns authenticated user context."""
    if not auth_header or not auth_header.startswith("Bearer "):
        raise SecurityPolicyException(401, "Invalid or missing Bearer token")
    token = auth_header.split(" ", 1)[1].strip()
    if not token:
        raise SecurityPolicyException(401, "Invalid or missing Bearer token")

    try:
        row = conn.execute("SELECT * FROM auth_tokens WHERE token=?", (token,)).fetchone()
    except sqlite3.OperationalError:
        raise SecurityPolicyException(401, "Invalid or expired token")

    if not row:
        raise SecurityPolicyException(401, "Invalid or expired token")

    exp = parse_iso(row["expires_at"])
    if datetime.now(timezone.utc) > exp:
        raise SecurityPolicyException(401, "Token has expired")

    return AuthContext(user_id=row["user_id"], business_id=row["business_id"], role=row["role"])


def verify_shop_membership(
    conn: sqlite3.Connection,
    auth_ctx: AuthContext,
    requested_shop_id: Optional[str],
) -> str:
    """
    P1 Hardening: Client cannot bypass authorization by just passing an arbitrary shopId.
    Verifies that the authenticated user is an active member of the requested shop.
    """
    target_shop = requested_shop_id or auth_ctx.business_id

    # Check database membership
    row = conn.execute(
        "SELECT role FROM users WHERE business_id=? AND id=?",
        (target_shop, auth_ctx.user_id),
    ).fetchone()
    if not row or target_shop != auth_ctx.business_id:
        log_security_audit(
            conn,
            business_id=auth_ctx.business_id,
            actor_id=auth_ctx.user_id,
            action="auth.tenant_denied",
            entity_type="business",
            entity_id=target_shop,
            details={"requested_shop_id": target_shop, "actor_business_id": auth_ctx.business_id},
        )
        raise SecurityPolicyException(
            403, f"Access denied: User is not authorized for shop '{target_shop}'"
        )

    return target_shop


def require_role(
    auth_ctx: AuthContext,
    allowed_roles: Set[str],
    conn: Optional[sqlite3.Connection] = None,
) -> None:
    if auth_ctx.role not in allowed_roles:
        if conn is not None:
            log_security_audit(
                conn,
                business_id=auth_ctx.business_id,
                actor_id=auth_ctx.user_id,
                action="auth.role_denied",
                entity_type="role",
                entity_id=auth_ctx.role,
                details={"role": auth_ctx.role, "allowed_roles": sorted(allowed_roles)},
            )
        raise SecurityPolicyException(
            403, f"Role '{auth_ctx.role}' is not authorized. Required: {allowed_roles}"
        )


def get_current_auth(authorization: Optional[str] = Header(default=None)) -> AuthContext:
    """FastAPI dependency that validates Bearer tokens against auth_tokens."""
    with get_auth_db() as conn:
        try:
            return verify_token(conn, authorization)
        except SecurityPolicyException as spe:
            log_security_audit(
                conn,
                business_id="system",
                actor_id="anonymous",
                action="auth.token_denied",
                entity_type="auth_token",
                entity_id=None,
                details={"reason": spe.message, "status": spe.code},
            )
            raise HTTPException(status_code=spe.code, detail=spe.message)
