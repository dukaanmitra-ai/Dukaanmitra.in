"""
Integration & unit tests for:
- Free-tier default in get_or_create_subscription
- SQLite WAL mode
- Idempotent Razorpay payment persistence keyed by razorpay_payment_id
- Cross-tenant MRR summary, forecast, and ops health with 5-tier RBAC
- Daily MRR rollup cron endpoint with CRON_SECRET auth & HMAC-signed n8n webhook
- Pending actions approval workflow for manual overrides & refunds
"""

import asyncio
import hashlib
import hmac
import json
import os
import sqlite3
import sys
import unittest
import uuid
from datetime import datetime, timedelta, timezone
from unittest.mock import MagicMock, patch

AI_SERVICES_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, AI_SERVICES_DIR)

import app as ai_app
from core_brain import (
    TIER_PLANS,
    get_or_create_subscription,
    init_core_brain_db,
)

TEST_DB = os.path.join(AI_SERVICES_DIR, "test_mrr_rollups.db")


class _SimpleASGIResponse:
    def __init__(self, status_code: int, body: bytes):
        self.status_code = status_code
        self.body = body

    @property
    def text(self) -> str:
        return self.body.decode("utf-8", errors="replace")

    def json(self):
        return json.loads(self.text)


class _SimpleASGIClient:
    """Zero-dependency ASGI client for testing FastAPI apps without httpx."""

    def __init__(self, asgi_app):
        self.asgi_app = asgi_app

    def request(self, method: str, path: str, json_body=None, headers=None) -> _SimpleASGIResponse:
        raw_body = b""
        hdrs = {}
        if headers:
            hdrs.update({k.lower(): v for k, v in headers.items()})
        if json_body is not None:
            raw_body = json.dumps(json_body).encode("utf-8")
            hdrs.setdefault("content-type", "application/json")
            hdrs["content-length"] = str(len(raw_body))

        scope = {
            "type": "http",
            "asgi": {"version": "3.0"},
            "http_version": "1.1",
            "method": method.upper(),
            "scheme": "http",
            "path": path,
            "raw_path": path.encode("utf-8"),
            "query_string": b"",
            "headers": [(k.encode("latin-1"), v.encode("latin-1")) for k, v in hdrs.items()],
            "client": ("127.0.0.1", 12345),
            "server": ("testserver", 80),
        }

        sent_body = False
        status_code = 500
        chunks = []

        async def receive():
            nonlocal sent_body
            if not sent_body:
                sent_body = True
                return {"type": "http.request", "body": raw_body, "more_body": False}
            return {"type": "http.disconnect"}

        async def send(message):
            nonlocal status_code
            if message["type"] == "http.response.start":
                status_code = message["status"]
            elif message["type"] == "http.response.body":
                chunks.append(message.get("body", b""))

        asyncio.run(self.asgi_app(scope, receive, send))
        return _SimpleASGIResponse(status_code, b"".join(chunks))

    def get(self, path: str, headers=None) -> _SimpleASGIResponse:
        return self.request("GET", path, headers=headers)

    def post(self, path: str, json=None, headers=None) -> _SimpleASGIResponse:
        return self.request("POST", path, json_body=json, headers=headers)


