"""
Canonical five-tier RBAC policy module for DukaanMitra Python AI services.
Mirrors packages/rbac/src/index.ts so TypeScript and Python enforce identical contracts.
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import os
import time
from dataclasses import dataclass
from typing import Callable, Iterable, Optional

CANONICAL_ROLES: tuple[str, ...] = (
    "super_admin",
    "sales_rep",
    "delivery_lead",
    "finance",
    "client",
)

ACCOUNT_STATUSES: tuple[str, ...] = ("active", "pending", "suspended")

INTERNAL_ROLES: frozenset[str] = frozenset(
    {"super_admin", "sales_rep", "delivery_lead", "finance"}
)

MAX_CUSTOM_CLAIMS_BYTES = 1000

ROLE_PERMISSIONS: dict[str, frozenset[str]] = {
    "super_admin": frozenset(
        {
            "users:read",
            "users:manage_roles",
            "users:manage_status",
            "shops:read_all",
            "shops:read_own",
            "shops:create",
            "shops:update_all",
            "shops:update_own",
            "shops:delete",
            "inventory:read",
            "inventory:write",
            "sales:read",
            "sales:write",
            "ledger:read",
            "ledger:write",
            "orders:read",
            "orders:manage_fulfillment",
            "finance:reconcile",
            "audit_logs:read",
            "metrics:read",
            "seo_dashboard:access",
            "admin_console:access",
            "engineering_bible:access",
            "knowledge:read",
            "knowledge:write",
            "agent:command",
            "agent:confirm",
        }
    ),
    "sales_rep": frozenset(
        {
            "users:read",
            "shops:read_all",
            "shops:create",
            "shops:update_all",
            "inventory:read",
            "sales:read",
            "metrics:read",
            "seo_dashboard:access",
            "knowledge:read",
        }
    ),
    "delivery_lead": frozenset(
        {
            "shops:read_all",
            "inventory:read",
            "orders:read",
            "orders:manage_fulfillment",
            "knowledge:read",
        }
    ),
    "finance": frozenset(
        {
            "users:read",
            "shops:read_all",
            "sales:read",
            "ledger:read",
            "orders:read",
            "finance:reconcile",
            "audit_logs:read",
            "metrics:read",
            "knowledge:read",
        }
    ),
    "client": frozenset(
        {
            "shops:read_own",
            "shops:update_own",
            "inventory:read",
            "inventory:write",
            "sales:read",
            "sales:write",
            "ledger:read",
            "ledger:write",
            "orders:read",
            "knowledge:read",
            "knowledge:write",
            "agent:command",
            "agent:confirm",
        }
    ),
}

LEGACY_ROLE_MAP: dict[str, str] = {
    "super_admin": "super_admin",
    "superadmin": "super_admin",
    "sales_rep": "sales_rep",
    "franchise_admin": "sales_rep",
    "delivery_lead": "delivery_lead",
    "finance": "finance",
    "client": "client",
    "owner": "client",
    "merchant": "client",
    "manager": "client",
    "staff": "client",
    "viewer": "client",
}


@dataclass(frozen=True)
class VerifiedClaims:
    uid: str
    role: str
    status: str
    shop_id: Optional[str] = None


class AuthError(Exception):
    def __init__(self, status_code: int, detail: str):
        super().__init__(detail)
        self.status_code = status_code
        self.detail = detail


def is_canonical_role(value: object) -> bool:
    return isinstance(value, str) and value in CANONICAL_ROLES


def is_account_status(value: object) -> bool:
    return isinstance(value, str) and value in ACCOUNT_STATUSES


def normalize_role(value: object, *, allow_legacy: bool = False) -> Optional[str]:
    if not isinstance(value, str):
        return None
    cleaned = value.strip().lower()
    if cleaned in CANONICAL_ROLES:
        return cleaned
    if allow_legacy and cleaned in LEGACY_ROLE_MAP:
        return LEGACY_ROLE_MAP[cleaned]
    return None


def is_internal_role(role: Optional[str]) -> bool:
    return bool(role and role in INTERNAL_ROLES)


def has_permission(role: Optional[str], permission: str) -> bool:
    if not role or role not in ROLE_PERMISSIONS:
        return False
    return permission in ROLE_PERMISSIONS[role]


def is_authorized_role(role: Optional[str], allowed_roles: Iterable[str]) -> bool:
    if not is_canonical_role(role):
        return False
    return role in set(allowed_roles)


def _b64url_encode(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def _b64url_decode(data: str) -> bytes:
    padding = "=" * (-len(data) % 4)
    return base64.urlsafe_b64decode(data + padding)


def create_signed_token(
    *,
    uid: str,
    role: str,
    status: str = "active",
    shop_id: Optional[str] = None,
    secret: Optional[str] = None,
    expires_in_seconds: int = 3600,
) -> str:
    """Create a compact HS256 JWT for local/service verification and testing."""
    if not is_canonical_role(role):
        raise ValueError(f"Invalid canonical role: {role}")
    if not is_account_status(status):
        raise ValueError(f"Invalid account status: {status}")
    signing_secret = secret or os.getenv("APP_SECRET", "dev-only-change-me")
    header = {"alg": "HS256", "typ": "JWT"}
    payload: dict[str, object] = {
        "uid": uid,
        "sub": uid,
        "role": role,
        "status": status,
        "exp": int(time.time()) + expires_in_seconds,
    }
    if shop_id:
        payload["shopId"] = shop_id
    signing_input = (
        f"{_b64url_encode(json.dumps(header, separators=(',', ':')).encode('utf-8'))}."
        f"{_b64url_encode(json.dumps(payload, separators=(',', ':')).encode('utf-8'))}"
    )
    signature = hmac.new(
        signing_secret.encode("utf-8"),
        signing_input.encode("utf-8"),
        hashlib.sha256,
    ).digest()
    return f"{signing_input}.{_b64url_encode(signature)}"


def _verify_hs256_jwt(token: str, secret: str) -> Optional[dict]:
    parts = token.split(".")
    if len(parts) != 3:
        return None
    header_b64, payload_b64, sig_b64 = parts
    try:
        header = json.loads(_b64url_decode(header_b64))
        if header.get("alg") != "HS256":
            return None
        signing_input = f"{header_b64}.{payload_b64}".encode("utf-8")
        expected_sig = hmac.new(
            secret.encode("utf-8"), signing_input, hashlib.sha256
        ).digest()
        actual_sig = _b64url_decode(sig_b64)
        if not hmac.compare_digest(expected_sig, actual_sig):
            return None
        payload = json.loads(_b64url_decode(payload_b64))
        exp = payload.get("exp")
        if exp is not None and int(exp) < int(time.time()):
            return None
        return payload
    except Exception:
        return None


def _verify_firebase_id_token(token: str) -> Optional[dict]:
    try:
        import firebase_admin
        from firebase_admin import auth as fb_auth

        if firebase_admin._apps:
            return fb_auth.verify_id_token(token)
    except Exception:
        return None
    return None


def verify_bearer_token(
    authorization_header: Optional[str],
    *,
    secret: Optional[str] = None,
    verifier: Optional[Callable[[str], Optional[dict]]] = None,
) -> VerifiedClaims:
    """
    Verifies a Bearer token and extracts canonical RBAC claims.
    Always fails closed:
      - Missing or invalid token -> AuthError(401)
      - Missing/unknown role or non-active status -> AuthError(403)
    """
    if not authorization_header or not authorization_header.startswith("Bearer "):
        raise AuthError(401, "Missing or invalid Authorization bearer token")

    token = authorization_header.split(" ", 1)[1].strip()
    if not token:
        raise AuthError(401, "Empty Authorization bearer token")

    decoded: Optional[dict] = None
    if verifier is not None:
        decoded = verifier(token)
    else:
        decoded = _verify_firebase_id_token(token)
        if decoded is None:
            signing_secret = secret or os.getenv("APP_SECRET", "dev-only-change-me")
            decoded = _verify_hs256_jwt(token, signing_secret)

    if not isinstance(decoded, dict):
        raise AuthError(401, "Invalid or expired bearer token")

    uid = decoded.get("uid") or decoded.get("sub")
    if not isinstance(uid, str) or not uid.strip():
        raise AuthError(401, "Token missing subject identity")

    role = normalize_role(decoded.get("role"), allow_legacy=False)
    if not role:
        raise AuthError(403, "Token missing or unrecognized canonical role claim")

    status = decoded.get("status")
    if status != "active":
        raise AuthError(403, f"Account status '{status}' is not active")

    shop_id = decoded.get("shopId") or decoded.get("shop_id")
    if shop_id is not None and not isinstance(shop_id, str):
        shop_id = None

    return VerifiedClaims(uid=uid.strip(), role=role, status=status, shop_id=shop_id)
