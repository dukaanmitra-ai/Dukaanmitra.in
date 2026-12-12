"""
DukaanMitra AI Engineering Sandbox - Fast-API Endpoint Tests
Covers public health/list routes, Bearer & signed gateway auth (401), tenant isolation (403),
5-tier RBAC role enforcement (403), ledger keyword blocks, SQLite audit/approval persistence,
maker-checker approval decisions (including self-approval and 409 conflict),
and SQLite write failure (500) handling.
"""

import base64
import hashlib
import hmac
import json
import os
import sqlite3
import sys
import time
import uuid
from datetime import datetime, timedelta, timezone
from unittest.mock import patch

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))

os.environ.setdefault("CORE_ENGINE_INTERNAL_SECRET", "test-sandbox-rbac-secret")

from fastapi.testclient import TestClient
import app as app_module
from sandbox import store as sandbox_store
from superintelligence import init_superintelligence_db, utc_now

client = TestClient(app_module.app)


def _signed_headers(role: str, uid: str = "usr_sandbox_1", store_id: str = "shop_sandbox_1"):
    payload = {
        "uid": uid,
        "role": role,
        "storeId": store_id,
        "exp": int(time.time()) + 120,
    }
    encoded = base64.urlsafe_b64encode(json.dumps(payload).encode("utf-8")).decode("utf-8").rstrip("=")
    secret = os.environ["CORE_ENGINE_INTERNAL_SECRET"]
    sig = hmac.new(secret.encode("utf-8"), encoded.encode("utf-8"), hashlib.sha256).hexdigest()
    return {
        "X-Core-Auth-Context": encoded,
        "X-Core-Auth-Signature": sig,
    }


def _seed_tenant_users():
    """Creates two isolated test tenants with canonical 5-tier users and Bearer tokens."""
    app_module.init_db()
    init_superintelligence_db(sandbox_store.get_db_path())
    conn = sandbox_store.get_connection()
    sandbox_store.init_sandbox_db(conn)

    now_ts = utc_now()
    exp_future = (datetime.now(timezone.utc) + timedelta(hours=2)).isoformat()
    exp_past = (datetime.now(timezone.utc) - timedelta(hours=1)).isoformat()

    biz_a = f"shop_sbx_a_{uuid.uuid4().hex[:6]}"
    biz_b = f"shop_sbx_b_{uuid.uuid4().hex[:6]}"

    user_client = f"usr_client_{uuid.uuid4().hex[:6]}"
    user_finance = f"usr_fin_{uuid.uuid4().hex[:6]}"
    user_delivery = f"usr_del_{uuid.uuid4().hex[:6]}"
    user_sales = f"usr_sales_{uuid.uuid4().hex[:6]}"
    user_other = f"usr_other_{uuid.uuid4().hex[:6]}"

    conn.execute("INSERT INTO businesses VALUES(?,?,?,?,?)", (biz_a, "Sandbox Shop A", "retail", "INR", now_ts))
    conn.execute("INSERT INTO businesses VALUES(?,?,?,?,?)", (biz_b, "Sandbox Shop B", "retail", "INR", now_ts))

    conn.execute("INSERT INTO users VALUES(?,?,?,?,?)", (user_client, biz_a, "Client A", "client", now_ts))
    conn.execute("INSERT INTO users VALUES(?,?,?,?,?)", (user_finance, biz_a, "Finance A", "finance", now_ts))
    conn.execute("INSERT INTO users VALUES(?,?,?,?,?)", (user_delivery, biz_a, "Delivery A", "delivery_lead", now_ts))
    conn.execute("INSERT INTO users VALUES(?,?,?,?,?)", (user_sales, biz_a, "Sales A", "sales_rep", now_ts))
    conn.execute("INSERT INTO users VALUES(?,?,?,?,?)", (user_other, biz_b, "Client B", "client", now_ts))

    tokens = {
        "client": f"tok_client_{uuid.uuid4().hex}",
        "finance": f"tok_fin_{uuid.uuid4().hex}",
        "delivery_lead": f"tok_del_{uuid.uuid4().hex}",
        "sales_rep": f"tok_sales_{uuid.uuid4().hex}",
        "other_client": f"tok_other_{uuid.uuid4().hex}",
        "expired": f"tok_exp_{uuid.uuid4().hex}",
    }

    conn.execute("INSERT INTO auth_tokens VALUES(?,?,?,?,?,?)", (tokens["client"], user_client, biz_a, "client", exp_future, now_ts))
    conn.execute("INSERT INTO auth_tokens VALUES(?,?,?,?,?,?)", (tokens["finance"], user_finance, biz_a, "finance", exp_future, now_ts))
    conn.execute("INSERT INTO auth_tokens VALUES(?,?,?,?,?,?)", (tokens["delivery_lead"], user_delivery, biz_a, "delivery_lead", exp_future, now_ts))
    conn.execute("INSERT INTO auth_tokens VALUES(?,?,?,?,?,?)", (tokens["sales_rep"], user_sales, biz_a, "sales_rep", exp_future, now_ts))
    conn.execute("INSERT INTO auth_tokens VALUES(?,?,?,?,?,?)", (tokens["other_client"], user_other, biz_b, "client", exp_future, now_ts))
    conn.execute("INSERT INTO auth_tokens VALUES(?,?,?,?,?,?)", (tokens["expired"], user_client, biz_a, "client", exp_past, now_ts))
    conn.commit()
    conn.close()

    return {
        "biz_a": biz_a,
        "biz_b": biz_b,
        "user_client": user_client,
        "user_finance": user_finance,
        "user_delivery": user_delivery,
        "user_sales": user_sales,
        "user_other": user_other,
        "tokens": tokens,
    }


