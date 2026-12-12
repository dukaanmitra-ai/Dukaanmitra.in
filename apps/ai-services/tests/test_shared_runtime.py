"""Unit tests for shared_runtime helpers and service module integrations."""

import hashlib
import hmac
import os
import sqlite3
import sys
import tempfile
import unittest
from datetime import datetime

AI_SERVICES_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, AI_SERVICES_DIR)

import app
import company_entity
import core_brain
import dukaanmitra_platform
import extensions
import mcp_server
import mowglai_delivery_agent
import ondc_network
import platform_modules
import shared_runtime
import superintelligence
from fastapi import HTTPException


class TestSharedRuntime(unittest.TestCase):
    def test_utc_now_returns_utc_iso_string(self):
        ts = shared_runtime.utc_now()
        parsed = datetime.fromisoformat(ts)
        self.assertIsNotNone(parsed.tzinfo)
        self.assertEqual(parsed.utcoffset().total_seconds(), 0)

    def test_open_db_defaults_and_flags(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            db_file = os.path.join(tmpdir, "test.db")
            conn = shared_runtime.open_db(db_file)
            try:
                self.assertIs(conn.row_factory, sqlite3.Row)
                fk = conn.execute("PRAGMA foreign_keys").fetchone()[0]
                self.assertEqual(fk, 1)
                journal_mode = conn.execute("PRAGMA journal_mode").fetchone()[0]
                self.assertEqual(journal_mode.lower(), "wal")
                busy_timeout = conn.execute("PRAGMA busy_timeout").fetchone()[0]
                self.assertEqual(busy_timeout, 5000)
            finally:
                conn.close()

            conn_plain = shared_runtime.open_db(
                db_file,
                row_factory=False,
                foreign_keys=False,
                wal=False,
                busy_timeout_ms=1234,
                check_same_thread=False,
            )
            try:
                self.assertIsNone(conn_plain.row_factory)
                fk = conn_plain.execute("PRAGMA foreign_keys").fetchone()[0]
                self.assertEqual(fk, 0)
                busy_timeout = conn_plain.execute("PRAGMA busy_timeout").fetchone()[0]
                self.assertEqual(busy_timeout, 1234)
            finally:
                conn_plain.close()

    def test_verify_hmac_sha256_signature(self):
        secret = "top-secret"
        payload = b'{"event":"ping"}'
        digest = hmac.new(secret.encode("utf-8"), payload, hashlib.sha256).hexdigest()

        self.assertTrue(shared_runtime.verify_hmac_sha256_signature(payload, f"sha256={digest}", secret))
        self.assertTrue(shared_runtime.verify_hmac_sha256_signature(payload, f"sha256= {digest} ", secret))
        self.assertFalse(shared_runtime.verify_hmac_sha256_signature(payload, f"sha256={digest}", ""))
        self.assertFalse(shared_runtime.verify_hmac_sha256_signature(payload, None, secret))
        self.assertFalse(shared_runtime.verify_hmac_sha256_signature(payload, f"sha1={digest}", secret))
        self.assertFalse(shared_runtime.verify_hmac_sha256_signature(payload, "sha256=bad", secret))

    def test_security_policy_exception_single_and_two_arg_forms(self):
        single = shared_runtime.SecurityPolicyException("Tenant denied")
        self.assertEqual(single.code, 403)
        self.assertEqual(single.message, "Tenant denied")
        self.assertEqual(str(single), "Tenant denied")

        two_arg = shared_runtime.SecurityPolicyException(401, "Expired token")
        self.assertEqual(two_arg.code, 401)
        self.assertEqual(two_arg.message, "Expired token")
        self.assertEqual(str(two_arg), "Expired token")

        self.assertIs(mcp_server.SecurityPolicyException, shared_runtime.SecurityPolicyException)
        self.assertIs(superintelligence.SecurityPolicyException, shared_runtime.SecurityPolicyException)

    def test_ensure_role_allowed_and_delegates(self):
        shared_runtime.ensure_role_allowed("owner", {"owner", "manager"}, lambda: RuntimeError("nope"))
        with self.assertRaises(RuntimeError):
            shared_runtime.ensure_role_allowed("viewer", {"owner"}, lambda: RuntimeError("nope"))

        app.require_role("client", {"client"})
        with self.assertRaises(HTTPException) as ctx:
            app.require_role("sales_rep", {"client"})
        self.assertEqual(ctx.exception.status_code, 403)

        auth_ctx = superintelligence.AuthContext("u1", "b1", "sales_rep")
        with self.assertRaises(shared_runtime.SecurityPolicyException) as sctx:
            superintelligence.require_role(auth_ctx, {"client"})
        self.assertEqual(sctx.exception.code, 403)

    def test_dynamic_app_db_path_monkeypatch(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            custom_db = os.path.join(tmpdir, "patched.db")
            orig = app.DB_PATH
            app.DB_PATH = custom_db
            try:
                app.init_db()
                with app.db() as conn:
                    db_list = conn.execute("PRAGMA database_list").fetchone()
                    self.assertEqual(os.path.abspath(db_list["file"]), os.path.abspath(custom_db))

                gen = core_brain.get_db_conn()
                cb_conn = next(gen)
                try:
                    db_list = cb_conn.execute("PRAGMA database_list").fetchone()
                    self.assertEqual(os.path.abspath(db_list["file"]), os.path.abspath(custom_db))
                finally:
                    try:
                        next(gen)
                    except StopIteration:
                        pass
            finally:
                app.DB_PATH = orig

    def test_module_symbol_exports(self):
        for mod in (
            company_entity,
            dukaanmitra_platform,
            mowglai_delivery_agent,
            ondc_network,
            platform_modules,
            superintelligence,
        ):
            self.assertIs(mod.utc_now, shared_runtime.utc_now)
        self.assertIs(app.now, shared_runtime.utc_now)
        self.assertIs(extensions.now, shared_runtime.utc_now)
        self.assertIs(core_brain.now_iso, shared_runtime.utc_now)


if __name__ == "__main__":
    unittest.main()
