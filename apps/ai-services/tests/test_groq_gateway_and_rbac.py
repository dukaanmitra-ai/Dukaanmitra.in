"""
Acceptance tests for Unified Groq Gateway, 5-Tier RBAC, Tenant-Isolated Feedback,
Hinglish Khata Groq Fallback, and Signed n8n Dispatch.
"""

import json
import os
import sqlite3
import sys
import unittest
import uuid
from datetime import datetime, timezone, timedelta
from unittest.mock import patch

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))

from fastapi.testclient import TestClient
import app as app_module
from sandbox.providers.groq import GroqModel
from sandbox.providers.factory import get_model
from sandbox.feedback import feedback_store
from sandbox.security.rbac import audit_store
from superintelligence import (
    SharedAIBrain,
    ProposalEngine,
    AuthContext,
    SecurityPolicyException,
    init_superintelligence_db,
    verify_webhook_signature,
    utc_now,
)


class _FakeGroqChoice:
    def __init__(self, content: str):
        self.message = type("Msg", (), {"content": content})()


class _FakeGroqCompletions:
    def __init__(self, responder):
        self._responder = responder
        self.calls = []

    def create(self, model: str, messages, temperature: float = 0.2):
        self.calls.append({"model": model, "messages": messages, "temperature": temperature})
        content = self._responder(model, messages)
        return type("Completion", (), {"choices": [_FakeGroqChoice(content)]})()


class _FakeGroqClient:
    def __init__(self, responder):
        self.completions = _FakeGroqCompletions(responder)
        self.chat = type("Chat", (), {"completions": self.completions})()


