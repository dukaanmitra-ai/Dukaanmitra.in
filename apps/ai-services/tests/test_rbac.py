import os
import sqlite3
import sys
import tempfile
import unittest
import uuid

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from fastapi import HTTPException

import app as ai_app
import rbac


class TestAiServicesRBAC(unittest.TestCase):
    def setUp(self):
        self.tmpdir = tempfile.TemporaryDirectory()
        self.db_path = os.path.join(self.tmpdir.name, "test_rbac.db")
        self.orig_db_path = ai_app.DB_PATH
        ai_app.DB_PATH = self.db_path
        ai_app.init_db()

        self.biz_a = f"shop-a-{uuid.uuid4().hex[:6]}"
        self.biz_b = f"shop-b-{uuid.uuid4().hex[:6]}"
        with ai_app.db() as c:
            ts = ai_app.now()
            c.execute(
                "INSERT INTO businesses VALUES(?,?,?,?,?)",
                (self.biz_a, "Shop A", "retail", "INR", ts),
            )
            c.execute(
                "INSERT INTO businesses VALUES(?,?,?,?,?)",
                (self.biz_b, "Shop B", "retail", "INR", ts),
            )

    def tearDown(self):
        ai_app.DB_PATH = self.orig_db_path
        self.tmpdir.cleanup()

    def _bearer(self, uid: str, role: str, status: str = "active", shop_id=None) -> str:
        token = rbac.create_signed_token(
            uid=uid,
            role=role,
            status=status,
            shop_id=shop_id,
            secret=ai_app.APP_SECRET,
        )
        return f"Bearer {token}"

    def test_canonical_roles_and_legacy_migration_map(self):
        self.assertEqual(
            rbac.CANONICAL_ROLES,
            ("super_admin", "sales_rep", "delivery_lead", "finance", "client"),
        )
        self.assertEqual(rbac.normalize_role("owner", allow_legacy=True), "client")
        self.assertEqual(rbac.normalize_role("merchant", allow_legacy=True), "client")
        self.assertEqual(rbac.normalize_role("superadmin", allow_legacy=True), "super_admin")
        self.assertIsNone(rbac.normalize_role("owner", allow_legacy=False))
        self.assertIsNone(rbac.normalize_role("unknown_tier", allow_legacy=True))

    def test_sqlite_users_check_constraint_enforces_five_canonical_roles(self):
        with ai_app.db() as c:
            ts = ai_app.now()
            for role in rbac.CANONICAL_ROLES:
                c.execute(
                    "INSERT INTO users VALUES(?,?,?,?,?)",
                    (f"u-{role}", self.biz_a, f"User {role}", role, ts),
                )
            with self.assertRaises(sqlite3.IntegrityError):
                c.execute(
                    "INSERT INTO users VALUES(?,?,?,?,?)",
                    ("u-legacy", self.biz_a, "Legacy Owner", "owner", ts),
                )

    def test_sqlite_legacy_users_table_migrates_cleanly(self):
        legacy_db = os.path.join(self.tmpdir.name, "legacy.db")
        conn = sqlite3.connect(legacy_db)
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
            INSERT INTO businesses VALUES('b1', 'Legacy Shop', 'retail', 'INR', '2026-01-01T00:00:00Z');
            INSERT INTO users VALUES('u1', 'b1', 'Owner One', 'owner', '2026-01-01T00:00:00Z');
            INSERT INTO users VALUES('u2', 'b1', 'Staff One', 'staff', '2026-01-01T00:00:00Z');
            """
        )
        conn.commit()
        conn.close()

        ai_app.DB_PATH = legacy_db
        ai_app.init_db()
        with ai_app.db() as c:
            rows = c.execute("SELECT id, role FROM users ORDER BY id").fetchall()
            self.assertEqual([(r["id"], r["role"]) for r in rows], [("u1", "client"), ("u2", "client")])

    def test_allow_demo_owner_defaults_to_false_and_fails_closed(self):
        os.environ.pop("ALLOW_DEMO_OWNER", None)
        with ai_app.db() as c:
            with self.assertRaises(HTTPException) as ctx:
                ai_app.role_for(c, self.biz_a, None)
            self.assertEqual(ctx.exception.status_code, 401)

    def test_mutating_endpoints_reject_missing_token_with_401(self):
        with self.assertRaises(HTTPException) as ctx_prod:
            ai_app.create_product(
                self.biz_a,
                ai_app.ProductIn(name="Tata Salt", quantity=10),
                actor_id=None,
                authorization=None,
            )
        self.assertEqual(ctx_prod.exception.status_code, 401)

        with self.assertRaises(HTTPException) as ctx_know:
            ai_app.add_knowledge(
                self.biz_a,
                ai_app.KnowledgeIn(title="Policy", body="No credit above 1000"),
                actor_id=None,
                authorization=None,
            )
        self.assertEqual(ctx_know.exception.status_code, 401)

        with self.assertRaises(HTTPException) as ctx_cmd:
            ai_app.agent_command(
                ai_app.CommandIn(business_id=self.biz_a, command="low stock batao"),
                authorization=None,
            )
        self.assertEqual(ctx_cmd.exception.status_code, 401)

    def test_five_tier_role_enforcement_and_cross_tenant_isolation(self):
        # Owning client can create product in Shop A
        client_a_auth = self._bearer("cli-a", "client", "active", shop_id=self.biz_a)
        res_ok = ai_app.create_product(
            self.biz_a,
            ai_app.ProductIn(name="Tata Salt", quantity=10),
            authorization=client_a_auth,
        )
        self.assertEqual(res_ok["status"], "created")
        product_id = res_ok["id"]

        # Shop A client CANNOT mutate Shop B
        with self.assertRaises(HTTPException) as ctx_cross:
            ai_app.create_product(
                self.biz_b,
                ai_app.ProductIn(name="Hijacked Item", quantity=5),
                authorization=client_a_auth,
            )
        self.assertEqual(ctx_cross.exception.status_code, 403)

        # Suspended client is denied with 403
        suspended_auth = self._bearer("cli-sus", "client", "suspended", shop_id=self.biz_a)
        with self.assertRaises(HTTPException) as ctx_sus:
            ai_app.stock_change(
                self.biz_a,
                ai_app.StockChange(product_id=product_id, delta=5),
                authorization=suspended_auth,
            )
        self.assertEqual(ctx_sus.exception.status_code, 403)

        # sales_rep, delivery_lead, finance cannot mutate store products
        for internal_role in ("sales_rep", "delivery_lead", "finance"):
            auth_header = self._bearer(f"u-{internal_role}", internal_role, "active")
            with self.assertRaises(HTTPException) as ctx_denied:
                ai_app.create_product(
                    self.biz_a,
                    ai_app.ProductIn(name="Blocked", quantity=1),
                    authorization=auth_header,
                )
            self.assertEqual(
                ctx_denied.exception.status_code,
                403,
                f"{internal_role} must not create products",
            )

        # super_admin can mutate across shops
        sa_auth = self._bearer("u-sa", "super_admin", "active")
        res_sa = ai_app.create_product(
            self.biz_b,
            ai_app.ProductIn(name="Admin Seeded Item", quantity=20),
            authorization=sa_auth,
        )
        self.assertEqual(res_sa["status"], "created")


if __name__ == "__main__":
    unittest.main()
