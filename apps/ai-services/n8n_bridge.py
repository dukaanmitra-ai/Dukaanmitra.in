"""
DukaanMitra Signed n8n Webhook Bridge
Dispatches HMAC-SHA256 signed outbound webhooks to n8n with idempotency keys,
timestamps, 15-second timeouts, bounded retries, and audit logging.
"""

import hashlib
import hmac
import json
import os
import sqlite3
import time
import urllib.error
import urllib.request
import uuid
from datetime import datetime, timezone
from typing import Any, Dict, Optional


def _utc_now() -> str:
    return datetime.now(timezone.utc).isoformat()


class N8nWebhookDispatcher:
    """
    Signs and dispatches state-changing workflow triggers to n8n.
    Must ONLY be invoked after explicit human maker-checker approval.
    """

    MAX_TIMEOUT_SECONDS = 15.0

    def __init__(
        self,
        webhook_url: Optional[str] = None,
        webhook_secret: Optional[str] = None,
        timeout_seconds: Optional[float] = None,
        max_retries: Optional[int] = None,
    ):
        self.webhook_url = (
            webhook_url
            if webhook_url is not None
            else os.getenv("N8N_WEBHOOK_URL", "")
        ).strip()
        self._webhook_secret = (
            webhook_secret
            if webhook_secret is not None
            else os.getenv("N8N_WEBHOOK_SECRET", "")
        ).strip()
        raw_timeout = (
            timeout_seconds
            if timeout_seconds is not None
            else float(os.getenv("N8N_TIMEOUT_SECONDS", "15"))
        )
        self.timeout_seconds = min(max(raw_timeout, 1.0), self.MAX_TIMEOUT_SECONDS)
        raw_retries = (
            max_retries
            if max_retries is not None
            else int(os.getenv("N8N_MAX_RETRIES", "2"))
        )
        self.max_retries = max(0, min(raw_retries, 3))

    @staticmethod
    def sign_payload(raw_body: bytes, timestamp: str, secret: str) -> str:
        """Computes sha256=<hex> HMAC-SHA256 over '<timestamp>.<raw_body>'."""
        if not secret:
            raise ValueError("N8N_WEBHOOK_SECRET is required to sign n8n webhook payloads")
        signed_bytes = f"{timestamp}.".encode("utf-8") + raw_body
        digest = hmac.new(secret.encode("utf-8"), signed_bytes, hashlib.sha256).hexdigest()
        return f"sha256={digest}"

    @staticmethod
    def verify_signature(
        raw_body: bytes,
        timestamp: str,
        signature_header: Optional[str],
        secret: str,
    ) -> bool:
        """Constant-time verification of an outbound/inbound n8n HMAC-SHA256 signature."""
        if not signature_header or not signature_header.startswith("sha256=") or not secret:
            return False
        expected = N8nWebhookDispatcher.sign_payload(raw_body, timestamp, secret)
        return hmac.compare_digest(signature_header.strip(), expected)

    def _record_audit(
        self,
        conn: sqlite3.Connection,
        business_id: str,
        actor_id: str,
        action: str,
        entity_id: str,
        details: Dict[str, Any],
    ) -> None:
        conn.execute(
            "INSERT INTO audit_log VALUES(?,?,?,?,?,?,?,?)",
            (
                str(uuid.uuid4()),
                business_id,
                actor_id,
                action,
                "n8n_webhook",
                entity_id,
                json.dumps(details, ensure_ascii=False),
                _utc_now(),
            ),
        )

    def dispatch(
        self,
        conn: sqlite3.Connection,
        business_id: str,
        actor_id: str,
        event_type: str,
        payload: Dict[str, Any],
        idempotency_key: str,
    ) -> Dict[str, Any]:
        """
        Sends one HMAC-SHA256 signed webhook to n8n with idempotency protection
        and records the delivery outcome in `audit_log`.
        """
        # 1. Idempotency check so approved proposals never dispatch twice
        existing = conn.execute(
            "SELECT * FROM webhook_deliveries WHERE idempotency_key=?",
            (idempotency_key,),
        ).fetchone()
        if existing:
            self._record_audit(
                conn,
                business_id,
                actor_id,
                "n8n.webhook.idempotent_replay",
                existing["id"],
                {
                    "idempotency_key": idempotency_key,
                    "event_type": event_type,
                    "status": existing["status"],
                },
            )
            return {
                "dispatched": False,
                "idempotent_replay": True,
                "delivery_id": existing["id"],
                "idempotency_key": idempotency_key,
                "status": existing["status"],
            }

        delivery_id = f"whk_{uuid.uuid4()}"
        ts_iso = _utc_now()
        timestamp = str(int(time.time()))

        if not self.webhook_url:
            conn.execute(
                "INSERT INTO webhook_deliveries VALUES(?,?,?,?,?,?,?,?)",
                (
                    delivery_id,
                    business_id,
                    event_type,
                    idempotency_key,
                    "skipped_unconfigured",
                    0,
                    "N8N_WEBHOOK_URL is not configured",
                    ts_iso,
                ),
            )
            self._record_audit(
                conn,
                business_id,
                actor_id,
                "n8n.webhook.skipped",
                delivery_id,
                {
                    "event_type": event_type,
                    "idempotency_key": idempotency_key,
                    "reason": "N8N_WEBHOOK_URL not configured",
                },
            )
            return {
                "dispatched": False,
                "idempotent_replay": False,
                "delivery_id": delivery_id,
                "idempotency_key": idempotency_key,
                "status": "skipped_unconfigured",
            }

        if not self._webhook_secret:
            conn.execute(
                "INSERT INTO webhook_deliveries VALUES(?,?,?,?,?,?,?,?)",
                (
                    delivery_id,
                    business_id,
                    event_type,
                    idempotency_key,
                    "failed_missing_secret",
                    0,
                    "Refused to send unsigned webhook: N8N_WEBHOOK_SECRET is missing",
                    ts_iso,
                ),
            )
            self._record_audit(
                conn,
                business_id,
                actor_id,
                "n8n.webhook.failed",
                delivery_id,
                {
                    "event_type": event_type,
                    "idempotency_key": idempotency_key,
                    "reason": "N8N_WEBHOOK_SECRET is missing",
                },
            )
            return {
                "dispatched": False,
                "idempotent_replay": False,
                "delivery_id": delivery_id,
                "idempotency_key": idempotency_key,
                "status": "failed_missing_secret",
            }

        envelope = {
            "event": event_type,
            "business_id": business_id,
            "approved_by": actor_id,
            "idempotency_key": idempotency_key,
            "timestamp": timestamp,
            "data": payload,
        }
        raw_body = json.dumps(envelope, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
        signature = self.sign_payload(raw_body, timestamp, self._webhook_secret)

        headers = {
            "Content-Type": "application/json",
            "X-DukaanMitra-Signature": signature,
            "X-DukaanMitra-Timestamp": timestamp,
            "X-Idempotency-Key": idempotency_key,
            "User-Agent": "dukaanmitra-n8n-bridge/1.0",
        }

        status_code = 0
        error_detail = ""
        delivered = False

        for attempt in range(self.max_retries + 1):
            req = urllib.request.Request(
                self.webhook_url, data=raw_body, headers=headers, method="POST"
            )
            try:
                with urllib.request.urlopen(req, timeout=self.timeout_seconds) as resp:
                    status_code = getattr(resp, "status", 200) or 200
                    delivered = 200 <= status_code < 300
                    if delivered:
                        break
            except urllib.error.HTTPError as err:
                status_code = err.code
                error_detail = f"HTTP {err.code}"
                if err.code in (429, 500, 502, 503, 504) and attempt < self.max_retries:
                    time.sleep(min(0.25 * (2 ** attempt), 1.0))
                    continue
                break
            except (urllib.error.URLError, TimeoutError, OSError) as err:
                error_detail = type(err).__name__
                if attempt < self.max_retries:
                    time.sleep(min(0.25 * (2 ** attempt), 1.0))
                    continue
                break

        delivery_status = "delivered" if delivered else "failed"
        conn.execute(
            "INSERT INTO webhook_deliveries VALUES(?,?,?,?,?,?,?,?)",
            (
                delivery_id,
                business_id,
                event_type,
                idempotency_key,
                delivery_status,
                status_code,
                error_detail,
                ts_iso,
            ),
        )
        self._record_audit(
            conn,
            business_id,
            actor_id,
            "n8n.webhook.dispatched" if delivered else "n8n.webhook.failed",
            delivery_id,
            {
                "event_type": event_type,
                "idempotency_key": idempotency_key,
                "status_code": status_code,
                "timestamp": timestamp,
                "signed": True,
                "error": error_detail or None,
            },
        )

        return {
            "dispatched": delivered,
            "idempotent_replay": False,
            "delivery_id": delivery_id,
            "idempotency_key": idempotency_key,
            "timestamp": timestamp,
            "signature": signature,
            "status": delivery_status,
            "status_code": status_code,
        }
