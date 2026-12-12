"""
Unit tests for DukaanMitra MCP (Model Context Protocol) & External AI Integration
"""

import unittest
import os
import sys
import uuid
from datetime import datetime, timezone, timedelta

AI_SERVICES_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, AI_SERVICES_DIR)

from fastapi.testclient import TestClient
from app import app, init_db, db, DB_PATH, now
from superintelligence import init_superintelligence_db

class TestMcpIntegration(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        init_db()
        init_superintelligence_db(DB_PATH)
        cls.client = TestClient(app)
        import sqlite3
        from datetime import datetime, timezone
        with sqlite3.connect(DB_PATH) as conn:
            conn.execute(
                "INSERT OR IGNORE INTO businesses (id, name, kind, currency, created_at) VALUES (?, ?, ?, ?, ?)",
                ("test_store_mcp", "MCP Test Store", "retail", "INR", datetime.now(timezone.utc).isoformat()),
            )
            conn.commit()

    def setUp(self):
        self.biz_id = f"test_store_mcp_{uuid.uuid4().hex[:6]}"
        self.user_id = f"user_mcp_{uuid.uuid4().hex[:6]}"
        self.token = f"tok_mcp_{uuid.uuid4().hex}"
        ts = now()
        exp = (datetime.now(timezone.utc) + timedelta(hours=2)).isoformat()
        with db() as conn:
            conn.execute("INSERT INTO businesses VALUES(?,?,?,?,?)", (self.biz_id, "MCP Test Store", "retail", "INR", ts))
            conn.execute("INSERT INTO users VALUES(?,?,?,?,?)", (self.user_id, self.biz_id, "MCP Owner", "owner", ts))
            conn.execute("INSERT INTO auth_tokens VALUES(?,?,?,?,?,?)", (self.token, self.user_id, self.biz_id, "owner", exp, ts))
            conn.commit()

    def tearDown(self):
        with db() as conn:
            conn.execute("DELETE FROM ledger_entries WHERE business_id=?", (self.biz_id,))
            conn.execute("DELETE FROM proposals WHERE business_id=?", (self.biz_id,))
            conn.execute("DELETE FROM customers WHERE business_id=?", (self.biz_id,))
            conn.execute("DELETE FROM auth_tokens WHERE business_id=?", (self.biz_id,))
            conn.execute("DELETE FROM users WHERE business_id=?", (self.biz_id,))
            conn.execute("DELETE FROM businesses WHERE id=?", (self.biz_id,))
            conn.commit()

    def test_01_ai_plugin_manifest(self):
        """Verifies /.well-known/ai-plugin.json declares Bearer authentication."""
        res = self.client.get("/.well-known/ai-plugin.json")
        self.assertEqual(res.status_code, 200)
        data = res.json()
        self.assertEqual(data["schema_version"], "v1")
        self.assertIn("dukaanmitra", data["name_for_model"])
        self.assertEqual(data["auth"]["type"], "user_http")
        self.assertEqual(data["auth"]["authorization_type"], "bearer")
        self.assertIn("api", data)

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
        approve_po = next(t for t in data["tools"] if t["name"] == "approve_purchase_order")
        self.assertNotIn("approver_role", approve_po["inputSchema"]["properties"])

    def test_03_mcp_tool_execution_requires_auth_and_creates_proposal(self):
        """Verifies MCP tool call rejects unauthenticated requests with 401 and creates pending proposal when authenticated."""
        payload = {
            "tool_name": "record_voice_transaction",
            "arguments": {
                "tenant_id": self.biz_id,
                "voice_text": "Sharma ji ne 500 jama karwaye"
            }
        }
        unauth_res = self.client.post("/api/v1/mcp/tools/call", json=payload)
        self.assertEqual(unauth_res.status_code, 401)

        res = self.client.post(
            "/api/v1/mcp/tools/call",
            json=payload,
            headers={"Authorization": f"Bearer {self.token}"},
        )
        self.assertEqual(res.status_code, 200)
        data = res.json()
        self.assertIn("content", data)
        self.assertIn("jama", data["content"][0]["text"].lower())
        details = data["content"][0]["details"]
        self.assertEqual(details["type"], "proposal_created")
        self.assertEqual(details["status"], "pending_approval")
        self.assertTrue(details["requires_approval"])

if __name__ == '__main__':
    unittest.main()
