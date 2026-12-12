"""
Canonical Core Engine PostgreSQL REST API Client for ai-services.

Routes all business (store), product, stock movement, knowledge, and audit
operations to core-engine /api/v1/* instead of mutating local SQLite dukaanmitra.db.
"""

import json
import os
import urllib.error
import urllib.parse
import urllib.request
from typing import Any, Dict, List, Optional
from fastapi import HTTPException

CORE_ENGINE_API_URL = os.getenv("CORE_ENGINE_API_URL", "http://localhost:3000").rstrip("/")
CORE_ENGINE_API_KEY = os.getenv("CORE_ENGINE_API_KEY", "dev-core-engine-key")

LEGACY_TO_CANONICAL_ROLE = {
    "super_admin": "SUPER_ADMIN",
    "superadmin": "SUPER_ADMIN",
    "admin": "SUPER_ADMIN",
    "store_owner": "STORE_OWNER",
    "owner": "STORE_OWNER",
    "merchant": "STORE_OWNER",
    "store_manager": "STORE_MANAGER",
    "manager": "STORE_MANAGER",
    "staff": "STAFF",
    "viewer": "VIEWER",
}


def normalize_role(role: Optional[str]) -> str:
    if not role:
        return "STORE_OWNER" if os.getenv("ALLOW_DEMO_OWNER", "true").lower() == "true" else "VIEWER"
    key = role.strip().lower().replace("-", "_").replace(" ", "_")
    return LEGACY_TO_CANONICAL_ROLE.get(key, "VIEWER")


def _request(
    method: str,
    path: str,
    payload: Optional[Dict[str, Any]] = None,
    actor_id: Optional[str] = None,
    actor_role: Optional[str] = None,
    store_id: Optional[str] = None,
) -> Dict[str, Any]:
    base_url = os.getenv("CORE_ENGINE_API_URL", CORE_ENGINE_API_URL).rstrip("/")
    api_key = os.getenv("CORE_ENGINE_API_KEY", CORE_ENGINE_API_KEY)
    url = f"{base_url}{path}"
    headers = {
        "Content-Type": "application/json",
        "X-API-Key": api_key,
        "X-Actor-Id": actor_id or "ai-services",
        "X-Actor-Role": normalize_role(actor_role),
    }
    if store_id:
        headers["X-Store-Id"] = store_id

    data = json.dumps(payload).encode("utf-8") if payload is not None else None
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=15) as res:
            body = res.read().decode("utf-8")
            return json.loads(body) if body else {}
    except urllib.error.HTTPError as e:
        raw = e.read().decode("utf-8", errors="replace")
        try:
            err_json = json.loads(raw)
            detail = err_json.get("error") or err_json.get("message") or raw
        except Exception:
            detail = raw or str(e)
        raise HTTPException(status_code=e.code, detail=detail)
    except Exception as e:
        raise HTTPException(status_code=502, detail=f"Core engine API unavailable: {e}")


def create_store(name: str, kind: str, phone: str, owner_id: str) -> Dict[str, Any]:
    res = _request(
        "POST",
        "/api/v1/stores",
        payload={"name": name, "phone": phone, "ownerId": owner_id, "type": kind},
        actor_id=owner_id,
        actor_role="STORE_OWNER",
    )
    return res["store"]


def get_store(store_id: str, actor_id: Optional[str] = None, actor_role: Optional[str] = None) -> Dict[str, Any]:
    res = _request(
        "GET",
        f"/api/v1/stores/{urllib.parse.quote(store_id)}",
        actor_id=actor_id,
        actor_role=actor_role or "VIEWER",
        store_id=store_id,
    )
    return res["store"]


def list_products(store_id: str, q: str = "", actor_id: Optional[str] = None, actor_role: Optional[str] = None) -> List[Dict[str, Any]]:
    query = f"?q={urllib.parse.quote(q)}" if q else ""
    res = _request(
        "GET",
        f"/api/v1/stores/{urllib.parse.quote(store_id)}/products{query}",
        actor_id=actor_id,
        actor_role=actor_role or "VIEWER",
        store_id=store_id,
    )
    return res.get("products", [])


def create_product(store_id: str, payload: Dict[str, Any], actor_id: Optional[str] = None, actor_role: Optional[str] = None) -> Dict[str, Any]:
    res = _request(
        "POST",
        f"/api/v1/stores/{urllib.parse.quote(store_id)}/products",
        payload=payload,
        actor_id=actor_id,
        actor_role=actor_role or "STAFF",
        store_id=store_id,
    )
    return res["product"]


def update_product(store_id: str, product_id: str, payload: Dict[str, Any], actor_id: Optional[str] = None, actor_role: Optional[str] = None) -> Dict[str, Any]:
    res = _request(
        "PATCH",
        f"/api/v1/stores/{urllib.parse.quote(store_id)}/products/{urllib.parse.quote(product_id)}",
        payload=payload,
        actor_id=actor_id,
        actor_role=actor_role or "STORE_MANAGER",
        store_id=store_id,
    )
    return res["product"]


def create_stock_movement(
    store_id: str,
    product_id: str,
    delta: float,
    reason: str,
    actor_id: Optional[str] = None,
    actor_role: Optional[str] = None,
) -> Dict[str, Any]:
    movement_type = "PURCHASE_IN" if delta > 0 else "ADJUSTMENT"
    return _request(
        "POST",
        f"/api/v1/stores/{urllib.parse.quote(store_id)}/stock-movements",
        payload={
            "productId": product_id,
            "type": movement_type,
            "quantity": delta,
            "source": "AI",
            "note": reason,
        },
        actor_id=actor_id,
        actor_role=actor_role or "STAFF",
        store_id=store_id,
    )


def get_store_summary(store_id: str, actor_id: Optional[str] = None, actor_role: Optional[str] = None) -> Dict[str, Any]:
    res = _request(
        "GET",
        f"/api/v1/stores/{urllib.parse.quote(store_id)}/summary",
        actor_id=actor_id,
        actor_role=actor_role or "VIEWER",
        store_id=store_id,
    )
    return res["summary"]


def add_knowledge(store_id: str, title: str, content: str, tags: List[str], actor_id: Optional[str] = None, actor_role: Optional[str] = None) -> Dict[str, Any]:
    res = _request(
        "POST",
        f"/api/v1/stores/{urllib.parse.quote(store_id)}/knowledge",
        payload={"kind": "other", "title": title, "content": content, "tags": tags, "source": "CHAT"},
        actor_id=actor_id,
        actor_role=actor_role or "STORE_MANAGER",
        store_id=store_id,
    )
    return res["doc"]


def list_knowledge(store_id: str, q: str = "", actor_id: Optional[str] = None, actor_role: Optional[str] = None) -> List[Dict[str, Any]]:
    query = f"?q={urllib.parse.quote(q)}" if q else ""
    res = _request(
        "GET",
        f"/api/v1/stores/{urllib.parse.quote(store_id)}/knowledge{query}",
        actor_id=actor_id,
        actor_role=actor_role or "VIEWER",
        store_id=store_id,
    )
    return res.get("docs", [])


def list_audit_logs(store_id: str, limit: int = 100, actor_id: Optional[str] = None, actor_role: Optional[str] = None) -> List[Dict[str, Any]]:
    res = _request(
        "GET",
        f"/api/v1/stores/{urllib.parse.quote(store_id)}/audit?limit={min(max(limit, 1), 500)}",
        actor_id=actor_id,
        actor_role=actor_role or "STORE_MANAGER",
        store_id=store_id,
    )
    return res.get("logs", [])
