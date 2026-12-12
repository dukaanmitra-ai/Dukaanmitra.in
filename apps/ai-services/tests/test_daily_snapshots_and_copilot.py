"""
Unit & Integration Tests for Daily Snapshot Tables, Subscription Events,
Deterministic Copilot Tools (MRR Forecast & Pending Approvals), Groq Formatter,
Tenant Isolation, 5-Tier RBAC, and Maker-Checker Enforcement.
"""
import os
import sys
import uuid
import json
import sqlite3
import tempfile
import unittest
from datetime import datetime, timezone, timedelta

AI_SERVICES_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, AI_SERVICES_DIR)

import asyncio
from fastapi import FastAPI

import app as main_app


class _AsgiResponse:
    def __init__(self, status_code: int, body: bytes):
        self.status_code = status_code
        self._body = body

    def json(self):
        return json.loads(self._body.decode("utf-8"))


class _AsgiClient:
    def __init__(self, asgi_app: FastAPI):
        self.app = asgi_app

    def post(self, path: str, json_body: dict, headers: dict = None) -> _AsgiResponse:
        raw_body = json.dumps(json_body).encode("utf-8")
        raw_headers = [(b"content-type", b"application/json")]
        for k, v in (headers or {}).items():
            raw_headers.append((k.lower().encode("latin-1"), v.encode("latin-1")))

        scope = {
            "type": "http",
            "asgi": {"version": "3.0"},
            "http_version": "1.1",
            "method": "POST",
            "scheme": "http",
            "path": path,
            "raw_path": path.encode("ascii"),
            "query_string": b"",
            "headers": raw_headers,
            "client": ("127.0.0.1", 12345),
            "server": ("testserver", 80),
        }

        sent_body = False
        status_code = 500
        chunks = []

        async def receive():
            nonlocal sent_body
            if not sent_body:
                sent_body = True
                return {"type": "http.request", "body": raw_body, "more_body": False}
            return {"type": "http.disconnect"}

        async def send(message):
            nonlocal status_code
            if message["type"] == "http.response.start":
                status_code = message["status"]
            elif message["type"] == "http.response.body":
                chunks.append(message.get("body", b""))

        asyncio.run(self.app(scope, receive, send))
        return _AsgiResponse(status_code, b"".join(chunks))
import core_brain
import superintelligence
import mrr_snapshots
from core_brain import (
    init_core_brain_db,
    get_or_create_subscription,
    record_subscription_upgrade,
)
from mrr_snapshots import capture_daily_mrr_snapshot, run_daily_snapshot_job
from superintelligence import (
    init_superintelligence_db,
    register_superintelligence_routes,
    SharedAIBrain,
    ProposalEngine,
    AuthContext,
    SecurityPolicyException,
    compute_mrr_forecast,
    GroqResponseFormatter,
    utc_now,
)


def _init_test_db(db_path: str) -> None:
    orig = main_app.DB_PATH
    main_app.DB_PATH = db_path
    try:
        main_app.init_db()
    finally:
        main_app.DB_PATH = orig
    init_superintelligence_db(db_path)
    init_core_brain_db(db_path)