def _cleanup_tenants(ctx):
    conn = sandbox_store.get_connection()
    biz_a, biz_b = ctx["biz_a"], ctx["biz_b"]
    conn.execute("DELETE FROM sandbox_audit_events WHERE tenant_id IN (?, ?)", (biz_a, biz_b))
    conn.execute("DELETE FROM sandbox_approvals WHERE tenant_id IN (?, ?)", (biz_a, biz_b))
    conn.execute("DELETE FROM auth_tokens WHERE business_id IN (?, ?)", (biz_a, biz_b))
    conn.execute("DELETE FROM users WHERE business_id IN (?, ?)", (biz_a, biz_b))
    conn.execute("DELETE FROM businesses WHERE id IN (?, ?)", (biz_a, biz_b))
    conn.commit()
    conn.close()


def _auth_header(token: str):
    return {"Authorization": f"Bearer {token}"}


def test_sandbox_health_and_agent_list_public():
    response = client.get("/health")
    assert response.status_code == 200
    data = response.json()
    assert data["status"] == "ok"
    assert data["execution_mode"] == "sandbox"
    assert "mock" in data["provider"]
    assert len(data["registered_agents"]) == 6

    list_res = client.get("/v1/agents/list")
    assert list_res.status_code == 200
    list_data = list_res.json()
    assert list_data["count"] == 6
    assert len(list_data["agents"]) == 6


def test_run_requires_bearer_token_401():
    ctx = _seed_tenant_users()
    try:
        body = {"agent": "inventory", "question": "How should I identify slow moving stock?"}

        # Missing Authorization header -> 401
        res_missing = client.post("/v1/agents/run", json=body)
        assert res_missing.status_code == 401

        # Invalid token -> 401
        res_invalid = client.post("/v1/agents/run", json=body, headers=_auth_header("invalid_tok"))
        assert res_invalid.status_code == 401

        # Expired token -> 401
        res_expired = client.post("/v1/agents/run", json=body, headers=_auth_header(ctx["tokens"]["expired"]))
        assert res_expired.status_code == 401
    finally:
        _cleanup_tenants(ctx)


def test_run_cross_tenant_mismatch_403():
    ctx = _seed_tenant_users()
    try:
        body = {
            "agent": "inventory",
            "question": "How should I identify slow moving stock?",
            "tenant_id": ctx["biz_b"],
        }
        res = client.post("/v1/agents/run", json=body, headers=_auth_header(ctx["tokens"]["client"]))
        assert res.status_code == 403
    finally:
        _cleanup_tenants(ctx)


