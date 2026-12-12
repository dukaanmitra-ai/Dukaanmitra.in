"""
Core Engine PostgreSQL & Redis HTTP Client for DukaanMitra AI Services.

When CORE_ENGINE_URL is configured (Docker / Production), all business writes
(store onboarding, khata ledger entries, AI approval proposals, and approvals)
are routed to core-engine PostgreSQL APIs with HMAC-SHA256 signing, 5-tier RBAC
headers, and idempotency keys instead of local SQLite dukaanmitra.db.
"""
import hashlib
import hmac
import json
import os
from typing import Any, Dict, List, Optional
import httpx

VALID_FIVE_TIER_ROLES = {
    "super_admin",
    "sales_rep",
    "delivery_lead",
    "finance",
    "client",
}


def get_core_engine_url() -> str:
    return (os.getenv("CORE_ENGINE_URL") or "").strip().rstrip("/")


def is_core_engine_enabled() -> bool:
    return bool(get_core_engine_url())


def map_role_to_five_tier(role: Optional[str]) -> str:
    if not role:
        return "client"
    normalized = role.strip().lower()
    if normalized in VALID_FIVE_TIER_ROLES:
        return normalized
    if normalized in ("owner", "manager"):
        return "finance"
    if normalized in ("system", "ai", "bot"):
        return "client"
    return "client"


def sign_payload(raw_body: str, secret: str) -> str:
    digest = hmac.new(secret.encode("utf-8"), raw_body.encode("utf-8"), hashlib.sha256).hexdigest()
    return f"sha256={digest}"


def build_headers(
    raw_body: str,
    actor_id: str,
    actor_role: str,
    store_id: Optional[str] = None,
    idempotency_key: Optional[str] = None,
) -> Dict[str, str]:
    service_token = (
        os.getenv("CORE_ENGINE_SERVICE_TOKEN")
        or os.getenv("INTEGRATION_SERVICE_TOKEN")
        or ""
    ).strip()
    hmac_secret = (
        os.getenv("CORE_ENGINE_HMAC_SECRET")
        or os.getenv("INTEGRATION_HMAC_SECRET")
        or ""
    ).strip()

    headers: Dict[str, str] = {
        "Content-Type": "application/json",
        "X-Actor-Id": actor_id or "ai-services",
        "X-Actor-Role": map_role_to_five_tier(actor_role),
    }
    if store_id:
        headers["X-Store-Id"] = store_id
    if idempotency_key:
        headers["Idempotency-Key"] = idempotency_key
    if service_token:
        headers["X-Service-Token"] = service_token
    if hmac_secret:
        headers["X-DukaanMitra-Signature"] = sign_payload(raw_body, hmac_secret)
    return headers


def _request(
    method: str,
    path: str,
    actor_id: str,
    actor_role: str,
    store_id: Optional[str] = None,
    payload: Optional[Dict[str, Any]] = None,
    idempotency_key: Optional[str] = None,
    timeout: float = 10.0,
) -> Dict[str, Any]:
    base_url = get_core_engine_url()
    if not base_url:
        raise RuntimeError("CORE_ENGINE_URL is not configured")

    raw_body = json.dumps(payload, ensure_ascii=False) if payload is not None else ""
    headers = build_headers(
        raw_body=raw_body,
        actor_id=actor_id,
        actor_role=actor_role,
        store_id=store_id,
        idempotency_key=idempotency_key,
    )

    with httpx.Client(timeout=timeout) as client:
        response = client.request(
            method=method,
            url=f"{base_url}{path}",
            headers=headers,
            content=raw_body.encode("utf-8") if payload is not None else None,
        )

    data = response.json() if response.content else {}
    if response.status_code >= 400 or data.get("success") is False:
        err_msg = data.get("error") or f"Core Engine request failed ({response.status_code})"
        raise RuntimeError(f"HTTP {response.status_code}: {err_msg}")
    return data


