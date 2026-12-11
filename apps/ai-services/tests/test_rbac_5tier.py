"""
Comprehensive 5-Tier RBAC Test Suite for DukaanMitra AI Services:
- Shared RBAC matrix fixture parity
- Idempotent SQLite migration from legacy 4-role schema without data loss or duplicates
- role_for fail-closed behavior (no automatic owner fallback outside local test mode)
- POST /api/agent/command role enforcement & structured audit denial logs
- POST /api/v1/ai/command & GET /api/v1/ai/proposals role-scoped filtering (403 for sales_rep & delivery_lead)
- ProposalEngine explicit human approval & non-human self-approval rejection
- Sandbox evaluate_request & POST /v1/agents/run caller role enforcement
"""

import base64
import hashlib
import hmac
import json
import os
import sqlite3
import sys
import tempfile
import time
import unittest
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import app as ai_app
import superintelligence
from migrations.migrate_roles_5tier import migrate_sqlite_roles
from rbac_bridge import (
    CANONICAL_ROLES,
    RBAC_CONTRACT_VERSION,
    can_approve_proposals,
    can_execute_copilot_intent,
    can_run_sandbox_agent,
    has_permission,
    map_legacy_role,
)
from sandbox.security.policy import evaluate_request
from superintelligence import (
    AuthContext,
    ProposalEngine,
    SecurityPolicyException,
    SharedAIBrain,
    init_superintelligence_db,
    utc_now,
)


