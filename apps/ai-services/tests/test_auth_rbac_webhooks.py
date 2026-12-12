"""
Security Acceptance Test Suite for DukaanMitra AI Services:
- Shared HS256 JWT issuance via OTP verification & dev_otp suppression in production
- Authentication (401) & cross-tenant isolation (403) across app.py, core_brain.py,
  extensions.py, mcp_server.py, and sandbox/api.py
- RBAC on confirm_action and approve_purchase_order (anti-spoofing)
- Admin-only RBAC on /api/v1/whatsapp/admin/*
- Meta WhatsApp webhook HMAC-SHA256 verification & unknown sender rejection
- SSRF prevention in autopilot_marketing (ignoring caller-supplied openwa_url)
- Public health & template catalog endpoints remain accessible
"""
import hashlib
import hmac
import json
import os
import sqlite3
import sys
import unittest
import uuid
from unittest.mock import patch

AI_SERVICES_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, AI_SERVICES_DIR)

from fastapi.testclient import TestClient
import app as app_module
from auth import assert_production_secrets, create_access_token, verify_access_token
from mcp_server import execute_mcp_tool


class TestAuthRbacWebhooks(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        os.environ["JWT_SECRET"] = "shared-test-jwt-secret-2026"
        os.environ["WHATSAPP_APP_SECRET"] = "test-wa-app-secret"
        os.environ["WHATSAPP_VERIFY_TOKEN"] = "test-wa-verify-token"
        app_module.init_db()
        cls.client = TestClient(app_module.app)

    def setUp(self):
        self.conn = sqlite3.connect(app_module.DB_PATH)
        self.conn.row_factory = sqlite3.Row
        self.conn.execute("PRAGMA foreign_keys=ON")
        self.biz_a = f"biz_sec_a_{uuid.uuid4().hex[:6]}"
        self.biz_b = f"biz_sec_b_{uuid.uuid4().hex[:6]}"
        ts = app_module.now()
        self.conn.execute("INSERT INTO businesses VALUES(?,?,?,?,?)", (self.biz_a, "Store A", "retail", "INR", ts))
        self.conn.execute("INSERT INTO businesses VALUES(?,?,?,?,?)", (self.biz_b, "Store B", "retail", "INR", ts))
        self.conn.execute("INSERT INTO users VALUES(?,?,?,?,?)", (f"owner_{self.biz_a}", self.biz_a, "Owner A", "owner", ts))
        self.conn.execute("INSERT INTO users VALUES(?,?,?,?,?)", (f"staff_{self.biz_a}", self.biz_a, "Staff A", "staff", ts))
        self.prod_a = f"prod_{uuid.uuid4().hex[:6]}"
        self.prod_b = f"prod_{uuid.uuid4().hex[:6]}"
        self.conn.execute(
            """INSERT INTO products (id, business_id, name, sku, category, unit, quantity, reorder_level, cost_price, selling_price, attributes_json, created_at, updated_at)
               VALUES (?, ?, 'Maggi', 'MAG01', 'snacks', 'pcs', 20, 5, 10, 14, '{}', ?, ?)""",
            (self.prod_a, self.biz_a, ts, ts),
        )
        self.conn.execute(
            """INSERT INTO products (id, business_id, name, sku, category, unit, quantity, reorder_level, cost_price, selling_price, attributes_json, created_at, updated_at)
               VALUES (?, ?, 'Salt', 'SLT01', 'grocery', 'pcs', 30, 5, 18, 25, '{}', ?, ?)""",
            (self.prod_b, self.biz_b, ts, ts),
        )
        self.conn.commit()

        self.owner_a_token = create_access_token(sub=f"owner_{self.biz_a}", tenant_id=self.biz_a, role="owner")
        self.manager_a_token = create_access_token(sub=f"mgr_{self.biz_a}", tenant_id=self.biz_a, role="manager")
        self.staff_a_token = create_access_token(sub=f"staff_{self.biz_a}", tenant_id=self.biz_a, role="staff")
        self.viewer_a_token = create_access_token(sub=f"view_{self.biz_a}", tenant_id=self.biz_a, role="viewer")
        self.admin_token = create_access_token(sub="usr_admin_1", tenant_id="platform", role="admin")

    def tearDown(self):
        self.conn.close()

    def _headers(self, token: str):
        return {"Authorization": f"Bearer {token}"}

    # 1. Public endpoints remain accessible without auth
    def test_01_public_health_and_templates(self):
        self.assertEqual(self.client.get("/api/health").status_code, 200)
        self.assertEqual(self.client.get("/api/templates").status_code, 200)
        self.assertEqual(self.client.get("/health").status_code, 200)
        manifest = self.client.get("/.well-known/ai-plugin.json")
        self.assertEqual(manifest.status_code, 200)
        self.assertEqual(manifest.json()["auth"], {"type": "user_http", "authorization_type": "bearer"})

    # 2. OTP omits dev_otp by default & in production; verify_otp issues signed JWT
    def test_02_otp_no_dev_otp_and_jwt_issuance(self):
        from dukaanmitra_platform import AccessService

        phone = f"+91981{str(uuid.uuid4().int)[:7]}"
        captured = {}

        def _fake_send(target_phone: str, otp_code: str) -> str:
            captured["otp"] = otp_code
            return "mock_sms"

        with patch.dict(os.environ, {"ENVIRONMENT": "production", "ALLOW_DEV_OTP": "true"}):
            with patch.object(AccessService, "send_otp", side_effect=_fake_send):
                res = self.client.post("/api/v1/access/otp-request", json={"phone": phone})
            self.assertEqual(res.status_code, 200)
            self.assertNotIn("dev_otp", res.json())

        self.assertIn("otp", captured)

        verify_res = self.client.post("/api/v1/access/otp-verify", json={"phone": phone, "otp": captured["otp"]})
        self.assertEqual(verify_res.status_code, 200)
        verify_data = verify_res.json()
        self.assertTrue(verify_data["verified"])
        self.assertTrue(verify_data.get("verification_token"))

        prov_res = self.client.post(
            "/api/v1/access/provision",
            json={
                "phone": phone,
                "shop_name": "OTP JWT Store",
                "owner_name": "Raju",
                "business_kind": "kirana",
                "verification_token": verify_data["verification_token"],
            },
        )
        self.assertEqual(prov_res.status_code, 200)
        prov_data = prov_res.json()
        self.assertIn("access_token", prov_data)

        # Now request & verify OTP again for existing merchant -> returns signed JWT
        captured.clear()
        with patch.object(AccessService, "send_otp", side_effect=_fake_send):
            req2 = self.client.post("/api/v1/access/otp-request", json={"phone": phone})
        self.assertEqual(req2.status_code, 200)
        login_res = self.client.post("/api/v1/access/otp-verify", json={"phone": phone, "otp": captured["otp"]})
        self.assertEqual(login_res.status_code, 200)
        login_data = login_res.json()
        self.assertTrue(login_data["existing_merchant"])
        token = login_data["access_token"]
        claims = verify_access_token(token)
        self.assertEqual(claims.sub, prov_data["user_id"])
        self.assertEqual(claims.tenant_id, prov_data["business_id"])
        self.assertEqual(claims.role, "owner")
        self.assertGreater(claims.exp, 0)

    # 3. Unauthenticated requests to protected routes return 401
    def test_03_unauthenticated_routes_return_401(self):
        endpoints = [
            ("GET", f"/api/businesses/{self.biz_a}/products", None),
            ("POST", f"/api/businesses/{self.biz_a}/products", {"name": "Soap"}),
            ("POST", "/api/agent/command", {"business_id": self.biz_a, "command": "low stock"}),
            ("GET", f"/api/v1/core-brain/magic-insights/{self.biz_a}", None),
            ("POST", f"/api/v1/core-brain/voice-bookkeeping/{self.biz_a}", {"voice_text": "Mishra ji ne 500 udhaar li"}),
            ("POST", f"/api/v1/core-brain/subscription/{self.biz_a}/upgrade", {"target_tier": "gold_599"}),
            ("POST", f"/api/businesses/{self.biz_a}/sales", {"items": [{"product_id": self.prod_a, "quantity": 1}]}),
            ("POST", "/api/mcp/call", {"tool": "get_inventory_summary", "arguments": {"tenant_id": self.biz_a}}),
            ("POST", "/api/v1/mcp/tools/call", {"tool_name": "get_inventory_summary", "arguments": {"tenant_id": self.biz_a}}),
            ("POST", "/v1/agents/run", {"agent": "inventory", "question": "check stock"}),
            ("GET", "/api/v1/whatsapp/admin/presets", None),
            ("GET", "/api/v1/whatsapp/admin/sessions", None),
            ("GET", "/api/v1/whatsapp/admin/telemetry", None),
            ("POST", "/api/v1/whatsapp/admin/simulate", {"phone": "+91999", "message": "hi"}),
            ("POST", "/api/v1/whatsapp/admin/reset-session", {"phone": "+91999"}),
        ]
        for method, path, body in endpoints:
            res = self.client.request(method, path, json=body)
            expected = (401, 403) if path.endswith("/upgrade") else (401,)
            self.assertIn(res.status_code, expected, f"Expected {expected} for {method} {path}, got {res.status_code}")

    # 4. Cross-tenant requests return 403 and leave DB unchanged
    def test_04_cross_tenant_isolation(self):
        headers = self._headers(self.owner_a_token)
        self.assertEqual(self.client.get(f"/api/businesses/{self.biz_b}/products", headers=headers).status_code, 403)
        self.assertEqual(self.client.get(f"/api/v1/core-brain/magic-insights/{self.biz_b}", headers=headers).status_code, 403)
        self.assertEqual(
            self.client.post(
                f"/api/v1/core-brain/subscription/{self.biz_b}/upgrade",
                json={"target_tier": "gold_599"},
                headers=headers,
            ).status_code,
            403,
        )
        self.assertEqual(
            self.client.post(
                "/api/v1/mcp/tools/call",
                json={"tool_name": "get_inventory_summary", "arguments": {"tenant_id": self.biz_b}},
                headers=headers,
            ).status_code,
            403,
        )
        self.assertEqual(
            self.client.post(
                "/v1/agents/run",
                json={"agent": "inventory", "question": "check", "tenant_id": self.biz_b},
                headers=headers,
            ).status_code,
            403,
        )
        # Verify Store B product unchanged
        row = self.conn.execute("SELECT quantity FROM products WHERE id=?", (self.prod_b,)).fetchone()
        self.assertEqual(row["quantity"], 30)

    # 5. confirm_action and approve_purchase_order enforce caller role (no spoofing)
    def test_05_confirm_action_and_approve_po_rbac(self):
        # Seed a pending stock action originally created by the owner
        action_id = f"act_{uuid.uuid4().hex[:8]}"
        payload = {"product_id": self.prod_a, "delta": 5.0, "reason": "AI stock add", "actor_id": f"owner_{self.biz_a}"}
        self.conn.execute(
            "INSERT INTO pending_actions VALUES(?,?,?,?,?,?,?)",
            (action_id, self.biz_a, f"owner_{self.biz_a}", "stock_change", json.dumps(payload), "pending", app_module.now()),
        )
        self.conn.commit()

        # Staff and viewer CANNOT confirm even though stored actor_id is owner
        staff_confirm = self.client.post(
            f"/api/agent/actions/{action_id}/confirm",
            json={"approve": True},
            headers=self._headers(self.staff_a_token),
        )
        self.assertEqual(staff_confirm.status_code, 403)

        viewer_confirm = self.client.post(
            f"/api/agent/actions/{action_id}/confirm",
            json={"approve": True},
            headers=self._headers(self.viewer_a_token),
        )
        self.assertEqual(viewer_confirm.status_code, 403)

        # Manager CAN confirm, and audit log records manager's authenticated ID
        mgr_confirm = self.client.post(
            f"/api/agent/actions/{action_id}/confirm",
            json={"approve": True},
            headers=self._headers(self.manager_a_token),
        )
        self.assertEqual(mgr_confirm.status_code, 200)
        self.assertEqual(mgr_confirm.json()["approver_id"], f"mgr_{self.biz_a}")

        # Purchase Order approval via MCP: staff spoofing approver_role="owner" gets 403
        draft = execute_mcp_tool(
            "create_purchase_order_draft",
            {
                "tenant_id": self.biz_a,
                "supplier_name": "Test Supplier",
                "items": [{"product_id": self.prod_a, "quantity": 10, "unit_cost": 10}],
            },
            caller_tenant_id=self.biz_a,
            caller_role="staff",
            caller_id=f"staff_{self.biz_a}",
        )
        po_id = draft["order_id"]

        spoof_res = self.client.post(
            "/api/v1/mcp/tools/call",
            json={
                "tool_name": "approve_purchase_order",
                "arguments": {
                    "tenant_id": self.biz_a,
                    "order_id": po_id,
                    "action": "approve",
                    "approver_role": "owner",
                },
            },
            headers=self._headers(self.staff_a_token),
        )
        self.assertEqual(spoof_res.status_code, 403)

        # Also check /api/mcp/call in extensions.py
        spoof_ext = self.client.post(
            "/api/mcp/call",
            json={
                "tool": "approve_purchase_order",
                "arguments": {
                    "tenant_id": self.biz_a,
                    "order_id": po_id,
                    "action": "approve",
                    "approver_role": "owner",
                },
            },
            headers=self._headers(self.viewer_a_token),
        )
        self.assertEqual(spoof_ext.status_code, 403)

        # Manager approves successfully
        mgr_po = self.client.post(
            "/api/v1/mcp/tools/call",
            json={
                "tool_name": "approve_purchase_order",
                "arguments": {"tenant_id": self.biz_a, "order_id": po_id, "action": "approve"},
            },
            headers=self._headers(self.manager_a_token),
        )
        self.assertEqual(mgr_po.status_code, 200)

    # 6. Admin-only WhatsApp console endpoints
    def test_06_whatsapp_admin_requires_admin_role(self):
        # Owner gets 403
        self.assertEqual(
            self.client.get("/api/v1/whatsapp/admin/presets", headers=self._headers(self.owner_a_token)).status_code,
            403,
        )
        # Admin gets 200
        self.assertEqual(
            self.client.get("/api/v1/whatsapp/admin/presets", headers=self._headers(self.admin_token)).status_code,
            200,
        )

    # 7. Meta WhatsApp webhook HMAC check & unknown sender rejection
    def test_07_whatsapp_webhook_hmac_and_unknown_sender(self):
        # Missing/wrong verify token fails closed
        bad_verify = self.client.get("/api/v1/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=dukaanmitra_verify_token_default&hub.challenge=abc")
        self.assertEqual(bad_verify.status_code, 403)

        good_verify = self.client.get("/api/v1/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=test-wa-verify-token&hub.challenge=ok123")
        self.assertEqual(good_verify.status_code, 200)
        self.assertEqual(good_verify.text, "ok123")

        payload_bytes = json.dumps({"phone": "+910000000000", "message": "aaj ki sales batao"}).encode("utf-8")
        # Unsigned fails closed with 401
        unsigned = self.client.post("/api/v1/whatsapp/webhook", content=payload_bytes, headers={"Content-Type": "application/json"})
        self.assertEqual(unsigned.status_code, 401)

        # Signed request from unknown sender is rejected without falling back to any default business
        sig = "sha256=" + hmac.new(b"test-wa-app-secret", payload_bytes, hashlib.sha256).hexdigest()
        unknown_sender = self.client.post(
            "/api/v1/whatsapp/webhook",
            content=payload_bytes,
            headers={"Content-Type": "application/json", "X-Hub-Signature-256": sig},
        )
        self.assertEqual(unknown_sender.status_code, 200)
        self.assertEqual(unknown_sender.json().get("status"), "unauthorized")
        self.assertEqual(unknown_sender.json().get("reason"), "unlinked_phone")

    # 8. SSRF prevention in autopilot_marketing
    def test_08_autopilot_marketing_ignores_caller_openwa_url(self):
        # Seed canonical sales table so there is a missed customer triggering an outbound request
        from datetime import datetime, timezone, timedelta
        import httpx
        now = datetime.now(timezone.utc)
        for days in (70, 55, 40):
            d = (now - timedelta(days=days)).strftime("%Y-%m-%d")
            self.conn.execute(
                """INSERT INTO sales (id, business_id, customer_name, customer_phone, items_json, total_amount, payment_mode, sale_date, created_at)
                   VALUES (?, ?, 'Gupta ji', '9829054321', '[{"name":"Rice","quantity":1,"price":450}]', 450.0, 'cash', ?, ?)""",
                (str(uuid.uuid4()), self.biz_a, d, now.isoformat()),
            )
        self.conn.commit()

        captured_urls = []

        async def _fake_openwa(request: httpx.Request) -> httpx.Response:
            captured_urls.append(str(request.url))
            return httpx.Response(200, json={"ok": True})

        orig_client = getattr(self.client.app.state, "http_client", None)
        mock_client = httpx.AsyncClient(transport=httpx.MockTransport(_fake_openwa))
        self.client.app.state.http_client = mock_client
        try:
            res = self.client.post(
                f"/api/v1/core-brain/autopilot-marketing/{self.biz_a}",
                json={"dry_run": False, "openwa_url": "http://169.254.169.254/latest/meta-data"},
                headers=self._headers(self.owner_a_token),
            )
            self.assertEqual(res.status_code, 200)
            self.assertGreaterEqual(len(captured_urls), 1)
            for url in captured_urls:
                self.assertNotIn("169.254.169.254", url)
                self.assertTrue(url.startswith("http://localhost:2785/api/sendText"))
        finally:
            self.client.app.state.http_client = orig_client

    # 9. Production fail-closed guard when JWT_SECRET is missing
    def test_09_production_fail_closed_without_secret(self):
        with patch.dict(os.environ, {"ENVIRONMENT": "production", "JWT_SECRET": "", "APP_SECRET": "dev-only-change-me"}, clear=False):
            with self.assertRaises(RuntimeError):
                assert_production_secrets()


if __name__ == "__main__":
    unittest.main()