class TestDailySnapshotsAndCopilotTools(unittest.TestCase):
    def setUp(self):
        self.tmpdir = tempfile.TemporaryDirectory()
        self.db_path = os.path.join(self.tmpdir.name, "test_snapshots.db")
        _init_test_db(self.db_path)

        self.conn = sqlite3.connect(self.db_path)
        self.conn.row_factory = sqlite3.Row
        self.conn.execute("PRAGMA foreign_keys=ON")

        self.biz_a = f"shop_a_{uuid.uuid4().hex[:6]}"
        self.biz_b = f"shop_b_{uuid.uuid4().hex[:6]}"
        now_ts = utc_now()

        self.conn.execute(
            "INSERT INTO businesses VALUES(?,?,?,?,?)",
            (self.biz_a, "Sharma Kirana", "retail", "INR", now_ts),
        )
        self.conn.execute(
            "INSERT INTO businesses VALUES(?,?,?,?,?)",
            (self.biz_b, "Verma Pharmacy", "pharmacy", "INR", now_ts),
        )

        # Create users across canonical 5-tier RBAC roles in Shop A + Client in Shop B
        self.users = {}
        self.tokens = {}
        exp_future = (datetime.now(timezone.utc) + timedelta(hours=4)).isoformat()

        for role in ("client", "finance", "delivery_lead", "sales_rep", "super_admin"):
            uid = f"user_{role}_{uuid.uuid4().hex[:6]}"
            tok = f"tok_{role}_{uuid.uuid4().hex}"
            self.users[role] = uid
            self.tokens[role] = tok
            self.conn.execute(
                "INSERT INTO users VALUES(?,?,?,?,?)",
                (uid, self.biz_a, f"{role.title()} User", role, now_ts),
            )
            self.conn.execute(
                "INSERT INTO auth_tokens VALUES(?,?,?,?,?,?)",
                (tok, uid, self.biz_a, role, exp_future, now_ts),
            )

        self.user_b = f"user_b_{uuid.uuid4().hex[:6]}"
        self.token_b = f"tok_b_{uuid.uuid4().hex}"
        self.conn.execute(
            "INSERT INTO users VALUES(?,?,?,?,?)",
            (self.user_b, self.biz_b, "Verma Client", "client", now_ts),
        )
        self.conn.execute(
            "INSERT INTO auth_tokens VALUES(?,?,?,?,?,?)",
            (self.token_b, self.user_b, self.biz_b, "client", exp_future, now_ts),
        )

        # Seed customer in Shop A & Shop B
        self.cust_a = f"cust_a_{uuid.uuid4().hex[:6]}"
        self.cust_b = f"cust_b_{uuid.uuid4().hex[:6]}"
        self.conn.execute(
            "INSERT INTO customers (id, business_id, name, phone, current_balance, created_at, updated_at) VALUES(?,?,?,?,?,?,?)",
            (self.cust_a, self.biz_a, "Ramesh Kumar", "9876543210", 0.0, now_ts, now_ts),
        )
        self.conn.execute(
            "INSERT INTO customers (id, business_id, name, phone, current_balance, created_at, updated_at) VALUES(?,?,?,?,?,?,?)",
            (self.cust_b, self.biz_b, "Suresh Gupta", "9876500000", 0.0, now_ts, now_ts),
        )
        self.conn.commit()

        # Build isolated FastAPI ASGI test client wired to self.db_path
        self.api = FastAPI()
        register_superintelligence_routes(self.api, self.db_path)
        self.client = _AsgiClient(self.api)

    def tearDown(self):
        self.conn.close()
        self.tmpdir.cleanup()

    # ==========================================================================
    # 1. SUBSCRIPTION DEFAULT & AUDIT TRAIL
    # ==========================================================================

    def test_01_new_business_defaults_to_free_tier_zero_fee(self):
        """Requirement 2: First-time read in get_or_create_subscription returns free with monthly_fee = 0.0."""
        sub = get_or_create_subscription(self.conn, self.biz_a)
        self.conn.commit()

        self.assertEqual(sub["plan_tier"], "free")
        self.assertEqual(sub["monthly_fee"], 0.0)
        self.assertEqual(sub["status"], "active")

        row = self.conn.execute(
            "SELECT plan_tier, monthly_fee FROM shop_subscriptions WHERE business_id=?",
            (self.biz_a,),
        ).fetchone()
        self.assertEqual(row["plan_tier"], "free")
        self.assertEqual(row["monthly_fee"], 0.0)

    def test_02_upgrade_appends_subscription_event_and_links_ledger_entry(self):
        """Requirement 3: upgrade_subscription appends subscription_events linked to ledger_entries."""
        get_or_create_subscription(self.conn, self.biz_a)
        res = record_subscription_upgrade(
            self.conn,
            business_id=self.biz_a,
            target_tier="silver_299",
            payment_reference="pay_rzp_001",
            actor_id=self.users["client"],
            verified=True,
        )
        self.conn.commit()

        self.assertEqual(res["new_tier"], "silver_299")
        self.assertEqual(res["monthly_fee"], 299.0)
        self.assertIsNotNone(res["event_id"])
        self.assertIsNotNone(res["ledger_entry_id"])

        evt = self.conn.execute(
            "SELECT * FROM subscription_events WHERE id=?", (res["event_id"],)
        ).fetchone()
        self.assertIsNotNone(evt)
        self.assertEqual(evt["previous_tier"], "free")
        self.assertEqual(evt["new_tier"], "silver_299")
        self.assertEqual(evt["new_monthly_fee"], 299.0)
        self.assertEqual(evt["event_type"], "upgrade")
        self.assertEqual(evt["ledger_entry_id"], res["ledger_entry_id"])
        self.assertEqual(evt["verified"], 1)

        ledg = self.conn.execute(
            "SELECT * FROM ledger_entries WHERE id=?", (res["ledger_entry_id"],)
        ).fetchone()
        self.assertIsNotNone(ledg)
        self.assertEqual(ledg["entry_type"], "credit")
        self.assertEqual(ledg["amount"], 299.0)

    # ==========================================================================
    # 2. DAILY SNAPSHOT RECONCILIATION & IMMUTABILITY
    # ==========================================================================

    def test_03_daily_snapshot_reconciles_ledger_sales_and_is_immutable(self):
        """Requirement 1 & 4: Daily snapshot reconciles subscriptions, ledger_entries, sales_log and is immutable."""
        # Upgrade Shop A to gold_599 with verified billing
        record_subscription_upgrade(
            self.conn,
            business_id=self.biz_a,
            target_tier="gold_599",
            payment_reference="pay_rzp_gold_1",
            actor_id=self.users["client"],
            verified=True,
        )
        # Insert a sale in canonical sales table (exposed via sales_log view) for Shop A
        self.conn.execute(
            """
            INSERT INTO sales (id, business_id, customer_name, customer_phone, items_json, total_amount, payment_mode, sale_date, created_at)
            VALUES(?,?,?,?,?,?,?,?,?)
            """,
            (
                str(uuid.uuid4()),
                self.biz_a,
                "Ramesh Kumar",
                "9876543210",
                "[]",
                1250.0,
                "upi",
                "2026-12-01",
                "2026-12-01T10:00:00+00:00",
            ),
        )
        # Ensure ledger_entries created_at is <= snapshot_date
        self.conn.execute(
            "UPDATE ledger_entries SET created_at=? WHERE business_id=?",
            ("2026-12-01T09:00:00+00:00", self.biz_a),
        )
        # Shop B has an UNVERIFIED subscription directly inserted into shop_subscriptions (no ledger billing)
        self.conn.execute(
            "INSERT INTO shop_subscriptions VALUES(?,?,?,?,?,?,?)",
            (self.biz_b, "gold_599", "active", 599.0, "[]", "2027-12-01T00:00:00+00:00", "2026-12-01T00:00:00+00:00"),
        )
        self.conn.commit()

        job_res = run_daily_snapshot_job(self.db_path, snapshot_date="2026-12-01")
        self.assertEqual(job_res["businesses_processed"], 2)
        self.assertEqual(job_res["snapshots_created"], 2)

        snap_a = self.conn.execute(
            "SELECT * FROM mrr_daily_snapshots WHERE business_id=? AND snapshot_date=?",
            (self.biz_a, "2026-12-01"),
        ).fetchone()
        self.assertEqual(snap_a["mrr"], 599.0)
        self.assertEqual(snap_a["active_plan_count"], 1)
        self.assertEqual(snap_a["reconciled_ledger_total"], 599.0)
        self.assertEqual(snap_a["reconciled_sales_total"], 1250.0)
        self.assertEqual(snap_a["reconciliation_status"], "reconciled")

        # Unverified subscription for Shop B must NOT inflate MRR
        snap_b = self.conn.execute(
            "SELECT * FROM mrr_daily_snapshots WHERE business_id=? AND snapshot_date=?",
            (self.biz_b, "2026-12-01"),
        ).fetchone()
        self.assertEqual(snap_b["mrr"], 0.0)
        self.assertEqual(snap_b["active_plan_count"], 0)
        self.assertEqual(snap_b["reconciliation_status"], "unverified_subscription")

        # Re-running the job for the same date MUST NOT overwrite the immutable snapshot
        rerun = run_daily_snapshot_job(self.db_path, snapshot_date="2026-12-01")
        self.assertEqual(rerun["snapshots_created"], 0)
        self.assertEqual(rerun["snapshots_skipped"], 2)

    # ==========================================================================
    # 3. DETERMINISTIC MRR FORECASTING & INSUFFICIENT HISTORY
    # ==========================================================================

    def test_04_mrr_forecast_insufficient_history_and_deterministic_ols(self):
        """Requirement 5: <2 snapshots returns insufficient_history; >=2 computes exact OLS 30-day projection."""
        # 0 snapshots -> insufficient_history
        res_zero = self.client.post(
            "/api/v1/ai/command",
            json_body={"message": "What is my MRR forecast for next month?", "locale": "en-IN"},
            headers={"Authorization": f"Bearer {self.tokens['client']}"},
        )
        self.assertEqual(res_zero.status_code, 200)
        body_zero = res_zero.json()
        self.assertEqual(body_zero["type"], "insufficient_history")
        self.assertEqual(body_zero["data"]["status"], "insufficient_history")
        self.assertIsNone(body_zero["data"]["projected_30d_mrr"])

        # Seed 4 daily snapshots with linear growth of +100/day: 1000, 1100, 1200, 1300
        # Day 0: 1000, Day 1: 1100, Day 2: 1200, Day 3: 1300
        # Exact OLS: slope = 100.0/day, intercept = 1000.0
        # Day 3 + 30 = Day 33 -> projected_30d_mrr = 1000 + 100 * 33 = 4300.0
        now_ts = utc_now()
        seeded = [
            ("2026-12-01", 1000.0),
            ("2026-12-02", 1100.0),
            ("2026-12-03", 1200.0),
            ("2026-12-04", 1300.0),
        ]
        for dt, mrr_val in seeded:
            self.conn.execute(
                """
                INSERT INTO mrr_daily_snapshots
                (id, business_id, snapshot_date, mrr, active_plan_count, plan_tier,
                 reconciled_ledger_total, reconciled_sales_total, reconciliation_status, created_at)
                VALUES(?,?,?,?,?,?,?,?,?,?)
                """,
                (str(uuid.uuid4()), self.biz_a, dt, mrr_val, 2, "gold_599", mrr_val, 5000.0, "reconciled", now_ts),
            )
        self.conn.commit()

        res = self.client.post(
            "/api/v1/ai/command",
            json_body={"message": "Agle mahine ka MRR kitna hoga?", "locale": "hi-IN"},
            headers={"Authorization": f"Bearer {self.tokens['finance']}"},
        )
        self.assertEqual(res.status_code, 200)
        body = res.json()
        self.assertEqual(body["type"], "answer")
        self.assertEqual(body["tool"], "mrr_forecast")
        data = body["data"]
        self.assertEqual(data["status"], "ok")
        self.assertEqual(data["snapshot_count"], 4)
        self.assertEqual(data["current_mrr"], 1300.0)
        self.assertEqual(data["previous_mrr"], 1200.0)
        self.assertEqual(data["period_delta"], 100.0)
        self.assertEqual(data["moving_avg_7d"], 1150.0)
        self.assertEqual(data["moving_avg_30d"], 1150.0)
        self.assertEqual(data["daily_slope"], 100.0)
        self.assertEqual(data["projected_30d_mrr"], 4300.0)
        self.assertEqual(data["trend"], "up")

    # ==========================================================================
    # 4. PENDING APPROVALS QUERY (ENGLISH & HINGLISH, READ-ONLY, SHOP-ISOLATED)
    # ==========================================================================

    def test_05_pending_approvals_english_and_hinglish_never_mutates_status(self):
        """Requirement 6: Pending approval prompts return active shop proposals and never alter status."""
        # Create one pending proposal in Shop A via Copilot
        create_res = SharedAIBrain.process_command(
            self.conn, self.biz_a, self.users["client"], "Ramesh ki 750 udhaari likho"
        )
        prop_a_id = create_res["proposal_id"]

        # Create one pending proposal in Shop B (must NOT leak to Shop A)
        prop_b_id = "prop_b_" + uuid.uuid4().hex[:6]
        exp_future = (datetime.now(timezone.utc) + timedelta(hours=2)).isoformat()
        self.conn.execute(
            "INSERT INTO proposals VALUES(?,?,?,?,?,?,?,?,?,?)",
            (
                prop_b_id,
                self.biz_b,
                self.user_b,
                "ledger.debit",
                json.dumps({"customer_name": "Suresh Gupta", "amount": 999.0}),
                "pending_approval",
                exp_future,
                utc_now(),
                None,
                None,
            ),
        )
        self.conn.commit()

        # English prompt via HTTP endpoint
        res_en = self.client.post(
            "/api/v1/ai/command",
            json_body={"message": "Show pending approvals", "locale": "en-IN"},
            headers={"Authorization": f"Bearer {self.tokens['client']}"},
        )
        self.assertEqual(res_en.status_code, 200)
        body_en = res_en.json()
        self.assertEqual(body_en["type"], "answer")
        self.assertEqual(body_en["tool"], "pending_approvals")
        self.assertEqual(len(body_en["proposals"]), 1)
        self.assertEqual(body_en["proposals"][0]["id"], prop_a_id)
        self.assertEqual(body_en["proposals"][0]["customer_name"], "Ramesh Kumar")
        self.assertEqual(body_en["proposals"][0]["amount"], 750.0)

        # Hinglish prompt via HTTP endpoint
        res_hi = self.client.post(
            "/api/v1/ai/command",
            json_body={"message": "Mere shop mein kitne approval baki hain?", "locale": "hi-IN"},
            headers={"Authorization": f"Bearer {self.tokens['finance']}"},
        )
        self.assertEqual(res_hi.status_code, 200)
        body_hi = res_hi.json()
        self.assertEqual(body_hi["type"], "answer")
        self.assertEqual(len(body_hi["proposals"]), 1)
        self.assertEqual(body_hi["proposals"][0]["id"], prop_a_id)

        # Confirm proposal status was NOT altered
        status_after = self.conn.execute(
            "SELECT status FROM proposals WHERE id=?", (prop_a_id,)
        ).fetchone()["status"]
        self.assertEqual(status_after, "pending_approval")

    # ==========================================================================
    # 5. GROQ LLAMA-3.3-70B FORMATTER GROUNDING
    # ==========================================================================

    def test_06_groq_formatter_receives_only_verified_tool_output(self):
        """Requirement 7: Only verified deterministic tool JSON is passed to Groq formatter."""
        now_ts = utc_now()
        for dt, val in (("2026-12-01", 500.0), ("2026-12-02", 600.0)):
            self.conn.execute(
                """
                INSERT INTO mrr_daily_snapshots
                (id, business_id, snapshot_date, mrr, active_plan_count, plan_tier,
                 reconciled_ledger_total, reconciled_sales_total, reconciliation_status, created_at)
                VALUES(?,?,?,?,?,?,?,?,?,?)
                """,
                (str(uuid.uuid4()), self.biz_a, dt, val, 1, "silver_299", val, 1000.0, "reconciled", now_ts),
            )
        self.conn.commit()

        captured = {}

        def fake_groq_transport(verified_output, locale, api_key):
            captured["payload"] = verified_output
            captured["locale"] = locale
            return f"Grounded MRR is ₹{verified_output['current_mrr']:.2f}, 30d forecast ₹{verified_output['projected_30d_mrr']:.2f}."

        res = SharedAIBrain.process_command(
            self.conn,
            self.biz_a,
            self.users["finance"],
            "Show MRR forecast",
            locale="en-IN",
            actor_role="finance",
            formatter_transport=fake_groq_transport,
        )
        self.assertEqual(res["formatter"], "groq_llama_3_3_70b")
        self.assertEqual(captured["payload"]["tool"], "mrr_forecast")
        self.assertEqual(captured["payload"]["current_mrr"], 600.0)
        self.assertEqual(captured["payload"]["projected_30d_mrr"], 3600.0)
        self.assertIn("3600.00", res["message"])

    # ==========================================================================
    # 6. TENANT ISOLATION, 5-TIER RBAC & MAKER-CHECKER ENFORCEMENT
    # ==========================================================================

    def test_07_rbac_cross_role_rejection_and_tenant_isolation(self):
        """Constraint 3: 5-tier RBAC rejects cross-role access and cross-shop access."""
        # sales_rep role CANNOT access MRR forecast (403)
        res_sales_mrr = self.client.post(
            "/api/v1/ai/command",
            json_body={"message": "What is the MRR forecast?"},
            headers={"Authorization": f"Bearer {self.tokens['sales_rep']}"},
        )
        self.assertEqual(res_sales_mrr.status_code, 403)

        # sales_rep role CANNOT access pending approvals (403)
        res_sales_prop = self.client.post(
            "/api/v1/ai/command",
            json_body={"message": "Show pending approvals"},
            headers={"Authorization": f"Bearer {self.tokens['sales_rep']}"},
        )
        self.assertEqual(res_sales_prop.status_code, 403)

        # delivery_lead role CANNOT access MRR forecast (403)
        res_delivery_mrr = self.client.post(
            "/api/v1/ai/command",
            json_body={"message": "Show MRR forecast"},
            headers={"Authorization": f"Bearer {self.tokens['delivery_lead']}"},
        )
        self.assertEqual(res_delivery_mrr.status_code, 403)

        # delivery_lead role CANNOT access pending approvals (403)
        res_delivery_prop = self.client.post(
            "/api/v1/ai/command",
            json_body={"message": "Show pending approvals"},
            headers={"Authorization": f"Bearer {self.tokens['delivery_lead']}"},
        )
        self.assertEqual(res_delivery_prop.status_code, 403)

        # Shop A client CANNOT query Shop B via shopId override (403)
        res_cross_shop = self.client.post(
            "/api/v1/ai/command",
            json_body={"message": "Show pending approvals", "shopId": self.biz_b},
            headers={"Authorization": f"Bearer {self.tokens['client']}"},
        )
        self.assertEqual(res_cross_shop.status_code, 403)

    def test_08_maker_checker_blocks_ai_bot_system_and_unauthorized_roles(self):
        """Constraint 2: AI, bot, system, sales_rep, delivery_lead roles cannot approve proposals."""
        prop = SharedAIBrain.process_command(
            self.conn, self.biz_a, self.users["client"], "Ramesh ki 300 udhaari likho"
        )
        prop_id = prop["proposal_id"]
        self.conn.commit()

        for blocked_role in ("ai", "bot", "system", "ai_agent", "sales_rep", "delivery_lead", "staff", "viewer"):
            ctx = AuthContext(user_id=f"actor_{blocked_role}", business_id=self.biz_a, role=blocked_role)
            with self.assertRaises(SecurityPolicyException) as err:
                ProposalEngine.approve(self.conn, prop_id, ctx)
            self.assertEqual(err.exception.code, 403)

        # Human client CAN approve
        client_ctx = AuthContext(user_id=self.users["client"], business_id=self.biz_a, role="client")
        approved = ProposalEngine.approve(self.conn, prop_id, client_ctx)
        self.assertTrue(approved["success"])
        self.assertEqual(approved["status"], "approved")


if __name__ == "__main__":
    unittest.main()
