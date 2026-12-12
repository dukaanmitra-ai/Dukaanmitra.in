"""
Unit & Integration tests for DukaanMitra MCP (Model Context Protocol) & External AI Integration.
Verifies Bearer authentication, tenant membership isolation, server-derived RBAC,
audit logging, and ai-plugin manifest configuration across both MCP endpoints:
- POST /api/v1/mcp/tools/call
- POST /api/mcp/call
"""

import asyncio
import json
import os
import sqlite3
import sys
import unittest
import uuid
from datetime import datetime, timedelta, timezone

AI_SERVICES_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, AI_SERVICES_DIR)

from app import app, init_db, DB_PATH, now
from extensions import init_extended_db
from superintelligence import init_superintelligence_db
from core_brain import init_core_brain_db


class _SimpleResponse:
    def __init__(self, status_code: int, body: bytes):
        self.status_code = status_code
        self.content = body

    def json(self):
        return json.loads(self.content.decode("utf-8"))


class _FallbackASGITestClient:
    """Zero-dependency ASGI client used when starlette TestClient's httpx backend is unavailable."""

    def __init__(self, asgi_app):
        self.asgi_app = asgi_app

    def _request(self, method: str, path: str, json_body=None, headers=None) -> _SimpleResponse:
        raw_body = b""
        req_headers = []
        if headers:
            for k, v in headers.items():
                req_headers.append((k.lower().encode("latin-1"), v.encode("latin-1")))
        if json_body is not None:
            raw_body = json.dumps(json_body).encode("utf-8")
            req_headers.append((b"content-type", b"application/json"))
            req_headers.append((b"content-length", str(len(raw_body)).encode("latin-1")))

        scope = {
            "type": "http",
            "asgi": {"version": "3.0"},
            "http_version": "1.1",
            "method": method.upper(),
            "scheme": "http",
            "path": path,
            "raw_path": path.encode("ascii"),
            "query_string": b"",
            "headers": req_headers,
            "client": ("127.0.0.1", 12345),
            "server": ("testserver", 80),
        }

        sent = False
        status_code = 500
        body_parts = []

        async def receive():
            nonlocal sent
            if not sent:
                sent = True
                return {"type": "http.request", "body": raw_body, "more_body": False}
            return {"type": "http.disconnect"}

        async def send(message):
            nonlocal status_code
            if message["type"] == "http.response.start":
                status_code = message["status"]
            elif message["type"] == "http.response.body":
                body_parts.append(message.get("body", b""))

        asyncio.run(self.asgi_app(scope, receive, send))
        return _SimpleResponse(status_code, b"".join(body_parts))

    def get(self, path: str, headers=None):
        return self._request("GET", path, headers=headers)

    def post(self, path: str, json=None, headers=None):
        return self._request("POST", path, json_body=json, headers=headers)


def _build_client(asgi_app):
    try:
        from fastapi.testclient import TestClient
        return TestClient(asgi_app)
    except RuntimeError:
        return _FallbackASGITestClient(asgi_app)

