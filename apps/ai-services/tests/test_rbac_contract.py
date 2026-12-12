"""
Canonical 5-Tier RBAC Contract & Boundary Tests for Dukaanmitra.in
"""

import os
import sys
from pathlib import Path

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))

from fastapi.testclient import TestClient
import app as app_module
from sandbox.security.policy import (
    APPROVER_ROLES,
    CANONICAL_ROLES,
    RBAC_CONTRACT,
    evaluate_request,
    resolve_canonical_role,
)

REPO_ROOT = Path(__file__).resolve().parents[3]
client = TestClient(app_module.app)


def test_canonical_rbac_contract_schema():
    assert RBAC_CONTRACT["version"] == "1.0.0"
    assert RBAC_CONTRACT["defaultPolicy"] == "deny"
    assert CANONICAL_ROLES == {
        "super_admin",
        "sales_rep",
        "delivery_lead",
        "finance",
        "client",
    }


def test_legacy_role_migration_map_deterministic():
    expected = {
        "owner": "finance",
        "manager": "finance",
        "staff": "sales_rep",
        "franchise_admin": "finance",
        "operations": "delivery_lead",
        "support": "sales_rep",
        "developer": "super_admin",
        "admin": "super_admin",
        "customer": "client",
    }
    for legacy, canonical in expected.items():
        assert resolve_canonical_role(legacy) == canonical

    for unknown in ("", "viewer", "guest", "bot", "unknown_role"):
        assert resolve_canonical_role(unknown) is None


def test_five_tier_sandbox_agent_boundaries():
    # super_admin and finance have full agent access + approver capability
    for role in ("super_admin", "finance"):
        assert role in APPROVER_ROLES
        res = evaluate_request("credit_recovery", "Summarize overdue reminders", role=role)
        assert res.allowed is True

    # delivery_lead can invoke procurement/pricing, NOT credit_recovery, NOT approver
    assert "delivery_lead" not in APPROVER_ROLES
    assert evaluate_request("procurement", "Compare wholesale rates", role="delivery_lead").allowed is True
    assert evaluate_request("credit_recovery", "Summarize overdue reminders", role="delivery_lead").allowed is False

    # sales_rep can invoke inventory/marketing/shopping, NOT pricing/procurement/credit_recovery
    assert "sales_rep" not in APPROVER_ROLES
    assert evaluate_request("inventory", "Show slow moving stock", role="sales_rep").allowed is True
    for denied in ("pricing", "procurement", "credit_recovery"):
        assert evaluate_request(denied, "Analyze data", role="sales_rep").allowed is False

    # client can ONLY invoke shopping
    assert "client" not in APPROVER_ROLES
    assert evaluate_request("shopping", "Find Basmati rice deals", role="client").allowed is True
    for denied in ("inventory", "pricing", "procurement", "marketing", "credit_recovery"):
        assert evaluate_request(denied, "Show data", role="client").allowed is False


def test_unauthenticated_sandbox_run_returns_401():
    res = client.post(
        "/v1/agents/run",
        json={"agent": "inventory", "question": "Show slow moving stock"},
    )
    assert res.status_code == 401


def test_web_login_and_app_prevent_dm_demo_auth_admin_bypass():
    login_src = (REPO_ROOT / "apps/mitra-os-web/components/LoginPage.tsx").read_text(encoding="utf-8")
    app_src = (REPO_ROOT / "apps/mitra-os-web/App.tsx").read_text(encoding="utf-8")
    demo_storage_src = (REPO_ROOT / "apps/mitra-os-web/lib/demoSessionStorage.ts").read_text(encoding="utf-8")

    assert "usr_demo_admin_1" not in login_src
    assert 'role: "superadmin"' not in login_src
    assert 'record.role !== "merchant"' in demo_storage_src
    assert "if (adminOnly && !isAdmin)" in app_src
