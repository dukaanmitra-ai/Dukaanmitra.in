"""
Shared stateless HS256 JWT authentication, RBAC, tenant isolation,
and Meta webhook HMAC verification for DukaanMitra AI Services.
"""
import base64
import hashlib
import hmac
import json
import os
import time
from dataclasses import dataclass
from typing import Iterable, Optional

from fastapi import Depends, Header, HTTPException

VALID_ROLES = {"owner", "manager", "staff", "viewer", "admin"}
INSECURE_DEFAULT_SECRETS = {
    "",
    "dev-only-change-me",
    "default_verify_token",
    "replace-with-a-long-random-secret",
}
DEFAULT_JWT_TTL_SECONDS = 900  # 15 minutes


@dataclass(frozen=True)
class AuthClaims:
    sub: str
    tenant_id: str
    role: str
    exp: int
    iat: Optional[int] = None


def is_production() -> bool:
    for key in ("ENVIRONMENT", "ENV", "NODE_ENV"):
        if os.getenv(key, "").strip().lower() == "production":
            return True
    return False


def get_jwt_secret() -> Optional[str]:
    secret = os.getenv("JWT_SECRET", "").strip()
    if not secret:
        app_secret = os.getenv("APP_SECRET", "").strip()
        if app_secret and app_secret not in INSECURE_DEFAULT_SECRETS:
            secret = app_secret
        elif app_secret and not is_production():
            secret = app_secret

    if not secret:
        return None
    if is_production() and secret in INSECURE_DEFAULT_SECRETS:
        return None
    return secret


def assert_production_secrets() -> None:
    if is_production() and not get_jwt_secret():
        raise RuntimeError(
            "FATAL: JWT_SECRET must be configured with a strong secret in production."
        )


def _b64url_encode(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def _b64url_decode(data: str) -> bytes:
    padding = "=" * (-len(data) % 4)
    return base64.urlsafe_b64decode((data + padding).encode("ascii"))


def create_access_token(
    sub: str,
    tenant_id: str,
    role: str,
    ttl_seconds: Optional[int] = None,
    secret_override: Optional[str] = None,
) -> str:
    secret = secret_override if secret_override is not None else get_jwt_secret()
    if not secret:
        raise RuntimeError("JWT_SECRET is not configured")
    if role not in VALID_ROLES:
        raise ValueError(f"Invalid role '{role}'")

    ttl = ttl_seconds if ttl_seconds is not None else int(os.getenv("JWT_TTL_SECONDS", str(DEFAULT_JWT_TTL_SECONDS)))
    now = int(time.time())
    header = {"alg": "HS256", "typ": "JWT"}
    payload = {
        "sub": sub,
        "tenant_id": tenant_id,
        "role": role,
        "iat": now,
        "exp": now + ttl,
    }
    header_b64 = _b64url_encode(json.dumps(header, separators=(",", ":")).encode("utf-8"))
    payload_b64 = _b64url_encode(json.dumps(payload, separators=(",", ":")).encode("utf-8"))
    signing_input = f"{header_b64}.{payload_b64}".encode("ascii")
    sig = hmac.new(secret.encode("utf-8"), signing_input, hashlib.sha256).digest()
    return f"{header_b64}.{payload_b64}.{_b64url_encode(sig)}"


def verify_access_token(token: str, secret_override: Optional[str] = None) -> AuthClaims:
    secret = secret_override if secret_override is not None else get_jwt_secret()
    if not secret:
        raise HTTPException(status_code=401, detail="JWT signing key is not configured")

    parts = token.split(".")
    if len(parts) != 3:
        raise HTTPException(status_code=401, detail="Malformed bearer token")

    header_b64, payload_b64, sig_b64 = parts
    try:
        header = json.loads(_b64url_decode(header_b64).decode("utf-8"))
        payload = json.loads(_b64url_decode(payload_b64).decode("utf-8"))
        provided_sig = _b64url_decode(sig_b64)
    except Exception:
        raise HTTPException(status_code=401, detail="Invalid token encoding")

    if not isinstance(header, dict) or header.get("alg") != "HS256":
        raise HTTPException(status_code=401, detail="Unsupported token algorithm")

    signing_input = f"{header_b64}.{payload_b64}".encode("ascii")
    expected_sig = hmac.new(secret.encode("utf-8"), signing_input, hashlib.sha256).digest()
    if not hmac.compare_digest(expected_sig, provided_sig):
        raise HTTPException(status_code=401, detail="Invalid token signature")

    now = int(time.time())
    exp = payload.get("exp")
    if not isinstance(exp, (int, float)) or exp <= now:
        raise HTTPException(status_code=401, detail="Token has expired")

    sub = payload.get("sub")
    tenant_id = payload.get("tenant_id")
    role = payload.get("role")
    if (
        not isinstance(sub, str) or not sub.strip()
        or not isinstance(tenant_id, str) or not tenant_id.strip()
        or not isinstance(role, str) or role not in VALID_ROLES
    ):
        raise HTTPException(status_code=401, detail="Missing or invalid token claims")

    return AuthClaims(
        sub=sub,
        tenant_id=tenant_id,
        role=role,
        exp=int(exp),
        iat=int(payload["iat"]) if isinstance(payload.get("iat"), (int, float)) else None,
    )


def get_current_user(authorization: Optional[str] = Header(default=None)) -> AuthClaims:
    if not authorization or not authorization.startswith("Bearer "):
        raise HTTPException(status_code=401, detail="Missing or invalid Authorization header")
    token = authorization[len("Bearer "):].strip()
    if not token:
        raise HTTPException(status_code=401, detail="Empty bearer token")
    return verify_access_token(token)


from fastapi.params import Depends as _DependsParam


def require_tenant_access(claims: AuthClaims, tenant_id: str) -> None:
    if isinstance(claims, _DependsParam):
        return
    if claims.role != "admin" and claims.tenant_id != tenant_id:
        raise HTTPException(status_code=403, detail="Cross-tenant access denied")


def require_roles(claims: AuthClaims, allowed: Iterable[str]) -> None:
    if isinstance(claims, _DependsParam):
        return
    if claims.role not in set(allowed):
        raise HTTPException(status_code=403, detail=f"Role '{claims.role}' cannot perform this action")


def require_admin(claims: AuthClaims = Depends(get_current_user)) -> AuthClaims:
    if claims.role != "admin":
        raise HTTPException(status_code=403, detail="Admin role required")
    return claims


def verify_meta_hmac_signature(raw_body: bytes, signature_header: Optional[str], app_secret: Optional[str] = None) -> bool:
    secret = (app_secret if app_secret is not None else os.getenv("WHATSAPP_APP_SECRET", "")).strip()
    if not secret or not signature_header or not signature_header.startswith("sha256="):
        return False
    expected = hmac.new(secret.encode("utf-8"), raw_body, hashlib.sha256).hexdigest()
    provided = signature_header.split("=", 1)[1].strip()
    return hmac.compare_digest(expected, provided)