def create_store(
    name: str,
    phone: str,
    owner_id: str,
    template_key: str = "retail",
    store_id: Optional[str] = None,
) -> Dict[str, Any]:
    body: Dict[str, Any] = {
        "name": name,
        "phone": phone,
        "ownerId": owner_id,
        "templateKey": template_key,
        "type": "services" if template_key == "services" else "retail",
    }
    if store_id:
        body["id"] = store_id
    return _request(
        "POST",
        "/api/v1/stores",
        actor_id=owner_id,
        actor_role="super_admin",
        payload=body,
    )


def record_ledger_entry(
    store_id: str,
    customer_phone: str,
    entry_type: str,
    amount: float,
    actor_id: str,
    actor_role: str = "finance",
    customer_name: Optional[str] = None,
    notes: Optional[str] = None,
    idempotency_key: Optional[str] = None,
    source: str = "AI",
) -> Dict[str, Any]:
    mapped_type = "credit" if entry_type in ("debit", "credit_udhaar", "udhaar") else "payment"
    if entry_type == "sale":
        mapped_type = "sale"
    body: Dict[str, Any] = {
        "customerPhone": customer_phone,
        "customerName": customer_name,
        "entryType": mapped_type,
        "amount": amount,
        "notes": notes,
        "source": source,
    }
    if idempotency_key:
        body["idempotencyKey"] = idempotency_key
    return _request(
        "POST",
        f"/api/v1/stores/{store_id}/ledger",
        actor_id=actor_id,
        actor_role=actor_role,
        store_id=store_id,
        payload=body,
        idempotency_key=idempotency_key,
    )


def create_proposal(
    store_id: str,
    actor_id: str,
    actor_role: str,
    action_type: str,
    payload: Dict[str, Any],
    idempotency_key: str,
    risk_level: str = "HIGH",
) -> Dict[str, Any]:
    return _request(
        "POST",
        f"/api/v1/stores/{store_id}/proposals",
        actor_id=actor_id,
        actor_role=actor_role,
        store_id=store_id,
        payload={
            "actionType": action_type,
            "payload": payload,
            "riskLevel": risk_level,
            "idempotencyKey": idempotency_key,
        },
        idempotency_key=idempotency_key,
    )


def approve_proposal(
    proposal_id: str,
    actor_id: str,
    actor_role: str = "finance",
    note: Optional[str] = None,
) -> Dict[str, Any]:
    return _request(
        "POST",
        f"/api/v1/proposals/{proposal_id}/approve",
        actor_id=actor_id,
        actor_role=actor_role,
        payload={"note": note} if note else {},
    )


def reject_proposal(
    proposal_id: str,
    actor_id: str,
    actor_role: str = "finance",
    note: Optional[str] = None,
) -> Dict[str, Any]:
    return _request(
        "POST",
        f"/api/v1/proposals/{proposal_id}/reject",
        actor_id=actor_id,
        actor_role=actor_role,
        payload={"note": note} if note else {},
    )


def list_proposals(
    store_id: str,
    actor_id: str,
    actor_role: str = "finance",
    status: str = "PENDING",
) -> List[Dict[str, Any]]:
    data = _request(
        "GET",
        f"/api/v1/stores/{store_id}/proposals?status={status}",
        actor_id=actor_id,
        actor_role=actor_role,
        store_id=store_id,
    )
    return data.get("proposals", [])


def publish_event(
    event_type: str,
    payload: Dict[str, Any],
    actor_id: str,
    actor_role: str,
    idempotency_key: str,
    source: str = "VOICE",
) -> Dict[str, Any]:
    return _request(
        "POST",
        "/integration/events",
        actor_id=actor_id,
        actor_role=actor_role,
        payload={
            "type": event_type,
            "source": source,
            "idempotencyKey": idempotency_key,
            "payload": payload,
        },
        idempotency_key=idempotency_key,
    )
