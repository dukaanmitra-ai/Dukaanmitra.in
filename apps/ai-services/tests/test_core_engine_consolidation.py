import json
import os
import sqlite3
import sys
from unittest.mock import patch
import httpx
import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import core_engine_client
from superintelligence import AuthContext, DatabaseWriteGateway, ProposalEngine


def test_core_engine_client_builds_hmac_and_rbac_headers(monkeypatch):
    monkeypatch.setenv("CORE_ENGINE_URL", "http://core-engine:3000")
    monkeypatch.setenv("INTEGRATION_SERVICE_TOKEN", "svc-token-123")
    monkeypatch.setenv("INTEGRATION_HMAC_SECRET", "hmac-secret-456")

    raw_body = json.dumps({"amount": 500})
    headers = core_engine_client.build_headers(
        raw_body=raw_body,
        actor_id="merchant-1",
        actor_role="owner",
        store_id="store-sharma",
        idempotency_key="idem-001",
    )

    assert headers["X-Service-Token"] == "svc-token-123"
    assert headers["X-Actor-Id"] == "merchant-1"
    assert headers["X-Actor-Role"] == "finance"
    assert headers["X-Store-Id"] == "store-sharma"
    assert headers["Idempotency-Key"] == "idem-001"
    assert headers["X-DukaanMitra-Signature"].startswith("sha256=")


def test_proposal_lifecycle_routes_to_core_engine_with_zero_sqlite_writes(monkeypatch):
    monkeypatch.setenv("CORE_ENGINE_URL", "http://core-engine:3000")
    monkeypatch.setenv("INTEGRATION_SERVICE_TOKEN", "svc-token-123")

    calls = []

    def fake_request(method, path, actor_id, actor_role, store_id=None, payload=None, idempotency_key=None, timeout=10.0):
        calls.append({
            "method": method,
            "path": path,
            "actor_id": actor_id,
            "actor_role": actor_role,
            "store_id": store_id,
            "payload": payload,
            "idempotency_key": idempotency_key,
        })
        if path.endswith("/proposals"):
            return {"success": True, "proposal": {"id": "prop_pg_1", "status": "PENDING"}}
        if path.endswith("/approve"):
            return {
                "success": True,
                "proposal": {"id": "prop_pg_1", "actionType": "ADD_LEDGER_ENTRY", "status": "APPROVED"},
                "committedEntry": {"id": "ledg_pg_1", "amount": 500, "balanceAfter": 500.0},
            }
        if path.endswith("/ledger"):
            return {
                "success": True,
                "duplicate": False,
                "entry": {"id": "ledg_pg_2", "amount": 250, "balanceAfter": 750.0},
            }
        return {"success": True}

    # Empty in-memory SQLite DB with NO tables — any SQLite write would raise OperationalError
    conn = sqlite3.connect(":memory:")

    with patch.object(core_engine_client, "_request", side_effect=fake_request):
        prop_res = ProposalEngine.create_ledger_proposal(
            conn=conn,
            business_id="store-sharma",
            actor_id="ai-copilot",
            customer_name="Ramesh",
            entry_type="debit",
            amount=500.0,
            notes="Atta 10kg udhaar",
            customer_id="+919811112222",
        )
        assert prop_res["proposal_id"] == "prop_pg_1"
        assert calls[0]["path"] == "/api/v1/stores/store-sharma/proposals"

        approve_res = ProposalEngine.approve(
            conn=conn,
            proposal_id="prop_pg_1",
            approver_ctx=AuthContext(user_id="owner-1", business_id="store-sharma", role="owner"),
        )
        assert approve_res["status"] == "approved"
        assert approve_res["execution_result"]["entry_id"] == "ledg_pg_1"
        assert calls[1]["path"] == "/api/v1/proposals/prop_pg_1/approve"

        ledger_res = DatabaseWriteGateway.record_ledger_entry(
            conn=conn,
            business_id="store-sharma",
            customer_id="+919811112222",
            entry_type="debit",
            amount=250.0,
            notes="Sugar",
            actor_id="owner-1",
            idempotency_key="khata-ai-002",
        )
        assert ledger_res["entry_id"] == "ledg_pg_2"
        assert calls[2]["path"] == "/api/v1/stores/store-sharma/ledger"

    conn.close()
