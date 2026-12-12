"""
DukaanMitra AI Services - Five-Tier RBAC Contract, Sandbox Policy, and ProposalEngine Tests
"""

import json
import os
import sqlite3
import sys
import uuid
from datetime import datetime, timedelta, timezone

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))

import app
from rbac_contract import (
    CANONICAL_ROLES,
    RBAC_POLICY,
    allowed_approvers_for_proposal,
    is_blocked_system_actor,
    is_canonical_role,
)
from sandbox.security.policy import evaluate_request
from superintelligence import (
    AuthContext,
    ProposalEngine,
    SecurityPolicyException,
    init_superintelligence_db,
    utc_now,
)


def _setup_db():
    app.init_db()
    init_superintelligence_db(app.DB_PATH)
    conn = sqlite3.connect(app.DB_PATH)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys=ON")
    return conn


def test_canonical_contract_loaded_from_shared_json():
    assert CANONICAL_ROLES == ("super_admin", "sales_rep", "delivery_lead", "finance", "client")
    assert RBAC_POLICY["version"] == "1.0.0"
    assert is_canonical_role("super_admin") is True
    assert is_canonical_role("finance") is True
    assert is_canonical_role("owner") is False
    assert is_canonical_role("operator") is False
    for actor in ("bot", "ai", "system", "n8n", "ai_agent"):
        assert is_blocked_system_actor(actor) is True


def test_sandbox_evaluate_request_enforces_role_boundaries():
    # Deny-by-default on missing, unknown, legacy, or blocked system roles
    for bad_role in (None, "", "operator", "owner", "bot", "ai", "system", "n8n"):
        res = evaluate_request("inventory", "How should I identify slow moving stock?", role=bad_role)
        assert res.allowed is False, f"Expected role '{bad_role}' to be denied"
        assert res.approval_required is False

    # Tier-specific agent boundaries
    assert evaluate_request("inventory", "Check slow moving stock", role="client").allowed is True
    assert evaluate_request("procurement", "Compare Maggi wholesale rates", role="client").allowed is False
    assert evaluate_request("pricing", "Suggest margin tier for Atta", role="sales_rep").allowed is False
    assert evaluate_request("credit_recovery", "Draft polite reminder for Ramesh", role="delivery_lead").allowed is False

    # Authorized mandated agents allow simulation with approval_required=True
    proc_res = evaluate_request("procurement", "Compare Maggi wholesale rates", role="delivery_lead")
    assert proc_res.allowed is True
    assert proc_res.approval_required is True
    assert proc_res.requires_maker_checker is True

    fin_res = evaluate_request("credit_recovery", "Draft polite reminder for Ramesh", role="finance")
    assert fin_res.allowed is True
    assert fin_res.approval_required is True

    # Sensitive keywords remain blocked from autonomous execution even for super_admin
    sens_res = evaluate_request("pricing", "Overwrite rate and change price to ₹10", role="super_admin")
    assert sens_res.allowed is False
    assert sens_res.approval_required is True
    assert sens_res.requires_maker_checker is True
    assert "change price" in sens_res.flagged_terms


def test_proposal_engine_maker_checker_by_role_and_risk():
    conn = _setup_db()
    biz_id = f"shop_rbac_{uuid.uuid4().hex[:6]}"
    cust_id = f"cust_rbac_{uuid.uuid4().hex[:6]}"
    now_ts = utc_now()
    exp_future = (datetime.now(timezone.utc) + timedelta(hours=1)).isoformat()

    try:
        conn.execute("INSERT INTO businesses VALUES(?,?,?,?,?)", (biz_id, "RBAC Kirana", "retail", "INR", now_ts))
        conn.execute(
            "INSERT INTO customers VALUES(?,?,?,?,?,?,?)",
            (cust_id, biz_id, "Ramesh", "9999999999", 0.0, now_ts, now_ts),
        )

        def create_proposal(action_type: str, amount: float) -> str:
            pid = f"prop_{uuid.uuid4().hex[:8]}"
            payload = {
                "action": "record_ledger_entry",
                "customer_id": cust_id,
                "entry_type": "debit",
                "amount": amount,
                "notes": "Test ledger entry",
            }
            conn.execute(
                "INSERT INTO proposals VALUES(?,?,?,?,?,?,?,?,?,?)",
                (pid, biz_id, "maker_1", action_type, json.dumps(payload), "pending_approval", exp_future, now_ts, None, None),
            )
            conn.commit()
            return pid

        # 1. Standard proposal (< ₹5000): finance is allowed to approve
        assert allowed_approvers_for_proposal("ledger.debit", 500.0) == {"super_admin", "finance"}
        p_std = create_proposal("ledger.debit", 500.0)

        # Unauthorized tiers & blocked actors are rejected with 403
        for denied_role in ("sales_rep", "delivery_lead", "client", "owner", "bot", "ai", "system", "n8n"):
            try:
                ProposalEngine.approve(conn, p_std, AuthContext("u_bad", biz_id, denied_role))
                raise AssertionError(f"Expected 403 for role '{denied_role}'")
            except SecurityPolicyException as exc:
                assert exc.code == 403, f"Expected 403 for '{denied_role}', got {exc.code}"

        # Finance succeeds on standard proposal
        res_fin = ProposalEngine.approve(conn, p_std, AuthContext("u_fin", biz_id, "finance"))
        assert res_fin["success"] is True
        assert res_fin["status"] == "approved"

        # 2. High-risk proposal (>= ₹5000): finance is denied, only super_admin may approve
        assert allowed_approvers_for_proposal("ledger.debit", 7500.0) == {"super_admin"}
        p_high = create_proposal("ledger.debit", 7500.0)

        try:
            ProposalEngine.approve(conn, p_high, AuthContext("u_fin", biz_id, "finance"))
            raise AssertionError("Expected 403 when finance attempts high-risk approval")
        except SecurityPolicyException as exc:
            assert exc.code == 403

        res_sa = ProposalEngine.approve(conn, p_high, AuthContext("u_sa", biz_id, "super_admin"))
        assert res_sa["success"] is True
        assert res_sa["status"] == "approved"

        # 3. Rejection follows the same policy
        p_rej = create_proposal("ledger.debit", 300.0)
        try:
            ProposalEngine.reject(conn, p_rej, AuthContext("u_bot", biz_id, "bot"), "Auto reject")
            raise AssertionError("Expected 403 when bot attempts reject")
        except SecurityPolicyException as exc:
            assert exc.code == 403

        rej_res = ProposalEngine.reject(conn, p_rej, AuthContext("u_fin", biz_id, "finance"), "Duplicate entry")
        assert rej_res["success"] is True
        assert rej_res["status"] == "rejected"
    finally:
        conn.execute("DELETE FROM ledger_entries WHERE business_id=?", (biz_id,))
        conn.execute("DELETE FROM proposals WHERE business_id=?", (biz_id,))
        conn.execute("DELETE FROM customers WHERE business_id=?", (biz_id,))
        conn.execute("DELETE FROM businesses WHERE id=?", (biz_id,))
        conn.commit()
        conn.close()


if __name__ == "__main__":
    test_canonical_contract_loaded_from_shared_json()
    test_sandbox_evaluate_request_enforces_role_boundaries()
    test_proposal_engine_maker_checker_by_role_and_risk()
    print("ALL AI-SERVICES FIVE-TIER RBAC CONTRACT TESTS PASSED!")
