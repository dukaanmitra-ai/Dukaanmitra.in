"""
Security & Proposal Gate Acceptance Tests for FastAPI AI Services.
Verifies:
1. 401 on missing/invalid/expired Bearer tokens across /v1/agents/run and /api/v1/mcp/tools/call.
2. 403 on mismatched tenant_id across /v1/agents/run and /api/v1/mcp/tools/call with zero DB writes.
3. 403 on MCP approve_purchase_order for staff/viewer tokens even with spoofed approver_role="owner".
4. Owner/manager approval of purchase order succeeds only for their own shop.
5. MCP record_voice_transaction creates a pending_approval proposal in `proposals` and leaves
   `ledger_entries` unchanged until approved via ProposalEngine.approve.
"""
import json
import os
import sys
import unittest
import uuid
from datetime import datetime, timezone, timedelta

AI_SERVICES_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, AI_SERVICES_DIR)

from fastapi.testclient import TestClient
from app import app, init_db, db, DB_PATH, now
from extensions import init_extended_db
from superintelligence import init_superintelligence_db, ProposalEngine
from auth_dependencies import AuthContext


class TestFastApiAuthAndProposalGates(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        init_db()
        init_extended_db(DB_PATH)
        init_superintelligence_db(DB_PATH)
        cls.client = TestClient(app)

    def setUp(self):
        self.biz_a = f"gate_biz_a_{uuid.uuid4().hex[:6]}"
        self.biz_b = f"gate_biz_b_{uuid.uuid4().hex[:6]}"
        self.owner_a = f"owner_a_{uuid.uuid4().hex[:6]}"
        self.manager_a = f"mgr_a_{uuid.uuid4().hex[:6]}"
        self.staff_a = f"staff_a_{uuid.uuid4().hex[:6]}"
        self.viewer_a = f"viewer_a_{uuid.uuid4().hex[:6]}"
        self.owner_b = f"owner_b_{uuid.uuid4().hex[:6]}"

        self.tok_owner_a = f"tok_oa_{uuid.uuid4().hex}"
        self.tok_manager_a = f"tok_ma_{uuid.uuid4().hex}"
        self.tok_staff_a = f"tok_sa_{uuid.uuid4().hex}"
        self.tok_viewer_a = f"tok_va_{uuid.uuid4().hex}"
        self.tok_owner_b = f"tok_ob_{uuid.uuid4().hex}"
        self.tok_expired = f"tok_exp_{uuid.uuid4().hex}"

        ts = now()
        exp_future = (datetime.now(timezone.utc) + timedelta(hours=2)).isoformat()
        exp_past = (datetime.now(timezone.utc) - timedelta(hours=1)).isoformat()

        with db() as conn:
            conn.execute("INSERT INTO businesses VALUES(?,?,?,?,?)", (self.biz_a, "Shop A", "retail", "INR", ts))
            conn.execute("INSERT INTO businesses VALUES(?,?,?,?,?)", (self.biz_b, "Shop B", "retail", "INR", ts))

            conn.execute("INSERT INTO users VALUES(?,?,?,?,?)", (self.owner_a, self.biz_a, "Owner A", "owner", ts))
            conn.execute("INSERT INTO users VALUES(?,?,?,?,?)", (self.manager_a, self.biz_a, "Manager A", "manager", ts))
            conn.execute("INSERT INTO users VALUES(?,?,?,?,?)", (self.staff_a, self.biz_a, "Staff A", "staff", ts))
            conn.execute("INSERT INTO users VALUES(?,?,?,?,?)", (self.viewer_a, self.biz_a, "Viewer A", "viewer", ts))
            conn.execute("INSERT INTO users VALUES(?,?,?,?,?)", (self.owner_b, self.biz_b, "Owner B", "owner", ts))

            conn.execute("INSERT INTO auth_tokens VALUES(?,?,?,?,?,?)", (self.tok_owner_a, self.owner_a, self.biz_a, "owner", exp_future, ts))
            conn.execute("INSERT INTO auth_tokens VALUES(?,?,?,?,?,?)", (self.tok_manager_a, self.manager_a, self.biz_a, "manager", exp_future, ts))
            conn.execute("INSERT INTO auth_tokens VALUES(?,?,?,?,?,?)", (self.tok_staff_a, self.staff_a, self.biz_a, "staff", exp_future, ts))
            conn.execute("INSERT INTO auth_tokens VALUES(?,?,?,?,?,?)", (self.tok_viewer_a, self.viewer_a, self.biz_a, "viewer", exp_future, ts))
            conn.execute("INSERT INTO auth_tokens VALUES(?,?,?,?,?,?)", (self.tok_owner_b, self.owner_b, self.biz_b, "owner", exp_future, ts))
            conn.execute("INSERT INTO auth_tokens VALUES(?,?,?,?,?,?)", (self.tok_expired, self.owner_a, self.biz_a, "owner", exp_past, ts))

            self.po_a_id = f"po_a_{uuid.uuid4().hex[:6]}"
            conn.execute(
                "INSERT INTO purchase_orders (id, business_id, supplier_name, items_json, total_amount, status, created_at) VALUES(?,?,?,?,?,?,?)",
                (self.po_a_id, self.biz_a, "Supplier A", "[]", 1200.0, "draft", ts),
            )
            conn.commit()

    def tearDown(self):
        with db() as conn:
            conn.execute("DELETE FROM ledger_entries WHERE business_id IN (?, ?)", (self.biz_a, self.biz_b))
            conn.execute("DELETE FROM proposals WHERE business_id IN (?, ?)", (self.biz_a, self.biz_b))
            conn.execute("DELETE FROM customers WHERE business_id IN (?, ?)", (self.biz_a, self.biz_b))
            conn.execute("DELETE FROM purchase_orders WHERE business_id IN (?, ?)", (self.biz_a, self.biz_b))
            conn.execute("DELETE FROM auth_tokens WHERE business_id IN (?, ?)", (self.biz_a, self.biz_b))
            conn.execute("DELETE FROM users WHERE business_id IN (?, ?)", (self.biz_a, self.biz_b))
            conn.execute("DELETE FROM businesses WHERE id IN (?, ?)", (self.biz_a, self.biz_b))
            conn.commit()

    def test_01_unauthenticated_and_expired_requests_return_401(self):
        # /v1/agents/run without token
        r1 = self.client.post("/v1/agents/run", json={"agent": "inventory", "question": "Check stock"})
        self.assertEqual(r1.status_code, 401)

        # /v1/agents/run with expired token
        r2 = self.client.post(
            "/v1/agents/run",
            json={"agent": "inventory", "question": "Check stock"},
            headers={"Authorization": f"Bearer {self.tok_expired}"},
        )
        self.assertEqual(r2.status_code, 401)

        # /api/v1/mcp/tools/call without token
        r3 = self.client.post(
            "/api/v1/mcp/tools/call",
            json={"tool_name": "get_inventory_summary", "arguments": {"tenant_id": self.biz_a}},
        )
        self.assertEqual(r3.status_code, 401)

    def test_02_cross_tenant_requests_return_403_with_zero_writes(self):
        # Sandbox cross-tenant attempt
        r_sb = self.client.post(
            "/v1/agents/run",
            json={"agent": "inventory", "tenant_id": self.biz_b, "question": "Check stock"},
            headers={"Authorization": f"Bearer {self.tok_owner_a}"},
        )
        self.assertEqual(r_sb.status_code, 403)

        # MCP cross-tenant PO approval attempt
        r_po = self.client.post(
            "/api/v1/mcp/tools/call",
            json={
                "tool_name": "approve_purchase_order",
                "arguments": {"tenant_id": self.biz_a, "order_id": self.po_a_id, "action": "approve"},
            },
            headers={"Authorization": f"Bearer {self.tok_owner_b}"},
        )
        self.assertEqual(r_po.status_code, 403)

        # Verify PO status remained draft (zero writes)
        with db() as conn:
            row = conn.execute("SELECT status FROM purchase_orders WHERE id=?", (self.po_a_id,)).fetchone()
            self.assertEqual(row["status"], "draft")

    def test_03_staff_and_viewer_cannot_approve_po_even_with_spoofed_approver_role(self):
        for tok in (self.tok_staff_a, self.tok_viewer_a):
            res = self.client.post(
                "/api/v1/mcp/tools/call",
                json={
                    "tool_name": "approve_purchase_order",
                    "arguments": {
                        "tenant_id": self.biz_a,
                        "order_id": self.po_a_id,
                        "action": "approve",
                        "approver_role": "owner",
                    },
                },
                headers={"Authorization": f"Bearer {tok}"},
            )
            self.assertEqual(res.status_code, 403)

        with db() as conn:
            row = conn.execute("SELECT status FROM purchase_orders WHERE id=?", (self.po_a_id,)).fetchone()
            self.assertEqual(row["status"], "draft")

        # Manager token for own shop succeeds
        ok = self.client.post(
            "/api/v1/mcp/tools/call",
            json={
                "tool_name": "approve_purchase_order",
                "arguments": {
                    "tenant_id": self.biz_a,
                    "order_id": self.po_a_id,
                    "action": "approve",
                },
            },
            headers={"Authorization": f"Bearer {self.tok_manager_a}"},
        )
        self.assertEqual(ok.status_code, 200)
        parsed = json.loads(ok.json()["content"][0]["text"])
        self.assertTrue(parsed["success"])
        self.assertEqual(parsed["status"], "approved")
        self.assertEqual(parsed["approved_by_role"], "manager")

    def test_04_record_voice_transaction_creates_proposal_and_defers_ledger_write(self):
        res = self.client.post(
            "/api/v1/mcp/tools/call",
            json={
                "tool_name": "record_voice_transaction",
                "arguments": {
                    "tenant_id": self.biz_a,
                    "voice_text": "Sharma ji ne 500 jama karwaye",
                },
            },
            headers={"Authorization": f"Bearer {self.tok_staff_a}"},
        )
        self.assertEqual(res.status_code, 200)
        details = res.json()["content"][0]["details"]
        self.assertEqual(details["type"], "proposal_created")
        self.assertEqual(details["status"], "pending_approval")
        proposal_id = details["proposal_id"]

        # Verify proposal exists in proposals and ledger_entries is untouched
        with db() as conn:
            prop = conn.execute("SELECT * FROM proposals WHERE id=?", (proposal_id,)).fetchone()
            self.assertIsNotNone(prop)
            self.assertEqual(prop["status"], "pending_approval")
            ledger_count = conn.execute(
                "SELECT COUNT(*) as c FROM ledger_entries WHERE business_id=?", (self.biz_a,)
            ).fetchone()["c"]
            self.assertEqual(ledger_count, 0)

            # Approve via ProposalEngine.approve as owner
            owner_ctx = AuthContext(user_id=self.owner_a, business_id=self.biz_a, role="owner")
            approved = ProposalEngine.approve(conn, proposal_id, owner_ctx)
            conn.commit()
            self.assertTrue(approved["success"])
            self.assertEqual(approved["status"], "approved")

            ledger_count_after = conn.execute(
                "SELECT COUNT(*) as c FROM ledger_entries WHERE business_id=?", (self.biz_a,)
            ).fetchone()["c"]
            self.assertEqual(ledger_count_after, 1)


if __name__ == "__main__":
    unittest.main()
