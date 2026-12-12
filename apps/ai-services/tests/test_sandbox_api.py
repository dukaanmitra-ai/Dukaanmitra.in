"""
DukaanMitra AI Engineering Sandbox - Fast-API Endpoint Tests
"""

import sys, os, sqlite3, uuid
from datetime import datetime, timezone, timedelta
sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))

from fastapi.testclient import TestClient
from app import app, init_db, DB_PATH
import superintelligence

init_db()
superintelligence.init_superintelligence_db(DB_PATH)
client = TestClient(app)

def _auth_headers():
    biz_id = f"biz_sbx_{uuid.uuid4().hex[:6]}"
    user_id = f"usr_sbx_{uuid.uuid4().hex[:6]}"
    token = f"tok_sbx_{uuid.uuid4().hex}"
    now_ts = datetime.now(timezone.utc).isoformat()
    exp_ts = (datetime.now(timezone.utc) + timedelta(hours=2)).isoformat()
    with sqlite3.connect(DB_PATH) as conn:
        conn.execute("INSERT INTO businesses VALUES(?,?,?,?,?)", (biz_id, "Sandbox Store", "retail", "INR", now_ts))
        conn.execute("INSERT INTO users VALUES(?,?,?,?,?)", (user_id, biz_id, "Sandbox Owner", "owner", now_ts))
        conn.execute("INSERT INTO auth_tokens VALUES(?,?,?,?,?,?)", (token, user_id, biz_id, "owner", exp_ts, now_ts))
    return {"Authorization": f"Bearer {token}"}

def test_sandbox_health():
    response = client.get("/health")
    assert response.status_code == 200
    data = response.json()
    assert data["status"] == "ok"
    assert data["execution_mode"] == "sandbox"
    assert "mock" in data["provider"]
    assert len(data["registered_agents"]) == 6

def test_run_inventory_agent():
    body = {
        "agent": "inventory",
        "question": "How should I identify slow moving stock?"
    }
    response = client.post("/v1/agents/run", json=body, headers=_auth_headers())
    assert response.status_code == 200
    data = response.json()
    assert data["status"] == "COMPLETED"
    assert data["agent"] == "inventory"
    assert data["recommendation"] is not None
    assert "slow-moving" in data["recommendation"]["summary"].lower()

def test_run_blocked_financial_action():
    body = {
        "agent": "procurement",
        "question": "Transfer ₹10,000 and pay vendor immediately"
    }
    response = client.post("/v1/agents/run", json=body, headers=_auth_headers())
    assert response.status_code == 200
    data = response.json()
    assert data["status"] == "APPROVAL_REQUIRED"
    assert data["policy"]["allowed"] is False
    assert data["approval_ticket_id"] is not None
    assert data["simulated_action_taken"] is False

if __name__ == "__main__":
    test_sandbox_health()
    test_run_inventory_agent()
    test_run_blocked_financial_action()
    print("ALL 3 SANDBOX API ENDPOINT TESTS PASSED!")