class TestGroqGatewayAndRBAC(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        app_module.init_db()
        init_superintelligence_db(app_module.DB_PATH)
        cls.client = TestClient(app_module.app)

    def setUp(self):
        feedback_store.clear()
        audit_store.clear()
        os.environ["DISABLE_LIVE_N8N_DISPATCH"] = "true"
        os.environ["N8N_WEBHOOK_SECRET"] = "test-n8n-secret-key"

        self.conn = sqlite3.connect(app_module.DB_PATH)
        self.conn.row_factory = sqlite3.Row
        self.conn.execute("PRAGMA foreign_keys=ON")

        self.tenant_a = f"tenant_a_{uuid.uuid4().hex[:6]}"
        self.tenant_b = f"tenant_b_{uuid.uuid4().hex[:6]}"
        now_ts = utc_now()
        exp_future = (datetime.now(timezone.utc) + timedelta(hours=2)).isoformat()

        self.conn.execute("INSERT INTO businesses VALUES(?,?,?,?,?)", (self.tenant_a, "Sharma Kirana", "retail", "INR", now_ts))
        self.conn.execute("INSERT INTO businesses VALUES(?,?,?,?,?)", (self.tenant_b, "Verma Mart", "retail", "INR", now_ts))

        self.tokens = {}
        seeded_users = [
            ("super_admin_a", self.tenant_a, "Super Admin A", "super_admin"),
            ("delivery_lead_a", self.tenant_a, "Delivery Lead A", "delivery_lead"),
            ("sales_rep_a", self.tenant_a, "Sales Rep A", "sales_rep"),
            ("super_admin_b", self.tenant_b, "Super Admin B", "super_admin"),
        ]
        for key, biz_id, name, role in seeded_users:
            uid = f"usr_{key}_{uuid.uuid4().hex[:6]}"
            tok = f"tok_{key}_{uuid.uuid4().hex}"
            self.conn.execute("INSERT INTO users VALUES(?,?,?,?,?)", (uid, biz_id, name, role, now_ts))
            self.conn.execute("INSERT INTO auth_tokens VALUES(?,?,?,?,?,?)", (tok, uid, biz_id, role, exp_future, now_ts))
            self.tokens[key] = tok

        self.cust_id = f"cust_{uuid.uuid4().hex[:6]}"
        self.conn.execute(
            "INSERT INTO customers VALUES(?,?,?,?,?,?,?)",
            (self.cust_id, self.tenant_a, "Ramesh Kumar", "9876543210", 100.0, now_ts, now_ts),
        )
        self.conn.commit()

    def tearDown(self):
        os.environ.pop("MODEL_PROVIDER", None)
        os.environ.pop("DISABLE_LIVE_N8N_DISPATCH", None)
        self.conn.execute("DELETE FROM audit_log WHERE business_id IN (?, ?)", (self.tenant_a, self.tenant_b))
        self.conn.execute("DELETE FROM sandbox_audit_events WHERE tenant_id IN (?, ?)", (self.tenant_a, self.tenant_b))
        self.conn.execute("DELETE FROM sandbox_approvals WHERE tenant_id IN (?, ?)", (self.tenant_a, self.tenant_b))
        self.conn.execute("DELETE FROM ledger_entries WHERE business_id IN (?, ?)", (self.tenant_a, self.tenant_b))
        self.conn.execute("DELETE FROM proposals WHERE business_id IN (?, ?)", (self.tenant_a, self.tenant_b))
        self.conn.execute("DELETE FROM customers WHERE business_id IN (?, ?)", (self.tenant_a, self.tenant_b))
        self.conn.execute("DELETE FROM auth_tokens WHERE business_id IN (?, ?)", (self.tenant_a, self.tenant_b))
        self.conn.execute("DELETE FROM users WHERE business_id IN (?, ?)", (self.tenant_a, self.tenant_b))
        self.conn.execute("DELETE FROM businesses WHERE id IN (?, ?)", (self.tenant_a, self.tenant_b))
        self.conn.commit()
        self.conn.close()

    def test_01_gateway_runs_groq_llama_33_70b_and_returns_valid_schema(self):
        fake_client = _FakeGroqClient(
            lambda model, messages: json.dumps({
                "summary": "Groq inventory analysis complete",
                "action_type": "RECOMMENDATION_ONLY",
                "confidence_score": 0.96,
            })
        )
        groq_model = GroqModel(api_key="test-key", model_name="llama-3.3-70b-versatile", client=fake_client)

        with patch.dict(os.environ, {"MODEL_PROVIDER": "groq"}), \
             patch("sandbox.api.get_model", return_value=groq_model):
            resp = self.client.post(
                "/v1/agents/run",
                json={
                    "agent": "inventory",
                    "question": "Check slow moving atta stock",
                    "tenant_id": self.tenant_a,
                    "role": "delivery_lead",
                },
                headers={"Authorization": f"Bearer {self.tokens['delivery_lead_a']}"},
            )

        self.assertEqual(resp.status_code, 200)
        data = resp.json()
        self.assertEqual(data["status"], "COMPLETED")
        self.assertEqual(data["recommendation"]["structured_payload"]["provider"], "groq")
        self.assertEqual(data["recommendation"]["structured_payload"]["model"], "llama-3.3-70b-versatile")
        self.assertEqual(len(fake_client.completions.calls), 1)
        self.assertEqual(fake_client.completions.calls[0]["model"], "llama-3.3-70b-versatile")

    def test_02_hinglish_khata_failing_regex_succeeds_via_groq_gateway_proposal(self):
        # Natural Hinglish phrasing that does NOT match the legacy regex patterns
        hinglish_msg = "Bhaiya Ramesh ne aaj subah teen sau pachas rupay ka saman bina paise liye le gaya"
        fake_client = _FakeGroqClient(
            lambda model, messages: json.dumps({
                "action": "record_ledger_entry",
                "customer_name": "Ramesh Kumar",
                "amount": 350,
                "entry_type": "debit",
                "summary": "Parsed Hinglish khata debit for Ramesh Kumar",
            })
        )
        groq_model = GroqModel(api_key="test-key", client=fake_client)

        with patch.dict(os.environ, {"MODEL_PROVIDER": "groq"}), \
             patch("superintelligence.get_model", return_value=groq_model):
            res = SharedAIBrain.process_command(
                self.conn,
                self.tenant_a,
                "user_fin_1",
                hinglish_msg,
                role="finance",
            )
            self.conn.commit()

        self.assertEqual(res["type"], "proposal_created")
        self.assertTrue(res["requires_approval"])
        self.assertEqual(res["parsed_via"], "groq_gateway")
        self.assertEqual(res["proposal"]["customer_name"], "Ramesh Kumar")
        self.assertEqual(res["proposal"]["amount"], 350.0)

        # Verify proposal is pending_approval in DB and ledger was NOT mutated yet
        prop = self.conn.execute("SELECT status FROM proposals WHERE id=?", (res["proposal_id"],)).fetchone()
        self.assertEqual(prop["status"], "pending_approval")
        bal = self.conn.execute("SELECT current_balance FROM customers WHERE id=?", (self.cust_id,)).fetchone()["current_balance"]
        self.assertEqual(bal, 100.0)

    def test_03_finance_and_super_admin_approval_commits_stores_feedback_and_signs_n8n(self):
        res = SharedAIBrain.process_command(
            self.conn, self.tenant_a, "user_fin_1", "Ramesh ki 250 udhaari likho", role="finance"
        )
        proposal_id = res["proposal_id"]

        finance_ctx = AuthContext(user_id="user_ca_1", business_id=self.tenant_a, role="finance")
        approved = ProposalEngine.approve(self.conn, proposal_id, finance_ctx)
        self.conn.commit()

        self.assertTrue(approved["success"])
        self.assertEqual(approved["status"], "approved")
        self.assertEqual(approved["execution_result"]["current_balance"], 350.0)
        self.assertIn("feedback_id", approved)
        self.assertTrue(approved["n8n_dispatch"]["signature"].startswith("sha256="))
        self.assertEqual(approved["n8n_dispatch"]["event_type"], "LEDGER_PROPOSAL_APPROVED")

        # Verify feedback stored for tenant_a
        stored = feedback_store.query_feedback(self.tenant_a, role="finance", categories=["hinglish_khata"])
        self.assertEqual(len(stored), 1)
        self.assertIn("Ramesh Kumar", stored[0]["correction_text"])

    def test_04_unauthorized_roles_denied_403_with_audit_record(self):
        res = SharedAIBrain.process_command(
            self.conn, self.tenant_a, "user_fin_1", "Ramesh ki 500 udhaari likho", role="finance"
        )
        proposal_id = res["proposal_id"]

        for forbidden_role in ("sales_rep", "delivery_lead", "client", "system", "bot"):
            ctx = AuthContext(user_id=f"u_{forbidden_role}", business_id=self.tenant_a, role=forbidden_role)
            with self.assertRaises(SecurityPolicyException) as err:
                ProposalEngine.approve(self.conn, proposal_id, ctx)
            self.assertEqual(err.exception.code, 403)

        # Verify immutable audit records written for every denied attempt
        rows = self.conn.execute(
            "SELECT * FROM audit_log WHERE business_id=? AND action='proposal.approval_denied'",
            (self.tenant_a,),
        ).fetchall()
        self.assertEqual(len(rows), 5)

        # Verify balance was NEVER mutated
        bal = self.conn.execute("SELECT current_balance FROM customers WHERE id=?", (self.cust_id,)).fetchone()["current_balance"]
        self.assertEqual(bal, 100.0)

    def test_05_feedback_injected_for_same_tenant_without_cross_tenant_or_role_leakage(self):
        # Record verified Hinglish khata correction and MRR variance for tenant_a
        feedback_store.record_feedback(
            tenant_id=self.tenant_a,
            category="hinglish_khata",
            input_text="Ramesh 350 baaki",
            correction_text="customer=Ramesh Kumar, entry_type=debit, amount=350",
            created_by="ca_1",
            created_role="finance",
        )
        feedback_store.record_feedback(
            tenant_id=self.tenant_a,
            category="mrr_variance",
            input_text="Q4 MRR forecast",
            correction_text="Variance +8.4% driven by festival restocking",
            created_by="founder_1",
            created_role="super_admin",
        )

        # 1. Same tenant + super_admin receives both feedback records in Groq prompt
        captured_prompts = []
        fake_client = _FakeGroqClient(
            lambda model, messages: (captured_prompts.append(messages[-1]["content"]), json.dumps({"summary": "Forecast ready"}))[1]
        )
        groq_model = GroqModel(api_key="test-key", client=fake_client)

        with patch.dict(os.environ, {"MODEL_PROVIDER": "groq"}), \
             patch("sandbox.api.get_model", return_value=groq_model):
            r_same = self.client.post(
                "/v1/agents/run",
                json={
                    "agent": "pricing",
                    "question": "Compute MRR forecast with prior variance",
                    "tenant_id": self.tenant_a,
                    "role": "super_admin",
                },
                headers={"Authorization": f"Bearer {self.tokens['super_admin_a']}"},
            )
            self.assertEqual(r_same.status_code, 200)
            self.assertEqual(r_same.json()["recommendation"]["structured_payload"]["feedback_count"], 2)
            self.assertIn("Ramesh Kumar", captured_prompts[-1])
            self.assertIn("Variance +8.4%", captured_prompts[-1])

            # 2. Different tenant (tenant_b) + super_admin must NOT receive tenant_a records
            r_other_tenant = self.client.post(
                "/v1/agents/run",
                json={
                    "agent": "pricing",
                    "question": "Compute MRR forecast",
                    "tenant_id": self.tenant_b,
                    "role": "super_admin",
                },
                headers={"Authorization": f"Bearer {self.tokens['super_admin_b']}"},
            )
            self.assertEqual(r_other_tenant.status_code, 200)
            self.assertEqual(r_other_tenant.json()["recommendation"]["structured_payload"]["feedback_count"], 0)
            self.assertNotIn("Ramesh Kumar", captured_prompts[-1])
            self.assertNotIn("Variance +8.4%", captured_prompts[-1])

            # 3. Same tenant + sales_rep must NOT receive financial ledger/MRR feedback
            r_sales = self.client.post(
                "/v1/agents/run",
                json={
                    "agent": "marketing",
                    "question": "Draft festival WhatsApp campaign",
                    "tenant_id": self.tenant_a,
                    "role": "sales_rep",
                },
                headers={"Authorization": f"Bearer {self.tokens['sales_rep_a']}"},
            )
            self.assertEqual(r_sales.status_code, 200)
            self.assertEqual(r_sales.json()["recommendation"]["structured_payload"]["feedback_count"], 0)
            self.assertNotIn("Ramesh Kumar", captured_prompts[-1])
            self.assertNotIn("Variance +8.4%", captured_prompts[-1])

            # 4. sales_rep attempting credit_recovery (ledger) is blocked with HTTP 403
            r_denied = self.client.post(
                "/v1/agents/run",
                json={
                    "agent": "credit_recovery",
                    "question": "Read udhaar ledger",
                    "tenant_id": self.tenant_a,
                    "role": "sales_rep",
                },
                headers={"Authorization": f"Bearer {self.tokens['sales_rep_a']}"},
            )
            self.assertEqual(r_denied.status_code, 403)


if __name__ == "__main__":
    unittest.main()
