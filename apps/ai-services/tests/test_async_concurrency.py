"""
Concurrency, Event-Loop Responsiveness, and Regression Tests for apps/ai-services.

Verifies:
1. GET /api/health stays under 15 ms during a concurrent 500 ms POST /api/whatsapp/send call.
2. POST /api/v1/core-brain/autopilot-marketing/{business_id} runs 10 x 200 ms OpenWA calls
   concurrently in under 400 ms while GET /api/health stays under 15 ms, and caps concurrency
   at 10 via asyncio.Semaphore(10).
3. Concurrent ASGI requests across POST /api/uploads, POST /api/v1/core-brain/upload-csv/{business_id},
   POST /api/v1/whatsapp/webhook, and GET /api/v1/mowglai/projects succeed with zero
   sqlite3.ProgrammingError and zero "database is locked" errors.
4. Regression guards: no blocking urllib.request.urlopen in app.py / core_brain.py,
   pure sync handlers are registered as def (not async def), POST /webhooks/whatsapp
   remains async def, and SQLite connections configure WAL mode + busy_timeout=5000.
"""

import asyncio
import hashlib
import hmac
import inspect
import json
import os
import pathlib
import sqlite3
import sys
import tempfile
import time
import unittest
import uuid
from datetime import datetime, timedelta, timezone

import httpx

AI_SERVICES_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if AI_SERVICES_DIR not in sys.path:
    sys.path.insert(0, AI_SERVICES_DIR)

import app as app_mod
import auth as auth_mod
import core_brain
import dukaanmitra_platform


