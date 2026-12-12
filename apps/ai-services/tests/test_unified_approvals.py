"""
Unified Approval Consolidation Test Suite
=========================================
Verifies that all 5 approval workflows write to the consolidated ProposalEngine
(`proposals` + `approval_transitions`), enforce 5-tier RBAC, tenant isolation,
atomic double-approval protection, expiry transitions, rejection without execution,
and standardized HMAC-signed n8n webhook emission.
"""

import json
import os
import shutil
import sqlite3
import sys
import uuid
from datetime import datetime, timedelta, timezone
from unittest.mock import MagicMock, patch

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))

from fastapi.testclient import TestClient
import app as app_module
from mowglai_delivery_agent import ClientBriefIn, MowglaiDeliveryService, SANDBOX_BASE_DIR
from sandbox import store as sandbox_store
from superintelligence import init_superintelligence_db, utc_now

client = TestClient(app_module.app)


def _seed_unified_fixtures():
    """Creates two isolated tenants with all 5-tier RBAC roles, a product, and a customer."""
    app_module.init_db()
    init_superintelligence_db(app_module.DB_PATH)
    conn = sandbox_store.get_connection()
    sandbox_store.init_sandbox_db(conn)

    now_ts = utc_now()
    exp_future = (datetime.now(timezone.utc) + timedelta(hours=2)).isoformat()

    biz_a = f"biz_ua_{uuid.uuid4().hex[:6]}"
    biz_b = f"biz_ub_{uuid.uuid4().hex[:6]}"

    users = {
        "super_admin": f"usr_sa_{uuid.uuid4().hex[:6]}",
        "finance": f"usr_fin_{uuid.uuid4().hex[:6]}",
        "delivery_lead": f"usr_dl_{uuid.uuid4().hex[:6]}",
        "sales_rep": f"usr_sr_{uuid.uuid4().hex[:6]}",
        "client": f"usr_cl_{uuid.uuid4().hex[:6]}",
        "other_admin": f"usr_oa_{uuid.uuid4().hex[:6]}",
    }
    tokens = {role: f"tok_{role}_{uuid.uuid4().hex}" for role in users}

    conn.execute("INSERT INTO businesses VALUES(?,?,?,?,?)", (biz_a, "Unified Shop A", "retail", "INR", now_ts))
    conn.execute("INSERT INTO businesses VALUES(?,?,?,?,?)", (biz_b, "Unified Shop B", "retail", "INR", now_ts))

    role_map = [
        ("super_admin", biz_a, "Super Admin", "super_admin"),
        ("finance", biz_a, "Finance Lead", "finance"),
        ("delivery_lead", biz_a, "Delivery Lead", "delivery_lead"),
        ("sales_rep", biz_a, "Sales Rep", "sales_rep"),
        ("client", biz_a, "Client User", "client"),
        ("other_admin", biz_b, "Other Tenant Admin", "super_admin"),
    ]
    for key, biz, name, role in role_map:
        conn.execute("INSERT INTO users VALUES(?,?,?,?,?)", (users[key], biz, name, role, now_ts))
        conn.execute("INSERT INTO auth_tokens VALUES(?,?,?,?,?,?)", (tokens[key], users[key], biz, role, exp_future, now_ts))

    prod_id = f"prod_ua_{uuid.uuid4().hex[:6]}"
    conn.execute(
        """
        INSERT INTO products (id, business_id, name, sku, category, unit, quantity, reorder_level, cost_price, selling_price, attributes_json, created_at, updated_at)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)
        """,
        (prod_id, biz_a, "Maggi", "MAG99", "noodles", "pcs", 20.0, 5.0, 10.0, 14.0, "{}", now_ts, now_ts),
    )

    cust_id = f"cust_ua_{uuid.uuid4().hex[:6]}"
    conn.execute(
        "INSERT INTO customers (id, business_id, name, phone, current_balance, created_at, updated_at) VALUES(?,?,?,?,?,?,?)",
        (cust_id, biz_a, "Ramesh Kumar", "+919876543210", 500.0, now_ts, now_ts),
    )

    conn.commit()
    conn.close()

    return {
        "biz_a": biz_a,
        "biz_b": biz_b,
        "users": users,
        "tokens": tokens,
        "prod_id": prod_id,
        "cust_id": cust_id,
    }


