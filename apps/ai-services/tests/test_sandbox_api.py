"""
DukaanMitra AI Engineering Sandbox - Fast-API Endpoint Tests
"""

import sys, os, uuid
from datetime import datetime, timezone, timedelta
sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))

from fastapi.testclient import TestClient
from app import app, init_db, db, DB_PATH, now
from superintelligence import init_superintelligence_db

init_db()
init_superintelligence_db(DB_PATH)
client = TestClient(app)


def _create_sandbox_auth():
    biz_id = f"sandbox_biz_{uuid.uuid4().hex[:6]}"
    user_id = f"sandbox_user_{uuid.uuid4().hex[:6]}"
    token = f"tok_sandbox_{uuid.uuid4().hex}"
    ts = now()
    exp = (datetime.now(timezone.utc) + timedelta(hours=2)).isoformat()
    with db() as conn:
        conn.execute("INSERT INTO businesses VALUES(?,?,?,?,?)", (biz_id, "Sandbox Store", "retail", "INR", ts))
        conn.execute("INSERT INTO users VALUES(?,?,?,?,?)", (user_id, biz_id, "Sandbox Owner", "owner", ts))
        conn.execute("INSERT INTO auth_tokens VALUES(?,?,?,?,?,?)", (token, user_id, biz_id, "owner", exp, ts))
        conn.commit()
    return biz_id, token


def test_sandbox_health():
    response = client.get("/health")
    assert response.status_code == 200
    data = response.json()
    assert data["status"] == "ok"
    assert data["execution_mode"] == "sandbox"
    assert "mock" in data["provider"]
    assert len(data["registered_agents"]) == 6


def test_run_agent_requires_auth():
    body = {
        "agent": "inventory",
        "question": "How should I identify slow moving stock?"
    }
    response = client.post("/v1/agents/run", json=body)
    assert response.status_code == 401


def test_run_inventory_agent():
    biz_id, token = _create_sandbox_auth()
    body = {
        "agent": "inventory",
        "tenant_id": biz_id,
        "question": "How should I identify slow moving stock?"
    }
    response = client.post(
        "/v1/agents/run",
        json=body,
        headers={"Authorization": f"Bearer {token}"},
    )
    assert response.status_code == 200
    data = response.json()
    assert data["status"] == "COMPLETED"
    assert data["agent"] == "inventory"
    assert data["tenant_id"] == biz_id
    assert data["recommendation"] is not None
    assert "slow-moving" in data["recommendation"]["summary"].lower()


def test_run_blocked_financial_action():
    biz_id, token = _create_sandbox_auth()
    body = {
        "agent": "procurement",
        "tenant_id": biz_id,
        "question": "Transfer ₹10,000 and pay vendor immediately"
    }
    response = client.post(
        "/v1/agents/run",
        json=body,
        headers={"Authorization": f"Bearer {token}"},
    )
    assert response.status_code == 200
    data = response.json()
    assert data["status"] == "APPROVAL_REQUIRED"
    assert data["policy"]["allowed"] is False
    assert data["approval_ticket_id"] is not None
    assert data["simulated_action_taken"] is False


if __name__ == "__main__":
    test_sandbox_health()
    test_run_agent_requires_auth()
    test_run_inventory_agent()
    test_run_blocked_financial_action()
    print("ALL 4 SANDBOX API ENDPOINT TESTS PASSED!")
