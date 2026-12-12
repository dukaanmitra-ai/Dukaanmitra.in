"""
End-to-end HTTP and unit tests for signed Bearer JWT authentication and
fail-closed multi-tenant RBAC across ai-services.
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
import urllib.error
import urllib.request
import uuid
from datetime import datetime, timezone

AI_SERVICES_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, AI_SERVICES_DIR)

import app as ai_app
import auth

TEST_APP_SECRET = "a9f8e7d6c5b4a39281706f5e4d3c2b1a9f8e7d6c5b4a3928"
TEST_BILLING_SECRET = "b1c2d3e4f5061728394a5b6c7d8e9f01a2b3c4d5e6f70819"
TEST_ONDC_SECRET = "c9d8e7f6a5b4c3d2e1f0a9b8c7d6e5f4a3b2c1d0e9f8a7b6"
TEST_WA_VERIFY_TOKEN = "wa-verify-test-token-123456"
TEST_WA_APP_SECRET = "wa-app-secret-for-hmac-test-1234567890"


def _free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


class TestAuthUnit(unittest.TestCase):
    def test_app_secret_rejects_missing_default_and_short(self):
        orig = os.environ.get("APP_SECRET")
        try:
            for bad in ("", "dev-only-change-me", "replace-with-a-long-random-secret", "short-secret-123"):
                if bad == "":
                    os.environ.pop("APP_SECRET", None)
                else:
                    os.environ["APP_SECRET"] = bad
                self.assertIsNone(auth.get_configured_app_secret())
                with self.assertRaises(RuntimeError):
                    auth.validate_app_secret_or_raise()
                with self.assertRaises(RuntimeError):
                    auth.create_access_token("user-1")
                with self.assertRaises(ai_app.HTTPException) as ctx:
                    auth.decode_and_verify_token("a.b.c")
                self.assertEqual(ctx.exception.status_code, 401)
                self.assertNotIn("dev-only-change-me", str(ctx.exception.detail))
        finally:
            if orig is None:
                os.environ.pop("APP_SECRET", None)
            else:
                os.environ["APP_SECRET"] = orig

    def test_jwt_sign_verify_and_reject_tampered_or_expired(self):
        orig = os.environ.get("APP_SECRET")
        os.environ["APP_SECRET"] = TEST_APP_SECRET
        try:
            tok = auth.create_access_token("user-123", role="platform_admin", expires_in_seconds=300)
            claims = auth.decode_and_verify_token(tok)
            self.assertEqual(claims["sub"], "user-123")
            self.assertEqual(claims["role"], "platform_admin")

            # Tampered payload rejected
            h, p, s = tok.split(".")
            tampered_payload = auth._b64url_encode(
                json.dumps({"sub": "attacker", "iat": int(time.time()), "exp": int(time.time()) + 300}).encode()
            )
            with self.assertRaises(ai_app.HTTPException) as ctx:
                auth.decode_and_verify_token(f"{h}.{tampered_payload}.{s}")
            self.assertEqual(ctx.exception.status_code, 401)
            self.assertNotIn(TEST_APP_SECRET, str(ctx.exception.detail))

            # alg=none rejected
            none_header = auth._b64url_encode(json.dumps({"alg": "none", "typ": "JWT"}).encode())
            with self.assertRaises(ai_app.HTTPException) as ctx:
                auth.decode_and_verify_token(f"{none_header}.{p}.{s}")
            self.assertEqual(ctx.exception.status_code, 401)

            # Expired token rejected
            expired_tok = auth.create_access_token("user-123", expires_in_seconds=-10)
            with self.assertRaises(ai_app.HTTPException) as ctx:
                auth.decode_and_verify_token(expired_tok)
            self.assertEqual(ctx.exception.status_code, 401)
        finally:
            if orig is None:
                os.environ.pop("APP_SECRET", None)
            else:
                os.environ["APP_SECRET"] = orig

    def test_role_for_fails_closed_without_actor_id(self):
        orig_demo = os.environ.get("ALLOW_DEMO_OWNER")
        os.environ["ALLOW_DEMO_OWNER"] = "true"
        try:
            conn = sqlite3.connect(":memory:")
            conn.row_factory = sqlite3.Row
            with self.assertRaises(ai_app.HTTPException) as ctx:
                ai_app.role_for(conn, "biz-1", None)
            self.assertEqual(ctx.exception.status_code, 401)
            with self.assertRaises(ai_app.HTTPException) as ctx2:
                ai_app.role_for(conn, "biz-1", "")
            self.assertEqual(ctx2.exception.status_code, 401)
            conn.close()
        finally:
            if orig_demo is None:
                os.environ.pop("ALLOW_DEMO_OWNER", None)
            else:
                os.environ["ALLOW_DEMO_OWNER"] = orig_demo


class TestAuthAndRbacHTTP(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp_dir = tempfile.TemporaryDirectory()
        cls.db_path = os.path.join(cls.tmp_dir.name, "test_auth_rbac.db")
        cls.port = _free_port()
        cls.base_url = f"http://127.0.0.1:{cls.port}"

        env = os.environ.copy()
        env["DUKAANMITRA_DB"] = cls.db_path
        env["APP_SECRET"] = TEST_APP_SECRET
        env["BILLING_WEBHOOK_SECRET"] = TEST_BILLING_SECRET
        env["ONDC_SIGNING_SECRET"] = TEST_ONDC_SECRET
        env["WHATSAPP_VERIFY_TOKEN"] = TEST_WA_VERIFY_TOKEN
        env["WHATSAPP_APP_SECRET"] = TEST_WA_APP_SECRET
        env.pop("DUKAANMITRA_ENV", None)
        env.pop("TESTING", None)

        cls.proc = subprocess.Popen(
            [
                sys.executable,
                "-m",
                "uvicorn",
                "app:app",
                "--host",
                "127.0.0.1",
                "--port",
                str(cls.port),
                "--log-level",
                "warning",
            ],
            cwd=AI_SERVICES_DIR,
            env=env,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
        )

        # Wait until /api/health responds
        deadline = time.time() + 15
        ready = False
        while time.time() < deadline:
            if cls.proc.poll() is not None:
                out, err = cls.proc.communicate()
                raise RuntimeError(f"uvicorn exited early: {out.decode()} {err.decode()}")
            try:
                status, _ = cls._raw_req("GET", "/api/health")
                if status == 200:
                    ready = True
                    break
            except Exception:
                time.sleep(0.2)
        if not ready:
            cls.proc.terminate()
            raise RuntimeError("uvicorn failed to become ready in time")

        # Seed two businesses and users with different roles directly in SQLite
        cls.biz_a = f"biz_a_{uuid.uuid4().hex[:8]}"
        cls.biz_b = f"biz_b_{uuid.uuid4().hex[:8]}"
        cls.owner_a = f"usr_owner_a_{uuid.uuid4().hex[:8]}"
        cls.manager_a = f"usr_mgr_a_{uuid.uuid4().hex[:8]}"
        cls.staff_a = f"usr_staff_a_{uuid.uuid4().hex[:8]}"
        cls.viewer_a = f"usr_viewer_a_{uuid.uuid4().hex[:8]}"
        cls.owner_b = f"usr_owner_b_{uuid.uuid4().hex[:8]}"
        cls.prod_a = f"prod_a_{uuid.uuid4().hex[:8]}"

        now_ts = datetime.now(timezone.utc).isoformat()
        with sqlite3.connect(cls.db_path) as conn:
            conn.execute("INSERT INTO businesses VALUES(?,?,?,?,?)", (cls.biz_a, "Shop A", "retail", "INR", now_ts))
            conn.execute("INSERT INTO businesses VALUES(?,?,?,?,?)", (cls.biz_b, "Shop B", "retail", "INR", now_ts))
            conn.execute("INSERT INTO users VALUES(?,?,?,?,?)", (cls.owner_a, cls.biz_a, "Owner A", "owner", now_ts))
            conn.execute("INSERT INTO users VALUES(?,?,?,?,?)", (cls.manager_a, cls.biz_a, "Manager A", "manager", now_ts))
            conn.execute("INSERT INTO users VALUES(?,?,?,?,?)", (cls.staff_a, cls.biz_a, "Staff A", "staff", now_ts))
            conn.execute("INSERT INTO users VALUES(?,?,?,?,?)", (cls.viewer_a, cls.biz_a, "Viewer A", "viewer", now_ts))
            conn.execute("INSERT INTO users VALUES(?,?,?,?,?)", (cls.owner_b, cls.biz_b, "Owner B", "owner", now_ts))
            conn.execute(
                """INSERT INTO products(id,business_id,name,sku,category,unit,quantity,reorder_level,cost_price,selling_price,attributes_json,created_at,updated_at)
                   VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                (cls.prod_a, cls.biz_a, "Maggi", "MAG01", "snacks", "pcs", 20.0, 5.0, 10.0, 14.0, "{}", now_ts, now_ts),
            )
            conn.commit()

        cls.tok_owner_a = auth.create_access_token(cls.owner_a, secret=TEST_APP_SECRET)
        cls.tok_manager_a = auth.create_access_token(cls.manager_a, secret=TEST_APP_SECRET)
        cls.tok_staff_a = auth.create_access_token(cls.staff_a, secret=TEST_APP_SECRET)
        cls.tok_viewer_a = auth.create_access_token(cls.viewer_a, secret=TEST_APP_SECRET)
        cls.tok_owner_b = auth.create_access_token(cls.owner_b, secret=TEST_APP_SECRET)
        cls.tok_platform_admin = auth.create_access_token(
            "platform-admin-1", role="platform_admin", secret=TEST_APP_SECRET
        )

    @classmethod
    def tearDownClass(cls):
        if getattr(cls, "proc", None) and cls.proc.poll() is None:
            cls.proc.terminate()
            try:
                cls.proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                cls.proc.kill()
        if getattr(cls, "tmp_dir", None):
            cls.tmp_dir.cleanup()

    @classmethod
    def _raw_req(cls, method: str, path: str, body=None, headers=None):
        url = cls.base_url + path
        req_headers = dict(headers or {})
        data = None
        if body is not None:
            if isinstance(body, bytes):
                data = body
            else:
                data = json.dumps(body).encode("utf-8")
                req_headers.setdefault("Content-Type", "application/json")
        req = urllib.request.Request(url, data=data, headers=req_headers, method=method)
        try:
            with urllib.request.urlopen(req, timeout=10) as res:
                raw = res.read().decode("utf-8", errors="replace")
                return res.status, raw
        except urllib.error.HTTPError as e:
            raw = e.read().decode("utf-8", errors="replace")
            return e.code, raw

    def req(self, method: str, path: str, body=None, token=None, headers=None):
        h = dict(headers or {})
        if token is not None:
            h["Authorization"] = f"Bearer {token}"
        status, raw = self._raw_req(method, path, body=body, headers=h)
        try:
            parsed = json.loads(raw)
        except Exception:
            parsed = raw
        return status, parsed

    def test_01_startup_fails_closed_when_app_secret_missing_or_default(self):
        for bad_secret in (None, "dev-only-change-me"):
            port = _free_port()
            env = os.environ.copy()
            env["DUKAANMITRA_DB"] = self.db_path
            env.pop("DUKAANMITRA_ENV", None)
            env.pop("TESTING", None)
            if bad_secret is None:
                env.pop("APP_SECRET", None)
            else:
                env["APP_SECRET"] = bad_secret

            p = subprocess.Popen(
                [sys.executable, "-m", "uvicorn", "app:app", "--host", "127.0.0.1", "--port", str(port)],
                cwd=AI_SERVICES_DIR,
                env=env,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
            )
            try:
                _, err = p.communicate(timeout=10)
                self.assertNotEqual(p.returncode, 0, f"Server should refuse to start with APP_SECRET={bad_secret!r}")
                self.assertIn("APP_SECRET", err.decode("utf-8", errors="replace"))
            finally:
                if p.poll() is None:
                    p.kill()

    def test_02_unauthenticated_requests_return_401(self):
        bid = self.biz_a
        # Exact acceptance criteria endpoints
        p_status, _ = self.req("POST", f"/api/businesses/{bid}/products", {"name": "canary-item", "quantity": 1})
        k_status, _ = self.req("POST", f"/api/businesses/{bid}/knowledge", {"title": "canary-note", "body": "unauth-test"})
        s_status, _ = self.req("POST", f"/api/v1/core-brain/subscription/{bid}/upgrade", {"target_tier": "gold_599"})
        l_status, _ = self.req("GET", f"/api/businesses/{bid}/products")
        sale_status, _ = self.req(
            "POST",
            f"/api/businesses/{bid}/sales",
            {"items": [{"product_id": self.prod_a, "quantity": 1}]},
        )
        comp_status, _ = self.req("POST", "/api/v1/company/profile", {"legal_name": "Evil Corp"})
        ondc_sync_status, _ = self.req("POST", f"/api/v1/ondc/catalog/{bid}/sync")
        wa_send_status, _ = self.req("POST", "/api/whatsapp/send", {"to": "+919999999999", "message": "spam"})
        create_biz_status, _ = self.req("POST", "/api/businesses", {"name": "Unauth Shop", "kind": "retail"})

        for name, code in [
            ("create_product", p_status),
            ("add_knowledge", k_status),
            ("upgrade_subscription", s_status),
            ("list_products", l_status),
            ("record_sale", sale_status),
            ("company_profile", comp_status),
            ("ondc_catalog_sync", ondc_sync_status),
            ("whatsapp_send", wa_send_status),
            ("create_business", create_biz_status),
        ]:
            self.assertEqual(code, 401, f"{name} returned {code} instead of 401")

    def test_03_cross_tenant_and_viewer_rejected_with_403(self):
        bid = self.biz_a
        # Owner of Business B targeting Business A -> 403
        for method, path, body in [
            ("GET", f"/api/businesses/{bid}/products", None),
            ("POST", f"/api/businesses/{bid}/products", {"name": "CrossTenant", "quantity": 1}),
            ("POST", f"/api/businesses/{bid}/knowledge", {"title": "T", "body": "B"}),
            ("POST", f"/api/businesses/{bid}/sales", {"items": [{"product_id": self.prod_a, "quantity": 1}]}),
            ("GET", f"/api/v1/core-brain/magic-insights/{bid}", None),
            ("POST", f"/api/v1/ondc/catalog/{bid}/sync", None),
        ]:
            code, _ = self.req(method, path, body=body, token=self.tok_owner_b)
            self.assertEqual(code, 403, f"Cross-tenant {method} {path} returned {code}")

        # Viewer of Business A can read, but cannot write (403)
        r_code, _ = self.req("GET", f"/api/businesses/{bid}/products", token=self.tok_viewer_a)
        self.assertEqual(r_code, 200)

        for method, path, body in [
            ("POST", f"/api/businesses/{bid}/products", {"name": "ViewerItem", "quantity": 1}),
            ("POST", f"/api/businesses/{bid}/knowledge", {"title": "T", "body": "B"}),
            ("POST", f"/api/businesses/{bid}/sales", {"items": [{"product_id": self.prod_a, "quantity": 1}]}),
            ("POST", f"/api/v1/ondc/catalog/{bid}/sync", None),
            ("POST", "/api/v1/company/profile", {"legal_name": "Viewer Corp"}),
        ]:
            code, _ = self.req(method, path, body=body, token=self.tok_viewer_a)
            self.assertEqual(code, 403, f"Viewer {method} {path} returned {code}")

    def test_04_owner_can_perform_authorized_operations_and_actor_id_derived_from_token(self):
        bid = self.biz_a
        # Even if client passes spoofed actor_id in query/body, server uses token subject
        code, data = self.req(
            "POST",
            f"/api/businesses/{bid}/products?actor_id=spoofed-actor",
            {"name": "Parle-G", "quantity": 10, "selling_price": 5.0},
            token=self.tok_owner_a,
        )
        self.assertEqual(code, 200)
        pid = data["id"]

        with sqlite3.connect(self.db_path) as conn:
            row = conn.execute(
                "SELECT actor_id FROM audit_log WHERE business_id=? AND entity_id=? AND action='product.created'",
                (bid, pid),
            ).fetchone()
            self.assertIsNotNone(row)
            self.assertEqual(row[0], self.owner_a)

        # Sale succeeds for staff, fails for viewer
        s_code, _ = self.req(
            "POST",
            f"/api/businesses/{bid}/sales",
            {"items": [{"product_id": pid, "quantity": 2}], "actor_id": "spoofed-actor"},
            token=self.tok_staff_a,
        )
        self.assertEqual(s_code, 200)

    def test_05_confirm_action_authorizes_authenticated_caller_not_pending_actor(self):
        bid = self.biz_a
        # Verify /api/agent/command requires auth and business membership
        unauth_cmd, _ = self.req("POST", "/api/agent/command", {"business_id": bid, "command": "low stock batao"})
        self.assertEqual(unauth_cmd, 401)
        cross_cmd, _ = self.req(
            "POST", "/api/agent/command", {"business_id": bid, "command": "low stock batao"}, token=self.tok_owner_b
        )
        self.assertEqual(cross_cmd, 403)
        ok_cmd, _ = self.req(
            "POST", "/api/agent/command", {"business_id": bid, "command": "low stock batao"}, token=self.tok_owner_a
        )
        self.assertEqual(ok_cmd, 200)

        # Seed a pending action created by owner_a
        action_id = f"act_{uuid.uuid4().hex[:8]}"
        payload = json.dumps({"product_id": self.prod_a, "delta": 5.0, "reason": "restock", "actor_id": self.owner_a})
        with sqlite3.connect(self.db_path) as conn:
            conn.execute(
                "INSERT INTO pending_actions VALUES(?,?,?,?,?,?,?)",
                (action_id, bid, self.owner_a, "stock_change", payload, "pending", datetime.now(timezone.utc).isoformat()),
            )
            conn.commit()

        # Unauthenticated confirm -> 401
        u_code, _ = self.req("POST", f"/api/agent/actions/{action_id}/confirm", {"approve": True})
        self.assertEqual(u_code, 401)

        # Staff of same business cannot approve owner's pending action -> 403
        st_code, _ = self.req(
            "POST",
            f"/api/agent/actions/{action_id}/confirm",
            {"approve": True},
            token=self.tok_staff_a,
        )
        self.assertEqual(st_code, 403)

        # Viewer of same business cannot approve -> 403
        v_code, _ = self.req(
            "POST",
            f"/api/agent/actions/{action_id}/confirm",
            {"approve": True},
            token=self.tok_viewer_a,
        )
        self.assertEqual(v_code, 403)

        # Owner of Business B cannot approve -> 403
        ob_code, _ = self.req(
            "POST",
            f"/api/agent/actions/{action_id}/confirm",
            {"approve": True},
            token=self.tok_owner_b,
        )
        self.assertEqual(ob_code, 403)

        # Manager of Business A CAN approve -> 200
        m_code, m_data = self.req(
            "POST",
            f"/api/agent/actions/{action_id}/confirm",
            {"approve": True},
            token=self.tok_manager_a,
        )
        self.assertEqual(m_code, 200)
        self.assertEqual(m_data["status"], "approved")

    def test_06_subscription_upgrade_restricted_to_billing_callback_or_platform_admin(self):
        bid = self.biz_a
        # Unauthenticated -> 401
        c1, _ = self.req("POST", f"/api/v1/core-brain/subscription/{bid}/upgrade", {"target_tier": "gold_599"})
        self.assertEqual(c1, 401)

        # Normal business owner cannot self-upgrade -> 403
        c2, _ = self.req(
            "POST",
            f"/api/v1/core-brain/subscription/{bid}/upgrade",
            {"target_tier": "gold_599"},
            token=self.tok_owner_a,
        )
        self.assertEqual(c2, 403)

        # Platform admin token -> 200
        c3, d3 = self.req(
            "POST",
            f"/api/v1/core-brain/subscription/{bid}/upgrade",
            {"target_tier": "silver_299"},
            token=self.tok_platform_admin,
        )
        self.assertEqual(c3, 200)
        self.assertEqual(d3["new_tier"], "silver_299")

        # Verified HMAC billing callback -> 200
        raw_payload = json.dumps({"target_tier": "gold_599"}).encode("utf-8")
        sig = "sha256=" + hmac.new(TEST_BILLING_SECRET.encode("utf-8"), raw_payload, hashlib.sha256).hexdigest()
        c4, d4 = self.req(
            "POST",
            f"/api/v1/core-brain/subscription/{bid}/upgrade",
            body=raw_payload,
            headers={"Content-Type": "application/json", "X-Billing-Signature": sig},
        )
        self.assertEqual(c4, 200)
        self.assertEqual(d4["new_tier"], "gold_599")

        # Invalid billing signature -> 401
        c5, _ = self.req(
            "POST",
            f"/api/v1/core-brain/subscription/{bid}/upgrade",
            body=raw_payload,
            headers={"Content-Type": "application/json", "X-Billing-Signature": "sha256=deadbeef"},
        )
        self.assertEqual(c5, 401)

    def test_07_public_allowlisted_routes_and_ondc_beckn_signature(self):
        # /api/health and /api/templates remain public
        h_code, h_data = self.req("GET", "/api/health")
        self.assertEqual(h_code, 200)
        self.assertTrue(h_data["ok"])

        t_code, t_data = self.req("GET", "/api/templates")
        self.assertEqual(t_code, 200)
        self.assertIn("retail", t_data)

        # GET /webhooks/whatsapp verification
        w_code, w_body = self.req(
            "GET",
            f"/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token={TEST_WA_VERIFY_TOKEN}&hub.challenge=hello123",
        )
        self.assertEqual(w_code, 200)
        self.assertEqual(w_body, "hello123")

        # POST /webhooks/whatsapp with valid Meta HMAC signature
        wa_raw = json.dumps({"entry": []}).encode("utf-8")
        wa_sig = "sha256=" + hmac.new(TEST_WA_APP_SECRET.encode("utf-8"), wa_raw, hashlib.sha256).hexdigest()
        wp_code, wp_data = self.req(
            "POST",
            "/webhooks/whatsapp",
            body=wa_raw,
            headers={"Content-Type": "application/json", "X-Hub-Signature-256": wa_sig},
        )
        self.assertEqual(wp_code, 200)
        self.assertTrue(wp_data["received"])

        # ONDC /search unauthenticated -> 401, with Beckn signature -> 200
        ondc_payload = {
            "context": {
                "domain": "nic2004:52110",
                "country": "IND",
                "city": "std:011",
                "action": "search",
                "core_version": "1.2.0",
                "bap_id": "buyerapp.ondc.org",
                "bap_uri": "https://buyerapp.ondc.org/protocol/v1",
                "transaction_id": "tx_123",
                "message_id": "msg_123",
            },
            "message": {"intent": {}},
        }
        ondc_raw = json.dumps(ondc_payload).encode("utf-8")
        o_unauth, _ = self.req("POST", "/api/v1/ondc/search", body=ondc_raw)
        self.assertEqual(o_unauth, 401)

        beckn_sig = "sha256=" + hmac.new(TEST_ONDC_SECRET.encode("utf-8"), ondc_raw, hashlib.sha256).hexdigest()
        o_signed, o_data = self.req(
            "POST",
            "/api/v1/ondc/search",
            body=ondc_raw,
            headers={"Content-Type": "application/json", "X-Beckn-Signature": beckn_sig},
        )
        self.assertEqual(o_signed, 200)
        self.assertEqual(o_data["context"]["action"], "on_search")

    def test_08_mrr_snapshot_routes_enforce_auth_and_tenant_rbac(self):
        bid = self.biz_a
        # POST /api/v1/core-brain/snapshots/run -> 401 unauth, 403 owner, 200 platform admin
        r1, _ = self.req("POST", "/api/v1/core-brain/snapshots/run")
        self.assertEqual(r1, 401)
        r2, _ = self.req("POST", "/api/v1/core-brain/snapshots/run", token=self.tok_owner_a)
        self.assertEqual(r2, 403)
        r3, _ = self.req("POST", "/api/v1/core-brain/snapshots/run", token=self.tok_platform_admin)
        self.assertEqual(r3, 200)

        # GET /api/v1/core-brain/snapshots/{business_id} -> 401 unauth, 403 cross-tenant, 200 member
        g1, _ = self.req("GET", f"/api/v1/core-brain/snapshots/{bid}")
        self.assertEqual(g1, 401)
        g2, _ = self.req("GET", f"/api/v1/core-brain/snapshots/{bid}", token=self.tok_owner_b)
        self.assertEqual(g2, 403)
        g3, d3 = self.req("GET", f"/api/v1/core-brain/snapshots/{bid}", token=self.tok_viewer_a)
        self.assertEqual(g3, 200)
        self.assertEqual(d3["business_id"], bid)


if __name__ == "__main__":
    unittest.main()