class TestMcpIntegration(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls._orig_jwt_secret = os.environ.get("JWT_SECRET")
        if not os.environ.get("JWT_SECRET"):
            os.environ["JWT_SECRET"] = "test-mcp-jwt-secret"
        init_db()
        init_extended_db(DB_PATH)
        init_superintelligence_db(DB_PATH)
        init_core_brain_db(DB_PATH)
        cls.client = _build_client(app)

    @classmethod
    def tearDownClass(cls):
        if cls._orig_jwt_secret is None:
            os.environ.pop("JWT_SECRET", None)
        else:
            os.environ["JWT_SECRET"] = cls._orig_jwt_secret

    def setUp(self):
        self.conn = sqlite3.connect(DB_PATH)
        self.conn.row_factory = sqlite3.Row
        self.conn.execute("PRAGMA foreign_keys=ON")

        ts = now()
        exp_future = (datetime.now(timezone.utc) + timedelta(hours=2)).isoformat()
        exp_past = (datetime.now(timezone.utc) - timedelta(hours=1)).isoformat()

        self.biz_a = f"mcp_biz_a_{uuid.uuid4().hex[:6]}"
        self.biz_b = f"mcp_biz_b_{uuid.uuid4().hex[:6]}"
        self.conn.execute("INSERT INTO businesses VALUES(?,?,?,?,?)", (self.biz_a, "Shop A Kirana", "retail", "INR", ts))
        self.conn.execute("INSERT INTO businesses VALUES(?,?,?,?,?)", (self.biz_b, "Shop B Store", "retail", "INR", ts))

        self.owner_a = f"owner_a_{uuid.uuid4().hex[:6]}"
        self.manager_a = f"mgr_a_{uuid.uuid4().hex[:6]}"
        self.staff_a = f"staff_a_{uuid.uuid4().hex[:6]}"
        self.viewer_a = f"viewer_a_{uuid.uuid4().hex[:6]}"
        self.owner_b = f"owner_b_{uuid.uuid4().hex[:6]}"

        self.conn.execute("INSERT INTO users VALUES(?,?,?,?,?)", (self.owner_a, self.biz_a, "Owner A", "owner", ts))
        self.conn.execute("INSERT INTO users VALUES(?,?,?,?,?)", (self.manager_a, self.biz_a, "Manager A", "manager", ts))
        self.conn.execute("INSERT INTO users VALUES(?,?,?,?,?)", (self.staff_a, self.biz_a, "Staff A", "staff", ts))
        self.conn.execute("INSERT INTO users VALUES(?,?,?,?,?)", (self.viewer_a, self.biz_a, "Viewer A", "viewer", ts))
        self.conn.execute("INSERT INTO users VALUES(?,?,?,?,?)", (self.owner_b, self.biz_b, "Owner B", "owner", ts))

        self.tok_owner_a = f"tok_owner_a_{uuid.uuid4().hex}"
        self.tok_manager_a = f"tok_mgr_a_{uuid.uuid4().hex}"
        self.tok_staff_a = f"tok_staff_a_{uuid.uuid4().hex}"
        self.tok_viewer_a = f"tok_viewer_a_{uuid.uuid4().hex}"
        self.tok_owner_b = f"tok_owner_b_{uuid.uuid4().hex}"
        self.tok_expired_a = f"tok_exp_a_{uuid.uuid4().hex}"

        tokens = [
            (self.tok_owner_a, self.owner_a, self.biz_a, "owner", exp_future, ts),
            (self.tok_manager_a, self.manager_a, self.biz_a, "manager", exp_future, ts),
            (self.tok_staff_a, self.staff_a, self.biz_a, "staff", exp_future, ts),
            (self.tok_viewer_a, self.viewer_a, self.biz_a, "viewer", exp_future, ts),
            (self.tok_owner_b, self.owner_b, self.biz_b, "owner", exp_future, ts),
            (self.tok_expired_a, self.owner_a, self.biz_a, "owner", exp_past, ts),
        ]
        self.conn.executemany("INSERT INTO auth_tokens VALUES(?,?,?,?,?,?)", tokens)

        self.prod_a = f"prod_a_{uuid.uuid4().hex[:6]}"
        self.conn.execute(
            """INSERT INTO products (id, business_id, name, sku, category, unit, quantity, reorder_level, cost_price, selling_price, attributes_json, created_at, updated_at)
               VALUES (?, ?, 'Aashirvaad Aata 10kg', 'AATA10', 'groceries', 'bag', 5, 10, 400.0, 450.0, '{}', ?, ?)""",
            (self.prod_a, self.biz_a, ts, ts),
        )
        self.conn.commit()

    def tearDown(self):
        biz_ids = (self.biz_a, self.biz_b)
        try:
            self.conn.execute("DELETE FROM sale_items WHERE sale_id IN (SELECT id FROM sales WHERE business_id IN (?, ?))", biz_ids)
            for table in ("audit_log", "proposals", "ledger_entries", "sales", "customers", "purchase_orders", "products", "auth_tokens", "users"):
                self.conn.execute(f"DELETE FROM {table} WHERE business_id IN (?, ?)", biz_ids)
            self.conn.execute("DELETE FROM businesses WHERE id IN (?, ?)", biz_ids)
            self.conn.commit()
        finally:
            self.conn.close()

    def _auth(self, token: str):
        return {"Authorization": f"Bearer {token}"}

    def test_01_ai_plugin_manifest_requires_bearer_auth(self):
        """Verifies /.well-known/ai-plugin.json advertises Bearer authentication, not none."""
        res = self.client.get("/.well-known/ai-plugin.json")
        self.assertEqual(res.status_code, 200)
        data = res.json()
        self.assertEqual(data["schema_version"], "v1")
        self.assertIn("dukaanmitra", data["name_for_model"])
        self.assertIn("api", data)
        self.assertNotEqual(data["auth"].get("type"), "none")
        self.assertEqual(data["auth"].get("authorization_type"), "bearer")

    def test_02_mcp_tools_list(self):
        """Verifies MCP tools listing endpoint."""
        res = self.client.get("/api/v1/mcp/tools/list")
        self.assertEqual(res.status_code, 200)
        data = res.json()
        self.assertIn("tools", data)
        tool_names = [t["name"] for t in data["tools"]]
        self.assertIn("get_inventory_summary", tool_names)
        self.assertIn("get_magic_insights", tool_names)
        self.assertIn("record_voice_transaction", tool_names)
        self.assertIn("get_supplier_mandi_arbitrage", tool_names)

    def test_03_unauthenticated_requests_return_401_on_both_endpoints(self):
        """Missing, malformed, invalid, and expired tokens must return HTTP 401 on both endpoints."""
        v1_payload = {
            "tool_name": "get_inventory_summary",
            "arguments": {"tenant_id": self.biz_a},
        }
        ext_payload = {
            "tool": "create_purchase_order_draft",
            "arguments": {
                "tenant_id": self.biz_a,
                "supplier_name": "Canary Wholesale Supplier",
                "items": [{"product_id": self.prod_a, "quantity": 5, "unit_cost": 400.0}],
            },
        }

        bad_headers_list = [
            None,
            {"Authorization": "Basic dXNlcjpwYXNz"},
            {"Authorization": "Bearer invalid_token_xyz"},
            {"Authorization": f"Bearer {self.tok_expired_a}"},
        ]
        for hdrs in bad_headers_list:
            r1 = self.client.post("/api/v1/mcp/tools/call", json=v1_payload, headers=hdrs)
            self.assertEqual(r1.status_code, 401, f"Expected 401 on v1 for headers={hdrs}, got {r1.status_code}")

            r2 = self.client.post("/api/mcp/call", json=ext_payload, headers=hdrs)
            self.assertEqual(r2.status_code, 401, f"Expected 401 on /api/mcp/call for headers={hdrs}, got {r2.status_code}")

    def test_04_cross_tenant_requests_return_403_across_all_tools(self):
        """Business B token requesting Business A tenant_id must return HTTP 403 for standard and Core Brain tools."""
        headers_b = self._auth(self.tok_owner_b)

        v1_cases = [
            ("get_inventory_summary", {"tenant_id": self.biz_a}),
            ("detect_stockout_risk", {"tenant_id": self.biz_a}),
            ("get_magic_insights", {"tenant_id": self.biz_a}),
            ("record_voice_transaction", {"tenant_id": self.biz_a, "voice_text": "Sharma ji ne 500 jama karwaye"}),
            ("get_supplier_mandi_arbitrage", {"tenant_id": self.biz_a}),
        ]
        for tool_name, args in v1_cases:
            res = self.client.post(
                "/api/v1/mcp/tools/call",
                json={"tool_name": tool_name, "arguments": args},
                headers=headers_b,
            )
            self.assertEqual(res.status_code, 403, f"Expected 403 on v1 {tool_name}, got {res.status_code}")

        ext_res = self.client.post(
            "/api/mcp/call",
            json={"tool": "get_inventory_summary", "arguments": {"tenant_id": self.biz_a}},
            headers=headers_b,
        )
        self.assertEqual(ext_res.status_code, 403)

    def test_05_po_approval_rejects_staff_and_viewer_even_with_spoofed_role(self):
        """Staff and viewer tokens cannot approve a PO even if approver_role='owner' is supplied."""
        create_res = self.client.post(
            "/api/mcp/call",
            json={
                "tool": "create_purchase_order_draft",
                "arguments": {
                    "tenant_id": self.biz_a,
                    "supplier_name": "Canary Wholesale Supplier",
                    "items": [{"product_id": self.prod_a, "quantity": 5, "unit_cost": 400.0}],
                },
            },
            headers=self._auth(self.tok_staff_a),
        )
        self.assertEqual(create_res.status_code, 200)
        order_id = create_res.json()["result"]["order_id"]

        for tok in (self.tok_staff_a, self.tok_viewer_a):
            v1_res = self.client.post(
                "/api/v1/mcp/tools/call",
                json={
                    "tool_name": "approve_purchase_order",
                    "arguments": {
                        "tenant_id": self.biz_a,
                        "order_id": order_id,
                        "action": "approve",
                        "approver_role": "owner",
                    },
                },
                headers=self._auth(tok),
            )
            self.assertEqual(v1_res.status_code, 403)

            ext_res = self.client.post(
                "/api/mcp/call",
                json={
                    "tool": "approve_purchase_order",
                    "arguments": {
                        "tenant_id": self.biz_a,
                        "order_id": order_id,
                        "action": "approve",
                        "approver_role": "owner",
                    },
                },
                headers=self._auth(tok),
            )
            self.assertEqual(ext_res.status_code, 403)

        # PO must remain in draft status
        status = self.conn.execute("SELECT status FROM purchase_orders WHERE id=?", (order_id,)).fetchone()["status"]
        self.assertEqual(status, "draft")

    def test_06_viewer_cannot_invoke_mutating_tools(self):
        """Viewer token is denied HTTP 403 for mutating tools."""
        headers_viewer = self._auth(self.tok_viewer_a)

        res_po = self.client.post(
            "/api/mcp/call",
            json={
                "tool": "create_purchase_order_draft",
                "arguments": {
                    "tenant_id": self.biz_a,
                    "supplier_name": "Supplier",
                    "items": [{"product_id": self.prod_a, "quantity": 2, "unit_cost": 400.0}],
                },
            },
            headers=headers_viewer,
        )
        self.assertEqual(res_po.status_code, 403)

        res_voice = self.client.post(
            "/api/v1/mcp/tools/call",
            json={
                "tool_name": "record_voice_transaction",
                "arguments": {
                    "tenant_id": self.biz_a,
                    "voice_text": "Sharma ji ne 500 jama karwaye",
                },
            },
            headers=headers_viewer,
        )
        self.assertEqual(res_voice.status_code, 403)

    def test_07_authorized_owner_and_manager_workflow_and_audit_log(self):
        """Valid owner/manager tokens can read inventory, create & approve PO, and run Core Brain tools with audit logging."""
        # Owner reads inventory via v1
        inv_res = self.client.post(
            "/api/v1/mcp/tools/call",
            json={"tool_name": "get_inventory_summary", "arguments": {"tenant_id": self.biz_a}},
            headers=self._auth(self.tok_owner_a),
        )
        self.assertEqual(inv_res.status_code, 200)
        inv_data = json.loads(inv_res.json()["content"][0]["text"])
        self.assertEqual(inv_data["tenant_id"], self.biz_a)
        self.assertEqual(inv_data["total_products"], 1)

        # Owner creates draft PO via /api/mcp/call
        draft_res = self.client.post(
            "/api/mcp/call",
            json={
                "tool": "create_purchase_order_draft",
                "arguments": {
                    "tenant_id": self.biz_a,
                    "supplier_name": "Authorized Supplier",
                    "items": [{"product_id": self.prod_a, "quantity": 5, "unit_cost": 400.0}],
                },
            },
            headers=self._auth(self.tok_owner_a),
        )
        self.assertEqual(draft_res.status_code, 200)
        order_id = draft_res.json()["result"]["order_id"]

        # Manager approves PO via v1
        approve_res = self.client.post(
            "/api/v1/mcp/tools/call",
            json={
                "tool_name": "approve_purchase_order",
                "arguments": {
                    "tenant_id": self.biz_a,
                    "order_id": order_id,
                    "action": "approve",
                },
            },
            headers=self._auth(self.tok_manager_a),
        )
        self.assertEqual(approve_res.status_code, 200)
        approve_data = json.loads(approve_res.json()["content"][0]["text"])
        self.assertTrue(approve_data["success"])
        self.assertEqual(approve_data["status"], "approved")
        self.assertEqual(approve_data["approved_by_role"], "manager")

        # Verify audit_log actor_id for both PO draft and approval
        draft_aud = self.conn.execute(
            "SELECT actor_id FROM audit_log WHERE entity_id=? AND action='PO_DRAFT_CREATED'",
            (order_id,),
        ).fetchone()
        self.assertEqual(draft_aud["actor_id"], self.owner_a)

        approve_aud = self.conn.execute(
            "SELECT actor_id FROM audit_log WHERE entity_id=? AND action='PO_APPROVED'",
            (order_id,),
        ).fetchone()
        self.assertEqual(approve_aud["actor_id"], self.manager_a)

        # Owner records voice transaction via v1 and audit_log captures actor_id
        voice_res = self.client.post(
            "/api/v1/mcp/tools/call",
            json={
                "tool_name": "record_voice_transaction",
                "arguments": {
                    "tenant_id": self.biz_a,
                    "voice_text": "Sharma ji ne 500 jama karwaye",
                },
            },
            headers=self._auth(self.tok_owner_a),
        )
        self.assertEqual(voice_res.status_code, 200)
        self.assertIn("jama", voice_res.json()["content"][0]["text"].lower())

        voice_aud = self.conn.execute(
            "SELECT actor_id FROM audit_log WHERE business_id=? AND action='VOICE_TRANSACTION_RECORDED'",
            (self.biz_a,),
        ).fetchone()
        self.assertIsNotNone(voice_aud)
        self.assertEqual(voice_aud["actor_id"], self.owner_a)

        # Statutory read-only tool works with valid token
        cal_res = self.client.post(
            "/api/v1/mcp/tools/call",
            json={"tool_name": "get_compliance_deadlines", "arguments": {"financial_year": "2026-27"}},
            headers=self._auth(self.tok_viewer_a),
        )
        self.assertEqual(cal_res.status_code, 200)


if __name__ == "__main__":
    unittest.main()
