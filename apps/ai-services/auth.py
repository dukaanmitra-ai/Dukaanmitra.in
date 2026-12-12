"""
Authentication and Fail-Closed RBAC for DukaanMitra ai-services.

Provides:
- High-entropy APP_SECRET validation (fail-closed if missing, weak, or default).
- Zero-dependency RFC 7519 HS256 JWT signing and verification (`sub`, `iat`, `exp`).
- Reusable FastAPI dependencies:
  - `get_current_user`
  - `require_business_role(allowed_roles)`
  - `require_platform_admin`
  - `require_billing_or_platform_admin`
  - `verify_beckn_or_bearer_auth`
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import os
import sqlite3
import sys
import time
from dataclasses import dataclass
from typing import Any, Callable, Dict, Iterable, List, Optional, Tuple

from fastapi import Depends, Header, HTTPException, Request

MIN_APP_SECRET_LENGTH = 32
CLOCK_SKEW_SECONDS = 60

INSECURE_SECRETS = frozenset({
    "",
    "dev-only-change-me",
    "replace-with-a-long-random-secret",
    "change-me",
    "secret",
    "test-secret",
    "default",
})


@dataclass(frozen=True)
class AuthenticatedUser:
    user_id: str
    role: Optional[str] = None
    scopes: Tuple[str, ...] = ()
    business_id: Optional[str] = None

    @property
    def is_platform_admin(self) -> bool:
        return self.role == "platform_admin" or "platform_admin" in self.scopes


def is_test_environment() -> bool:
    env = os.getenv("DUKAANMITRA_ENV", "").strip().lower()
    if env == "test":
        return True
    if os.getenv("TESTING", "").strip().lower() in {"1", "true", "yes"}:
        return True
    return "unittest" in sys.modules or "pytest" in sys.modules


def _is_valid_secret(secret: Optional[str]) -> bool:
    if not secret:
        return False
    stripped = secret.strip()
    if stripped.lower() in INSECURE_SECRETS:
        return False
    return len(stripped) >= MIN_APP_SECRET_LENGTH


def get_configured_app_secret() -> Optional[str]:
    secret = os.getenv("APP_SECRET", "")
    if not _is_valid_secret(secret):
        return None
    return secret.strip()


def validate_app_secret_or_raise() -> str:
    secret = get_configured_app_secret()
    if secret is None:
        raise RuntimeError(
            "APP_SECRET must be explicitly configured with at least "
            f"{MIN_APP_SECRET_LENGTH} characters of high-entropy randomness "
            "and must not use insecure default values."
        )
    return secret


def _b64url_encode(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def _b64url_decode(data: str) -> bytes:
    padding = "=" * (-len(data) % 4)
    return base64.urlsafe_b64decode((data + padding).encode("ascii"))


def create_access_token(
    sub: str,
    *,
    role: Optional[str] = None,
    scopes: Optional[List[str]] = None,
    expires_in_seconds: int = 3600,
    extra_claims: Optional[Dict[str, Any]] = None,
    secret: Optional[str] = None,
) -> str:
    """Create an HS256-signed JWT with standard `sub`, `iat`, and `exp` claims."""
    if not isinstance(sub, str) or not sub.strip():
        raise ValueError("Token subject 'sub' must be a non-empty string")
    signing_secret = secret if secret is not None else get_configured_app_secret()
    if not _is_valid_secret(signing_secret):
        raise RuntimeError("APP_SECRET is not validly configured for token signing")

    now_ts = int(time.time())
    payload: Dict[str, Any] = {
        "sub": sub.strip(),
        "iat": now_ts,
        "exp": now_ts + int(expires_in_seconds),
    }
    if role:
        payload["role"] = role
    if scopes:
        payload["scopes"] = list(scopes)
    if extra_claims:
        for k, v in extra_claims.items():
            if k not in {"sub", "iat", "exp"}:
                payload[k] = v

    header_b64 = _b64url_encode(
        json.dumps({"alg": "HS256", "typ": "JWT"}, separators=(",", ":")).encode("utf-8")
    )
    payload_b64 = _b64url_encode(
        json.dumps(payload, separators=(",", ":")).encode("utf-8")
    )
    signing_input = f"{header_b64}.{payload_b64}".encode("ascii")
    sig = hmac.new(signing_secret.encode("utf-8"), signing_input, hashlib.sha256).digest()
    sig_b64 = _b64url_encode(sig)
    return f"{header_b64}.{payload_b64}.{sig_b64}"


def _auth_401(detail: str = "Authentication required") -> HTTPException:
    return HTTPException(
        status_code=401,
        detail=detail,
        headers={"WWW-Authenticate": "Bearer"},
    )


def decode_and_verify_token(token: str) -> Dict[str, Any]:
    """Verify an HS256 JWT signature and `sub`, `iat`, `exp` claims. Fails closed."""
    secret = get_configured_app_secret()
    if secret is None:
        raise _auth_401("Authentication unavailable")

    if not isinstance(token, str) or token.count(".") != 2:
        raise _auth_401("Invalid authentication token")

    header_b64, payload_b64, sig_b64 = token.split(".")
    if not header_b64 or not payload_b64 or not sig_b64:
        raise _auth_401("Invalid authentication token")

    try:
        header = json.loads(_b64url_decode(header_b64).decode("utf-8"))
    except Exception:
        raise _auth_401("Invalid authentication token")

    if not isinstance(header, dict) or header.get("alg") != "HS256":
        raise _auth_401("Invalid authentication token")

    try:
        provided_sig = _b64url_decode(sig_b64)
    except Exception:
        raise _auth_401("Invalid authentication token")

    signing_input = f"{header_b64}.{payload_b64}".encode("ascii")
    expected_sig = hmac.new(secret.encode("utf-8"), signing_input, hashlib.sha256).digest()
    if not hmac.compare_digest(expected_sig, provided_sig):
        raise _auth_401("Invalid authentication token")

    try:
        payload = json.loads(_b64url_decode(payload_b64).decode("utf-8"))
    except Exception:
        raise _auth_401("Invalid authentication token")

    if not isinstance(payload, dict):
        raise _auth_401("Invalid authentication token")

    sub = payload.get("sub")
    exp = payload.get("exp")
    iat = payload.get("iat")

    if not isinstance(sub, str) or not sub.strip():
        raise _auth_401("Invalid authentication token")
    if isinstance(exp, bool) or not isinstance(exp, (int, float)):
        raise _auth_401("Invalid authentication token")
    if isinstance(iat, bool) or not isinstance(iat, (int, float)):
        raise _auth_401("Invalid authentication token")

    now_ts = time.time()
    if now_ts >= float(exp):
        raise _auth_401("Authentication token expired")
    if float(iat) > now_ts + CLOCK_SKEW_SECONDS:
        raise _auth_401("Invalid authentication token")

    return payload


def _extract_bearer_token(authorization: Optional[str]) -> str:
    if not authorization or not isinstance(authorization, str):
        raise _auth_401("Authentication required")
    parts = authorization.strip().split(" ", 1)
    if len(parts) != 2 or parts[0].lower() != "bearer" or not parts[1].strip():
        raise _auth_401("Invalid authorization header")
    return parts[1].strip()


def get_current_user(
    authorization: Optional[str] = Header(default=None),
) -> AuthenticatedUser:
    """FastAPI dependency that authenticates the caller via a signed Bearer JWT."""
    token = _extract_bearer_token(authorization)
    claims = decode_and_verify_token(token)
    raw_scopes = claims.get("scopes") or []
    scopes = tuple(str(s) for s in raw_scopes) if isinstance(raw_scopes, list) else ()
    role = claims.get("role")
    role_str = str(role) if isinstance(role, str) and role else None
    return AuthenticatedUser(
        user_id=claims["sub"].strip(),
        role=role_str,
        scopes=scopes,
    )


def _get_active_db_path() -> str:
    import app as _app
    return _app.DB_PATH


def lookup_business_role(conn: sqlite3.Connection, business_id: str, actor_id: str) -> str:
    if not actor_id:
        raise _auth_401("Authentication required")
    row = conn.execute(
        "SELECT role FROM users WHERE id=? AND business_id=?",
        (actor_id, business_id),
    ).fetchone()
    if not row:
        raise HTTPException(status_code=403, detail="User is not a member of this business")
    return row["role"] if isinstance(row, sqlite3.Row) else row[0]


def require_business_role(allowed_roles: Iterable[str]) -> Callable[..., AuthenticatedUser]:
    """FastAPI dependency factory enforcing tenant membership and role RBAC."""
    allowed_set = frozenset(allowed_roles)

    def _dependency(
        business_id: str,
        current_user: AuthenticatedUser = Depends(get_current_user),
    ) -> AuthenticatedUser:
        conn = sqlite3.connect(_get_active_db_path())
        conn.row_factory = sqlite3.Row
        try:
            role = lookup_business_role(conn, business_id, current_user.user_id)
        finally:
            conn.close()

        if role not in allowed_set:
            raise HTTPException(status_code=403, detail="Insufficient permissions for this action")

        return AuthenticatedUser(
            user_id=current_user.user_id,
            role=role,
            scopes=current_user.scopes,
            business_id=business_id,
        )

    return _dependency


def require_platform_admin(
    current_user: AuthenticatedUser = Depends(get_current_user),
) -> AuthenticatedUser:
    """FastAPI dependency requiring a verified platform administrator token."""
    if not current_user.is_platform_admin:
        raise HTTPException(status_code=403, detail="Platform administrator privileges required")
    return current_user


def _verify_hmac_sha256_header(raw_body: bytes, signature_header: Optional[str], secret: Optional[str]) -> bool:
    if not _is_valid_secret(secret):
        return False
    if not signature_header or not signature_header.startswith("sha256="):
        return False
    provided_hex = signature_header.split("=", 1)[1].strip()
    if not provided_hex:
        return False
    expected_hex = hmac.new(secret.strip().encode("utf-8"), raw_body, hashlib.sha256).hexdigest()
    return hmac.compare_digest(expected_hex, provided_hex)


async def require_billing_or_platform_admin(
    request: Request,
    authorization: Optional[str] = Header(default=None),
    x_billing_signature: Optional[str] = Header(default=None),
    x_internal_signature: Optional[str] = Header(default=None),
    x_internal_timestamp: Optional[str] = Header(default=None),
) -> AuthenticatedUser:
    """
    Restricts subscription upgrades to either:
    1. A verified HMAC-SHA256 internal sync callback (`X-Internal-Timestamp` + `X-Internal-Signature` using `INTERNAL_SYNC_SECRET`), OR
    2. A verified HMAC-SHA256 billing callback (`X-Billing-Signature: sha256=<hex>` using `BILLING_WEBHOOK_SECRET`), OR
    3. A verified Bearer JWT with `platform_admin` role/scope.
    """
    if x_internal_signature is not None or x_internal_timestamp is not None:
        raw_body = (await request.body()).decode("utf-8", errors="replace")
        internal_secret = os.getenv("INTERNAL_SYNC_SECRET", "")
        valid_internal = False
        if internal_secret and x_internal_timestamp and x_internal_signature:
            try:
                parsed_ts = int(x_internal_timestamp)
                if abs(int(time.time()) - parsed_ts) <= 300:
                    payload = f"{x_internal_timestamp}.{request.method.upper()}.{request.url.path}.{raw_body}".encode("utf-8")
                    expected = hmac.new(internal_secret.encode("utf-8"), payload, hashlib.sha256).hexdigest()
                    valid_internal = hmac.compare_digest(expected, x_internal_signature)
            except (TypeError, ValueError):
                valid_internal = False
        if not valid_internal:
            raise _auth_401("Invalid internal sync signature")
        return AuthenticatedUser(
            user_id="internal_sync",
            role="billing_callback",
            scopes=("billing:upgrade", "internal:sync"),
        )

    if x_billing_signature is not None:
        raw_body = await request.body()
        billing_secret = os.getenv("BILLING_WEBHOOK_SECRET", "")
        if not _verify_hmac_sha256_header(raw_body, x_billing_signature, billing_secret):
            raise _auth_401("Invalid billing callback signature")
        return AuthenticatedUser(
            user_id="billing_callback",
            role="billing_callback",
            scopes=("billing:upgrade",),
        )

    if authorization is not None:
        user = get_current_user(authorization)
        if not user.is_platform_admin:
            raise HTTPException(
                status_code=403,
                detail="Subscription upgrades require a verified billing callback or platform admin token",
            )
        return user

    raise _auth_401("Authentication required")


async def verify_beckn_or_bearer_auth(
    request: Request,
    authorization: Optional[str] = Header(default=None),
    x_beckn_signature: Optional[str] = Header(default=None),
) -> AuthenticatedUser:
    """
    Protects ONDC Beckn protocol routes with either:
    1. A verified Beckn/ONDC HMAC-SHA256 signature (`X-Beckn-Signature: sha256=<hex>` or
       `Authorization: Signature ...` with `signature="sha256=<hex>"` using `ONDC_SIGNING_SECRET`/`BECKN_SIGNING_SECRET`), OR
    2. A verified Bearer JWT.
    """
    ondc_secret = os.getenv("ONDC_SIGNING_SECRET") or os.getenv("BECKN_SIGNING_SECRET") or ""

    if x_beckn_signature is not None:
        raw_body = await request.body()
        if not _verify_hmac_sha256_header(raw_body, x_beckn_signature, ondc_secret):
            raise _auth_401("Invalid Beckn signature")
        return AuthenticatedUser(user_id="ondc_beckn_gateway", role="ondc_gateway")

    if authorization and authorization.strip().lower().startswith("signature "):
        raw_body = await request.body()
        # Extract signature="..." parameter from Beckn Authorization header if present
        sig_val = None
        for part in authorization.strip()[len("signature "):].split(","):
            k_v = part.strip().split("=", 1)
            if len(k_v) == 2 and k_v[0].strip().lower() == "signature":
                sig_val = k_v[1].strip().strip('"')
                break
        if sig_val and not sig_val.startswith("sha256="):
            sig_val = f"sha256={sig_val}"
        if not _verify_hmac_sha256_header(raw_body, sig_val, ondc_secret):
            raise _auth_401("Invalid Beckn signature")
        return AuthenticatedUser(user_id="ondc_beckn_gateway", role="ondc_gateway")

    return get_current_user(authorization)
