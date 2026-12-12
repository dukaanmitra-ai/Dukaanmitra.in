"""
Security tests for WhatsApp webhook HMAC verification, strict sender-to-business
mapping, and WhatsApp admin endpoint authentication & dev-mode gating.
"""
import hashlib
import hmac
import json
import os
import socket
import sqlite3
import subprocess
import sys
import tempfile
import time
import unittest
from unittest.mock import patch
import urllib.error
import urllib.request
import uuid

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import app
import dukaanmitra_platform
import superintelligence
from dukaanmitra_platform import (
    AccessService,
    MerchantProvisionIn,
    WhatsAppAdminDevConsoleService,
    WhatsAppAiBotGateway,
    init_platform_db,
    utc_now,
)


def _verify_phone_for_provision(conn, phone: str) -> str:
    captured = {}

    def _capture_send(clean_phone: str, otp_code: str) -> str:
        captured["otp"] = otp_code
        return "mock_sms"

    with patch.object(AccessService, "send_otp", side_effect=_capture_send):
        AccessService.request_otp(conn, phone)
    verify_res = AccessService.verify_otp(conn, phone, captured["otp"])
    return verify_res["verification_token"]


def _sign_body(raw_body: bytes, secret: str) -> str:
    digest = hmac.new(secret.encode("utf-8"), raw_body, hashlib.sha256).hexdigest()
    return f"sha256={digest}"


def _find_free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def _http_request(base_url: str, method: str, path: str, body=None, headers=None):
    url = f"{base_url}{path}"
    req_headers = dict(headers or {})
    data = None
    if body is not None:
        if isinstance(body, (bytes, bytearray)):
            data = bytes(body)
        else:
            data = json.dumps(body).encode("utf-8")
        req_headers.setdefault("Content-Type", "application/json")
    req = urllib.request.Request(url, data=data, headers=req_headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=10) as resp:
            return resp.status, resp.read().decode("utf-8")
    except urllib.error.HTTPError as err:
        return err.code, err.read().decode("utf-8")


