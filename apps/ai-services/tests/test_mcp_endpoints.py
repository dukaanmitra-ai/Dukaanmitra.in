"""
Unit & security tests for DukaanMitra MCP (Model Context Protocol) & External AI Integration
"""

import unittest
import os
import sys
import json
from datetime import datetime, timezone

AI_SERVICES_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, AI_SERVICES_DIR)

os.environ.setdefault("MCP_AUTH_SECRET", "test-mcp-secret-key-for-unit-tests")

from fastapi.testclient import TestClient
from app import app, init_db, db
from mcp_server import issue_mcp_token


class TestMcpIntegration(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        init_db()
        with db() as conn:
            conn.execute(
                """CREATE TABLE IF NOT EXISTS purchase_orders (
                    id TEXT PRIMARY KEY,
                    business_id TEXT NOT NULL,
                    supplier_name TEXT NOT NULL,
                    items_json TEXT NOT NULL,
                    total_amount REAL NOT NULL,
                    status TEXT NOT NULL DEFAULT 'draft',
                    created_at TEXT NOT NULL
                )"""
            )
            now_iso = datetime.now(timezone.utc).isoformat()
            conn.execute(
                "INSERT OR IGNORE INTO businesses (id, name, kind, currency, created_at) VALUES (?, ?, ?, ?, ?)",
                ("test_store_mcp", "Test MCP Store", "retail", "INR", now_iso),
            )
            conn.execute(
                "INSERT OR IGNORE INTO businesses (id, name, kind, currency, created_at) VALUES (?, ?, ?, ?, ?)",
                ("other_tenant_store", "Other Tenant Store", "retail", "INR", now_iso),
            )
            conn.execute(
                """INSERT OR REPLACE INTO purchase_orders (id, business_id, supplier_name, items_json, total_amount, status, created_at)
                   VALUES (?, ?, ?, ?, ?, 'draft', ?)""",
                ("po_test_sec_1", "test_store_mcp", "Sharma Traders", "[]", 1500.0, now_iso),
            )
            conn.commit()
        cls.client = TestClient(app)

    def _auth_header(self, tenant_id: str = "test_store_mcp", role: str = "owner"):
        token = issue_mcp_token(tenant_id=tenant_id, role=role, sub=f"user_{role}")
        return {"Authorization": f"Bearer {token}"}

    def test_01_ai_plugin_manifest_declares_bearer_auth(self):
        """Verifies /.well-known/ai-plugin.json declares bearer auth instead of none."""
        res = self.client.get("/.well-known/ai-plugin.json")
        self.assertEqual(res.status_code, 200)
        data = res.json()
        self.assertEqual(data["schema_version"], "v1")
        self.assertIn("dukaanmitra", data["name_for_model"])
        self.assertIn("api", data)
        self.assertNotEqual(data["auth"].get("type"), "none")
        self.assertEqual(data["auth"].get("authorization_type"), "bearer")

    def test_02_unauthenticated_mcp_requests_return_401(self):
        """Verifies unauthenticated calls to MCP endpoints return HTTP 401."""
        res_list = self.client.get("/api/v1/mcp/tools/list")
        self.assertEqual(res_list.status_code, 401)

        res_call = self.client.post(
            "/api/v1/mcp/tools/call",
            json={"tool_name": "get_inventory_summary", "arguments": {"tenant_id": "test_store_mcp"}},
        )
        self.assertEqual(res_call.status_code, 401)

    def test_03_mcp_tools_list_authenticated(self):
        """Verifies authenticated MCP tools listing endpoint."""
        res = self.client.get("/api/v1/mcp/tools/list", headers=self._auth_header())
        self.assertEqual(res.status_code, 200)
        data = res.json()
        self.assertIn("tools", data)
        tool_names = [t["name"] for t in data["tools"]]
        self.assertIn("get_inventory_summary", tool_names)
        self.assertIn("get_magic_insights", tool_names)
        self.assertIn("record_voice_transaction", tool_names)
        self.assertIn("get_supplier_mandi_arbitrage", tool_names)

    def test_04_mcp_tool_execution_authenticated(self):
        """Verifies authenticated MCP tool call execution."""
        payload = {
            "tool_name": "record_voice_transaction",
            "arguments": {
                "tenant_id": "test_store_mcp",
                "voice_text": "Sharma ji ne 500 jama karwaye",
            },
        }
        res = self.client.post(
            "/api/v1/mcp/tools/call",
            json=payload,
            headers=self._auth_header(tenant_id="test_store_mcp", role="owner"),
        )
        self.assertEqual(res.status_code, 200)
        data = res.json()
        self.assertIn("content", data)
        self.assertIn("jama", data["content"][0]["text"].lower())

    def test_05_approve_po_rejects_spoofed_approver_role(self):
        """Staff token passing spoofed approver_role='owner' must fail with HTTP 403."""
        payload = {
            "tool_name": "approve_purchase_order",
            "arguments": {
                "tenant_id": "test_store_mcp",
                "order_id": "po_test_sec_1",
                "action": "approve",
                "approver_role": "owner",
            },
        }
        res = self.client.post(
            "/api/v1/mcp/tools/call",
            json=payload,
            headers=self._auth_header(tenant_id="test_store_mcp", role="staff"),
        )
        self.assertEqual(res.status_code, 403)
        with db() as conn:
            row = conn.execute("SELECT status FROM purchase_orders WHERE id=?", ("po_test_sec_1",)).fetchone()
            self.assertEqual(row["status"], "draft")

    def test_06_cross_tenant_argument_rejected_with_403(self):
        """Token for test_store_mcp cannot access other_tenant_store via argument spoofing."""
        payload = {
            "tool_name": "get_inventory_summary",
            "arguments": {
                "tenant_id": "other_tenant_store",
            },
        }
        res = self.client.post(
            "/api/v1/mcp/tools/call",
            json=payload,
            headers=self._auth_header(tenant_id="test_store_mcp", role="owner"),
        )
        self.assertEqual(res.status_code, 403)

    def test_07_approve_po_succeeds_for_verified_owner(self):
        """Verified owner token approves PO even if approver_role argument is omitted or low-privilege."""
        payload = {
            "tool_name": "approve_purchase_order",
            "arguments": {
                "tenant_id": "test_store_mcp",
                "order_id": "po_test_sec_1",
                "action": "approve",
                "approver_role": "staff",
            },
        }
        res = self.client.post(
            "/api/v1/mcp/tools/call",
            json=payload,
            headers=self._auth_header(tenant_id="test_store_mcp", role="owner"),
        )
        self.assertEqual(res.status_code, 200)
        body = json.loads(res.json()["content"][0]["text"])
        self.assertTrue(body["success"])
        self.assertEqual(body["status"], "approved")
        self.assertEqual(body["approved_by_role"], "owner")


if __name__ == "__main__":
    unittest.main()
