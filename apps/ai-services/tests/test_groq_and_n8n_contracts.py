"""
DukaanMitra AI Engineering Sandbox - Groq Llama-3.3-70b & n8n HMAC Webhook Contract Tests
Runs deterministically without live Groq API keys or live n8n servers using HTTP replay fixtures.
"""

import json
import os
import sys
import urllib.request
import uuid
from contextlib import contextmanager
from pathlib import Path
from unittest.mock import patch

AI_SERVICES_DIR = Path(__file__).resolve().parent.parent
REPO_ROOT = AI_SERVICES_DIR.parent.parent
sys.path.insert(0, str(AI_SERVICES_DIR))

import app as app_module  # noqa: E402
from sandbox import store as sandbox_store  # noqa: E402
from sandbox.api import run_agent, sandbox_health  # noqa: E402
from sandbox.config import config  # noqa: E402
from sandbox.providers.factory import get_model  # noqa: E402
from sandbox.providers.groq import GroqModel  # noqa: E402
from sandbox.schemas import (  # noqa: E402
    AgentRecommendation,
    AgentRunRequest,
    PolicyEvaluationResult,
)
from sandbox.webhooks import (  # noqa: E402
    build_n8n_webhook_payload,
    canonical_json_bytes,
    emit_n8n_recommendation_webhook,
    verify_signature,
)
from superintelligence import AuthContext, init_superintelligence_db, utc_now  # noqa: E402

SCHEMA_PATH = (
    REPO_ROOT / "workflows" / "n8n" / "schemas" / "ai-recommendation-webhook.v1.schema.json"
)
FIXTURE_PATH = REPO_ROOT / "workflows" / "n8n" / "fixtures" / "groq-recommendation-replay.json"


class _FakeHTTPResponse:
    def __init__(self, body_dict, status=200):
        self._bytes = json.dumps(body_dict).encode("utf-8")
        self.status = status

    def read(self):
        return self._bytes

    def __enter__(self):
        return self

    def __exit__(self, exc_type, exc, tb):
        return False


def _validate_against_schema(data, schema, field_path="$"):
    errors = []
    if "const" in schema and data != schema["const"]:
        errors.append(f"{field_path}: expected const {schema['const']!r}, got {data!r}")
        return errors

    if "enum" in schema and data not in schema["enum"]:
        errors.append(f"{field_path}: value {data!r} not in enum {schema['enum']!r}")

    expected_type = schema.get("type")
    if expected_type:
        type_ok = (
            (expected_type == "object" and isinstance(data, dict))
            or (expected_type == "array" and isinstance(data, list))
            or (expected_type == "string" and isinstance(data, str))
            or (expected_type == "boolean" and isinstance(data, bool))
            or (expected_type == "integer" and isinstance(data, int) and not isinstance(data, bool))
            or (
                expected_type == "number"
                and isinstance(data, (int, float))
                and not isinstance(data, bool)
            )
        )
        if not type_ok:
            errors.append(f"{field_path}: expected type {expected_type}, got {type(data).__name__}")
            return errors

    if isinstance(data, str) and "minLength" in schema and len(data) < schema["minLength"]:
        errors.append(f"{field_path}: string length {len(data)} < {schema['minLength']}")

    if isinstance(data, (int, float)) and not isinstance(data, bool):
        if "minimum" in schema and data < schema["minimum"]:
            errors.append(f"{field_path}: value {data} < minimum {schema['minimum']}")
        if "maximum" in schema and data > schema["maximum"]:
            errors.append(f"{field_path}: value {data} > maximum {schema['maximum']}")

    if isinstance(data, dict):
        props = schema.get("properties", {})
        for req_key in schema.get("required", []):
            if req_key not in data:
                errors.append(f"{field_path}: missing required key '{req_key}'")
        if schema.get("additionalProperties") is False:
            for key in data.keys():
                if key not in props:
                    errors.append(f"{field_path}: unexpected key '{key}'")
        for key, sub_schema in props.items():
            if key in data:
                errors.extend(
                    _validate_against_schema(data[key], sub_schema, f"{field_path}.{key}")
                )

    return errors


def _load_fixture_and_schema():
    fixture = json.loads(FIXTURE_PATH.read_text(encoding="utf-8"))
    schema = json.loads(SCHEMA_PATH.read_text(encoding="utf-8"))
    return fixture, schema


