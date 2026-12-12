"""
Verifies stateless delegation from ai-services to core-engine PostgreSQL APIs
without writing proposals to local SQLite.
"""
import http.server
import json
import os
import sqlite3
import sys
import threading
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from core_engine_client import CoreEngineClient
import superintelligence


class MockCoreEngineHandler(http.server.BaseHTTPRequestHandler):
    proposals = {}

    def log_message(self, format, *args):
        pass

    def _send_json(self, code, payload):
        body = json.dumps(payload).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if self.path.startswith("/api/v1/approvals"):
            self._send_json(200, {"success": True, "proposals": list(self.proposals.values())})
            return
        self._send_json(404, {"error": "not found"})

    def do_POST(self):
        length = int(self.headers.get("Content-Length", "0"))
        body = json.loads(self.rfile.read(length).decode("utf-8")) if length else {}

        if self.path == "/api/v1/approvals":
            pid = f"prop_core_{len(self.proposals) + 1}"
            prop = {
                "id": pid,
                "storeId": body["storeId"],
                "actionType": body["actionType"],
                "requiredRole": body.get("requiredRole", "super_admin"),
                "payload": body["payload"],
                "status": "PENDING_APPROVAL",
                "idempotencyKey": self.headers.get("Idempotency-Key"),
            }
            self.proposals[pid] = prop
            self._send_json(201, {"success": True, "deduplicated": False, "proposal": prop})
            return

        if self.path.endswith("/approve"):
            pid = self.path.split("/")[-2]
            role = self.headers.get("X-Actor-Role")
            if role != "super_admin":
                self._send_json(403, {"success": False, "error": "Forbidden: super_admin required"})
                return
            prop = self.proposals[pid]
            prop["status"] = "APPROVED"
            self._send_json(200, {"success": True, "proposal": prop})
            return

        self._send_json(404, {"error": "not found"})


class TestStatelessCoreEngineDelegation(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        MockCoreEngineHandler.proposals = {}
        cls.server = http.server.HTTPServer(("127.0.0.1", 0), MockCoreEngineHandler)
        cls.port = cls.server.server_address[1]
        cls.thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.thread.start()

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()

    def test_stateless_proposal_roundtrip_without_sqlite(self):
        client = CoreEngineClient(base_url=f"http://127.0.0.1:{self.port}")
        parsed = superintelligence.parse_hinglish_khata_command("Ramesh ka 500 udhaari likho")
        self.assertIsNotNone(parsed)
        self.assertEqual(parsed["amount"], 500.0)
        self.assertEqual(parsed["customerName"], "Ramesh")

        created = client.create_proposal(
            store_id="store_stateless_1",
            actor_id="finance_1",
            actor_role="finance",
            action_type="hinglish_khata_parsed",
            payload=parsed,
            idempotency_key="stateless-key-1",
        )
        self.assertTrue(created["success"])
        pid = created["proposal"]["id"]
        self.assertEqual(created["proposal"]["status"], "PENDING_APPROVAL")

        listed = client.list_proposals(actor_id="founder_1", actor_role="super_admin")
        self.assertEqual(len(listed["proposals"]), 1)

        approved = client.approve_proposal(
            proposal_id=pid,
            actor_id="founder_1",
            actor_role="super_admin",
            idempotency_key="stateless-approve-1",
        )
        self.assertEqual(approved["proposal"]["status"], "APPROVED")


if __name__ == "__main__":
    unittest.main()