class TestMrrRollupsAndPayments(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls._orig_db = ai_app.DB_PATH
        cls._orig_env = {
            k: os.environ.get(k)
            for k in ("CRON_SECRET", "RAZORPAY_KEY_SECRET", "N8N_MRR_WEBHOOK_URL", "N8N_WEBHOOK_SECRET")
        }
        os.environ["CRON_SECRET"] = "test-cron-secret-123"
        os.environ["RAZORPAY_KEY_SECRET"] = "test-rzp-secret-456"
        os.environ["N8N_WEBHOOK_SECRET"] = "test-n8n-secret-789"
        os.environ.pop("N8N_MRR_WEBHOOK_URL", None)

        if os.path.exists(TEST_DB):
            os.remove(TEST_DB)
        ai_app.DB_PATH = TEST_DB
        ai_app.init_db()
        init_core_brain_db(TEST_DB)
        cls.client = _SimpleASGIClient(ai_app.app)

    @classmethod
    def tearDownClass(cls):
        ai_app.DB_PATH = cls._orig_db
        for k, v in cls._orig_env.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v
        for suffix in ("", "-wal", "-shm"):
            path = TEST_DB + suffix
            if os.path.exists(path):
                try:
                    os.remove(path)
                except OSError:
                    pass

    def _create_business(self, name: str) -> str:
        biz_id = f"biz_{uuid.uuid4().hex[:10]}"
        conn = sqlite3.connect(TEST_DB)
        with conn:
            conn.execute(
                "INSERT INTO businesses (id, name, kind, currency, created_at) VALUES(?,?,?,?,?)",
                (biz_id, name, "retail", "INR", datetime.now(timezone.utc).isoformat()),
            )
        conn.close()
        return biz_id

    def _sign_razorpay(self, order_id: str, payment_id: str) -> str:
        return hmac.new(
            os.environ["RAZORPAY_KEY_SECRET"].encode("utf-8"),
            f"{order_id}|{payment_id}".encode("utf-8"),
            hashlib.sha256,
        ).hexdigest()

    def test_01_wal_mode_and_default_free_tier(self):
        conn = sqlite3.connect(TEST_DB)
        conn.row_factory = sqlite3.Row
        journal_mode = str(conn.execute("PRAGMA journal_mode").fetchone()[0]).lower()
        self.assertEqual(journal_mode, "wal")

        biz_id = self._create_business("Free Starter Kirana")
        sub = get_or_create_subscription(conn, biz_id)
        conn.commit()
        conn.close()

        self.assertEqual(sub["plan_tier"], "free")
        self.assertEqual(sub["monthly_fee"], 0.0)
        self.assertEqual(sub["plan_details"], TIER_PLANS["free"])

    def test_02_idempotent_payment_verification_and_persistence(self):
        biz_id = self._create_business("Sharma Supermart")
        order_id = "order_test_001"
        payment_id = "pay_test_001"
        valid_sig = self._sign_razorpay(order_id, payment_id)

        # Invalid signature -> 401
        bad_res = self.client.post(
            "/api/v1/core-brain/payments/verify-and-persist",
            json={
                "business_id": biz_id,
                "plan_tier": "gold_599",
                "razorpay_order_id": order_id,
                "razorpay_payment_id": payment_id,
                "razorpay_signature": "invalid_signature",
            },
        )
        self.assertEqual(bad_res.status_code, 401)

        # Valid signature -> 200, creates payment and subscription
        res1 = self.client.post(
            "/api/v1/core-brain/payments/verify-and-persist",
            json={
                "business_id": biz_id,
                "plan_tier": "gold_599",
                "razorpay_order_id": order_id,
                "razorpay_payment_id": payment_id,
                "razorpay_signature": valid_sig,
                "amount_inr": 599.0,
            },
        )
        self.assertEqual(res1.status_code, 200, res1.text)
        data1 = res1.json()
        self.assertTrue(data1["success"])
        self.assertFalse(data1["idempotent_replay"])
        self.assertEqual(data1["subscription"]["plan_tier"], "gold_599")
        self.assertEqual(data1["subscription"]["monthly_fee"], 599.0)

        # Repeat same razorpay_payment_id -> 200, idempotent_replay=True, no duplicate rows
        res2 = self.client.post(
            "/api/v1/core-brain/payments/verify-and-persist",
            json={
                "business_id": biz_id,
                "plan_tier": "gold_599",
                "razorpay_order_id": order_id,
                "razorpay_payment_id": payment_id,
                "razorpay_signature": valid_sig,
                "amount_inr": 599.0,
            },
        )
        self.assertEqual(res2.status_code, 200)
        data2 = res2.json()
        self.assertTrue(data2["success"])
        self.assertTrue(data2["idempotent_replay"])
        self.assertEqual(data2["payment_id"], data1["payment_id"])

        conn = sqlite3.connect(TEST_DB)
        pay_count = conn.execute(
            "SELECT COUNT(*) FROM subscription_payments WHERE razorpay_payment_id=?",
            (payment_id,),
        ).fetchone()[0]
        sub_count = conn.execute(
            "SELECT COUNT(*) FROM shop_subscriptions WHERE business_id=?",
            (biz_id,),
        ).fetchone()[0]
        conn.close()
        self.assertEqual(pay_count, 1)
        self.assertEqual(sub_count, 1)

    def test_03_cross_tenant_mrr_summary_and_five_tier_rbac(self):
        # Add a Silver active subscription and an expired Gold subscription
        silver_biz = self._create_business("Gupta Kirana")
        expired_biz = self._create_business("Expired Store")

        sig = self._sign_razorpay("order_silver_1", "pay_silver_1")
        self.client.post(
            "/api/v1/core-brain/payments/verify-and-persist",
            json={
                "business_id": silver_biz,
                "plan_tier": "silver_299",
                "razorpay_order_id": "order_silver_1",
                "razorpay_payment_id": "pay_silver_1",
                "razorpay_signature": sig,
            },
        )

        # Insert an expired subscription that MUST be excluded from MRR
        past_ts = (datetime.now(timezone.utc) - timedelta(days=2)).isoformat()
        conn = sqlite3.connect(TEST_DB)
        with conn:
            conn.execute(
                """
                INSERT INTO shop_subscriptions (business_id, plan_tier, status, monthly_fee, features_json, expires_at, created_at)
                VALUES(?,?,?,?,?,?,?)
                """,
                (expired_biz, "gold_599", "active", 599.0, "[]", past_ts, past_ts),
            )
        conn.close()

        # Unauthenticated -> 401
        self.assertEqual(self.client.get("/api/v1/core-brain/mrr/summary").status_code, 401)

        # Restricted roles -> 403
        for denied_role in ("sales_rep", "delivery_lead", "client"):
            r = self.client.get(
                "/api/v1/core-brain/mrr/summary",
                headers={"X-User-Role": denied_role},
            )
            self.assertEqual(r.status_code, 403, f"Expected 403 for {denied_role}")

        # Allowed roles -> 200 with exact active non-expired MRR (599 + 299 = 898.0)
        for allowed_role in ("super_admin", "finance"):
            r = self.client.get(
                "/api/v1/core-brain/mrr/summary",
                headers={"X-User-Role": allowed_role},
            )
            self.assertEqual(r.status_code, 200, r.text)
            payload = r.json()
            self.assertEqual(payload["total_mrr_inr"], 898.0)
            self.assertEqual(payload["active_paid_subscriptions"], 2)
            self.assertEqual(payload["currency"], "INR")

        # Forecast & Ops Health & Optimization endpoints
        f_res = self.client.get(
            "/api/v1/core-brain/mrr/forecast",
            headers={"X-User-Role": "finance"},
        )
        self.assertEqual(f_res.status_code, 200)
        self.assertEqual(len(f_res.json()["predicted_revenue"]), 7)

        h_res = self.client.get(
            "/api/v1/core-brain/ops/health",
            headers={"X-User-Role": "super_admin"},
        )
        self.assertEqual(h_res.status_code, 200)
        self.assertEqual(h_res.json()["mrr_inr"], 898.0)

        o_res = self.client.post(
            "/api/v1/core-brain/ops/optimization",
            headers={"X-User-Role": "super_admin"},
            json={"query": "audit", "scope": "mrr"},
        )
        self.assertEqual(o_res.status_code, 200)
        self.assertIn("diagnosis", o_res.json())

    def test_04_daily_mrr_rollup_cron_auth_idempotency_and_signed_webhook(self):
        # Missing CRON_SECRET -> 401
        self.assertEqual(
            self.client.get("/api/v1/core-brain/cron/daily-mrr-rollup").status_code,
            401,
        )
        # Wrong CRON_SECRET -> 401
        self.assertEqual(
            self.client.get(
                "/api/v1/core-brain/cron/daily-mrr-rollup",
                headers={"Authorization": "Bearer wrong-secret"},
            ).status_code,
            401,
        )

        captured_req = {}

        def fake_httpx_post(url, content=b"", headers=None, timeout=5.0):
            captured_req["url"] = url
            captured_req["body"] = content
            headers = headers or {}
            captured_req["sig"] = headers.get("X-dukaanmitra-signature") or headers.get("X-DukaanMitra-Signature")
            mock_res = MagicMock()
            mock_res.status_code = 200
            mock_res.raise_for_status = MagicMock()
            return mock_res

        os.environ["N8N_MRR_WEBHOOK_URL"] = "https://n8n.example.com/webhook/mrr"
        try:
            with patch("core_brain.httpx.post", side_effect=fake_httpx_post):
                r1 = self.client.get(
                    "/api/v1/core-brain/cron/daily-mrr-rollup",
                    headers={"Authorization": "Bearer test-cron-secret-123"},
                )
            self.assertEqual(r1.status_code, 200, r1.text)
            body1 = r1.json()
            self.assertFalse(body1["idempotent_replay"])
            self.assertEqual(body1["snapshot"]["total_mrr_inr"], 898.0)
            self.assertTrue(body1["snapshot"]["webhook_dispatched"])

            # Verify HMAC-SHA256 webhook signature
            expected_sig = "sha256=" + hmac.new(
                b"test-n8n-secret-789", captured_req["body"], hashlib.sha256
            ).hexdigest()
            self.assertEqual(captured_req["sig"], expected_sig)
            webhook_json = json.loads(captured_req["body"].decode("utf-8"))
            self.assertEqual(webhook_json["event"], "daily_mrr_rollup")
            self.assertEqual(webhook_json["total_mrr_inr"], 898.0)

            # Second call on the same UTC date -> idempotent replay, no duplicate snapshot
            with patch("core_brain.httpx.post") as mock_post_2:
                r2 = self.client.get(
                    "/api/v1/core-brain/cron/daily-mrr-rollup",
                    headers={"Authorization": "Bearer test-cron-secret-123"},
                )
                mock_post_2.assert_not_called()
            self.assertEqual(r2.status_code, 200)
            self.assertTrue(r2.json()["idempotent_replay"])

            conn = sqlite3.connect(TEST_DB)
            snap_count = conn.execute("SELECT COUNT(*) FROM daily_mrr_snapshots").fetchone()[0]
            conn.close()
            self.assertEqual(snap_count, 1)
        finally:
            os.environ.pop("N8N_MRR_WEBHOOK_URL", None)

    def test_05_manual_override_requires_pending_action_and_super_admin_approval(self):
        biz_id = self._create_business("Manual Override Shop")

        # Finance requests a manual tier override -> 202 pending_actions
        req_res = self.client.post(
            f"/api/v1/core-brain/subscription/{biz_id}/manual-override",
            headers={"X-User-Role": "finance"},
            json={
                "action_type": "manual_tier_override",
                "target_tier": "growth_899",
                "reason": "Annual enterprise partner agreement",
            },
        )
        self.assertEqual(req_res.status_code, 202, req_res.text)
        action_id = req_res.json()["pending_action_id"]

        # Finance cannot self-approve -> 403
        deny_res = self.client.post(
            f"/api/v1/core-brain/pending-actions/{action_id}/approve",
            headers={"X-User-Role": "finance"},
            json={"approve": True},
        )
        self.assertEqual(deny_res.status_code, 403)

        # Super Admin approves -> 200 and subscription updates to growth_899
        approve_res = self.client.post(
            f"/api/v1/core-brain/pending-actions/{action_id}/approve",
            headers={"X-User-Role": "super_admin"},
            json={"approve": True},
        )
        self.assertEqual(approve_res.status_code, 200, approve_res.text)
        self.assertEqual(approve_res.json()["status"], "approved")
        self.assertEqual(approve_res.json()["details"]["new_tier"], "growth_899")

        # Verify subscription updated
        sub_res = self.client.get(f"/api/v1/core-brain/subscription/{biz_id}")
        self.assertEqual(sub_res.status_code, 200)
        self.assertEqual(sub_res.json()["plan_tier"], "growth_899")
        self.assertEqual(sub_res.json()["monthly_fee"], 899.0)


if __name__ == "__main__":
    unittest.main()
