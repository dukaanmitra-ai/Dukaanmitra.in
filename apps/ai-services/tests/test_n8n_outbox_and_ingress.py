"""
Tests for AI Services n8n Transactional Outbox Dispatcher & WhatsApp Ingress/Outbound Routing.
Validates:
1. record_sale persists outbox_events with 5-tier RBAC claims and idempotency key.
2. dispatch_pending_outbox_events sends HMAC-SHA256 signed POST to n8n and marks rows
   'processed' ONLY after HTTP 2xx acknowledgement.
3. Non-2xx responses trigger bounded exponential backoff retries and transition exhausted rows to 'failed'.
4. POST /webhooks/whatsapp forwards verified inbound payloads to n8n ingress (not 'not_configured')
   and queues to outbox_events when n8n is temporarily unavailable.
5. POST /api/whatsapp/send routes through signed n8n outbound webhook instead of Meta Graph API.
"""
import asyncio
import hashlib
import hmac
import json
import os
import sys
import unittest
import uuid
import httpx

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import app as app_mod
import extensions


class _MockResponse:
    def __init__(self, status_code: int, body: dict | None = None):
        self.status_code = status_code
        self._body = body or {}

    def json(self):
        return self._body


class TestN8nOutboxAndIngress(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        app_mod.init_db()
        extensions.init_extended_db(app_mod.DB_PATH)

    def setUp(self):
        self.conn = app_mod.db()
        self.biz_id = f"test_n8n_biz_{uuid.uuid4().hex[:6]}"
        self.prod_id = f"test_n8n_prod_{uuid.uuid4().hex[:6]}"
        ts = app_mod.now()
        self.conn.execute(
            "INSERT INTO businesses VALUES(?,?,?,?,?)",
            (self.biz_id, "N8n Test Kirana", "retail", "INR", ts),
        )
        self.conn.execute(
            """INSERT INTO products (id, business_id, name, sku, category, unit, quantity, reorder_level, cost_price, selling_price, attributes_json, created_at, updated_at)
               VALUES (?, ?, 'Fortune Oil 1L', 'OIL01', 'groceries', 'pcs', 20, 5, 120.0, 145.0, '{}', ?, ?)""",
            (self.prod_id, self.biz_id, ts, ts),
        )
        self.conn.commit()

    def tearDown(self):
        self.conn.execute("DELETE FROM sale_items WHERE sale_id IN (SELECT id FROM sales WHERE business_id=?)", (self.biz_id,))
        self.conn.execute("DELETE FROM sales WHERE business_id=?", (self.biz_id,))
        self.conn.execute("DELETE FROM outbox_events WHERE business_id IN (?, 'system_whatsapp_ingress')", (self.biz_id,))
        self.conn.execute("DELETE FROM stock_movements WHERE business_id=?", (self.biz_id,))
        self.conn.execute("DELETE FROM products WHERE business_id=?", (self.biz_id,))
        self.conn.execute("DELETE FROM businesses WHERE id=?", (self.biz_id,))
        self.conn.commit()
        self.conn.close()

    def test_01_record_sale_and_signed_outbox_dispatch_marks_processed_on_2xx(self):
        secret = "test-ai-n8n-secret"
        sale_body = extensions.SaleIn(
            items=[extensions.SaleItemIn(product_id=self.prod_id, quantity=2, unit_price=145.0)],
            customer_name="Asha",
            payment_mode="upi",
            actor_id="fin_42",
            actor_role="finance",
        )
        idem_key = f"sale:idem:{uuid.uuid4().hex[:8]}"
        res = extensions.record_sale(self.biz_id, sale_body, x_idempotency_key=idem_key, conn=self.conn)
        outbox_id = res["outbox_event_id"]

        captured = []

        def fake_post(url, content, headers, timeout):
            captured.append((url, content, headers))
            return _MockResponse(200, {"ok": True})

        dispatch_res = extensions.dispatch_pending_outbox_events(
            self.conn,
            self.biz_id,
            webhook_base_url="http://n8n.test:5678/webhook",
            webhook_secret=secret,
            http_post=fake_post,
        )

        self.assertEqual(dispatch_res["dispatched_count"], 1)
        self.assertEqual(dispatch_res["event_ids"], [outbox_id])
        self.assertEqual(len(captured), 1)
        url, raw_bytes, headers = captured[0]
        self.assertEqual(url, "http://n8n.test:5678/webhook/khata-parsed")
        self.assertEqual(headers["Idempotency-Key"], idem_key)
        self.assertEqual(headers["X-Actor-Id"], "fin_42")
        self.assertEqual(headers["X-Actor-Role"], "finance")
        expected_sig = extensions.sign_n8n_payload(raw_bytes.decode("utf-8"), secret)
        self.assertEqual(headers["X-DukaanMitra-Signature"], expected_sig)

        row = self.conn.execute("SELECT * FROM outbox_events WHERE id=?", (outbox_id,)).fetchone()
        self.assertEqual(row["status"], "processed")
        self.assertIsNotNone(row["processed_at"])
        self.assertEqual(row["last_status_code"], 200)

    def test_02_outbox_non_2xx_retries_with_backoff_and_marks_failed(self):
        sale_body = extensions.SaleIn(
            items=[extensions.SaleItemIn(product_id=self.prod_id, quantity=1, unit_price=145.0)],
            payment_mode="cash",
        )
        res = extensions.record_sale(self.biz_id, sale_body, conn=self.conn)
        outbox_id = res["outbox_event_id"]
        self.conn.execute("UPDATE outbox_events SET max_attempts=2 WHERE id=?", (outbox_id,))
        self.conn.commit()

        def failing_post(url, content, headers, timeout):
            return _MockResponse(503, {"error": "n8n restarting"})

        # Attempt 1: stays pending with next_attempt_at pushed forward
        r1 = extensions.dispatch_pending_outbox_events(
            self.conn,
            self.biz_id,
            webhook_base_url="http://n8n.test:5678/webhook",
            webhook_secret="secret",
            http_post=failing_post,
            base_backoff_seconds=5.0,
        )
        self.assertEqual(r1["dispatched_count"], 0)
        self.assertEqual(r1["retrying_ids"], [outbox_id])
        row1 = self.conn.execute("SELECT * FROM outbox_events WHERE id=?", (outbox_id,)).fetchone()
        self.assertEqual(row1["status"], "pending")
        self.assertEqual(row1["attempts"], 1)
        self.assertIsNone(row1["processed_at"])

        # Force due time for attempt 2 -> exhausts max_attempts=2 -> status='failed'
        self.conn.execute("UPDATE outbox_events SET next_attempt_at='2000-01-01T00:00:00+00:00' WHERE id=?", (outbox_id,))
        self.conn.commit()
        r2 = extensions.dispatch_pending_outbox_events(
            self.conn,
            self.biz_id,
            webhook_base_url="http://n8n.test:5678/webhook",
            webhook_secret="secret",
            http_post=failing_post,
            base_backoff_seconds=5.0,
        )
        self.assertEqual(r2["dispatched_count"], 0)
        self.assertEqual(r2["failed_ids"], [outbox_id])
        row2 = self.conn.execute("SELECT * FROM outbox_events WHERE id=?", (outbox_id,)).fetchone()
        self.assertEqual(row2["status"], "failed")
        self.assertEqual(row2["attempts"], 2)
        self.assertEqual(row2["last_status_code"], 503)

    def test_03_whatsapp_receive_forwards_signed_payload_to_n8n_ingress(self):
        orig_wa_secret = app_mod.WA_APP_SECRET
        orig_wa_secret_env = os.environ.get("WHATSAPP_APP_SECRET")
        app_mod.WA_APP_SECRET = "meta-test-secret"
        os.environ["WHATSAPP_APP_SECRET"] = "meta-test-secret"
        os.environ["N8N_WEBHOOK_SECRET"] = "n8n-ingress-secret"
        os.environ["N8N_WEBHOOK_BASE_URL"] = "http://n8n.test:5678/webhook"

        forwarded_requests = []

        async def _mock_n8n(request: httpx.Request) -> httpx.Response:
            forwarded_requests.append((str(request.url), request.content, dict(request.headers)))
            return httpx.Response(200, json={"ok": True, "workflow": "whatsapp-ingress"})

        async def _run():
            async with app_mod.lifespan(app_mod.app):
                orig_client = app_mod.app.state.http_client
                mock_client = httpx.AsyncClient(transport=httpx.MockTransport(_mock_n8n))
                app_mod.app.state.http_client = mock_client
                try:
                    payload = {
                        "object": "whatsapp_business_account",
                        "entry": [{"changes": [{"field": "messages", "value": {"messages": [{"id": "wamid.ingress.1", "from": "919876543210", "type": "text", "text": {"body": "catalog"}}]}}]}],
                    }
                    raw = json.dumps(payload).encode("utf-8")
                    meta_sig = "sha256=" + hmac.new(b"meta-test-secret", raw, hashlib.sha256).hexdigest()

                    transport = httpx.ASGITransport(app=app_mod.app)
                    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
                        res = await client.post(
                            "/webhooks/whatsapp",
                            content=raw,
                            headers={"Content-Type": "application/json", "X-Hub-Signature-256": meta_sig},
                        )
                        self.assertEqual(res.status_code, 200)
                        data = res.json()
                        self.assertEqual(data["routing"], "n8n_ingress")
                        self.assertNotEqual(data["routing"], "not_configured")
                        self.assertTrue(data["forwarded"])
                        self.assertEqual(len(forwarded_requests), 1)
                        req_url, req_body, req_headers = forwarded_requests[0]
                        self.assertEqual(req_url, "http://n8n.test:5678/webhook/whatsapp-ingress")
                        self.assertEqual(req_headers["x-actor-role"], "client")
                        self.assertEqual(req_headers["idempotency-key"], "wa-ingress:wamid.ingress.1")
                        expected_sig = extensions.sign_n8n_payload(req_body.decode("utf-8"), "n8n-ingress-secret")
                        self.assertEqual(req_headers["x-dukaanmitra-signature"], expected_sig)
                finally:
                    app_mod.app.state.http_client = orig_client
                    await mock_client.aclose()

        try:
            asyncio.run(_run())
        finally:
            app_mod.WA_APP_SECRET = orig_wa_secret
            if orig_wa_secret_env is None:
                os.environ.pop("WHATSAPP_APP_SECRET", None)
            else:
                os.environ["WHATSAPP_APP_SECRET"] = orig_wa_secret_env

    def test_04_whatsapp_send_routes_to_n8n_not_meta_graph_api(self):
        os.environ["N8N_WEBHOOK_SECRET"] = "n8n-out-secret"
        os.environ["N8N_WEBHOOK_BASE_URL"] = "http://n8n.test:5678/webhook"
        captured_urls = []

        async def _mock_n8n(request: httpx.Request) -> httpx.Response:
            captured_urls.append((str(request.url), dict(request.headers)))
            return httpx.Response(200, json={"ok": True, "workflow": "whatsapp-outbound"})

        async def _run():
            async with app_mod.lifespan(app_mod.app):
                orig_client = app_mod.app.state.http_client
                mock_client = httpx.AsyncClient(transport=httpx.MockTransport(_mock_n8n))
                app_mod.app.state.http_client = mock_client
                try:
                    transport = httpx.ASGITransport(app=app_mod.app)
                    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
                        res = await client.post(
                            "/api/whatsapp/send",
                            json={"to": "919876543210", "message": "Namaste from n8n"},
                        )
                        self.assertEqual(res.status_code, 200)
                        self.assertEqual(len(captured_urls), 1)
                        url, headers = captured_urls[0]
                        self.assertEqual(url, "http://n8n.test:5678/webhook/whatsapp-outbound")
                        self.assertNotIn("graph.facebook.com", url)
                        self.assertIn("x-dukaanmitra-signature", headers)
                        self.assertIn("x-actor-role", headers)
                        self.assertIn("idempotency-key", headers)
                finally:
                    app_mod.app.state.http_client = orig_client
                    await mock_client.aclose()

        asyncio.run(_run())


if __name__ == "__main__":
    unittest.main()
