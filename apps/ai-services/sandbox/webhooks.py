"""
DukaanMitra AI Engineering Sandbox - HMAC-Signed n8n Webhook Emitter
Emits approved AI recommendations to configured n8n webhook endpoints with
HMAC-SHA256 signatures, tenant isolation headers, and MAX_UNAPPROVED_SPENDING=0 enforcement.
"""

import hashlib
import hmac
import json
import os
import urllib.request
from datetime import UTC, datetime
from typing import Any

from .config import config
from .schemas import AgentRecommendation, PolicyEvaluationResult

SCHEMA_VERSION = "1.0.0"
EVENT_TYPE = "ai.recommendation.approved"
SPENDING_KEYS = (
    "estimated_spend",
    "spend_amount",
    "payment_amount",
    "transfer_amount",
    "unapproved_spend",
)


def canonical_json_bytes(payload: dict[str, Any]) -> bytes:
    """Serializes payload deterministically for HMAC-SHA256 signing."""
    return json.dumps(payload, sort_keys=True, separators=(",", ":")).encode("utf-8")


def sign_payload(payload_bytes: bytes, secret: str) -> str:
    """Computes sha256=<hex> HMAC signature for outbound n8n webhook calls."""
    digest = hmac.new(secret.encode("utf-8"), payload_bytes, hashlib.sha256).hexdigest()
    return f"sha256={digest}"


def verify_signature(payload_bytes: bytes, secret: str, signature_header: str) -> bool:
    """Constant-time verification of an HMAC-SHA256 webhook signature."""
    expected = sign_payload(payload_bytes, secret)
    return hmac.compare_digest(expected, signature_header)


def _extract_unapproved_spend(structured_payload: dict[str, Any]) -> float:
    total = 0.0
    for key in SPENDING_KEYS:
        val = structured_payload.get(key)
        if isinstance(val, (int, float)) and val > 0:
            total += float(val)
    return total


def build_n8n_webhook_payload(
    *,
    run_id: str,
    tenant_id: str,
    agent: str,
    model_provider: str,
    recommendation: AgentRecommendation,
    emitted_at: str | None = None,
) -> dict[str, Any]:
    """
    Builds a payload conforming to workflows/n8n/schemas/ai-recommendation-webhook.v1.schema.json.
    """
    return {
        "schema_version": SCHEMA_VERSION,
        "event_type": EVENT_TYPE,
        "run_id": run_id,
        "tenant_id": tenant_id,
        "agent": agent,
        "model_provider": model_provider,
        "status": "COMPLETED",
        "approval_required": False,
        "max_unapproved_spending": config.MAX_UNAPPROVED_SPENDING,
        "recommendation": {
            "summary": recommendation.summary,
            "recommendation": recommendation.recommendation,
            "action_type": recommendation.action_type,
            "structured_payload": recommendation.structured_payload,
            "confidence_score": recommendation.confidence_score,
        },
        "emitted_at": emitted_at or datetime.now(UTC).isoformat(),
    }


def emit_n8n_recommendation_webhook(
    *,
    run_id: str,
    tenant_id: str,
    agent: str,
    model_provider: str,
    policy: PolicyEvaluationResult,
    recommendation: AgentRecommendation,
    webhook_url: str | None = None,
    webhook_secret: str | None = None,
    timeout: float | None = None,
) -> tuple[bool, str | None]:
    """
    Posts an HMAC-SHA256 signed AI recommendation to the configured n8n webhook URL.
    Returns (dispatched, reason_if_skipped).
    """
    target_url = (
        webhook_url
        if webhook_url is not None
        else os.getenv("N8N_WEBHOOK_URL", config.N8N_WEBHOOK_URL)
    ).strip()
    if not target_url:
        return False, "N8N_WEBHOOK_URL not configured"

    if not tenant_id or not tenant_id.strip():
        return False, "Missing tenant_id"

    if not policy.allowed or policy.approval_required:
        return False, "Policy gate requires approval or denied execution"

    unapproved_spend = _extract_unapproved_spend(recommendation.structured_payload or {})
    if unapproved_spend > config.MAX_UNAPPROVED_SPENDING:
        return (
            False,
            (
                f"Unapproved spending ({unapproved_spend}) exceeds MAX_UNAPPROVED_SPENDING "
                f"({config.MAX_UNAPPROVED_SPENDING})"
            ),
        )

    secret = (
        webhook_secret
        if webhook_secret is not None
        else os.getenv("N8N_WEBHOOK_SECRET", config.N8N_WEBHOOK_SECRET)
    ).strip()
    if not secret:
        return False, "N8N_WEBHOOK_SECRET is required to sign outbound webhooks"

    payload = build_n8n_webhook_payload(
        run_id=run_id,
        tenant_id=tenant_id.strip(),
        agent=agent,
        model_provider=model_provider,
        recommendation=recommendation,
    )
    body_bytes = canonical_json_bytes(payload)
    signature = sign_payload(body_bytes, secret)

    headers = {
        "Content-Type": "application/json",
        "X-DukaanMitra-Signature": signature,
        "X-DukaanMitra-Tenant-Id": tenant_id.strip(),
        "X-DukaanMitra-Event": EVENT_TYPE,
        "X-DukaanMitra-Schema-Version": SCHEMA_VERSION,
    }

    req = urllib.request.Request(
        target_url,
        data=body_bytes,
        headers=headers,
        method="POST",
    )

    request_timeout = timeout if timeout is not None else config.N8N_WEBHOOK_TIMEOUT_SECONDS
    with urllib.request.urlopen(req, timeout=request_timeout) as resp:
        status_code = getattr(resp, "status", 200)
        if 200 <= status_code < 300:
            return True, None
        return False, f"Webhook endpoint returned HTTP {status_code}"
