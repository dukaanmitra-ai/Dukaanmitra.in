"""
Stateless HTTP client for delegating AI proposals, approvals, and ledger queries
to the canonical core-engine PostgreSQL API (/api/v1/*) instead of local SQLite.
"""
import json
import os
import urllib.error
import urllib.parse
import urllib.request
import uuid
from typing import Any, Dict, Optional


class CoreEngineError(Exception):
    def __init__(self, status_code: int, message: str):
        super().__init__(message)
        self.status_code = status_code
        self.message = message


class CoreEngineClient:
    def __init__(self, base_url: Optional[str] = None, timeout: float = 8.0):
        self.base_url = (base_url or os.getenv("CORE_ENGINE_URL", "http://localhost:3000")).rstrip("/")
        self.timeout = timeout

    def _request(
        self,
        method: str,
        path: str,
        *,
        actor_id: str,
        actor_role: str,
        store_id: Optional[str] = None,
        idempotency_key: Optional[str] = None,
        body: Optional[Dict[str, Any]] = None,
    ) -> Dict[str, Any]:
        url = f"{self.base_url}{path}"
        headers = {
            "Content-Type": "application/json",
            "X-Actor-Id": actor_id,
            "X-Actor-Role": actor_role,
            "X-Client-Source": "AI_SERVICES",
        }
        if store_id:
            headers["X-Store-Id"] = store_id
        if idempotency_key:
            headers["Idempotency-Key"] = idempotency_key

        data = json.dumps(body).encode("utf-8") if body is not None else None
        req = urllib.request.Request(url, data=data, headers=headers, method=method)

        try:
            with urllib.request.urlopen(req, timeout=self.timeout) as resp:
                raw = resp.read().decode("utf-8")
                return json.loads(raw) if raw else {}
        except urllib.error.HTTPError as e:
            raw = e.read().decode("utf-8", errors="replace")
            try:
                err_json = json.loads(raw)
                msg = err_json.get("error") or err_json.get("detail") or raw
            except Exception:
                msg = raw or str(e)
            raise CoreEngineError(e.code, msg)
        except urllib.error.URLError as e:
            raise CoreEngineError(503, f"core-engine unreachable at {self.base_url}: {e.reason}")

    def create_proposal(
        self,
        *,
        store_id: str,
        actor_id: str,
        actor_role: str,
        action_type: str,
        payload: Dict[str, Any],
        idempotency_key: Optional[str] = None,
        required_role: str = "super_admin",
    ) -> Dict[str, Any]:
        key = idempotency_key or f"ai-prop-{uuid.uuid4().hex}"
        return self._request(
            "POST",
            "/api/v1/approvals",
            actor_id=actor_id,
            actor_role=actor_role,
            store_id=store_id,
            idempotency_key=key,
            body={
                "storeId": store_id,
                "actionType": action_type,
                "requiredRole": required_role,
                "source": "AI_SERVICES",
                "payload": payload,
                "idempotencyKey": key,
            },
        )

    def list_proposals(
        self,
        *,
        actor_id: str,
        actor_role: str,
        store_id: Optional[str] = None,
        status: Optional[str] = "PENDING_APPROVAL",
    ) -> Dict[str, Any]:
        params = {}
        if store_id:
            params["storeId"] = store_id
        if status:
            params["status"] = status
        qs = f"?{urllib.parse.urlencode(params)}" if params else ""
        return self._request(
            "GET",
            f"/api/v1/approvals{qs}",
            actor_id=actor_id,
            actor_role=actor_role,
            store_id=store_id,
        )

    def approve_proposal(
        self,
        *,
        proposal_id: str,
        actor_id: str,
        actor_role: str,
        store_id: Optional[str] = None,
        idempotency_key: Optional[str] = None,
        reason: Optional[str] = None,
    ) -> Dict[str, Any]:
        key = idempotency_key or f"ai-approve-{proposal_id}-{uuid.uuid4().hex[:8]}"
        return self._request(
            "POST",
            f"/api/v1/approvals/{proposal_id}/approve",
            actor_id=actor_id,
            actor_role=actor_role,
            store_id=store_id,
            idempotency_key=key,
            body={"reason": reason or "Approved via AI API", "idempotencyKey": key},
        )

    def reject_proposal(
        self,
        *,
        proposal_id: str,
        actor_id: str,
        actor_role: str,
        store_id: Optional[str] = None,
        idempotency_key: Optional[str] = None,
        reason: str = "Rejected by reviewer",
    ) -> Dict[str, Any]:
        key = idempotency_key or f"ai-reject-{proposal_id}-{uuid.uuid4().hex[:8]}"
        return self._request(
            "POST",
            f"/api/v1/approvals/{proposal_id}/reject",
            actor_id=actor_id,
            actor_role=actor_role,
            store_id=store_id,
            idempotency_key=key,
            body={"reason": reason, "idempotencyKey": key},
        )

    def list_ledger(
        self,
        *,
        store_id: str,
        actor_id: str,
        actor_role: str,
    ) -> Dict[str, Any]:
        qs = urllib.parse.urlencode({"storeId": store_id})
        return self._request(
            "GET",
            f"/api/v1/ledger?{qs}",
            actor_id=actor_id,
            actor_role=actor_role,
            store_id=store_id,
        )