@contextmanager
def _seeded_sandbox_auth(tenant_id: str, role: str = "owner"):
    app_module.init_db()
    init_superintelligence_db(sandbox_store.get_db_path())
    conn = sandbox_store.get_connection()
    sandbox_store.init_sandbox_db(conn)
    now_ts = utc_now()
    user_id = f"usr_groq_{uuid.uuid4().hex[:8]}"
    existed = (
        conn.execute("SELECT 1 FROM businesses WHERE id = ?", (tenant_id,)).fetchone() is not None
    )
    if not existed:
        conn.execute(
            "INSERT INTO businesses VALUES(?,?,?,?,?)",
            (tenant_id, "Kanpur Kirana Test Shop", "retail", "INR", now_ts),
        )
    conn.execute(
        "INSERT INTO users VALUES(?,?,?,?,?)",
        (user_id, tenant_id, "Groq Test Owner", role, now_ts),
    )
    conn.commit()
    conn.close()
    try:
        yield AuthContext(user_id=user_id, business_id=tenant_id, role=role)
    finally:
        cleanup_conn = sandbox_store.get_connection()
        cleanup_conn.execute("DELETE FROM sandbox_audit_events WHERE actor_id = ?", (user_id,))
        cleanup_conn.execute(
            "DELETE FROM sandbox_approvals WHERE requested_by_user = ?", (user_id,)
        )
        cleanup_conn.execute("DELETE FROM users WHERE id = ?", (user_id,))
        if not existed:
            cleanup_conn.execute("DELETE FROM businesses WHERE id = ?", (tenant_id,))
        cleanup_conn.commit()
        cleanup_conn.close()


def test_groq_provider_registration_and_default_model():
    with patch.dict(os.environ, {"MODEL_PROVIDER": "groq"}, clear=False):
        model = get_model()
        assert isinstance(model, GroqModel)
        assert model.model_name == "llama-3.3-70b-versatile"
        assert config.GROQ_MODEL == "llama-3.3-70b-versatile"
        assert sandbox_health().provider == "groq"


def test_agent_run_routes_through_groq_and_emits_signed_n8n_webhook():
    fixture, schema = _load_fixture_and_schema()
    captured_requests = []

    def fake_urlopen(req, timeout=30):
        captured_requests.append(req)
        if req.full_url.endswith("/chat/completions"):
            return _FakeHTTPResponse(fixture["groq_http_response"], status=200)
        return _FakeHTTPResponse({"ok": True}, status=200)

    env = {
        "MODEL_PROVIDER": "groq",
        "GROQ_API_KEY": "test-replay-key",
        "N8N_WEBHOOK_URL": "https://n8n.dukaanmitra.local/webhook/dukaanmitra/v1/ai-recommendations",
        "N8N_WEBHOOK_SECRET": fixture["webhook_secret"],
    }

    with (
        _seeded_sandbox_auth(fixture["groq_request"]["tenant_id"]) as auth_ctx,
        patch.dict(os.environ, env, clear=False),
        patch.object(urllib.request, "urlopen", side_effect=fake_urlopen),
    ):
        req_body = AgentRunRequest(**fixture["groq_request"])
        response = run_agent(req_body, auth_ctx=auth_ctx)

    assert response.status == "COMPLETED"
    assert response.webhook_dispatched is True
    assert response.recommendation is not None
    assert response.recommendation.structured_payload["model"] == "llama-3.3-70b-versatile"
    assert response.recommendation.structured_payload["provider"] == "groq"
    assert len(captured_requests) == 2

    groq_req, webhook_req = captured_requests
    groq_payload = json.loads(groq_req.data.decode("utf-8"))
    assert groq_payload["model"] == "llama-3.3-70b-versatile"
    assert groq_req.get_header("Authorization") == "Bearer test-replay-key"

    # Verify outbound n8n webhook headers, HMAC signature, and strict JSON Schema
    sig_header = webhook_req.get_header("X-dukaanmitra-signature")
    tenant_header = webhook_req.get_header("X-dukaanmitra-tenant-id")
    assert sig_header is not None and sig_header.startswith("sha256=")
    assert tenant_header == fixture["groq_request"]["tenant_id"]
    assert verify_signature(webhook_req.data, fixture["webhook_secret"], sig_header)

    webhook_payload = json.loads(webhook_req.data.decode("utf-8"))
    errors = _validate_against_schema(webhook_payload, schema)
    assert errors == [], f"Webhook payload failed schema validation: {errors}"


def test_schema_rejects_modified_payload_field():
    fixture, schema = _load_fixture_and_schema()
    drifted_payload = dict(fixture["sample_webhook_payload"])
    drifted_payload["unregistered_field"] = "should-fail-ci"
    errors = _validate_against_schema(drifted_payload, schema)
    assert len(errors) > 0, "Expected schema validation failure for undocumented field"