class TestWhatsAppGatewayAuthorization(unittest.TestCase):
    def setUp(self):
        self.tmpdir = tempfile.TemporaryDirectory()
        self.db_path = os.path.join(self.tmpdir.name, "test_wa_sec.db")
        self._orig_db_path = app.DB_PATH
        app.DB_PATH = self.db_path
        app.init_db()
        superintelligence.init_superintelligence_db(self.db_path)
        init_platform_db(self.db_path)
        self.conn = sqlite3.connect(self.db_path)
        self.conn.row_factory = sqlite3.Row
        self.conn.execute("PRAGMA foreign_keys=ON")
        self.conn.execute(
            "CREATE TABLE IF NOT EXISTS sales (id TEXT PRIMARY KEY, business_id TEXT NOT NULL, total_amount REAL NOT NULL DEFAULT 0.0, created_at TEXT NOT NULL)"
        )
        self.conn.commit()

    def tearDown(self):
        self.conn.close()
        app.DB_PATH = self._orig_db_path
        self.tmpdir.cleanup()

    def _provision_merchant(self, phone: str, shop_name: str):
        verification_token = _verify_phone_for_provision(self.conn, phone)
        return AccessService.provision_merchant_shop(
            self.conn,
            MerchantProvisionIn(
                phone=phone,
                shop_name=shop_name,
                owner_name="Owner Name",
                business_kind="kirana",
                verification_token=verification_token,
            ),
        )

    def test_verify_webhook_signature_fails_closed(self):
        payload = b'{"phone":"919900000001","message":"hi"}'
        secret = "top_secret_key"
        valid_sig = _sign_body(payload, secret)

        self.assertTrue(superintelligence.verify_webhook_signature(payload, valid_sig, secret))
        self.assertFalse(superintelligence.verify_webhook_signature(payload, valid_sig, ""))
        self.assertFalse(superintelligence.verify_webhook_signature(payload, valid_sig, None))
        self.assertFalse(superintelligence.verify_webhook_signature(payload, None, secret))
        self.assertFalse(superintelligence.verify_webhook_signature(payload, "sha256=", secret))
        self.assertFalse(superintelligence.verify_webhook_signature(payload, "invalid_prefix", secret))
        self.assertFalse(superintelligence.verify_webhook_signature(payload, _sign_body(payload, "wrong"), secret))

    def test_unlinked_phone_rejected_without_fallback_business(self):
        # Seed a real business so a fallback query would have found it
        self._provision_merchant("+919800000001", "Seeded Shop")

        unknown_phone = "919900009999"
        res = WhatsAppAiBotGateway.process_incoming_whatsapp_message(
            self.conn, unknown_phone, "Aaj ki total sales batao"
        )
        self.assertEqual(res["status"], "unauthorized")
        self.assertEqual(res["reason"], "unlinked_phone")

        # No session should have been created for the unlinked number
        sess = self.conn.execute(
            "SELECT * FROM whatsapp_bot_sessions WHERE phone=?", (unknown_phone,)
        ).fetchone()
        self.assertIsNone(sess)

    def test_channel_links_binds_role_from_db_and_blocks_staff_approval(self):
        prov = self._provision_merchant("+919800000002", "Role Test Kirana")
        biz_id = prov["business_id"]

        # Seed customer
        self.conn.execute(
            "INSERT INTO customers (id, business_id, name, phone, current_balance, created_at, updated_at) "
            "VALUES ('cust_role_1', ?, 'Ramesh Kumar', '9876500001', 0.0, ?, ?)",
            (biz_id, utc_now(), utc_now()),
        )

        # Link a delivery_lead phone via channel_links (5-tier canonical equivalent of legacy staff)
        staff_phone = "919800000099"
        self.conn.execute(
            "INSERT INTO channel_links (id, business_id, channel, external_user_id, role, created_at) "
            "VALUES (?, ?, 'whatsapp', ?, 'delivery_lead', ?)",
            (f"cl_{uuid.uuid4().hex[:8]}", biz_id, staff_phone, utc_now()),
        )
        self.conn.commit()

        # delivery_lead can initiate an OCR purchase invoice proposal
        res1 = WhatsAppAiBotGateway.process_incoming_whatsapp_message(
            self.conn, staff_phone, "bill photo", media_kind="image"
        )
        self.assertEqual(res1["status"], "proposal_created")
        prop_id = res1["proposal_id"]

        # delivery_lead MUST NOT be able to approve (role='delivery_lead', not hardcoded 'client')
        res_approve = WhatsAppAiBotGateway.process_incoming_whatsapp_message(
            self.conn, staff_phone, "1"
        )
        self.assertEqual(res_approve["status"], "error")
        self.assertIn("delivery_lead", res_approve["whatsapp_reply"].lower())

        # delivery_lead MUST NOT be able to reject either
        res_reject = WhatsAppAiBotGateway.process_incoming_whatsapp_message(
            self.conn, staff_phone, "2"
        )
        self.assertEqual(res_reject["status"], "error")
        self.assertIn("delivery_lead", res_reject["whatsapp_reply"].lower())

        # Proposal remains pending and customer balance unchanged
        prop = self.conn.execute("SELECT status FROM proposals WHERE id=?", (prop_id,)).fetchone()
        self.assertEqual(prop["status"], "pending_approval")
        cust = self.conn.execute("SELECT current_balance FROM customers WHERE id='cust_role_1'").fetchone()
        self.assertEqual(cust["current_balance"], 0.0)

    def test_admin_service_tenant_scoping(self):
        p1 = self._provision_merchant("+919800000011", "Tenant One")
        p2 = self._provision_merchant("+919800000022", "Tenant Two")

        WhatsAppAiBotGateway.process_incoming_whatsapp_message(
            self.conn, "+919800000011", "Aaj ki total sales batao"
        )
        WhatsAppAiBotGateway.process_incoming_whatsapp_message(
            self.conn, "+919800000022", "Aaj ki total sales batao"
        )

        s1 = WhatsAppAdminDevConsoleService.list_sessions(self.conn, business_id=p1["business_id"])
        self.assertEqual(len(s1), 1)
        self.assertEqual(s1[0]["business_id"], p1["business_id"])

        t1 = WhatsAppAdminDevConsoleService.get_telemetry(self.conn, limit=30, business_id=p1["business_id"])
        self.assertEqual(t1["total_whatsapp_sessions"], 1)