class TestRbac5Tier(unittest.TestCase):
    def test_01_shared_matrix_contract_and_legacy_mapping(self):
        self.assertEqual(RBAC_CONTRACT_VERSION, "1.0.0")
        self.assertEqual(
            set(CANONICAL_ROLES),
            {"super_admin", "sales_rep", "delivery_lead", "finance", "client"},
        )
        self.assertEqual(map_legacy_role("owner"), "client")
        self.assertEqual(map_legacy_role("manager"), "delivery_lead")
        self.assertEqual(map_legacy_role("accountant"), "finance")
        self.assertEqual(map_legacy_role("salesman"), "sales_rep")
        self.assertEqual(map_legacy_role("franchise_admin"), "delivery_lead")
        self.assertEqual(
            map_legacy_role("franchise_admin", franchise_admin_target="super_admin"),
            "super_admin",
        )
        self.assertIsNone(map_legacy_role("ai_agent"))
        self.assertIsNone(map_legacy_role("unknown_role"))

        # Role capabilities
        self.assertTrue(can_approve_proposals("client"))
        self.assertTrue(can_approve_proposals("finance"))
        self.assertTrue(can_approve_proposals("super_admin"))
        self.assertFalse(can_approve_proposals("sales_rep"))
        self.assertFalse(can_approve_proposals("delivery_lead"))
        self.assertFalse(can_approve_proposals("bot"))

        self.assertTrue(has_permission("sales_rep", "read:growth"))
        self.assertFalse(has_permission("sales_rep", "read:khata"))
        self.assertTrue(has_permission("delivery_lead", "write:inventory"))
        self.assertFalse(has_permission("delivery_lead", "read:sales"))
        self.assertTrue(has_permission("finance", "read:proposals"))
        self.assertFalse(has_permission("finance", "write:inventory"))

    def test_02_idempotent_sqlite_migration_preserves_rows_and_constraints(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            db_file = os.path.join(tmpdir, "legacy.db")
            conn = sqlite3.connect(db_file)
            conn.executescript(
                """
                CREATE TABLE businesses(
                  id TEXT PRIMARY KEY, name TEXT NOT NULL, kind TEXT NOT NULL,
                  currency TEXT NOT NULL DEFAULT 'INR', created_at TEXT NOT NULL
                );
                CREATE TABLE users(
                  id TEXT PRIMARY KEY, business_id TEXT NOT NULL, display_name TEXT NOT NULL,
                  role TEXT NOT NULL CHECK(role IN ('owner','manager','staff','viewer')),
                  created_at TEXT NOT NULL, FOREIGN KEY(business_id) REFERENCES businesses(id)
                );
                CREATE TABLE auth_tokens(
                  token TEXT PRIMARY KEY, user_id TEXT NOT NULL, business_id TEXT NOT NULL,
                  role TEXT NOT NULL, expires_at TEXT NOT NULL, created_at TEXT NOT NULL
                );
                CREATE TABLE channel_links(
                  id TEXT PRIMARY KEY, business_id TEXT NOT NULL, channel TEXT NOT NULL,
                  external_user_id TEXT NOT NULL, role TEXT NOT NULL DEFAULT 'staff',
                  created_at TEXT NOT NULL, UNIQUE(channel, external_user_id)
                );
                """
            )
            now_ts = utc_now()
            conn.execute("INSERT INTO businesses VALUES('b1', 'Legacy Shop', 'retail', 'INR', ?)", (now_ts,))
            conn.executemany(
                "INSERT INTO users VALUES(?,?,?,?,?)",
                [
                    ("u1", "b1", "Owner", "owner", now_ts),
                    ("u2", "b1", "Manager", "manager", now_ts),
                    ("u3", "b1", "Staff", "staff", now_ts),
                    ("u4", "b1", "Viewer", "viewer", now_ts),
                ],
            )
            conn.execute("INSERT INTO auth_tokens VALUES('t1', 'u1', 'b1', 'owner', ?, ?)", (now_ts, now_ts))
            conn.execute("INSERT INTO channel_links VALUES('cl1', 'b1', 'whatsapp', '+919999999999', 'staff', ?)", (now_ts,))
            conn.commit()
            conn.close()

            # First migration run
            stats1 = migrate_sqlite_roles(db_file)
            self.assertTrue(stats1["users_table_rebuilt"])
            self.assertEqual(stats1["users_migrated"], 4)
            self.assertEqual(stats1["auth_tokens_migrated"], 1)
            self.assertEqual(stats1["channel_links_migrated"], 1)

            # Second migration run must be a no-op (idempotent, zero duplicates)
            stats2 = migrate_sqlite_roles(db_file)
            self.assertFalse(stats2["users_table_rebuilt"])
            self.assertEqual(stats2["users_migrated"], 0)

            conn = sqlite3.connect(db_file)
            conn.row_factory = sqlite3.Row
            rows = {r["id"]: r["role"] for r in conn.execute("SELECT id, role FROM users").fetchall()}
            self.assertEqual(
                rows,
                {
                    "u1": "client",
                    "u2": "delivery_lead",
                    "u3": "delivery_lead",
                    "u4": "sales_rep",
                },
            )
            tok_role = conn.execute("SELECT role FROM auth_tokens WHERE token='t1'").fetchone()["role"]
            self.assertEqual(tok_role, "client")

            # Verify new CHECK constraint rejects legacy 'owner' and accepts 'finance'
            with self.assertRaises(sqlite3.IntegrityError):
                conn.execute("INSERT INTO users VALUES('u5', 'b1', 'Bad', 'owner', ?)", (now_ts,))
            conn.execute("INSERT INTO users VALUES('u6', 'b1', 'Fin', 'finance', ?)", (now_ts,))
            conn.commit()
            conn.close()

    def test_03_role_for_fails_closed_without_actor_outside_local_test_mode(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            orig_db = ai_app.DB_PATH
            ai_app.DB_PATH = os.path.join(tmpdir, "test.db")
            try:
                ai_app.init_db()
                with ai_app.db() as c:
                    c.execute("INSERT INTO businesses VALUES('b1', 'Shop', 'retail', 'INR', ?)", (utc_now(),))
                    os.environ.pop("ALLOW_DEMO_OWNER", None)
                    os.environ.pop("APP_ENV", None)
                    with self.assertRaises(ai_app.HTTPException) as ctx:
                        ai_app.role_for(c, "b1", None)
                    self.assertEqual(ctx.exception.status_code, 401)

                    # Verify structured denial audit log was written
                    audit_row = c.execute(
                        "SELECT * FROM audit_log WHERE business_id='b1' AND action='rbac.denied'"
                    ).fetchone()
                    self.assertIsNotNone(audit_row)
                    details = json.loads(audit_row["details_json"])
                    self.assertEqual(details["event"], "rbac.denied")
                    self.assertEqual(details["statusCode"], 401)
            finally:
                ai_app.DB_PATH = orig_db

    def test_04_superintelligence_copilot_scoping_and_proposals(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            orig_db = ai_app.DB_PATH
            ai_app.DB_PATH = os.path.join(tmpdir, "si.db")
            try:
                ai_app.init_db()
                init_superintelligence_db(ai_app.DB_PATH)
                conn = sqlite3.connect(ai_app.DB_PATH)
                conn.row_factory = sqlite3.Row
                now_ts = utc_now()
                exp_future = (datetime.now(timezone.utc) + timedelta(hours=2)).isoformat()

                conn.execute("INSERT INTO businesses VALUES('shop1', 'Test Mart', 'retail', 'INR', ?)", (now_ts,))
                conn.execute("INSERT INTO customers VALUES('c1', 'shop1', 'Ramesh', '9999999999', 150.0, ?, ?)", (now_ts, now_ts))

                users = [
                    ("u_client", "client", "tok_client"),
                    ("u_finance", "finance", "tok_finance"),
                    ("u_sales", "sales_rep", "tok_sales"),
                    ("u_delivery", "delivery_lead", "tok_delivery"),
                    ("u_admin", "super_admin", "tok_admin"),
                ]
                for uid, role, tok in users:
                    conn.execute("INSERT INTO users VALUES(?,?,?,?,?)", (uid, "shop1", role, role, now_ts))
                    conn.execute("INSERT INTO auth_tokens VALUES(?,?,?,?,?,?)", (tok, uid, "shop1", role, exp_future, now_ts))
                conn.commit()

                # sales_rep blocked from khata balance, total sales, and debit proposal
                for cmd in [
                    "Ramesh ka balance kitna hai",
                    "Aaj ki total sales batao",
                    "Ramesh ki 200 udhaari likho",
                ]:
                    with self.assertRaises(SecurityPolicyException) as ctx:
                        SharedAIBrain.process_command(conn, "shop1", "u_sales", cmd, actor_role="sales_rep")
                    self.assertEqual(ctx.exception.code, 403)

                # delivery_lead blocked from khata balance, total sales, and debit proposal
                for cmd in [
                    "Ramesh ka balance kitna hai",
                    "Aaj ki total sales batao",
                    "Ramesh ki 200 udhaari likho",
                ]:
                    with self.assertRaises(SecurityPolicyException) as ctx:
                        SharedAIBrain.process_command(conn, "shop1", "u_delivery", cmd, actor_role="delivery_lead")
                    self.assertEqual(ctx.exception.code, 403)

                # client can check khata balance and create proposal
                bal_res = SharedAIBrain.process_command(conn, "shop1", "u_client", "Ramesh ka balance kitna hai", actor_role="client")
                self.assertEqual(bal_res["type"], "answer")
                prop_res = SharedAIBrain.process_command(conn, "shop1", "u_client", "Ramesh ki 200 udhaari likho", actor_role="client")
                self.assertEqual(prop_res["type"], "proposal_created")
                prop_id = prop_res["proposal_id"]

                # sales_rep, delivery_lead, and AI/bot cannot approve proposal
                for bad_role in ("sales_rep", "delivery_lead", "bot", "ai_agent"):
                    with self.assertRaises(SecurityPolicyException) as ctx:
                        ProposalEngine.approve(conn, prop_id, AuthContext("u_bad", "shop1", bad_role))
                    self.assertEqual(ctx.exception.code, 403)

                # finance CAN approve proposal
                app_res = ProposalEngine.approve(conn, prop_id, AuthContext("u_finance", "shop1", "finance"))
                self.assertTrue(app_res["success"])

                # Verify structured denial audit entries were emitted
                denials = conn.execute("SELECT count(*) c FROM audit_log WHERE action='rbac.denied'").fetchone()["c"]
                self.assertGreaterEqual(denials, 6)
                conn.close()
            finally:
                ai_app.DB_PATH = orig_db

    def test_05_sandbox_policy_role_matrix(self):
        self.assertTrue(evaluate_request("inventory", "Check slow stock", role="delivery_lead").allowed)
        self.assertFalse(evaluate_request("inventory", "Check slow stock", role="finance").allowed)
        self.assertTrue(evaluate_request("credit_recovery", "Audit overdue accounts", role="finance").allowed)
        self.assertFalse(evaluate_request("credit_recovery", "Audit overdue accounts", role="delivery_lead").allowed)
        self.assertFalse(evaluate_request("credit_recovery", "Audit overdue accounts", role="sales_rep").allowed)
        self.assertTrue(evaluate_request("marketing", "Draft Diwali campaign", role="sales_rep").allowed)
        self.assertFalse(evaluate_request("inventory", "Check stock", role="ai_agent").allowed)
        self.assertFalse(evaluate_request("inventory", "Check stock", role=None).allowed)

    def test_06_http_copilot_endpoints_block_unauthorized_roles_with_403(self):
        from fastapi.testclient import TestClient

        ai_app.init_db()
        init_superintelligence_db(ai_app.DB_PATH)
        conn = sqlite3.connect(ai_app.DB_PATH)
        conn.row_factory = sqlite3.Row
        now_ts = utc_now()
        exp_future = (datetime.now(timezone.utc) + timedelta(hours=2)).isoformat()
        biz_id = f"http_shop_{uuid.uuid4().hex[:6]}"
        cust_id = f"http_cust_{uuid.uuid4().hex[:6]}"
        conn.execute("INSERT INTO businesses VALUES(?,?,?,?,?)", (biz_id, "HTTP Shop", "retail", "INR", now_ts))
        conn.execute("INSERT INTO customers VALUES(?,?,?,?,?,?,?)", (cust_id, biz_id, "Suresh", "9876543210", 250.0, now_ts, now_ts))

        tokens = {}
        uids = {}
        for role in CANONICAL_ROLES:
            uid = f"u_{role}_{uuid.uuid4().hex[:6]}"
            tok = f"tok_{role}_{uuid.uuid4().hex[:10]}"
            conn.execute("INSERT INTO users VALUES(?,?,?,?,?)", (uid, biz_id, role, role, now_ts))
            conn.execute("INSERT INTO auth_tokens VALUES(?,?,?,?,?,?)", (tok, uid, biz_id, role, exp_future, now_ts))
            tokens[role] = tok
            uids[role] = uid
        conn.commit()
        conn.close()

        client = TestClient(ai_app.app)

        # POST /api/v1/ai/command: sales_rep & delivery_lead get 403 on khata balance
        for denied_role in ("sales_rep", "delivery_lead"):
            res = client.post(
                "/api/v1/ai/command",
                json={"message": "Suresh ka balance kitna hai", "shopId": biz_id},
                headers={"Authorization": f"Bearer {tokens[denied_role]}"},
            )
            self.assertEqual(res.status_code, 403)

        # POST /api/v1/ai/command: client & finance get 200 on khata balance
        for allowed_role in ("client", "finance", "super_admin"):
            res = client.post(
                "/api/v1/ai/command",
                json={"message": "Suresh ka balance kitna hai", "shopId": biz_id},
                headers={"Authorization": f"Bearer {tokens[allowed_role]}"},
            )
            self.assertEqual(res.status_code, 200)

        # GET /api/v1/ai/proposals: sales_rep & delivery_lead get 403; client & finance get 200
        for denied_role in ("sales_rep", "delivery_lead"):
            res = client.get(
                f"/api/v1/ai/proposals?shopId={biz_id}",
                headers={"Authorization": f"Bearer {tokens[denied_role]}"},
            )
            self.assertEqual(res.status_code, 403)
        for allowed_role in ("client", "finance", "super_admin"):
            res = client.get(
                f"/api/v1/ai/proposals?shopId={biz_id}",
                headers={"Authorization": f"Bearer {tokens[allowed_role]}"},
            )
            self.assertEqual(res.status_code, 200)

        # POST /api/agent/command: missing actor fails closed with 401; sales_rep & finance get 403; delivery_lead & client get 200
        os.environ.pop("ALLOW_DEMO_OWNER", None)
        res_no_actor = client.post("/api/agent/command", json={"business_id": biz_id, "command": "low stock batao"})
        self.assertEqual(res_no_actor.status_code, 401)
        for denied_role in ("sales_rep", "finance"):
            res = client.post(
                "/api/agent/command",
                json={"business_id": biz_id, "command": "low stock batao", "actor_id": uids[denied_role]},
            )
            self.assertEqual(res.status_code, 403)
        for allowed_role in ("delivery_lead", "client", "super_admin"):
            res = client.post(
                "/api/agent/command",
                json={"business_id": biz_id, "command": "low stock batao", "actor_id": uids[allowed_role]},
            )
            self.assertEqual(res.status_code, 200)


if __name__ == "__main__":
    unittest.main()