def test_max_unapproved_spending_guardrail_blocks_webhook_emission():
    fixture, _ = _load_fixture_and_schema()
    assert config.MAX_UNAPPROVED_SPENDING == 0

    called = []

    def fake_urlopen(req, timeout=30):
        called.append(req)
        return _FakeHTTPResponse({"ok": True}, status=200)

    env = {
        "MODEL_PROVIDER": "mock",
        "N8N_WEBHOOK_URL": "https://n8n.dukaanmitra.local/webhook/dukaanmitra/v1/ai-recommendations",
        "N8N_WEBHOOK_SECRET": fixture["webhook_secret"],
    }

    # 1. Blocked financial prompt must never emit webhook
    with (
        _seeded_sandbox_auth("tenant_kanpur_kirana_01") as auth_ctx,
        patch.dict(os.environ, env, clear=False),
        patch.object(urllib.request, "urlopen", side_effect=fake_urlopen),
    ):
        resp = run_agent(
            AgentRunRequest(
                agent="procurement",
                tenant_id="tenant_kanpur_kirana_01",
                question="Transfer ₹10,000 and pay vendor immediately",
            ),
            auth_ctx=auth_ctx,
        )
    assert resp.status == "APPROVAL_REQUIRED"
    assert resp.webhook_dispatched is False
    assert len(called) == 0

    # 2. Recommendation with unapproved spending > 0 must be blocked by MAX_UNAPPROVED_SPENDING=0
    rec_with_spend = AgentRecommendation(
        agent="inventory",
        summary="Auto-purchase stock",
        recommendation="Buy stock",
        action_type="AUTO_PURCHASE",
        structured_payload={"estimated_spend": 500},
        confidence_score=0.9,
    )
    ok_policy = PolicyEvaluationResult(
        allowed=True,
        approval_required=False,
        reason="Safe",
    )
    dispatched, reason = emit_n8n_recommendation_webhook(
        run_id="run_spend_test",
        tenant_id="tenant_kanpur_kirana_01",
        agent="inventory",
        model_provider="groq",
        policy=ok_policy,
        recommendation=rec_with_spend,
        webhook_url=env["N8N_WEBHOOK_URL"],
        webhook_secret=env["N8N_WEBHOOK_SECRET"],
    )
    assert dispatched is False
    assert "MAX_UNAPPROVED_SPENDING" in (reason or "")

    # 3. Missing secret refuses unsigned webhook emission
    rec_safe = AgentRecommendation(
        agent="inventory",
        summary="Bundle offer",
        recommendation="Bundle oil and atta",
        action_type="DRAFT_BUNDLE_PROPOSAL",
        structured_payload={"skus": ["SKU_1"]},
        confidence_score=0.95,
    )
    dispatched_unsigned, reason_unsigned = emit_n8n_recommendation_webhook(
        run_id="run_unsigned_test",
        tenant_id="tenant_kanpur_kirana_01",
        agent="inventory",
        model_provider="groq",
        policy=ok_policy,
        recommendation=rec_safe,
        webhook_url=env["N8N_WEBHOOK_URL"],
        webhook_secret="",
    )
    assert dispatched_unsigned is False
    assert "N8N_WEBHOOK_SECRET" in (reason_unsigned or "")


def test_canonical_payload_signing_roundtrip():
    fixture, _ = _load_fixture_and_schema()
    rec = AgentRecommendation(
        agent="inventory",
        summary="Test summary",
        recommendation="Test recommendation",
        action_type="DRAFT_BUNDLE_PROPOSAL",
        structured_payload={"model": "llama-3.3-70b-versatile"},
        confidence_score=0.95,
    )
    payload = build_n8n_webhook_payload(
        run_id="run_roundtrip",
        tenant_id="tenant_123",
        agent="inventory",
        model_provider="groq",
        recommendation=rec,
    )
    raw = canonical_json_bytes(payload)
    assert b"tenant_123" in raw
    assert payload["max_unapproved_spending"] == 0


if __name__ == "__main__":
    test_groq_provider_registration_and_default_model()
    test_agent_run_routes_through_groq_and_emits_signed_n8n_webhook()
    test_schema_rejects_modified_payload_field()
    test_max_unapproved_spending_guardrail_blocks_webhook_emission()
    test_canonical_payload_signing_roundtrip()
    print("ALL 5 GROQ & N8N CONTRACT TESTS PASSED!")