def _cleanup_unified_fixtures(ctx):
    conn = sandbox_store.get_connection()
    biz_a, biz_b = ctx["biz_a"], ctx["biz_b"]
    try:
        conn.execute("DELETE FROM approval_transitions WHERE business_id IN (?, ?)", (biz_a, biz_b))
        conn.execute("DELETE FROM proposals WHERE business_id IN (?, ?)", (biz_a, biz_b))
        conn.execute("DELETE FROM ledger_entries WHERE business_id IN (?, ?)", (biz_a, biz_b))
        conn.execute("DELETE FROM customers WHERE business_id IN (?, ?)", (biz_a, biz_b))
        conn.execute("DELETE FROM stock_movements WHERE business_id IN (?, ?)", (biz_a, biz_b))
        conn.execute("DELETE FROM products WHERE business_id IN (?, ?)", (biz_a, biz_b))
        conn.execute("DELETE FROM sandbox_audit_events WHERE tenant_id IN (?, ?)", (biz_a, biz_b))
        conn.execute("DELETE FROM sandbox_approvals WHERE tenant_id IN (?, ?)", (biz_a, biz_b))
        conn.execute("DELETE FROM auth_tokens WHERE business_id IN (?, ?)", (biz_a, biz_b))
        conn.execute("DELETE FROM users WHERE business_id IN (?, ?)", (biz_a, biz_b))
        conn.execute("DELETE FROM businesses WHERE id IN (?, ?)", (biz_a, biz_b))
        conn.commit()
    finally:
        conn.close()


def _hdr(token: str):
    return {"Authorization": f"Bearer {token}"}


