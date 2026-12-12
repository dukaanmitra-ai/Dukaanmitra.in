"""Shared five-tier RBAC and Firebase ID token verification for ai-services."""

from __future__ import annotations

import base64
import json
import os
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Callable, Optional

import httpx
from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import padding
from fastapi import Depends, Header, HTTPException

FIREBASE_CERTS_URL = (
    "https://www.googleapis.com/robot/v1/metadata/x509/"
    "securetoken@system.gserviceaccount.com"
)

_CERTS_CACHE: dict[str, Any] = {"certs": {}, "expires_at": 0.0}


def _load_policy() -> dict[str, Any]:
    here = Path(__file__).resolve().parent
    candidates = [
        here.parent.parent / "packages" / "rbac-policy" / "policy.json",
        Path.cwd() / "packages" / "rbac-policy" / "policy.json",
        Path.cwd().parent.parent / "packages" / "rbac-policy" / "policy.json",
    ]
    for candidate in candidates:
        if candidate.is_file():
            return json.loads(candidate.read_text(encoding="utf-8"))
    raise RuntimeError("Unable to locate canonical packages/rbac-policy/policy.json")


RBAC_POLICY: dict[str, Any] = _load_policy()
CANONICAL_ROLES: tuple[str, ...] = tuple(RBAC_POLICY["roles"])
CANONICAL_ROLE_SET: frozenset[str] = frozenset(CANONICAL_ROLES)


def is_canonical_role(role: Any) -> bool:
    return isinstance(role, str) and role in CANONICAL_ROLE_SET


def has_ai_permission(action: str, role: Any) -> bool:
    if not is_canonical_role(role):
        return False
    allowed = RBAC_POLICY.get("surfaces", {}).get("ai-services", {}).get(action, [])
    return isinstance(allowed, list) and role in allowed


def _b64url_decode(segment: str) -> bytes:
    pad = "=" * (-len(segment) % 4)
    return base64.urlsafe_b64decode(segment + pad)


