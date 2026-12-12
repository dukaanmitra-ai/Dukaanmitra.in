"""
Unit tests for DukaanMitra MCP (Model Context Protocol) & External AI Integration
"""

import unittest
import os
import sys
import sqlite3
import uuid
from datetime import datetime, timezone, timedelta

AI_SERVICES_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, AI_SERVICES_DIR)

from fastapi.testclient import TestClient
from app import app, init_db, DB_PATH
import superintelligence

class TestMcpIntegration(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        init_db()
        superintelligence.init_superintelligence_db(DB_PATH)
        cls.client = TestClient(app)
        cls.biz_id = "test_store_mcp"
        cls.user_id = f"usr_mcp_{uuid.uuid4().hex[:6]}"
        cls.token = f"tok_mcp_{uuid.uuid4().hex}"
        now_ts = datetime.now(timezone.utc).isoformat()
        exp_ts = (datetime.now(timezone.utc) + timedelta(hours=2)).isoformat()
        with sqlite3.connect(DB_PATH) as conn:
            conn.execute(
                "INSERT OR IGNORE INTO businesses (id, name, kind, currency, created_at) VALUES (?, ?, ?, ?, ?)",
                (cls.biz_id, "MCP Test Store", "retail", "INR", now_ts),
            )
            conn.execute("INSERT OR IGNORE INTO users VALUES(?,?,?,?,?)", (cls.user_id, cls.biz_id, "MCP Owner", "owner", now_ts))
            conn.execute("INSERT OR REPLACE INTO auth_tokens VALUES(?,?,?,?,?,?)", (cls.token, cls.user_id, cls.biz_id, "owner", exp_ts, now_ts))
            conn.commit()
        cls.headers = {"Authorization": f"Bearer {cls.token}"}

    def test_01_ai_plugin_manifest(self):
        """Verifies /.well-known/ai-plugin.json for ChatGPT & Gemini Extensions."""
        res = self.client.get("/.well-known/ai-plugin.json")
        self.assertEqual(res.status_code, 200)
        data = res.json()
        self.assertEqual(data["schema_version"], "v1")
        self.assertIn("dukaanmitra", data["name_for_model"])
        self.assertIn("api", data)

    def test_02_mcp_tools_list(self):
        """Verifies MCP tools listing endpoint."""
        res = self.client.get("/api/v1/mcp/tools/list", headers=self.headers)
        self.assertEqual(res.status_code, 200)
        data = res.json()
        self.assertIn("tools", data)
        tool_names = [t["name"] for t in data["tools"]]
        self.assertIn("get_inventory_summary", tool_names)
        self.assertIn("get_magic_insights", tool_names)
        self.assertIn("record_voice_transaction", tool_names)
        self.assertIn("get_supplier_mandi_arbitrage", tool_names)

    def test_03_mcp_tool_execution(self):
        """Verifies MCP tool call execution."""
        payload = {
            "tool_name": "record_voice_transaction",
            "arguments": {
                "tenant_id": self.biz_id,
                "voice_text": "Sharma ji ne 500 jama karwaye"
            }
        }
        res = self.client.post("/api/v1/mcp/tools/call", json=payload, headers=self.headers)
        self.assertEqual(res.status_code, 200)
        data = res.json()
        self.assertIn("content", data)
        self.assertIn("jama", data["content"][0]["text"].lower())

if __name__ == '__main__':
    unittest.main()