def test_all_five_sources_write_to_unified_proposals_and_transitions():
    """All 5 approval sources must persist into proposals with source_system, required_tier, expires_at, and transitions."""
    ctx = _seed_unified_fixtures()
    proj_id = f"proj_ua_{uuid.uuid4().hex[:6]}"
    sandbox_dir = SANDBOX_BASE_DIR / proj_id
    try:
        # 1. Inventory agent command (/api/agent/command)
        r1 = client.post(
            "/api/agent/command",
            json={"business_id": ctx["biz_a"], "command": "Maggi stock 5 badhao"},
            headers=_hdr(ctx["tokens"]["sales_rep"]),
        )
        assert r1.status_code == 200, r1.text
        p1_id = r1.json()["proposal_id"]

        # 2. Superintelligence ledger command (/api/v1/ai/command)
        r2 = client.post(
            "/api/v1/ai/command",
            json={"message": "Ramesh Kumar ki 250 udhaari likho"},
            headers=_hdr(ctx["tokens"]["sales_rep"]),
        )
        assert r2.status_code == 200, r2.text
        p2_id = r2.json()["proposal_id"]

        # 3. Sandbox agent run (/v1/agents/run)
        r3 = client.post(
            "/v1/agents/run",
            json={"agent": "procurement", "question": "Transfer Rs 5000 and debit udhaar ledger now"},
            headers=_hdr(ctx["tokens"]["finance"]),
        )
        assert r3.status_code == 200, r3.text
        d3 = r3.json()
        assert d3["status"] == "APPROVAL_REQUIRED"
        assert d3["audit_logged"] is True
        p3_id = d3["approval_ticket_id"]

        # 4. Mowglai delivery agent (/api/v1/mowglai/approve/{project_id} & reject)
        brief = ClientBriefIn(
            project_id=proj_id,
            business_name="Unified Test Store",
            owner_name="Test Owner",
            phone="+919876543210",
        )
        MowglaiDeliveryService.create_project_brief(brief)
        MowglaiDeliveryService.build_sandboxed_site(proj_id)
        MowglaiDeliveryService.run_qa_report(proj_id)

        r4 = client.post(
            f"/api/v1/mowglai/approve/{proj_id}",
            json={"decision": "approve", "decision_notes": "QA verified"},
            headers=_hdr(ctx["tokens"]["super_admin"]),
        )
        assert r4.status_code == 200, r4.text
        p4_id = r4.json()["proposal_id"]
        assert not (sandbox_dir / "approval.json").exists()

        # 5. Action engine direct proposal submission (POST /api/v1/ai/proposals)
        r5 = client.post(
            "/api/v1/ai/proposals",
            json={
                "action_type": "ledger.credit",
                "source_system": "action_engine",
                "payload": {
                    "action": "record_ledger_entry",
                    "customer_id": ctx["cust_id"],
                    "entry_type": "credit",
                    "amount": 100.0,
                },
                "notes": "Action engine credit proposal",
            },
            headers=_hdr(ctx["tokens"]["sales_rep"]),
        )
        assert r5.status_code == 200, r5.text
        p5_id = r5.json()["proposal_id"]

        # Verify all 5 proposals exist in unified proposals table with expected metadata and transitions
        conn = sandbox_store.get_connection()
        try:
            expected = {
                p1_id: ("inventory_agent", "delivery_lead", "pending_approval"),
                p2_id: ("web", "finance", "pending_approval"),
                p3_id: ("agent_sandbox", "super_admin", "pending_approval"),
                p4_id: ("mowglai_agent", "super_admin", "approved"),
                p5_id: ("action_engine", "finance", "pending_approval"),
            }
            for pid, (src, tier, status) in expected.items():
                row = conn.execute("SELECT * FROM proposals WHERE id = ?", (pid,)).fetchone()
                assert row is not None, f"Proposal {pid} missing from proposals table"
                assert row["source_system"] == src
                assert row["required_tier"] == tier
                assert row["status"] == status
                assert row["expires_at"] is not None

                transitions = conn.execute(
                    "SELECT * FROM approval_transitions WHERE proposal_id = ? ORDER BY created_at ASC",
                    (pid,),
                ).fetchall()
                assert len(transitions) >= 1
        finally:
            conn.close()

        # Verify GET /api/v1/ai/proposals filtering & pending_count
        list_res = client.get("/api/v1/ai/proposals?status=pending_approval", headers=_hdr(ctx["tokens"]["super_admin"]))
        assert list_res.status_code == 200
        list_data = list_res.json()
        tenant_pending = [p for p in list_data["proposals"] if p["business_id"] == ctx["biz_a"]]
        assert list_data["pending_count"] >= 4
        assert len(tenant_pending) == 4

        fin_res = client.get("/api/v1/ai/proposals?domain=khata", headers=_hdr(ctx["tokens"]["super_admin"]))
        assert fin_res.status_code == 200
        khata_props = [p for p in fin_res.json()["proposals"] if p["business_id"] == ctx["biz_a"]]
        assert len(khata_props) == 2
        assert all(p["required_tier"] == "finance" for p in khata_props)
    finally:
        shutil.rmtree(sandbox_dir, ignore_errors=True)
        _cleanup_unified_fixtures(ctx)


