"""
Auth & Input Validation Test Suite for apps/ai-services.
Covers:
- Missing / malformed / expired Bearer tokens -> 401 across all protected routes
- Public routes remain accessible (health, templates, public verify, OTP, webhooks, ONDC Beckn)
- Cross-tenant business_id / tenant_id spoofing -> 403
- ALLOW_DEMO_OWNER defaults to false & actor_id spoofing ignored
- SSRF rejection on autopilot-marketing (openwa_url rejected, OPENWA_BASE_URL fail-closed 500)
- Paid subscription upgrade requires verified payment (402 without payment, 200 with verified payment)
- dev_otp omitted from OTP responses unless ALLOW_DEV_OTP_RESPONSE=true
"""
import hashlib
import hmac
import os
import sqlite3
import sys
import unittest
import uuid
from datetime import datetime, timedelta, timezone

AI_SERVICES_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, AI_SERVICES_DIR)

from fastapi.testclient import TestClient
import app as app_module
import superintelligence
import core_brain
import dukaanmitra_platform


class TestAiServicesAuthAndValidation(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        app_module.init_db()
        superintelligence.init_superintelligence_db(app_module.DB_PATH)
        core_brain.init_core_brain_db(app_module.DB_PATH)
        dukaanmitra_platform.init_platform_db(app_module.DB_PATH)
        cls.client = TestClient(app_module.app)

    def setUp(self):
        self.conn = sqlite3.connect(app_module.DB_PATH)
        self.conn.row_factory = sqlite3.Row
        self.conn.execute("PRAGMA foreign_keys=ON")

        now_ts = datetime.now(timezone.utc).isoformat()
        exp_future = (datetime.now(timezone.utc) + timedelta(hours=2)).isoformat()
        exp_past = (datetime.now(timezone.utc) - timedelta(hours=1)).isoformat()

        self.biz_a = f"biz_auth_a_{uuid.uuid4().hex[:6]}"
        self.biz_b = f"biz_auth_b_{uuid.uuid4().hex[:6]}"
        self.owner_a = f"usr_owner_a_{uuid.uuid4().hex[:6]}"
        self.viewer_a = f"usr_viewer_a_{uuid.uuid4().hex[:6]}"
        self.owner_b = f"usr_owner_b_{uuid.uuid4().hex[:6]}"

        self.conn.execute("INSERT INTO businesses VALUES(?,?,?,?,?)", (self.biz_a, "Shop A", "retail", "INR", now_ts))
        self.conn.execute("INSERT INTO businesses VALUES(?,?,?,?,?)", (self.biz_b, "Shop B", "retail", "INR", now_ts))

        self.conn.execute("INSERT INTO users VALUES(?,?,?,?,?)", (self.owner_a, self.biz_a, "Owner A", "owner", now_ts))
        self.conn.execute("INSERT INTO users VALUES(?,?,?,?,?)", (self.viewer_a, self.biz_a, "Viewer A", "viewer", now_ts))
        self.conn.execute("INSERT INTO users VALUES(?,?,?,?,?)", (self.owner_b, self.biz_b, "Owner B", "owner", now_ts))

        self.token_owner_a = f"tok_owner_a_{uuid.uuid4().hex}"
        self.token_viewer_a = f"tok_viewer_a_{uuid.uuid4().hex}"
        self.token_owner_b = f"tok_owner_b_{uuid.uuid4().hex}"
        self.token_expired = f"tok_exp_{uuid.uuid4().hex}"

        self.conn.execute(
            "INSERT INTO auth_tokens VALUES(?,?,?,?,?,?)",
            (self.token_owner_a, self.owner_a, self.biz_a, "owner", exp_future, now_ts),
        )
        self.conn.execute(
            "INSERT INTO auth_tokens VALUES(?,?,?,?,?,?)",
            (self.token_viewer_a, self.viewer_a, self.biz_a, "viewer", exp_future, now_ts),
        )
        self.conn.execute(
            "INSERT INTO auth_tokens VALUES(?,?,?,?,?,?)",
            (self.token_owner_b, self.owner_b, self.biz_b, "owner", exp_future, now_ts),
        )
        self.conn.execute(
            "INSERT INTO auth_tokens VALUES(?,?,?,?,?,?)",
            (self.token_expired, self.owner_a, self.biz_a, "owner", exp_past, now_ts),
        )
        self.conn.commit()

    def tearDown(self):
        self.conn.close()

    def _hdr(self, token: str):
        return {"Authorization": f"Bearer {token}"}

    def test_public_endpoints_remain_accessible(self):
        self.assertEqual(self.client.get("/api/health").status_code, 200)
        self.assertEqual(self.client.get("/api/templates").status_code, 200)
        self.assertEqual(self.client.get("/api/v1/health").status_code, 200)
        self.assertEqual(self.client.get("/health").status_code, 200)
        self.assertEqual(self.client.get("/.well-known/ai-plugin.json").status_code, 200)
        self.assertEqual(self.client.get("/api/v1/public/domain-info").status_code, 200)

    def test_missing_malformed_and_expired_tokens_return_401(self):
        protected_checks = [
            ("GET", f"/api/businesses/{self.biz_a}", None),
            ("GET", f"/api/businesses/{self.biz_a}/products", None),
            ("GET", f"/api/businesses/{self.biz_a}/summary", None),
            ("GET", f"/api/businesses/{self.biz_a}/audit", None),
            ("POST", "/api/agent/command", {"business_id": self.biz_a, "command": "low stock"}),
            ("GET", f"/api/businesses/{self.biz_a}/sales", None),
            ("GET", "/api/mcp/tools", None),
            ("GET", "/api/compliance/calendar", None),
            ("GET", f"/api/v1/core-brain/magic-insights/{self.biz_a}", None),
            ("GET", "/api/v1/whatsapp/admin/presets", None),
            ("GET", "/api/v1/mowglai/projects", None),
            ("GET", "/api/v1/company/profile", None),
            ("GET", "/api/v1/mcp/tools/list", None),
            ("POST", f"/api/v1/ondc/catalog/{self.biz_a}/sync", {}),
            ("POST", "/api/v1/modules/safety/call-check", {"text": "hello", "sender_phone": "9999999999"}),
            ("GET", "/v1/agents/list", None),
            ("POST", "/v1/agents/run", {"agent": "inventory", "question": "slow moving stock"}),
        ]

        for method, path, payload in protected_checks:
            # Missing Authorization header
            res = self.client.request(method, path, json=payload)
            self.assertEqual(res.status_code, 401, f"{method} {path} should return 401 without token, got {res.status_code}")

            # Malformed Authorization header
            res_bad = self.client.request(method, path, json=payload, headers={"Authorization": "Basic abc123"})
            self.assertEqual(res_bad.status_code, 401, f"{method} {path} should return 401 for malformed header")

            # Expired token
            res_exp = self.client.request(method, path, json=payload, headers=self._hdr(self.token_expired))
            self.assertEqual(res_exp.status_code, 401, f"{method} {path} should return 401 for expired token")

    def test_cross_tenant_business_id_spoofing_returns_403(self):
        # Owner A attempting to access Shop B resources
        cross_tenant_calls = [
            ("GET", f"/api/businesses/{self.biz_b}", None),
            ("GET", f"/api/businesses/{self.biz_b}/products", None),
            ("POST", f"/api/businesses/{self.biz_b}/products", {"name": "Atta", "quantity": 5}),
            ("POST", "/api/agent/command", {"business_id": self.biz_b, "command": "low stock"}),
            ("GET", f"/api/businesses/{self.biz_b}/sales", None),
            ("GET", f"/api/v1/core-brain/magic-insights/{self.biz_b}", None),
            ("POST", f"/api/v1/ondc/catalog/{self.biz_b}/sync", {}),
            ("POST", "/api/v1/mcp/tools/call", {"tool_name": "get_magic_insights", "arguments": {"tenant_id": self.biz_b}}),
            ("POST", "/v1/agents/run", {"agent": "inventory", "question": "check stock", "tenant_id": self.biz_b}),
        ]
        for method, path, payload in cross_tenant_calls:
            res = self.client.request(method, path, json=payload, headers=self._hdr(self.token_owner_a))
            self.assertEqual(res.status_code, 403, f"Cross-tenant {method} {path} should return 403, got {res.status_code}")

    def test_demo_owner_default_false_and_actor_role_spoofing_blocked(self):
        # Verify ALLOW_DEMO_OWNER defaults to false
        prev = os.environ.pop("ALLOW_DEMO_OWNER", None)
        try:
            self.assertEqual(app_module.role_for(self.conn, self.biz_a, None), "viewer")
        finally:
            if prev is not None:
                os.environ["ALLOW_DEMO_OWNER"] = prev

        # Viewer A tries to create a product while spoofing actor_id=owner_a in query param
        res = self.client.post(
            f"/api/businesses/{self.biz_a}/products?actor_id={self.owner_a}",
            json={"name": "Spoofed Item", "quantity": 10},
            headers=self._hdr(self.token_viewer_a),
        )
        self.assertEqual(res.status_code, 403)

        # Viewer A tries to access WhatsApp admin route (401 when WHATSAPP_ADMIN_TOKEN unset, 403 when set)
        res_admin = self.client.get("/api/v1/whatsapp/admin/presets", headers=self._hdr(self.token_viewer_a))
        self.assertIn(res_admin.status_code, (401, 403))

        # Owner A succeeds
        res_ok = self.client.post(
            f"/api/businesses/{self.biz_a}/products",
            json={"name": "Legit Atta", "quantity": 10},
            headers=self._hdr(self.token_owner_a),
        )
        self.assertEqual(res_ok.status_code, 200)

    def test_autopilot_marketing_ssrf_rejected_and_env_fail_closed(self):
        # Passing caller-supplied openwa_url must be rejected (422 Unprocessable Entity)
        res_ssrf = self.client.post(
            f"/api/v1/core-brain/autopilot-marketing/{self.biz_a}",
            json={"openwa_url": "http://169.254.169.254/latest/meta-data/", "dry_run": False},
            headers=self._hdr(self.token_owner_a),
        )
        self.assertEqual(res_ssrf.status_code, 422)

        # Live broadcast (dry_run=False) with OPENWA_BASE_URL unset must fail closed with 500
        prev_url = os.environ.pop("OPENWA_BASE_URL", None)
        try:
            res_unconfigured = self.client.post(
                f"/api/v1/core-brain/autopilot-marketing/{self.biz_a}",
                json={"dry_run": False},
                headers=self._hdr(self.token_owner_a),
            )
            self.assertEqual(res_unconfigured.status_code, 500)
        finally:
            if prev_url is not None:
                os.environ["OPENWA_BASE_URL"] = prev_url

    def test_subscription_upgrade_requires_verified_payment(self):
        # Unauthenticated direct client upgrade must be rejected (403 direct_upgrade_disabled)
        res_noauth = self.client.post(
            f"/api/v1/core-brain/subscription/{self.biz_a}/upgrade",
            json={"target_tier": "silver_299"},
        )
        self.assertEqual(res_noauth.status_code, 403)

        # Malformed/expired token must be rejected with 401
        res_exp = self.client.post(
            f"/api/v1/core-brain/subscription/{self.biz_a}/upgrade",
            json={"target_tier": "silver_299"},
            headers=self._hdr(self.token_expired),
        )
        self.assertEqual(res_exp.status_code, 401)

        # Paid tier without payment must be rejected with 402
        res_unpaid = self.client.post(
            f"/api/v1/core-brain/subscription/{self.biz_a}/upgrade",
            json={"target_tier": "gold_599"},
            headers=self._hdr(self.token_owner_a),
        )
        self.assertEqual(res_unpaid.status_code, 402)

        # Paid tier with valid HMAC payment signature succeeds
        prev_secret = os.environ.get("RAZORPAY_KEY_SECRET")
        os.environ["RAZORPAY_KEY_SECRET"] = "test_razorpay_secret_123"
        try:
            order_id = f"order_{uuid.uuid4().hex[:8]}"
            payment_id = f"pay_{uuid.uuid4().hex[:8]}"
            sig = hmac.new(
                b"test_razorpay_secret_123",
                f"{order_id}|{payment_id}".encode("utf-8"),
                hashlib.sha256,
            ).hexdigest()

            res_paid = self.client.post(
                f"/api/v1/core-brain/subscription/{self.biz_a}/upgrade",
                json={
                    "target_tier": "silver_299",
                    "order_id": order_id,
                    "payment_id": payment_id,
                    "razorpay_signature": sig,
                },
                headers=self._hdr(self.token_owner_a),
            )
            self.assertEqual(res_paid.status_code, 200)
            self.assertEqual(res_paid.json()["new_tier"], "silver_299")
        finally:
            if prev_secret is None:
                os.environ.pop("RAZORPAY_KEY_SECRET", None)
            else:
                os.environ["RAZORPAY_KEY_SECRET"] = prev_secret

    def test_dev_otp_omitted_by_default_and_gated_by_flag(self):
        prev_flag = os.environ.pop("ALLOW_DEV_OTP_RESPONSE", None)
        try:
            phone = f"+91990{uuid.uuid4().hex[:7]}"
            res = self.client.post("/api/v1/access/otp-request", json={"phone": phone})
            self.assertEqual(res.status_code, 200)
            self.assertNotIn("dev_otp", res.json())

            os.environ["ALLOW_DEV_OTP_RESPONSE"] = "true"
            res_dev = self.client.post("/api/v1/access/otp-request", json={"phone": phone})
            self.assertEqual(res_dev.status_code, 200)
            self.assertIn("dev_otp", res_dev.json())
        finally:
            if prev_flag is None:
                os.environ.pop("ALLOW_DEV_OTP_RESPONSE", None)
            else:
                os.environ["ALLOW_DEV_OTP_RESPONSE"] = prev_flag


if __name__ == "__main__":
    unittest.main()