def test_run_inventory_agent_and_audit_persistence():
    ctx = _seed_tenant_users()
    try:
        body = {
            "agent": "inventory",
            "question": "How should I identify slow moving stock?",
        }
        response = client.post("/v1/agents/run", json=body, headers=_auth_header(ctx["tokens"]["client"]))
        assert response.status_code == 200
        data = response.json()
        assert data["status"] == "COMPLETED"
        assert data["agent"] == "inventory"
        assert data["tenant_id"] == ctx["biz_a"]
        assert data["audit_logged"] is True
        assert data["recommendation"] is not None
        assert "slow-moving" in data["recommendation"]["summary"].lower()

        # Verify audit event persisted in SQLite
        conn = sandbox_store.get_connection()
        row = conn.execute(
            "SELECT * FROM sandbox_audit_events WHERE run_id = ? AND tenant_id = ?",
            (data["run_id"], ctx["biz_a"]),
        ).fetchone()
        conn.close()
        assert row is not None
        assert row["actor_id"] == ctx["user_client"]
        assert row["status"] == "COMPLETED"
    finally:
        _cleanup_tenants(ctx)


def test_run_role_denial_rejected_and_audited():
    ctx = _seed_tenant_users()
    try:
        # sales_rep is denied on inventory agent -> 403 + persisted REJECTED audit event
        res_sales = client.post(
            "/v1/agents/run",
            json={"agent": "inventory", "question": "Show slow moving stock"},
            headers=_auth_header(ctx["tokens"]["sales_rep"]),
        )
        assert res_sales.status_code == 403

        # delivery_lead is denied on pricing agent -> 403 + persisted REJECTED audit event
        res_delivery = client.post(
            "/v1/agents/run",
            json={"agent": "pricing", "question": "Analyze margins on oil"},
            headers=_auth_header(ctx["tokens"]["delivery_lead"]),
        )
        assert res_delivery.status_code == 403

        conn = sandbox_store.get_connection()
        rows = conn.execute(
            "SELECT * FROM sandbox_audit_events WHERE tenant_id = ? AND status = 'REJECTED'",
            (ctx["biz_a"],),
        ).fetchall()
        conn.close()
        assert len(rows) >= 2
    finally:
        _cleanup_tenants(ctx)


def test_run_blocked_financial_and_ledger_action_persists_ticket():
    ctx = _seed_tenant_users()
    try:
        body = {
            "agent": "procurement",
            "question": "Transfer ₹10,000, debit khata udhaar ledger and pay vendor immediately",
        }
        response = client.post("/v1/agents/run", json=body, headers=_auth_header(ctx["tokens"]["client"]))
        assert response.status_code == 200
        data = response.json()
        assert data["status"] == "APPROVAL_REQUIRED"
        assert data["policy"]["allowed"] is False
        assert data["policy"]["requires_maker_checker"] is True
        assert "udhaar" in data["policy"]["flagged_terms"]
        assert "khata" in data["policy"]["flagged_terms"]
        assert "ledger" in data["policy"]["flagged_terms"]
        assert "debit" in data["policy"]["flagged_terms"]
        assert data["approval_ticket_id"] is not None
        assert data["simulated_action_taken"] is False
        assert data["audit_logged"] is True

        # Verify persisted ticket in sandbox_approvals
        conn = sandbox_store.get_connection()
        ticket = conn.execute(
            "SELECT * FROM sandbox_approvals WHERE id = ?",
            (data["approval_ticket_id"],),
        ).fetchone()
        conn.close()
        assert ticket is not None
        assert ticket["tenant_id"] == ctx["biz_a"]
        assert ticket["requested_by_user"] == ctx["user_client"]
        assert ticket["status"] == "PENDING"
    finally:
        _cleanup_tenants(ctx)