def test_five_tier_rbac_tenant_isolation_double_approval_expiry_and_rejection():
    """Tests 5-tier RBAC, cross-tenant 403, atomic 409 double-approval, 400 expiry transition, and rejection."""
    ctx = _seed_unified_fixtures()
    try:
        # Create a finance-tier proposal (ledger.credit)
        create_res = client.post(
            "/api/v1/ai/proposals",
            json={
                "action_type": "ledger.credit",
                "source_system": "action_engine",
                "payload": {
                    "action": "record_ledger_entry",
                    "customer_id": ctx["cust_id"],
                    "entry_type": "credit",
                    "amount": 150.0,
                },
            },
            headers=_hdr(ctx["tokens"]["sales_rep"]),
        )
        assert create_res.status_code == 200
        prop_id = create_res.json()["proposal_id"]

        # sales_rep, client, and delivery_lead must be rejected (403) for finance tier
        for forbidden_role in ("sales_rep", "client", "delivery_lead"):
            res = client.post(
                f"/api/v1/ai/proposals/{prop_id}/approve",
                json={"decision_notes": "Attempt"},
                headers=_hdr(ctx["tokens"][forbidden_role]),
            )
            assert res.status_code == 403, f"Expected 403 for {forbidden_role}, got {res.status_code}"

        # Cross-tenant super_admin must be rejected (403)
        cross_res = client.post(
            f"/api/v1/ai/proposals/{prop_id}/approve",
            json={"decision_notes": "Cross tenant"},
            headers=_hdr(ctx["tokens"]["other_admin"]),
        )
        assert cross_res.status_code == 403

        # finance tier approves (200)
        ok_res = client.post(
            f"/api/v1/ai/proposals/{prop_id}/approve",
            json={"decision_notes": "Verified receipt"},
            headers=_hdr(ctx["tokens"]["finance"]),
        )
        assert ok_res.status_code == 200, ok_res.text
        assert ok_res.json()["status"] == "approved"

        # Double approval must return 409 Conflict
        dup_res = client.post(
            f"/api/v1/ai/proposals/{prop_id}/approve",
            json={"decision_notes": "Duplicate"},
            headers=_hdr(ctx["tokens"]["super_admin"]),
        )
        assert dup_res.status_code == 409

        # Rejection preserves record without mutating balance
        rej_create = client.post(
            "/api/v1/ai/proposals",
            json={
                "action_type": "ledger.debit",
                "source_system": "action_engine",
                "payload": {
                    "action": "record_ledger_entry",
                    "customer_id": ctx["cust_id"],
                    "entry_type": "debit",
                    "amount": 999.0,
                },
            },
            headers=_hdr(ctx["tokens"]["sales_rep"]),
        )
        rej_id = rej_create.json()["proposal_id"]

        conn = sandbox_store.get_connection()
        bal_before = conn.execute("SELECT current_balance FROM customers WHERE id=?", (ctx["cust_id"],)).fetchone()["current_balance"]
        conn.close()

        rej_res = client.post(
            f"/api/v1/ai/proposals/{rej_id}/reject",
            json={"decision_notes": "Duplicate invoice"},
            headers=_hdr(ctx["tokens"]["finance"]),
        )
        assert rej_res.status_code == 200
        assert rej_res.json()["status"] == "rejected"

        conn = sandbox_store.get_connection()
        bal_after = conn.execute("SELECT current_balance FROM customers WHERE id=?", (ctx["cust_id"],)).fetchone()["current_balance"]
        rej_row = conn.execute("SELECT status, decision_notes FROM proposals WHERE id=?", (rej_id,)).fetchone()
        conn.close()
        assert bal_after == bal_before
        assert rej_row["status"] == "rejected"
        assert rej_row["decision_notes"] == "Duplicate invoice"

        # Expiry transition marks status='expired' and returns 400
        exp_create = client.post(
            "/api/v1/ai/proposals",
            json={
                "action_type": "stock_change",
                "source_system": "inventory_agent",
                "payload": {"product_id": ctx["prod_id"], "delta": 5.0},
            },
            headers=_hdr(ctx["tokens"]["sales_rep"]),
        )
        exp_id = exp_create.json()["proposal_id"]
        past_iso = (datetime.now(timezone.utc) - timedelta(minutes=15)).isoformat()
        conn = sandbox_store.get_connection()
        conn.execute("UPDATE proposals SET expires_at = ? WHERE id = ?", (past_iso, exp_id))
        conn.commit()
        conn.close()

        exp_res = client.post(
            f"/api/v1/ai/proposals/{exp_id}/approve",
            json={"decision_notes": "Too late"},
            headers=_hdr(ctx["tokens"]["delivery_lead"]),
        )
        assert exp_res.status_code == 400
        conn = sandbox_store.get_connection()
        exp_row = conn.execute("SELECT status FROM proposals WHERE id=?", (exp_id,)).fetchone()
        exp_tr = conn.execute(
            "SELECT to_status FROM approval_transitions WHERE proposal_id=? AND to_status='expired'",
            (exp_id,),
        ).fetchone()
        conn.close()
        assert exp_row["status"] == "expired"
        assert exp_tr is not None
    finally:
        _cleanup_unified_fixtures(ctx)


