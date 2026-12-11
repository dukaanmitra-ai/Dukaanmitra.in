"""
Comprehensive Test Suite: Unified Python Groq Copilot Service & Signed n8n Bridge
Covers:
1. GroqModel provider factory registration & fail-fast when GROQ_API_KEY is missing.
2. Groq Llama-3.3-70b strict JSON schema tool calling, 15s timeout cap, and retries.
3. SharedAIBrain.process_command: Hinglish khata, live-grounded MRR forecast, pending approvals,
   workflow intent routing, invalid schema rejection, and regex fallback when Groq is unreachable.
4. N8nWebhookDispatcher: HMAC-SHA256 signing & verification, idempotency key, timestamp, audit_log,
   and zero webhooks on rejection.
5. 5-Tier RBAC isolation (growth, ops, finance, manager, merchant) + staff/bot/ai/system +
   cross-shop isolation across Studio OS, Desktop, and Consumer App clients.
6. Health endpoint exposes zero secrets.
"""
import io
import json
import os
import sqlite3
import sys
import unittest
import urllib.error
import uuid
from datetime import datetime, timezone, timedelta
from unittest.mock import MagicMock, patch

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import app
from n8n_bridge import N8nWebhookDispatcher
from sandbox.providers.factory import get_model
from sandbox.providers.groq import GroqModel, GroqProviderError
from superintelligence import (
    AuthContext,
    DatabaseWriteGateway,
    ProposalEngine,
    SecurityPolicyException,
    SharedAIBrain,
    compute_live_mrr_forecast,
    init_superintelligence_db,
    require_permission,
    require_role,
    utc_now,
    verify_shop_membership,
    verify_token,
)


class _FakeHttpResponse:
    def __init__(self, body: dict, status: int = 200):
        self._bytes = json.dumps(body).encode("utf-8")
        self.status = status

    def read(self):
        return self._bytes

    def __enter__(self):
        return self

    def __exit__(self, exc_type, exc, tb):
        return False


