"""
Tests for Proposal Feedback Loop, Tenant Isolation, and Cycle-Detection Circuit Breaker.
"""
import unittest, os, sys, uuid, sqlite3
from datetime import datetime, timezone, timedelta

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import app
from superintelligence import (
    SharedAIBrain,
    ProposalEngine,
    AuthContext,
    SecurityPolicyException,
    init_superintelligence_db,
    utc_now,
    MAX_FEEDBACK_CONTEXT_ITEMS,
)


class TestProposalFeedbackLoop(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        app.init_db()
        init_superintelligence_db(app.DB_PATH)

    def setUp(self):
        self.conn = sqlite3.connect(app.DB_PATH)
        self.conn.row_factory = sqlite3.Row
        self.conn.execute("PRAGMA foreign_keys=ON")

        self.biz_a = f"shop_fb_a_{uuid.uuid4().hex[:6]}"
        self.biz_b = f"shop_fb_b_{uuid.uuid4().hex[:6]}"
        self.user_a = f"user_fb_a_{uuid.uuid4().hex[:6]}"
        self.user_b = f"user_fb_b_{uuid.uuid4().hex[:6]}"
        now_ts = utc_now()

        self.conn.execute("INSERT INTO businesses VALUES(?,?,?,?,?)", (self.biz_a, "Gupta Kirana", "retail", "INR", now_ts))
        self.conn.execute("INSERT INTO businesses VALUES(?,?,?,?,?)", (self.biz_b, "Patel Mart", "retail", "INR", now_ts))
        self.conn.execute("INSERT INTO users VALUES(?,?,?,?,?)", (self.user_a, self.biz_a, "Guptaji", "client", now_ts))
        self.conn.execute("INSERT INTO users VALUES(?,?,?,?,?)", (self.user_b, self.biz_b, "Patelji", "client", now_ts))

        self.cust_a = f"cust_a_{uuid.uuid4().hex[:6]}"
        self.cust_b = f"cust_b_{uuid.uuid4().hex[:6]}"
        self.conn.execute(
            "INSERT INTO customers VALUES(?,?,?,?,?,?,?)",
            (self.cust_a, self.biz_a, "Ramesh Kumar", "9876543210", 0.0, now_ts, now_ts),
        )
        self.conn.execute(
            "INSERT INTO customers VALUES(?,?,?,?,?,?,?)",
            (self.cust_b, self.biz_b, "Ramesh Kumar", "9876543211", 0.0, now_ts, now_ts),
        )
        self.conn.commit()

    def tearDown(self):
        self.conn.execute("DELETE FROM ledger_entries WHERE business_id IN (?, ?)", (self.biz_a, self.biz_b))
        self.conn.execute("DELETE FROM proposals WHERE business_id IN (?, ?)", (self.biz_a, self.biz_b))
        self.conn.execute("DELETE FROM customers WHERE business_id IN (?, ?)", (self.biz_a, self.biz_b))
        self.conn.execute("DELETE FROM auth_tokens WHERE business_id IN (?, ?)", (self.biz_a, self.biz_b))
        self.conn.execute("DELETE FROM users WHERE business_id IN (?, ?)", (self.biz_a, self.biz_b))
        self.conn.execute("DELETE FROM businesses WHERE id IN (?, ?)", (self.biz_a, self.biz_b))
        self.conn.commit()
        self.conn.close()

    def test_approval_persists_feedback_and_injects_into_next_command_same_tenant_only(self):
        res1 = SharedAIBrain.process_command(self.conn, self.biz_a, self.user_a, "Ramesh ka 250 udhaari likho")
        self.assertEqual(res1["type"], "proposal_created")
        prop_id = res1["proposal_id"]

        finance_ctx = AuthContext(user_id=self.user_a, business_id=self.biz_a, role="finance")
        approve_res = ProposalEngine.approve(self.conn, prop_id, finance_ctx, reason="Verified invoice #12", channel="web")
        self.assertTrue(approve_res["success"])
        self.assertIn("feedback_id", approve_res)

        # Next command for Tenant A receives the recorded approval outcome
        res_a = SharedAIBrain.process_command(self.conn, self.biz_a, self.user_a, "Ramesh ka balance kitna hai")
        self.assertEqual(res_a["type"], "answer")
        self.assertEqual(len(res_a["feedback_context"]), 1)
        self.assertEqual(res_a["feedback_context"][0]["decision"], "approved")
        self.assertEqual(res_a["feedback_context"][0]["reason"], "Verified invoice #12")

        # Tenant B must NOT see Tenant A's feedback (strict tenant isolation)
        res_b = SharedAIBrain.process_command(self.conn, self.biz_b, self.user_b, "Ramesh ka balance kitna hai")
        self.assertEqual(res_b["feedback_context"], [])

    def test_rejected_proposal_triggers_cycle_breaker_on_repeat(self):
        res1 = SharedAIBrain.process_command(self.conn, self.biz_a, self.user_a, "Ramesh ka 500 udhaari likho")
        self.assertEqual(res1["type"], "proposal_created")
        prop_id = res1["proposal_id"]

        owner_ctx = AuthContext(user_id=self.user_a, business_id=self.biz_a, role="finance")
        rej_res = ProposalEngine.reject(
            self.conn, prop_id, owner_ctx, reason="Wrong customer — Ramesh already paid cash", channel="whatsapp"
        )
        self.assertEqual(rej_res["status"], "rejected")
        self.assertIn("feedback_id", rej_res)

        # Repeating the exact same proposal for the same tenant must be halted by cycle breaker
        res2 = SharedAIBrain.process_command(self.conn, self.biz_a, self.user_a, "Ramesh ka 500 udhaari likho")
        self.assertEqual(res2["type"], "proposal_blocked_by_feedback")
        self.assertTrue(res2["cycle_breaker_triggered"])
        self.assertIn("Wrong customer", res2["prior_rejection"]["reason"])

        # Another tenant is unaffected by Tenant A's rejection
        res_b = SharedAIBrain.process_command(self.conn, self.biz_b, self.user_b, "Ramesh ka 500 udhaari likho")
        self.assertEqual(res_b["type"], "proposal_created")

    def test_feedback_context_bounded_to_max_5_items(self):
        owner_ctx = AuthContext(user_id=self.user_a, business_id=self.biz_a, role="finance")
        for i in range(1, 8):
            res = SharedAIBrain.process_command(self.conn, self.biz_a, self.user_a, f"Ramesh ka {100 + i} udhaari likho")
            ProposalEngine.approve(self.conn, res["proposal_id"], owner_ctx, reason=f"OK {i}")

        feedback = SharedAIBrain.load_recent_feedback(self.conn, self.biz_a, limit=20)
        self.assertEqual(len(feedback), MAX_FEEDBACK_CONTEXT_ITEMS)

    def test_ai_role_cannot_approve_or_reject(self):
        res = SharedAIBrain.process_command(self.conn, self.biz_a, self.user_a, "Ramesh ka 300 udhaari likho")
        ai_ctx = AuthContext(user_id="ai_bot", business_id=self.biz_a, role="ai")
        with self.assertRaises(SecurityPolicyException) as ctx1:
            ProposalEngine.approve(self.conn, res["proposal_id"], ai_ctx)
        self.assertEqual(ctx1.exception.code, 403)
        with self.assertRaises(SecurityPolicyException) as ctx2:
            ProposalEngine.reject(self.conn, res["proposal_id"], ai_ctx)
        self.assertEqual(ctx2.exception.code, 403)


if __name__ == "__main__":
    unittest.main()