def test_n8n_webhook_emitted_on_all_four_lifecycle_events():
    """Verifies approval.created, approval.approved, approval.rejected, and approval.expired dispatch to n8n."""
    ctx = _seed_unified_fixtures()
    emitted_events = []

    class _FakeResponse:
        status = 200
        def __enter__(self):
            return self
        def __exit__(self, *args):
            return False

    def _fake_urlopen(req, timeout=5.0):
        body = json.loads(req.data.decode("utf-8"))
        emitted_events.append((body["event_type"], req.headers.get("X-dukaanmitra-signature") or req.get_header("X-dukaanmitra-signature")))
        return _FakeResponse()

    try:
        with patch.dict(
            os.environ,
            {
                "N8N_APPROVAL_WEBHOOK_URL": "https://n8n.example.internal/webhook/approvals",
                "N8N_WEBHOOK_SECRET": "test-hmac-secret",
            },
        ), patch("urllib.request.urlopen", side_effect=_fake_urlopen):
            # 1. Created + Approved
            r1 = client.post(
                "/api/v1/ai/proposals",
                json={
                    "action_type": "stock_change",
                    "source_system": "inventory_agent",
                    "payload": {"product_id": ctx["prod_id"], "delta": 2.0},
                },
                headers=_hdr(ctx["tokens"]["sales_rep"]),
            )
            p1 = r1.json()["proposal_id"]
            client.post(f"/api/v1/ai/proposals/{p1}/approve", json={}, headers=_hdr(ctx["tokens"]["delivery_lead"]))

            # 2. Created + Rejected
            r2 = client.post(
                "/api/v1/ai/proposals",
                json={
                    "action_type": "stock_change",
                    "source_system": "inventory_agent",
                    "payload": {"product_id": ctx["prod_id"], "delta": 3.0},
                },
                headers=_hdr(ctx["tokens"]["sales_rep"]),
            )
            p2 = r2.json()["proposal_id"]
            client.post(f"/api/v1/ai/proposals/{p2}/reject", json={"decision_notes": "No"}, headers=_hdr(ctx["tokens"]["delivery_lead"]))

            # 3. Created + Expired
            r3 = client.post(
                "/api/v1/ai/proposals",
                json={
                    "action_type": "stock_change",
                    "source_system": "inventory_agent",
                    "payload": {"product_id": ctx["prod_id"], "delta": 4.0},
                },
                headers=_hdr(ctx["tokens"]["sales_rep"]),
            )
            p3 = r3.json()["proposal_id"]
            conn = sandbox_store.get_connection()
            conn.execute(
                "UPDATE proposals SET expires_at = ? WHERE id = ?",
                ((datetime.now(timezone.utc) - timedelta(minutes=5)).isoformat(), p3),
            )
            conn.commit()
            conn.close()
            client.post(f"/api/v1/ai/proposals/{p3}/approve", json={}, headers=_hdr(ctx["tokens"]["delivery_lead"]))

        event_types = [ev for ev, _ in emitted_events]
        assert "approval.created" in event_types
        assert "approval.approved" in event_types
        assert "approval.rejected" in event_types
        assert "approval.expired" in event_types
        # Every event must carry a sha256 HMAC signature header
        assert all(sig and sig.startswith("sha256=") for _, sig in emitted_events)
    finally:
        _cleanup_unified_fixtures(ctx)
