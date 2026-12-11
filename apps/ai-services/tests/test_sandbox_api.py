"""
DukaanMitra AI Engineering Sandbox - Fast-API Endpoint Tests
"""

import base64
import hashlib
import hmac
import json
import sys, os, time
sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))

os.environ.setdefault("CORE_ENGINE_INTERNAL_SECRET", "test-sandbox-rbac-secret")

from fastapi.testclient import TestClient
from app import app

client = TestClient(app)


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
    response = client.post("/v1/agents/run", json=body, headers=_signed_headers("delivery_lead"))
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
    response = client.post("/v1/agents/run", json=body, headers=_signed_headers("client"))
    assert response.status_code == 200
    data = response.json()
    assert data["status"] == "APPROVAL_REQUIRED"
    assert data["policy"]["allowed"] is False
    assert data["approval_ticket_id"] is not None
    assert data["simulated_action_taken"] is False

def test_run_agent_blocks_unauthenticated_and_unauthorized_roles():
    body = {
        "agent": "credit_recovery",
        "question": "Show overdue khata receivables"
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
    test_sandbox_health()
    test_run_inventory_agent()
    test_run_blocked_financial_action()
    test_run_agent_blocks_unauthenticated_and_unauthorized_roles()
    print("ALL 4 SANDBOX API ENDPOINT TESTS PASSED!")
