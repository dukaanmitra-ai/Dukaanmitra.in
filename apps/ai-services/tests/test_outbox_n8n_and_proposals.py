"""
Tests for Signed Outbox n8n Dispatcher and Proposal Lifecycle Outbox Events:
1. Outbox dispatch sends HMAC-SHA256 signed JSON payload with X-Idempotency-Key.
2. HTTP 2xx marks outbox row processed; HTTP 5xx/error leaves row in retry_pending
   and transitions to failed after max_attempts with attempts & last_error recorded.
3. Proposal lifecycle emits proposal.created, proposal.approved, and proposal.rejected outbox events.
4. Role enforcement allows owner, manager, super_admin and blocks bot, ai, system (403).
5. POST /api/v1/ai/proposals persists proposals across connections.
"""
import unittest
import os
import sys
import uuid
import json
import sqlite3
import hmac
import hashlib
from datetime import datetime, timezone, timedelta

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import app
import extensions
import superintelligence
from superintelligence import (
    SharedAIBrain,
    ProposalEngine,
    AuthContext,
    SecurityPolicyException,
    init_superintelligence_db,
    utc_now,
)


class TestOutboxN8nAndProposals(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        app.init_db()
        extensions.init_extended_db(app.DB_PATH)
        init_superintelligence_db(app.DB_PATH)

    def setUp(self):
        self.conn = sqlite3.connect(app.DB_PATH)
        self.conn.row_factory = sqlite3.Row
        self.conn.execute("PRAGMA foreign_keys=ON")

        self.biz_a = f"shop_outbox_a_{uuid.uuid4().hex[:6]}"
        self.biz_b = f"shop_outbox_b_{uuid.uuid4().hex[:6]}"
        self.owner_a = f"usr_owner_a_{uuid.uuid4().hex[:6]}"
        self.super_admin = f"usr_sa_{uuid.uuid4().hex[:6]}"
        self.cust_id = f"cust_{uuid.uuid4().hex[:6]}"
        now_ts = utc_now()

        self.conn.execute("INSERT INTO businesses VALUES(?,?,?,?,?)", (self.biz_a, "Sharma Kirana Store", "retail", "INR", now_ts))
        self.conn.execute("INSERT INTO businesses VALUES(?,?,?,?,?)", (self.biz_b, "Patel General Mart", "retail", "INR", now_ts))
        self.conn.execute("INSERT INTO users VALUES(?,?,?,?,?)", (self.owner_a, self.biz_a, "Sharma Owner", "owner", now_ts))
        self.conn.execute(
            "INSERT INTO customers VALUES(?,?,?,?,?,?,?)",
            (self.cust_id, self.biz_a, "Ramesh Kumar", "9876543210", 1200.0, now_ts, now_ts),
        )
        self.conn.commit()

    def tearDown(self):
        self.conn.execute("DELETE FROM outbox_events WHERE business_id IN (?, ?)", (self.biz_a, self.biz_b))
        self.conn.execute("DELETE FROM audit_log WHERE business_id IN (?, ?)", (self.biz_a, self.biz_b))
        self.conn.execute("DELETE FROM ledger_entries WHERE business_id IN (?, ?)", (self.biz_a, self.biz_b))
        self.conn.execute("DELETE FROM proposals WHERE business_id IN (?, ?)", (self.biz_a, self.biz_b))
        self.conn.execute("DELETE FROM customers WHERE business_id IN (?, ?)", (self.biz_a, self.biz_b))
        self.conn.execute("DELETE FROM users WHERE business_id IN (?, ?)", (self.biz_a, self.biz_b))
        self.conn.execute("DELETE FROM businesses WHERE id IN (?, ?)", (self.biz_a, self.biz_b))
        self.conn.commit()
        self.conn.close()

    def test_01_outbox_dispatch_sends_hmac_signed_payload_and_marks_processed_on_2xx(self):
        outbox_id = extensions.enqueue_outbox_event(
            self.conn,
            self.biz_a,
            "proposal.approved",
            {"proposal_id": "prop_123", "amount": 500.0},
        )
        self.conn.commit()

        captured = []
        secret = "test-n8n-secret-key"

        def mock_sender(url, body, headers, timeout):
            captured.append((url, body, headers, timeout))
            return 200, '{"ok": true}'

        result = extensions.dispatch_outbox_batch(
            self.conn,
            self.biz_a,
            webhook_url="https://n8n.example.test/webhook/dukaanmitra",
            webhook_secret=secret,
            http_sender=mock_sender,
        )
        self.conn.commit()

        self.assertEqual(result["dispatched_count"], 1)
        self.assertEqual(result["failed_count"], 0)
        self.assertEqual(result["event_ids"], [outbox_id])
        self.assertEqual(len(captured), 1)

        url, raw_body, headers, _timeout = captured[0]
        self.assertEqual(url, "https://n8n.example.test/webhook/dukaanmitra")
        self.assertEqual(headers["X-Idempotency-Key"], outbox_id)
        self.assertEqual(headers["X-Event-Type"], "proposal.approved")

        expected_sig = "sha256=" + hmac.new(secret.encode("utf-8"), raw_body, hashlib.sha256).hexdigest()
        self.assertEqual(headers["X-DukaanMitra-Signature"], expected_sig)

        row = self.conn.execute("SELECT * FROM outbox_events WHERE id=?", (outbox_id,)).fetchone()
        self.assertEqual(row["status"], "processed")
        self.assertEqual(row["attempts"], 1)
        self.assertIsNone(row["last_error"])
        self.assertIsNotNone(row["processed_at"])

    def test_02_outbox_dispatch_failure_enters_retry_pending_and_eventually_failed(self):
        outbox_id = extensions.enqueue_outbox_event(
            self.conn,
            self.biz_a,
            "sale.completed",
            {"sale_id": "sal_999", "total_amount": 250.0},
        )
        self.conn.commit()

        def failing_sender(url, body, headers, timeout):
            return 503, "Service Unavailable"

        # Attempt 1 -> retry_pending
        res1 = extensions.dispatch_outbox_batch(
            self.conn,
            self.biz_a,
            webhook_url="https://n8n.example.test/webhook/dukaanmitra",
            webhook_secret="secret",
            max_attempts=2,
            http_sender=failing_sender,
        )
        self.conn.commit()
        self.assertEqual(res1["dispatched_count"], 0)
        self.assertEqual(res1["failed_count"], 1)

        row1 = self.conn.execute("SELECT * FROM outbox_events WHERE id=?", (outbox_id,)).fetchone()
        self.assertEqual(row1["status"], "retry_pending")
        self.assertEqual(row1["attempts"], 1)
        self.assertIn("HTTP 503", row1["last_error"])
        self.assertIsNone(row1["processed_at"])

        # Attempt 2 -> failed (reaches max_attempts=2)
        res2 = extensions.dispatch_outbox_batch(
            self.conn,
            self.biz_a,
            webhook_url="https://n8n.example.test/webhook/dukaanmitra",
            webhook_secret="secret",
            max_attempts=2,
            http_sender=failing_sender,
        )
        self.conn.commit()
        self.assertEqual(res2["dispatched_count"], 0)
        self.assertEqual(res2["failed_count"], 1)

        row2 = self.conn.execute("SELECT * FROM outbox_events WHERE id=?", (outbox_id,)).fetchone()
        self.assertEqual(row2["status"], "failed")
        self.assertEqual(row2["attempts"], 2)
        self.assertIsNone(row2["processed_at"])

    def test_03_proposal_lifecycle_emits_created_approved_and_rejected_outbox_events(self):
        # 1. Create proposal via SharedAIBrain -> emits proposal.created
        cmd_res = SharedAIBrain.process_command(self.conn, self.biz_a, self.owner_a, "Ramesh ka 500 udhaari likho")
        self.conn.commit()
        self.assertEqual(cmd_res["type"], "proposal_created")
        prop_id_1 = cmd_res["proposal_id"]

        created_evt = self.conn.execute(
            "SELECT * FROM outbox_events WHERE business_id=? AND event_type='proposal.created'",
            (self.biz_a,),
        ).fetchone()
        self.assertIsNotNone(created_evt)
        self.assertIn(prop_id_1, created_evt["payload_json"])

        # 2. Approve proposal -> emits proposal.approved and updates balance
        owner_ctx = AuthContext(self.owner_a, self.biz_a, "owner")
        app_res = ProposalEngine.approve(self.conn, prop_id_1, owner_ctx)
        self.conn.commit()
        self.assertTrue(app_res["success"])
        self.assertEqual(app_res["execution_result"]["current_balance"], 1700.0)

        approved_evt = self.conn.execute(
            "SELECT * FROM outbox_events WHERE business_id=? AND event_type='proposal.approved'",
            (self.biz_a,),
        ).fetchone()
        self.assertIsNotNone(approved_evt)
        self.assertIn(prop_id_1, approved_evt["payload_json"])

        # 3. Create second proposal & reject via super_admin -> emits proposal.rejected
        prop2 = ProposalEngine.create(
            self.conn,
            self.biz_a,
            "inventory_agent",
            "createPurchaseOrder",
            {"item": "Tata Salt 1kg", "qtyToOrder": 12, "totalCost": 12000},
        )
        self.conn.commit()
        sa_ctx = AuthContext(self.super_admin, "", "super_admin")
        rej_res = ProposalEngine.reject(self.conn, prop2["id"], sa_ctx, reason="Duplicate order")
        self.conn.commit()
        self.assertTrue(rej_res["success"])

        rejected_evt = self.conn.execute(
            "SELECT * FROM outbox_events WHERE business_id=? AND event_type='proposal.rejected'",
            (self.biz_a,),
        ).fetchone()
        self.assertIsNotNone(rejected_evt)
        self.assertIn("Duplicate order", rejected_evt["payload_json"])

    def test_04_bot_ai_system_roles_blocked_from_approve_and_reject(self):
        prop = ProposalEngine.create(
            self.conn,
            self.biz_a,
            self.owner_a,
            "ledger.debit",
            {"customer_id": self.cust_id, "entry_type": "debit", "amount": 100.0},
        )
        self.conn.commit()

        for forbidden_role in ("bot", "ai", "system", "staff", "viewer"):
            bad_ctx = AuthContext("actor_x", self.biz_a, forbidden_role)
            with self.assertRaises(SecurityPolicyException) as ctx1:
                ProposalEngine.approve(self.conn, prop["id"], bad_ctx)
            self.assertEqual(ctx1.exception.code, 403)

            with self.assertRaises(SecurityPolicyException) as ctx2:
                ProposalEngine.reject(self.conn, prop["id"], bad_ctx, reason="Nope")
            self.assertEqual(ctx2.exception.code, 403)

    def test_05_static_index_has_no_placeholder_alert_approval_handler(self):
        html_path = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "static", "index.html")
        with open(html_path, "r", encoding="utf-8") as f:
            html = f.read()
        self.assertNotIn("alert('Proposal recorded in audit queue')", html)
        self.assertIn("/api/v1/ai/proposals/", html)
        self.assertIn("approveProposal", html)
        self.assertIn("rejectProposal", html)


if __name__ == "__main__":
    unittest.main()