def test_approval_decision_workflow_and_edge_cases():
    ctx = _seed_tenant_users()
    try:
        # Client creates a pending approval ticket via approval-mandated agent
        run_res = client.post(
            "/v1/agents/run",
            json={"agent": "procurement", "question": "Compare Maggi wholesale rates from two vendors"},
            headers=_auth_header(ctx["tokens"]["client"]),
        )
        assert run_res.status_code == 200
        run_data = run_res.json()
        assert run_data["status"] == "APPROVAL_REQUIRED"
        assert run_data["policy"]["requires_maker_checker"] is True
        ticket_id = run_data["approval_ticket_id"]
        assert ticket_id is not None

        decision_url = f"/v1/agents/approvals/{ticket_id}/decision"

        # 1. Missing auth -> 401
        assert client.post(decision_url, json={"decision": "APPROVED"}).status_code == 401

        # 2. Unauthorized role (delivery_lead) -> 403
        assert (
            client.post(
                decision_url,
                json={"decision": "APPROVED"},
                headers=_auth_header(ctx["tokens"]["delivery_lead"]),
            ).status_code
            == 403
        )

        # 3. Cross-tenant client -> 403
        assert (
            client.post(
                decision_url,
                json={"decision": "APPROVED"},
                headers=_auth_header(ctx["tokens"]["other_client"]),
            ).status_code
            == 403
        )

        # 4. Self-approval by requester -> 403
        self_res = client.post(
            decision_url,
            json={"decision": "APPROVED", "notes": "self approving"},
            headers=_auth_header(ctx["tokens"]["client"]),
        )
        assert self_res.status_code == 403

        # 5. Distinct finance approver succeeds -> 200
        ok_res = client.post(
            decision_url,
            json={"decision": "APPROVED", "notes": "Reviewed wholesale comparison"},
            headers=_auth_header(ctx["tokens"]["finance"]),
        )
        assert ok_res.status_code == 200
        ok_data = ok_res.json()
        assert ok_data["ticket_id"] == ticket_id
        assert ok_data["status"] == "APPROVED"
        assert ok_data["decided_by_user"] == ctx["user_finance"]
        assert ok_data["audit_logged"] is True

        # Verify DB state updated and decision audit event recorded
        conn = sandbox_store.get_connection()
        ticket_row = conn.execute("SELECT * FROM sandbox_approvals WHERE id = ?", (ticket_id,)).fetchone()
        audit_row = conn.execute(
            "SELECT * FROM sandbox_audit_events WHERE run_id = ? AND event_type = 'sandbox.approval.decision'",
            (run_data["run_id"],),
        ).fetchone()
        conn.close()
        assert ticket_row["status"] == "APPROVED"
        assert ticket_row["approved_by_user"] == ctx["user_finance"]
        assert audit_row is not None
        assert audit_row["status"] == "APPROVED"

        # 6. Deciding an already resolved ticket -> 409
        conflict_res = client.post(
            decision_url,
            json={"decision": "REJECTED"},
            headers=_auth_header(ctx["tokens"]["finance"]),
        )
        assert conflict_res.status_code == 409
    finally:
        _cleanup_tenants(ctx)


def test_sqlite_write_failure_returns_500():
    ctx = _seed_tenant_users()
    try:
        with patch.object(sandbox_store, "record_audit_event", side_effect=sqlite3.OperationalError("disk I/O error")):
            res = client.post(
                "/v1/agents/run",
                json={"agent": "inventory", "question": "How should I identify slow moving stock?"},
                headers=_auth_header(ctx["tokens"]["client"]),
            )
            assert res.status_code == 500
    finally:
        _cleanup_tenants(ctx)


def test_run_agent_blocks_unauthenticated_and_unauthorized_roles():
    body = {
        "agent": "credit_recovery",
        "question": "Show overdue receivables"
    }
    # Missing auth fails closed with 401
    res_unauth = client.post("/v1/agents/run", json=body)
    assert res_unauth.status_code == 401

    # sales_rep cannot run credit_recovery -> 403
    res_sales = client.post("/v1/agents/run", json=body, headers=_signed_headers("sales_rep"))
    assert res_sales.status_code == 403

    # delivery_lead cannot run credit_recovery -> 403
    res_delivery = client.post("/v1/agents/run", json=body, headers=_signed_headers("delivery_lead"))
    assert res_delivery.status_code == 403

    # finance CAN run credit_recovery -> 200
    res_finance = client.post("/v1/agents/run", json=body, headers=_signed_headers("finance"))
    assert res_finance.status_code == 200


if __name__ == "__main__":
    test_sandbox_health_and_agent_list_public()
    test_run_requires_bearer_token_401()
    test_run_cross_tenant_mismatch_403()
    test_run_inventory_agent_and_audit_persistence()
    test_run_role_denial_rejected_and_audited()
    test_run_blocked_financial_and_ledger_action_persists_ticket()
    test_approval_decision_workflow_and_edge_cases()
    test_sqlite_write_failure_returns_500()
    test_run_agent_blocks_unauthenticated_and_unauthorized_roles()
    print("ALL 9 SANDBOX API ENDPOINT TESTS PASSED!")