def _to_epoch_seconds(value: Any) -> Optional[int]:
    if value is None or isinstance(value, bool):
        return None
    if isinstance(value, (int, float)):
        return int(value // 1000) if value > 1e12 else int(value)
    if isinstance(value, str) and value.strip():
        try:
            num = float(value.strip())
            return int(num // 1000) if num > 1e12 else int(num)
        except ValueError:
            return None
    return None


def is_session_revoked(token_ts: Any, session_revoked_at: Any) -> bool:
    revoked = _to_epoch_seconds(session_revoked_at)
    if revoked is None:
        return False
    issued = _to_epoch_seconds(token_ts)
    if issued is None:
        return True
    return issued < revoked


@dataclass(frozen=True)
class AuthenticatedUser:
    uid: str
    role: Optional[str]
    tenant_ids: frozenset[str] = field(default_factory=frozenset)
    territory_ids: frozenset[str] = field(default_factory=frozenset)
    tenant_lookup_required: bool = False
    session_revoked_at: Optional[int] = None
    claims: dict[str, Any] = field(default_factory=dict)


def _load_public_key(key_pem: str):
    raw = key_pem.strip().encode("utf-8")
    if b"BEGIN CERTIFICATE" in raw:
        cert = x509.load_pem_x509_certificate(raw)
        return cert.public_key()
    return serialization.load_pem_public_key(raw)


def _resolve_public_key_pem(kid: str) -> Optional[str]:
    env_keys = os.getenv("FIREBASE_PUBLIC_KEYS_JSON", "").strip()
    if env_keys:
        try:
            parsed = json.loads(env_keys)
            if isinstance(parsed, dict) and isinstance(parsed.get(kid), str):
                return parsed[kid]
        except json.JSONDecodeError:
            return None

    now_ts = time.time()
    if _CERTS_CACHE["expires_at"] > now_ts and kid in _CERTS_CACHE["certs"]:
        return _CERTS_CACHE["certs"][kid]

    try:
        resp = httpx.get(FIREBASE_CERTS_URL, timeout=5.0)
        resp.raise_for_status()
        certs = resp.json()
        if isinstance(certs, dict):
            _CERTS_CACHE["certs"] = certs
            _CERTS_CACHE["expires_at"] = now_ts + 3600
            val = certs.get(kid)
            return val if isinstance(val, str) else None
    except Exception:
        return None
    return None


def _verify_via_firebase_admin(token: str) -> Optional[dict[str, Any]]:
    try:
        import firebase_admin
        from firebase_admin import auth as fb_auth
    except ImportError:
        return None

    if not getattr(firebase_admin, "_apps", None):
        return None

    try:
        decoded = fb_auth.verify_id_token(token, check_revoked=True)
        return decoded if isinstance(decoded, dict) else None
    except Exception:
        raise HTTPException(status_code=401, detail="Invalid, expired, or revoked Firebase ID token")


def verify_firebase_bearer_token(token: str) -> AuthenticatedUser:
    if not token:
        raise HTTPException(status_code=401, detail="Missing bearer token")

    # 1. Prefer firebase-admin if initialized in the process
    admin_claims = _verify_via_firebase_admin(token)
    if admin_claims is not None:
        claims = admin_claims
    else:
        # 2. Verify RS256 Firebase ID token directly via public keys / Google x509 certs
        project_id = (
            os.getenv("FIREBASE_PROJECT_ID")
            or os.getenv("NEXT_PUBLIC_FIREBASE_PROJECT_ID")
            or ""
        ).strip()
        if not project_id:
            raise HTTPException(status_code=401, detail="Firebase authentication is not configured")

        parts = token.split(".")
        if len(parts) != 3:
            raise HTTPException(status_code=401, detail="Malformed bearer token")

        header_b64, payload_b64, sig_b64 = parts
        try:
            header = json.loads(_b64url_decode(header_b64).decode("utf-8"))
            claims = json.loads(_b64url_decode(payload_b64).decode("utf-8"))
            signature = _b64url_decode(sig_b64)
        except Exception:
            raise HTTPException(status_code=401, detail="Invalid bearer token encoding")

        if header.get("alg") != "RS256" or not isinstance(header.get("kid"), str):
            raise HTTPException(status_code=401, detail="Unsupported token algorithm or missing kid")

        now_sec = int(time.time())
        exp = claims.get("exp")
        iat = claims.get("iat")
        sub = claims.get("sub") or claims.get("uid")
        if not isinstance(exp, (int, float)) or exp <= now_sec:
            raise HTTPException(status_code=401, detail="Bearer token has expired")
        if not isinstance(iat, (int, float)) or iat > now_sec + 60:
            raise HTTPException(status_code=401, detail="Invalid bearer token issue timestamp")
        if claims.get("aud") != project_id:
            raise HTTPException(status_code=401, detail="Bearer token audience mismatch")
        if claims.get("iss") != f"https://securetoken.google.com/{project_id}":
            raise HTTPException(status_code=401, detail="Bearer token issuer mismatch")
        if not isinstance(sub, str) or not sub.strip():
            raise HTTPException(status_code=401, detail="Bearer token missing subject")

        key_pem = _resolve_public_key_pem(header["kid"])
        if not key_pem:
            raise HTTPException(status_code=401, detail="Unable to verify Firebase signing key")

        try:
            public_key = _load_public_key(key_pem)
            public_key.verify(
                signature,
                f"{header_b64}.{payload_b64}".encode("ascii"),
                padding.PKCS1v15(),
                hashes.SHA256(),
            )
        except Exception:
            raise HTTPException(status_code=401, detail="Invalid bearer token signature")

    session_revoked_at = _to_epoch_seconds(claims.get("sessionRevokedAt"))
    token_ts = claims.get("auth_time", claims.get("iat"))
    if session_revoked_at is not None and is_session_revoked(token_ts, session_revoked_at):
        raise HTTPException(status_code=401, detail="Session has been revoked")

    uid = str(claims.get("uid") or claims.get("sub") or "").strip()
    if not uid:
        raise HTTPException(status_code=401, detail="Bearer token missing user identifier")

    raw_role = claims.get("role")
    role = raw_role if is_canonical_role(raw_role) else None

    tenant_ids_list: list[str] = []
    for key in ("tenantIds", "storeIds"):
        val = claims.get(key)
        if isinstance(val, list):
            tenant_ids_list.extend(str(x).strip() for x in val if isinstance(x, str) and x.strip())
    for key in ("shopId", "storeId"):
        val = claims.get(key)
        if isinstance(val, str) and val.strip():
            tenant_ids_list.append(val.strip())

    territory_ids_list: list[str] = []
    raw_territories = claims.get("territoryIds")
    if isinstance(raw_territories, list):
        territory_ids_list.extend(
            str(x).strip() for x in raw_territories if isinstance(x, str) and x.strip()
        )

    return AuthenticatedUser(
        uid=uid,
        role=role,
        tenant_ids=frozenset(tenant_ids_list),
        territory_ids=frozenset(territory_ids_list),
        tenant_lookup_required=bool(claims.get("tenantLookupRequired", False)),
        session_revoked_at=session_revoked_at,
        claims=claims,
    )


def get_current_user(
    authorization: Optional[str] = Header(default=None),
) -> AuthenticatedUser:
    if not authorization or not authorization.startswith("Bearer "):
        raise HTTPException(status_code=401, detail="Missing or invalid Authorization header")
    token = authorization[len("Bearer ") :].strip()
    return verify_firebase_bearer_token(token)


def require_permission(action: str) -> Callable[[AuthenticatedUser], AuthenticatedUser]:
    def _dependency(user: AuthenticatedUser = Depends(get_current_user)) -> AuthenticatedUser:
        if not has_ai_permission(action, user.role):
            raise HTTPException(
                status_code=403,
                detail=f"Role '{user.role or 'none'}' cannot perform '{action}'",
            )
        return user

    return _dependency


def verify_business_access(conn, user: AuthenticatedUser, business_id: str) -> None:
    if user.role == "super_admin":
        return

    if business_id in user.tenant_ids:
        return

    row = conn.execute(
        "SELECT role FROM users WHERE id=? AND business_id=?",
        (user.uid, business_id),
    ).fetchone()
    if row and is_canonical_role(row["role"]):
        return

    raise HTTPException(
        status_code=403,
        detail="Forbidden: caller does not have access to this business",
    )