class TestAsyncConcurrencyAndRegression(unittest.TestCase):
    def setUp(self):
        self._orig_db = app_mod.DB_PATH
        self._orig_wa_token = app_mod.WA_ACCESS_TOKEN
        self._orig_wa_phone = app_mod.WA_PHONE_NUMBER_ID
        self._orig_wa_secret = os.environ.get("WHATSAPP_APP_SECRET")
        self._orig_jwt_secret = os.environ.get("JWT_SECRET")
        os.environ["WHATSAPP_APP_SECRET"] = "test-concurrency-wa-secret"
        os.environ["JWT_SECRET"] = "test-concurrency-jwt-secret"
        self._tmp_dir = tempfile.TemporaryDirectory()
        self.test_db = os.path.join(self._tmp_dir.name, "concurrency_test.db")
        app_mod.DB_PATH = self.test_db
        app_mod.init_db()
        core_brain.init_core_brain_db(self.test_db)
        dukaanmitra_platform.init_platform_db(self.test_db)
        self._uploaded_files = []

    def tearDown(self):
        for p in self._uploaded_files:
            try:
                if os.path.exists(p):
                    os.unlink(p)
            except OSError:
                pass
        app_mod.DB_PATH = self._orig_db
        app_mod.WA_ACCESS_TOKEN = self._orig_wa_token
        app_mod.WA_PHONE_NUMBER_ID = self._orig_wa_phone
        if self._orig_wa_secret is None:
            os.environ.pop("WHATSAPP_APP_SECRET", None)
        else:
            os.environ["WHATSAPP_APP_SECRET"] = self._orig_wa_secret
        if self._orig_jwt_secret is None:
            os.environ.pop("JWT_SECRET", None)
        else:
            os.environ["JWT_SECRET"] = self._orig_jwt_secret
        self._tmp_dir.cleanup()

    def _auth_headers(self, tenant_id: str = "biz_conc", role: str = "owner") -> dict:
        token = auth_mod.create_access_token(sub="usr_conc", tenant_id=tenant_id, role=role)
        return {"Authorization": f"Bearer {token}"}

    def _seed_missed_customers(self, biz_id: str, count: int):
        now = datetime.now(timezone.utc)
        conn = sqlite3.connect(self.test_db)
        conn.execute(
            "INSERT INTO businesses (id, name, kind, currency, created_at) VALUES(?,?,?,?,?)",
            (biz_id, "Concurrency Test Kirana", "retail", "INR", now.isoformat()),
        )
        for i in range(count):
            phone = f"982900{i:04d}"
            name = f"Customer {i}"
            for days_ago in (70, 55, 40):
                d = (now - timedelta(days=days_ago)).strftime("%Y-%m-%d")
                sale_id = str(uuid.uuid4())
                conn.execute(
                    """
                    INSERT INTO sales
                    (id, business_id, idempotency_key, customer_name, customer_phone, items_json, total_amount, payment_mode, status, sale_date, source, created_at)
                    VALUES(?,?,?,?,?,?,?,?,?,?,?,?)
                    """,
                    (
                        sale_id,
                        biz_id,
                        f"seed_{sale_id}",
                        name,
                        phone,
                        json.dumps([{"name": "Atta 10kg", "quantity": 1, "price": 380}]),
                        380.0,
                        "cash",
                        "completed",
                        d,
                        "test_seed",
                        now.isoformat(),
                    ),
                )
        conn.commit()
        conn.close()

    def test_01_whatsapp_send_does_not_stall_health_endpoint(self):
        """GET /api/health completes in < 15 ms during a concurrent 500 ms POST /api/whatsapp/send."""
        app_mod.WA_ACCESS_TOKEN = "test-wa-token"
        app_mod.WA_PHONE_NUMBER_ID = "1234567890"

        async def _slow_graph_api(request: httpx.Request) -> httpx.Response:
            await asyncio.sleep(0.5)
            return httpx.Response(200, json={"messaging_product": "whatsapp", "messages": [{"id": "wamid.1"}]})

        async def _run():
            async with app_mod.lifespan(app_mod.app):
                self.assertIsInstance(app_mod.app.state.http_client, httpx.AsyncClient)
                # Swap transport on shared client to simulate a 500 ms upstream Meta Graph API delay
                orig_client = app_mod.app.state.http_client
                mock_client = httpx.AsyncClient(transport=httpx.MockTransport(_slow_graph_api))
                app_mod.app.state.http_client = mock_client
                try:
                    transport = httpx.ASGITransport(app=app_mod.app)
                    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
                        # Warm up
                        warm = await client.get("/api/health")
                        self.assertEqual(warm.status_code, 200)

                        send_task = asyncio.create_task(
                            client.post(
                                "/api/whatsapp/send",
                                json={"to": "919876543210", "message": "Namaste"},
                                headers=self._auth_headers(),
                            )
                        )
                        await asyncio.sleep(0.05)

                        t0 = time.perf_counter()
                        health_res = await client.get("/api/health")
                        health_ms = (time.perf_counter() - t0) * 1000.0

                        send_res = await send_task
                        self.assertEqual(health_res.status_code, 200)
                        self.assertEqual(send_res.status_code, 200)
                        self.assertEqual(send_res.json()["messages"][0]["id"], "wamid.1")
                        self.assertLess(
                            health_ms,
                            15.0,
                            f"/api/health stalled for {health_ms:.2f} ms during 500 ms /api/whatsapp/send",
                        )
                finally:
                    app_mod.app.state.http_client = orig_client
                    await mock_client.aclose()

        asyncio.run(_run())

    def test_02_whatsapp_send_preserves_502_error_format(self):
        """POST /api/whatsapp/send returns HTTP 502 with provider error type on upstream failure."""
        app_mod.WA_ACCESS_TOKEN = "test-wa-token"
        app_mod.WA_PHONE_NUMBER_ID = "1234567890"

        async def _failing_graph_api(request: httpx.Request) -> httpx.Response:
            return httpx.Response(500, json={"error": "upstream failure"})

        async def _run():
            async with app_mod.lifespan(app_mod.app):
                orig_client = app_mod.app.state.http_client
                mock_client = httpx.AsyncClient(transport=httpx.MockTransport(_failing_graph_api))
                app_mod.app.state.http_client = mock_client
                try:
                    transport = httpx.ASGITransport(app=app_mod.app)
                    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
                        res = await client.post(
                            "/api/whatsapp/send",
                            json={"to": "919876543210", "message": "Test"},
                            headers=self._auth_headers(),
                        )
                        self.assertEqual(res.status_code, 502)
                        self.assertIn("WhatsApp provider request failed: HTTPStatusError", res.json()["detail"])
                finally:
                    app_mod.app.state.http_client = orig_client
                    await mock_client.aclose()

        asyncio.run(_run())

    def test_03_autopilot_marketing_concurrent_and_bounded(self):
        """10 x 200 ms OpenWA calls finish in < 400 ms while /api/health stays < 15 ms, and 15 calls cap at 10 in-flight."""
        biz_10 = f"biz_mkt10_{uuid.uuid4().hex[:8]}"
        biz_15 = f"biz_mkt15_{uuid.uuid4().hex[:8]}"
        self._seed_missed_customers(biz_10, 10)
        self._seed_missed_customers(biz_15, 15)

        in_flight = 0
        max_in_flight = 0

        async def _slow_openwa(request: httpx.Request) -> httpx.Response:
            nonlocal in_flight, max_in_flight
            in_flight += 1
            max_in_flight = max(max_in_flight, in_flight)
            try:
                await asyncio.sleep(0.2)
                return httpx.Response(200, json={"sent": True})
            finally:
                in_flight -= 1

        async def _run():
            nonlocal in_flight, max_in_flight
            async with app_mod.lifespan(app_mod.app):
                orig_client = app_mod.app.state.http_client
                mock_client = httpx.AsyncClient(transport=httpx.MockTransport(_slow_openwa))
                app_mod.app.state.http_client = mock_client
                try:
                    transport = httpx.ASGITransport(app=app_mod.app)
                    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
                        # 10 targets @ 200ms each should complete in ~200ms (< 400ms), not > 2000ms
                        t0 = time.perf_counter()
                        bcast_task = asyncio.create_task(
                            client.post(
                                f"/api/v1/core-brain/autopilot-marketing/{biz_10}",
                                json={"openwa_url": "http://localhost:2785", "dry_run": False},
                                headers=self._auth_headers(tenant_id=biz_10),
                            )
                        )
                        await asyncio.sleep(0.05)
                        th = time.perf_counter()
                        health_res = await client.get("/api/health")
                        health_ms = (time.perf_counter() - th) * 1000.0

                        bcast_res = await bcast_task
                        bcast_ms = (time.perf_counter() - t0) * 1000.0

                        self.assertEqual(health_res.status_code, 200)
                        self.assertLess(health_ms, 15.0, f"/api/health took {health_ms:.2f} ms during broadcast")
                        self.assertEqual(bcast_res.status_code, 200)
                        body = bcast_res.json()
                        self.assertEqual(body["mode"], "live_broadcast")
                        self.assertEqual(body["total_targets"], 10)
                        self.assertTrue(all(item["status"] == "sent" for item in body["broadcast_log"]))
                        self.assertLess(
                            bcast_ms,
                            400.0,
                            f"10 x 200ms broadcast took {bcast_ms:.2f} ms (expected < 400 ms)",
                        )

                        # Now verify Semaphore(10) caps concurrency across 15 targets
                        in_flight = 0
                        max_in_flight = 0
                        bcast15_res = await client.post(
                            f"/api/v1/core-brain/autopilot-marketing/{biz_15}",
                            json={"openwa_url": "http://localhost:2785", "dry_run": False},
                            headers=self._auth_headers(tenant_id=biz_15),
                        )
                        self.assertEqual(bcast15_res.status_code, 200)
                        self.assertEqual(bcast15_res.json()["total_targets"], 15)
                        self.assertLessEqual(
                            max_in_flight,
                            10,
                            f"Semaphore(10) exceeded: max_in_flight={max_in_flight}",
                        )
                        self.assertGreater(max_in_flight, 1, "Expected concurrent outbound OpenWA calls")
                finally:
                    app_mod.app.state.http_client = orig_client
                    await mock_client.aclose()

        asyncio.run(_run())

    def test_04_concurrent_asgi_routes_no_sqlite_errors(self):
        """Concurrent uploads, CSV ingestion, WhatsApp webhook, and Mowglai projects have zero SQLite errors."""
        biz_id = f"biz_conc_{uuid.uuid4().hex[:8]}"
        now_ts = datetime.now(timezone.utc).isoformat()
        conn = sqlite3.connect(self._orig_db)
        conn.execute(
            "INSERT OR IGNORE INTO businesses (id, name, kind, currency, created_at) VALUES(?,?,?,?,?)",
            (biz_id, "Concurrent Store", "retail", "INR", now_ts),
        )
        conn.execute(
            "INSERT OR IGNORE INTO users (id, business_id, display_name, role, created_at) VALUES(?,?,?,?,?)",
            (f"usr_conc_owner_{biz_id}", biz_id, "Concurrent Owner", "owner", now_ts),
        )
        for i in range(4):
            conn.execute(
                "INSERT OR IGNORE INTO merchant_access_credentials (id, business_id, phone, api_key, secret_token, created_at) VALUES(?,?,?,?,?,?)",
                (f"cred_conc_{biz_id}_{i}", biz_id, f"+91987654321{i}", f"key_conc_{biz_id}_{i}", f"tok_conc_{i}", now_ts),
            )
        conn.commit()
        conn.close()

        conn = sqlite3.connect(self.test_db)
        conn.execute(
            "INSERT INTO businesses (id, name, kind, currency, created_at) VALUES(?,?,?,?,?)",
            (biz_id, "Concurrent Store", "retail", "INR", now_ts),
        )
        conn.commit()
        conn.close()

        auth_headers = self._auth_headers(tenant_id=biz_id)
        wa_secret = os.environ["WHATSAPP_APP_SECRET"].encode("utf-8")

        csv_payload = (
            "Item Name,Stock,Price,Customer Name,Phone,Date\n"
            "Maggi Pack,25,14,Ramesh Ji,9829011111,2026-01-10\n"
            "Parle G,40,10,Suresh Ji,9829022222,2026-01-12\n"
        ).encode("utf-8")

        async def _run():
            orig_secret = os.environ.get("WHATSAPP_APP_SECRET")
            test_secret = "concurrency-test-wa-secret"
            os.environ["WHATSAPP_APP_SECRET"] = test_secret
            try:
                async with app_mod.lifespan(app_mod.app):
                    transport = httpx.ASGITransport(app=app_mod.app)
                    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
                        tasks = []
                        for i in range(4):
                            tasks.append(
                                client.post(
                                    "/api/uploads",
                                    files={"file": (f"note_{i}.txt", f"Invoice #{i} total 250".encode(), "text/plain")},
                                    headers=auth_headers,
                                )
                            )
                            tasks.append(
                                client.post(
                                    f"/api/v1/core-brain/upload-csv/{biz_id}",
                                    files={"file": (f"sales_{i}.csv", csv_payload, "text/csv")},
                                    headers=auth_headers,
                                )
                            )
                            wh_raw = json.dumps(
                                {"phone": f"+91987654321{i}", "message": "Aaj ki sales report batao"}
                            ).encode("utf-8")
                            wh_sig = "sha256=" + hmac.new(
                                test_secret.encode("utf-8"), wh_raw, hashlib.sha256
                            ).hexdigest()
                            tasks.append(
                                client.post(
                                    "/api/v1/whatsapp/webhook",
                                    content=wh_raw,
                                    headers={
                                        "Content-Type": "application/json",
                                        "X-Hub-Signature-256": wh_sig,
                                    },
                                )
                            )
                            tasks.append(client.get("/api/v1/mowglai/projects"))

                        responses = await asyncio.gather(*tasks)
                        for resp in responses:
                            self.assertEqual(
                                resp.status_code,
                                200,
                                f"Concurrent request to {resp.request.url} failed ({resp.status_code}): {resp.text}",
                            )
                            if resp.request.url.path == "/api/uploads":
                                stored = resp.json().get("stored_name")
                                if stored:
                                    self._uploaded_files.append(os.path.join(app_mod.uploads_dir, stored))
            finally:
                if orig_secret is None:
                    os.environ.pop("WHATSAPP_APP_SECRET", None)
                else:
                    os.environ["WHATSAPP_APP_SECRET"] = orig_secret

        asyncio.run(_run())

    def test_05_regression_guards_no_blocking_urlopen_and_correct_handler_types(self):
        """Fail if blocking urllib.request.urlopen or async def sync-I/O handlers are reintroduced."""
        app_src = pathlib.Path(AI_SERVICES_DIR, "app.py").read_text(encoding="utf-8")
        core_brain_src = pathlib.Path(AI_SERVICES_DIR, "core_brain.py").read_text(encoding="utf-8")

        self.assertNotIn("urllib.request.urlopen", app_src)
        self.assertNotIn("urllib.request.urlopen", core_brain_src)

        routes_by_path_method = {}

        def _collect_routes(routes):
            for route in routes:
                sub_routes = getattr(route, "routes", None)
                if sub_routes:
                    _collect_routes(sub_routes)
                orig_router = getattr(route, "original_router", None)
                if orig_router is not None and getattr(orig_router, "routes", None):
                    _collect_routes(orig_router.routes)
                methods = getattr(route, "methods", set()) or set()
                endpoint = getattr(route, "endpoint", None)
                path = getattr(route, "path", None)
                if endpoint is None or path is None:
                    continue
                for m in methods:
                    routes_by_path_method[(m, path)] = endpoint

        _collect_routes(app_mod.app.routes)

        # Pure sync-I/O handlers must be def (not async def)
        expected_sync = [
            ("POST", "/api/v1/core-brain/upload-csv/{business_id}"),
            ("POST", "/api/v1/whatsapp/webhook"),
            ("POST", "/webhook"),
            ("POST", "/api/v1/whatsapp/admin/simulate"),
            ("POST", "/api/v1/whatsapp/admin/reset-session"),
            ("POST", "/api/v1/mowglai/brief"),
            ("POST", "/api/v1/mowglai/plan/{project_id}"),
            ("POST", "/api/v1/mowglai/generate/{project_id}"),
            ("POST", "/api/v1/mowglai/qa-report/{project_id}"),
            ("GET", "/api/v1/mowglai/preview/{project_id}"),
            ("POST", "/api/v1/mowglai/approve/{project_id}"),
            ("GET", "/api/v1/mowglai/projects"),
        ]
        for key in expected_sync:
            self.assertIn(key, routes_by_path_method, f"Missing route {key}")
            self.assertFalse(
                inspect.iscoroutinefunction(routes_by_path_method[key]),
                f"Route {key} must be a sync def handler to run on FastAPI threadpool",
            )

        # Non-blocking async routes must remain async def
        for key in [
            ("POST", "/webhooks/whatsapp"),
            ("POST", "/api/uploads"),
            ("POST", "/api/whatsapp/send"),
            ("POST", "/api/v1/core-brain/autopilot-marketing/{business_id}"),
        ]:
            self.assertIn(key, routes_by_path_method, f"Missing route {key}")
            self.assertTrue(
                inspect.iscoroutinefunction(routes_by_path_method[key]),
                f"Route {key} should remain async def",
            )

    def test_06_sqlite_wal_and_busy_timeout_configured(self):
        """All SQLite connection helpers configure WAL journal mode and 5000 ms busy_timeout."""
        c1 = app_mod.db()
        try:
            self.assertEqual(c1.execute("PRAGMA journal_mode").fetchone()[0].lower(), "wal")
            self.assertEqual(c1.execute("PRAGMA busy_timeout").fetchone()[0], 5000)
        finally:
            c1.close()

        c2 = core_brain._open_db_conn()
        try:
            self.assertEqual(c2.execute("PRAGMA journal_mode").fetchone()[0].lower(), "wal")
            self.assertEqual(c2.execute("PRAGMA busy_timeout").fetchone()[0], 5000)
        finally:
            c2.close()

        with dukaanmitra_platform._connect_db(self.test_db) as c3:
            self.assertEqual(c3.execute("PRAGMA journal_mode").fetchone()[0].lower(), "wal")
            self.assertEqual(c3.execute("PRAGMA busy_timeout").fetchone()[0], 5000)


if __name__ == "__main__":
    unittest.main()