class TestWhatsAppHttpSecurityIntegration(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmpdir = tempfile.TemporaryDirectory()
        cls.db_path = os.path.join(cls.tmpdir.name, "http_sec.db")
        cls.ai_dir = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

        # Seed a linked merchant directly in the test DB
        orig_db = app.DB_PATH
        app.DB_PATH = cls.db_path
        app.init_db()
        superintelligence.init_superintelligence_db(cls.db_path)
        init_platform_db(cls.db_path)
        with sqlite3.connect(cls.db_path) as conn:
            conn.row_factory = sqlite3.Row
            cls.linked_phone = "919900000001"
            verification_token = _verify_phone_for_provision(conn, cls.linked_phone)
            prov = AccessService.provision_merchant_shop(
                conn,
                MerchantProvisionIn(
                    phone=cls.linked_phone,
                    shop_name="Signed Webhook Shop",
                    owner_name="Verified Owner",
                    business_kind="kirana",
                    verification_token=verification_token,
                ),
            )
            cls.linked_biz_id = prov["business_id"]
        app.DB_PATH = orig_db

    @classmethod
    def tearDownClass(cls):
        cls.tmpdir.cleanup()

    def _start_server(self, env_overrides):
        port = _find_free_port()
        env = os.environ.copy()
        for k in (
            "WHATSAPP_APP_SECRET",
            "WHATSAPP_VERIFY_TOKEN",
            "WHATSAPP_ADMIN_TOKEN",
            "WHATSAPP_ADMIN_DEV_MODE",
        ):
            env.pop(k, None)
        env["DUKAANMITRA_DB"] = self.db_path
        env.update(env_overrides)

        proc = subprocess.Popen(
            [sys.executable, "-m", "uvicorn", "app:app", "--host", "127.0.0.1", "--port", str(port)],
            cwd=self.ai_dir,
            env=env,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
        )
        base_url = f"http://127.0.0.1:{port}"
        deadline = time.time() + 15
        while time.time() < deadline:
            try:
                status, _ = _http_request(base_url, "GET", "/api/v1/public/domain-info")
                if status == 200:
                    return proc, base_url
            except Exception:
                time.sleep(0.2)
        proc.terminate()
        out, err = proc.communicate(timeout=5)
        raise RuntimeError(f"Server failed to start:\n{out.decode()}\n{err.decode()}")

    def _stop_server(self, proc):
        proc.terminate()
        try:
            proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait(timeout=5)
        if proc.stdout:
            proc.stdout.close()
        if proc.stderr:
            proc.stderr.close()

    def test_01_fail_closed_with_secret_set_and_verify_token_unset(self):
        app_secret = "test_wa_app_secret_123"
        proc, base_url = self._start_server({"WHATSAPP_APP_SECRET": app_secret})
        try:
            payload = {"phone": self.linked_phone, "message": "Aaj ki total sales batao"}
            raw = json.dumps(payload).encode("utf-8")

            # 1. Unsigned POSTs must return 401
            for path in ("/api/v1/whatsapp/webhook", "/webhook", "/webhooks/whatsapp"):
                status, _ = _http_request(base_url, "POST", path, body=raw)
                self.assertEqual(status, 401, f"Expected 401 for unsigned POST {path}")

                # Malformed signature -> 401
                status, _ = _http_request(
                    base_url, "POST", path, body=raw, headers={"X-Hub-Signature-256": "bad_sig"}
                )
                self.assertEqual(status, 401, f"Expected 401 for malformed sig on {path}")

                # Wrong secret signature -> 401
                status, _ = _http_request(
                    base_url,
                    "POST",
                    path,
                    body=raw,
                    headers={"X-Hub-Signature-256": _sign_body(raw, "wrong_secret")},
                )
                self.assertEqual(status, 401, f"Expected 401 for wrong secret on {path}")

            # 2. Valid signed POSTs succeed
            valid_headers = {"X-Hub-Signature-256": _sign_body(raw, app_secret)}
            status, body_txt = _http_request(
                base_url, "POST", "/api/v1/whatsapp/webhook", body=raw, headers=valid_headers
            )
            self.assertEqual(status, 200)
            self.assertEqual(json.loads(body_txt)["status"], "answered")

            meta_payload = {
                "object": "whatsapp_business_account",
                "entry": [
                    {
                        "id": "acct_1",
                        "changes": [
                            {
                                "field": "messages",
                                "value": {
                                    "messages": [
                                        {
                                            "from": self.linked_phone,
                                            "type": "text",
                                            "text": {"body": "Aaj ki total sales batao"},
                                        }
                                    ]
                                },
                            }
                        ],
                    }
                ],
            }
            meta_raw = json.dumps(meta_payload).encode("utf-8")
            status, body_txt = _http_request(
                base_url,
                "POST",
                "/webhook",
                body=meta_raw,
                headers={"X-Hub-Signature-256": _sign_body(meta_raw, app_secret)},
            )
            self.assertEqual(status, 200)
            self.assertEqual(json.loads(body_txt)["replies"][0]["status"], "answered")

            # 3. Default verify token must fail with 403 when WHATSAPP_VERIFY_TOKEN is unset
            for path in (
                "/webhook?hub.mode=subscribe&hub.verify_token=dukaanmitra_verify_token_default&hub.challenge=verify_marker_123",
                "/api/v1/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=dukaanmitra_verify_token_default&hub.challenge=verify_marker_123",
                "/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=dukaanmitra_verify_token_default&hub.challenge=verify_marker_123",
            ):
                status, _ = _http_request(base_url, "GET", path)
                self.assertEqual(status, 403, f"Expected 403 for default verify token on {path}")

            # 4. Unauthenticated admin endpoints must fail with 401 when WHATSAPP_ADMIN_TOKEN is unset
            for method, path, body in (
                ("GET", "/api/v1/whatsapp/admin/presets", None),
                ("GET", "/api/v1/whatsapp/admin/sessions", None),
                ("GET", "/api/v1/whatsapp/admin/telemetry", None),
                ("POST", "/api/v1/whatsapp/admin/simulate", payload),
                ("POST", "/api/v1/whatsapp/admin/reset-session", {"phone": self.linked_phone}),
            ):
                status, _ = _http_request(base_url, method, path, body=body)
                self.assertIn(status, (401, 403), f"Expected 401/403 for {method} {path}")
        finally:
            self._stop_server(proc)

    def test_02_fail_closed_when_app_secret_unset(self):
        proc, base_url = self._start_server({})
        try:
            raw = json.dumps({"phone": self.linked_phone, "message": "hello"}).encode("utf-8")
            sig = _sign_body(raw, "")
            for path in ("/api/v1/whatsapp/webhook", "/webhook", "/webhooks/whatsapp"):
                status, _ = _http_request(
                    base_url, "POST", path, body=raw, headers={"X-Hub-Signature-256": sig}
                )
                self.assertEqual(status, 401)
        finally:
            self._stop_server(proc)

    def test_03_admin_auth_verify_token_and_dev_mode_gating(self):
        verify_token = "strong_verify_token_9988"
        admin_token = "super_admin_secret_token_7766"
        proc, base_url = self._start_server(
            {
                "WHATSAPP_VERIFY_TOKEN": verify_token,
                "WHATSAPP_ADMIN_TOKEN": admin_token,
                "WHATSAPP_ADMIN_DEV_MODE": "false",
            }
        )
        try:
            # Verify token works with exact token and rejects wrong token
            status, body_txt = _http_request(
                base_url,
                "GET",
                f"/webhook?hub.mode=subscribe&hub.verify_token={verify_token}&hub.challenge=chal_ok",
            )
            self.assertEqual(status, 200)
            self.assertEqual(body_txt, "chal_ok")

            status, _ = _http_request(
                base_url,
                "GET",
                "/webhook?hub.mode=subscribe&hub.verify_token=wrong_token&hub.challenge=chal_ok",
            )
            self.assertEqual(status, 403)

            # Admin endpoints reject missing or wrong bearer token
            status, _ = _http_request(base_url, "GET", "/api/v1/whatsapp/admin/telemetry")
            self.assertEqual(status, 401)

            status, _ = _http_request(
                base_url,
                "GET",
                "/api/v1/whatsapp/admin/telemetry",
                headers={"Authorization": "Bearer wrong_admin_token"},
            )
            self.assertEqual(status, 403)

            # Valid admin token succeeds on read-only admin endpoints
            auth_headers = {"Authorization": f"Bearer {admin_token}"}
            for path in (
                "/api/v1/whatsapp/admin/presets",
                f"/api/v1/whatsapp/admin/sessions?business_id={self.linked_biz_id}",
                f"/api/v1/whatsapp/admin/telemetry?business_id={self.linked_biz_id}",
            ):
                status, _ = _http_request(base_url, "GET", path, headers=auth_headers)
                self.assertEqual(status, 200, f"Expected 200 for authenticated GET {path}")

            # Simulation and reset-session remain blocked with 403 when WHATSAPP_ADMIN_DEV_MODE is false
            status, _ = _http_request(
                base_url,
                "POST",
                "/api/v1/whatsapp/admin/simulate",
                body={"phone": self.linked_phone, "message": "Aaj ki total sales batao"},
                headers=auth_headers,
            )
            self.assertEqual(status, 403)

            status, _ = _http_request(
                base_url,
                "POST",
                "/api/v1/whatsapp/admin/reset-session",
                body={"phone": self.linked_phone, "business_id": self.linked_biz_id},
                headers=auth_headers,
            )
            self.assertEqual(status, 403)
        finally:
            self._stop_server(proc)

    def test_04_admin_dev_mode_enabled_allows_authenticated_simulation(self):
        admin_token = "super_admin_secret_token_7766"
        proc, base_url = self._start_server(
            {
                "WHATSAPP_ADMIN_TOKEN": admin_token,
                "WHATSAPP_ADMIN_DEV_MODE": "true",
            }
        )
        try:
            auth_headers = {"Authorization": f"Bearer {admin_token}"}
            # Still requires admin auth even when dev mode is true
            status, _ = _http_request(
                base_url,
                "POST",
                "/api/v1/whatsapp/admin/simulate",
                body={"phone": self.linked_phone, "message": "Aaj ki total sales batao"},
            )
            self.assertEqual(status, 401)

            # Authenticated admin can simulate & reset when dev mode is enabled
            status, body_txt = _http_request(
                base_url,
                "POST",
                "/api/v1/whatsapp/admin/simulate",
                body={"phone": self.linked_phone, "message": "Aaj ki total sales batao"},
                headers=auth_headers,
            )
            self.assertEqual(status, 200)
            self.assertEqual(json.loads(body_txt)["gateway_result"]["status"], "answered")

            status, body_txt = _http_request(
                base_url,
                "POST",
                "/api/v1/whatsapp/admin/reset-session",
                body={"phone": self.linked_phone, "business_id": self.linked_biz_id},
                headers=auth_headers,
            )
            self.assertEqual(status, 200)
            self.assertTrue(json.loads(body_txt)["success"])
        finally:
            self._stop_server(proc)


if __name__ == "__main__":
    unittest.main()