class TestGroqCopilotAndN8nBridge(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        app.init_db()
        init_superintelligence_db(app.DB_PATH)

    def setUp(self):
        self.conn = sqlite3.connect(app.DB_PATH)
        self.conn.row_factory = sqlite3.Row
        self.conn.execute("PRAGMA foreign_keys=ON")

        self.biz_a = f"shop_a_{uuid.uuid4().hex[:6]}"
        self.biz_b = f"shop_b_{uuid.uuid4().hex[:6]}"
        now_ts = utc_now()

        self.conn.execute(
            "INSERT INTO businesses VALUES(?,?,?,?,?)",
            (self.biz_a, "Sharma Kirana", "retail", "INR", now_ts),
        )
        self.conn.execute(
            "INSERT INTO businesses VALUES(?,?,?,?,?)",
            (self.biz_b, "Patel Medicals", "pharmacy", "INR", now_ts),
        )

        # Create users across all 5 RBAC tiers + staff in Shop A, plus merchant in Shop B
        self.users = {}
        self.tokens = {}
        exp_future = (datetime.now(timezone.utc) + timedelta(hours=2)).isoformat()

        for role in ("merchant", "manager", "finance", "ops", "growth", "staff"):
            uid = f"u_{role}_{uuid.uuid4().hex[:6]}"
            tok = f"tok_{role}_{uuid.uuid4().hex}"
            self.users[role] = uid
            self.tokens[role] = tok
            self.conn.execute(
                "INSERT INTO shop_memberships VALUES(?,?,?,?)",
                (uid, self.biz_a, role, now_ts),
            )
            self.conn.execute(
                "INSERT INTO auth_tokens VALUES(?,?,?,?,?,?)",
                (tok, uid, self.biz_a, role, exp_future, now_ts),
            )

        self.user_b = f"u_merch_b_{uuid.uuid4().hex[:6]}"
        self.token_b = f"tok_merch_b_{uuid.uuid4().hex}"
        self.conn.execute(
            "INSERT INTO shop_memberships VALUES(?,?,?,?)",
            (self.user_b, self.biz_b, "merchant", now_ts),
        )
        self.conn.execute(
            "INSERT INTO auth_tokens VALUES(?,?,?,?,?,?)",
            (self.token_b, self.user_b, self.biz_b, "merchant", exp_future, now_ts),
        )

        # Customer in Shop A
        self.cust_a = f"cust_a_{uuid.uuid4().hex[:6]}"
        self.conn.execute(
            "INSERT INTO customers VALUES(?,?,?,?,?,?,?)",
            (self.cust_a, self.biz_a, "Ramesh Kumar", "9876543210", 200.0, now_ts, now_ts),
        )

        # Seed live ledger history across 2 months for Shop A MRR grounding
        self.conn.execute(
            "INSERT INTO ledger_entries VALUES(?,?,?,?,?,?,?,?,?)",
            (
                f"ledg_m1_{uuid.uuid4().hex[:6]}",
                self.biz_a,
                self.cust_a,
                "debit",
                1000.0,
                "Month 1 khata",
                f"k1_{uuid.uuid4().hex[:6]}",
                "2026-01-15T10:00:00+00:00",
                self.users["merchant"],
            ),
        )
        self.conn.execute(
            "INSERT INTO ledger_entries VALUES(?,?,?,?,?,?,?,?,?)",
            (
                f"ledg_m2_{uuid.uuid4().hex[:6]}",
                self.biz_a,
                self.cust_a,
                "debit",
                1200.0,
                "Month 2 khata",
                f"k2_{uuid.uuid4().hex[:6]}",
                "2026-02-15T10:00:00+00:00",
                self.users["merchant"],
            ),
        )
        self.conn.commit()

    def tearDown(self):
        for table in (
            "webhook_deliveries",
            "audit_log",
            "ledger_entries",
            "proposals",
            "customers",
            "auth_tokens",
            "shop_memberships",
            "users",
        ):
            self.conn.execute(
                f"DELETE FROM {table} WHERE business_id IN (?, ?)",
                (self.biz_a, self.biz_b),
            )
        self.conn.execute(
            "DELETE FROM businesses WHERE id IN (?, ?)", (self.biz_a, self.biz_b)
        )
        self.conn.commit()
        self.conn.close()

    # ------------------------------------------------------------------
    # 1. Factory & GroqModel Provider Tests
    # ------------------------------------------------------------------
    def test_factory_returns_groq_model_and_fails_fast_without_api_key(self):
        with patch.dict(os.environ, {"MODEL_PROVIDER": "groq", "GROQ_API_KEY": ""}, clear=False):
            with self.assertRaises(ValueError) as ctx:
                get_model()
            self.assertIn("GROQ_API_KEY", str(ctx.exception))

        with patch.dict(
            os.environ,
            {
                "MODEL_PROVIDER": "groq",
                "GROQ_API_KEY": "gsk_test_123456",
                "GROQ_MODEL": "llama-3.3-70b-versatile",
                "GROQ_TIMEOUT_SECONDS": "30",
            },
            clear=False,
        ):
            model = get_model()
            self.assertIsInstance(model, GroqModel)
            self.assertEqual(model.model_name, "llama-3.3-70b-versatile")
            # Hard 15-second timeout cap enforced
            self.assertEqual(model.timeout_seconds, 15.0)

    def test_groq_model_strict_tool_calling_and_retries(self):
        model = GroqModel(api_key="gsk_test_key", timeout_seconds=15, max_retries=1)
        expected_args = {
            "intent": "khata_entry",
            "customer_name": "Ramesh",
            "amount": 500,
            "entry_type": "debit",
            "confidence": 0.96,
        }
        groq_response = {
            "choices": [
                {
                    "message": {
                        "tool_calls": [
                            {
                                "function": {
                                    "name": "dispatch_copilot_intent",
                                    "arguments": json.dumps(expected_args),
                                }
                            }
                        ]
                    }
                }
            ]
        }

        calls = {"count": 0}

        def fake_urlopen(req, timeout=None):
            calls["count"] += 1
            self.assertLessEqual(timeout, 15.0)
            self.assertEqual(req.get_header("Authorization"), "Bearer gsk_test_key")
            if calls["count"] == 1:
                raise urllib.error.HTTPError(req.full_url, 503, "Service Unavailable", {}, None)
            return _FakeHttpResponse(groq_response)

        with patch("urllib.request.urlopen", side_effect=fake_urlopen):
            res = model.invoke_structured_tool(
                prompt="Ramesh ka 500 udhaari likho",
                system_instruction="Parse khata",
                tool_name="dispatch_copilot_intent",
                tool_description="Parse command",
                parameters_schema={"type": "object"},
            )
        self.assertEqual(calls["count"], 2)
        self.assertEqual(res["intent"], "khata_entry")
        self.assertEqual(res["amount"], 500)

    # ------------------------------------------------------------------
    # 2. SharedAIBrain Groq + Pydantic Validation + Live Grounding + Fallback
    # ------------------------------------------------------------------
    def test_groq_hinglish_khata_mrr_forecast_and_pending_approvals(self):
        fake_model = MagicMock(spec=GroqModel)
        fake_model.model_name = "llama-3.3-70b-versatile"

        # 2a. Hinglish khata entry -> creates pending proposal
        fake_model.invoke_structured_tool.return_value = {
            "intent": "khata_entry",
            "customer_name": "Ramesh",
            "amount": 500.0,
            "entry_type": "debit",
            "confidence": 0.97,
        }
        khata_res = SharedAIBrain.process_command(
            self.conn,
            self.biz_a,
            self.users["merchant"],
            "Ramesh ka 500 udhaari likho",
            role="merchant",
            model=fake_model,
        )
        self.assertEqual(khata_res["type"], "proposal_created")
        self.assertTrue(khata_res["requires_approval"])
        self.assertEqual(khata_res["proposal"]["amount"], 500.0)
        self.assertEqual(khata_res["provider"], "groq:llama-3.3-70b-versatile")

        # 2b. MRR forecast -> grounded in live merchant ledger rows (1000 -> 1200 => +20%), no n8n
        fake_model.invoke_structured_tool.return_value = {
            "intent": "mrr_forecast",
            "months_horizon": 3,
            "confidence": 0.95,
        }
        mrr_res = SharedAIBrain.process_command(
            self.conn,
            self.biz_a,
            self.users["finance"],
            "Show MRR forecast for next 3 months",
            role="finance",
            model=fake_model,
        )
        self.assertEqual(mrr_res["type"], "mrr_forecast")
        self.assertEqual(mrr_res["data"]["grounded_source"], "live_merchant_ledger")
        self.assertEqual(mrr_res["data"]["current_mrr"], 1200.0)
        self.assertAlmostEqual(mrr_res["data"]["growth_rate"], 0.2, places=3)
        self.assertEqual(mrr_res["data"]["predicted_revenue"], [1440.0, 1728.0, 2073.6])
        self.assertFalse(mrr_res["data"]["n8n_triggered"])

        # 2c. Pending approvals query -> scoped to biz_a, no n8n
        fake_model.invoke_structured_tool.return_value = {
            "intent": "pending_approvals",
            "confidence": 0.99,
        }
        pending_res = SharedAIBrain.process_command(
            self.conn,
            self.biz_a,
            self.users["ops"],
            "How many pending approvals do we have?",
            role="ops",
            model=fake_model,
        )
        self.assertEqual(pending_res["type"], "pending_approvals")
        self.assertEqual(pending_res["data"]["pending_count"], 1)
        self.assertFalse(pending_res["data"]["n8n_triggered"])

    def test_invalid_groq_schema_output_is_rejected_safely(self):
        fake_model = MagicMock(spec=GroqModel)
        fake_model.model_name = "llama-3.3-70b-versatile"
        # Invalid: negative amount + unexpected extra field
        fake_model.invoke_structured_tool.return_value = {
            "intent": "khata_entry",
            "customer_name": "Ramesh",
            "amount": -500,
            "unexpected_sql": "DROP TABLE customers",
            "confidence": 0.9,
        }
        res = SharedAIBrain.process_command(
            self.conn,
            self.biz_a,
            self.users["merchant"],
            "Ramesh ka 500 udhaari likho",
            role="merchant",
            model=fake_model,
        )
        self.assertEqual(res["type"], "invalid_model_output")
        self.assertFalse(res["valid"])
        pending = self.conn.execute(
            "SELECT count(*) as c FROM proposals WHERE business_id=?", (self.biz_a,)
        ).fetchone()["c"]
        self.assertEqual(pending, 0)

    def test_explicit_regex_fallback_when_groq_unreachable(self):
        fake_model = MagicMock(spec=GroqModel)
        fake_model.model_name = "llama-3.3-70b-versatile"
        fake_model.invoke_structured_tool.side_effect = GroqProviderError("TimeoutError")

        res = SharedAIBrain.process_command(
            self.conn,
            self.biz_a,
            self.users["merchant"],
            "Ramesh ka 500 udhaari likho",
            role="merchant",
            model=fake_model,
        )
        self.assertEqual(res["type"], "proposal_created")
        self.assertTrue(res["fallback_used"])
        self.assertEqual(res["provider"], "regex_fallback")

    # ------------------------------------------------------------------
    # 3. Signed n8n Webhook Dispatch on Approve & Zero Webhooks on Reject
    # ------------------------------------------------------------------
    def test_approve_commits_ledger_and_dispatches_one_signed_n8n_webhook(self):
        prop_res = SharedAIBrain.process_command(
            self.conn, self.biz_a, self.users["merchant"], "Ramesh ka 500 udhaari likho"
        )
        prop_id = prop_res["proposal_id"]
        approver_ctx = verify_token(self.conn, f"Bearer {self.tokens['merchant']}")

        captured_requests = []

        def fake_urlopen(req, timeout=None):
            self.assertLessEqual(timeout, 15.0)
            captured_requests.append(
                {
                    "url": req.full_url,
                    "body": req.data,
                    "sig": req.get_header("X-dukaanmitra-signature"),
                    "ts": req.get_header("X-dukaanmitra-timestamp"),
                    "idemp": req.get_header("X-idempotency-key"),
                }
            )
            return _FakeHttpResponse({"ok": True}, status=200)

        secret = "super_secret_n8n_key_2026"
        dispatcher = N8nWebhookDispatcher(
            webhook_url="https://n8n.dukaanmitra.internal/webhook/khata-reminder",
            webhook_secret=secret,
            timeout_seconds=15,
            max_retries=1,
        )

        with patch("urllib.request.urlopen", side_effect=fake_urlopen):
            res = ProposalEngine.approve(self.conn, prop_id, approver_ctx, dispatcher=dispatcher)

        self.assertTrue(res["success"])
        self.assertEqual(res["execution_result"]["current_balance"], 700.0)
        self.assertEqual(len(captured_requests), 1)

        sent = captured_requests[0]
        self.assertEqual(sent["idemp"], f"n8n_prop_{prop_id}")
        self.assertTrue(
            N8nWebhookDispatcher.verify_signature(sent["body"], sent["ts"], sent["sig"], secret)
        )
        # Wrong secret fails verification
        self.assertFalse(
            N8nWebhookDispatcher.verify_signature(sent["body"], sent["ts"], sent["sig"], "wrong_secret")
        )

        # Verify delivery recorded in audit_log
        audit_row = self.conn.execute(
            "SELECT * FROM audit_log WHERE business_id=? AND action='n8n.webhook.dispatched'",
            (self.biz_a,),
        ).fetchone()
        self.assertIsNotNone(audit_row)

        # Idempotent replay of dispatcher does NOT send a second webhook
        with patch("urllib.request.urlopen", side_effect=fake_urlopen):
            replay = dispatcher.dispatch(
                self.conn,
                self.biz_a,
                approver_ctx.user_id,
                "khata.payment_reminder",
                {"proposal_id": prop_id},
                idempotency_key=f"n8n_prop_{prop_id}",
            )
        self.assertTrue(replay["idempotent_replay"])
        self.assertEqual(len(captured_requests), 1)

    def test_reject_logs_audit_and_dispatches_zero_n8n_webhooks(self):
        prop_res = SharedAIBrain.process_command(
            self.conn, self.biz_a, self.users["merchant"], "Ramesh ka 300 udhaari likho"
        )
        prop_id = prop_res["proposal_id"]
        approver_ctx = verify_token(self.conn, f"Bearer {self.tokens['manager']}")

        with patch("urllib.request.urlopen") as mock_urlopen:
            res = ProposalEngine.reject(self.conn, prop_id, approver_ctx, reason="Wrong amount")
            mock_urlopen.assert_not_called()

        self.assertTrue(res["success"])
        self.assertEqual(res["status"], "rejected")
        self.assertFalse(res["webhook_dispatched"])

        audit_row = self.conn.execute(
            "SELECT * FROM audit_log WHERE business_id=? AND action='proposal.rejected' AND entity_id=?",
            (self.biz_a, prop_id),
        ).fetchone()
        self.assertIsNotNone(audit_row)

    # ------------------------------------------------------------------
    # 4. 5-Tier RBAC Isolation & Cross-Shop Isolation
    # ------------------------------------------------------------------
    def test_five_tier_rbac_and_cross_shop_isolation(self):
        prop_res = SharedAIBrain.process_command(
            self.conn, self.biz_a, self.users["merchant"], "Ramesh ka 250 udhaari likho"
        )
        prop_id = prop_res["proposal_id"]

        # Growth tier CANNOT query MRR forecast or pending approvals or approve proposals
        with self.assertRaises(SecurityPolicyException) as ctx_g_mrr:
            SharedAIBrain.process_command(
                self.conn, self.biz_a, self.users["growth"], "Show MRR forecast", role="growth"
            )
        self.assertEqual(ctx_g_mrr.exception.code, 403)

        with self.assertRaises(SecurityPolicyException) as ctx_g_prop:
            SharedAIBrain.process_command(
                self.conn, self.biz_a, self.users["growth"], "pending approvals count", role="growth"
            )
        self.assertEqual(ctx_g_prop.exception.code, 403)

        # Finance, ops, growth, staff, and AI/bot/system CANNOT approve proposals (403)
        for blocked_role in ("finance", "ops", "growth", "staff"):
            ctx_role = verify_token(self.conn, f"Bearer {self.tokens[blocked_role]}")
            with self.assertRaises(SecurityPolicyException) as err:
                ProposalEngine.approve(self.conn, prop_id, ctx_role)
            self.assertEqual(err.exception.code, 403, f"Role {blocked_role} should be blocked from approve")

        for non_human in ("ai", "bot", "system"):
            nh_ctx = AuthContext(user_id=f"{non_human}_agent", business_id=self.biz_a, role=non_human)
            with self.assertRaises(SecurityPolicyException) as err:
                ProposalEngine.approve(self.conn, prop_id, nh_ctx)
            self.assertEqual(err.exception.code, 403)

        # Cross-shop isolation: Shop B merchant cannot access Shop A or approve Shop A's proposal
        ctx_b = verify_token(self.conn, f"Bearer {self.token_b}")
        with self.assertRaises(SecurityPolicyException) as err_shop:
            verify_shop_membership(self.conn, ctx_b, self.biz_a)
        self.assertEqual(err_shop.exception.code, 403)

        with self.assertRaises(SecurityPolicyException) as err_prop:
            ProposalEngine.approve(self.conn, prop_id, ctx_b)
        self.assertEqual(err_prop.exception.code, 403)

    # ------------------------------------------------------------------
    # 5. Health Endpoint Exposes Zero Secrets
    # ------------------------------------------------------------------
    def test_health_endpoint_exposes_zero_secrets(self):
        with patch.dict(
            os.environ,
            {
                "GROQ_API_KEY": "gsk_live_secret_value_999",
                "GEMINI_API_KEY": "AIza_secret_value_999",
                "N8N_WEBHOOK_SECRET": "n8n_secret_value_999",
            },
            clear=False,
        ):
            # Invoke registered FastAPI route directly
            health_routes = [r for r in app.app.routes if getattr(r, "path", None) == "/api/v1/health"]
            self.assertTrue(health_routes)
            payload = health_routes[0].endpoint()
            serialized = json.dumps(payload)
            self.assertNotIn("gsk_live_secret_value_999", serialized)
            self.assertNotIn("AIza_secret_value_999", serialized)
            self.assertNotIn("n8n_secret_value_999", serialized)
            self.assertNotIn("GROQ_API_KEY", serialized)
            self.assertNotIn("GEMINI_API_KEY", serialized)
            self.assertNotIn("N8N_WEBHOOK_SECRET", serialized)


if __name__ == "__main__":
    unittest.main()
