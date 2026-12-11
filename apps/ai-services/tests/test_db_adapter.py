"""
Unit tests for unified PostgreSQL database adapter in apps/ai-services.
"""
import os
import sys
import unittest
from unittest.mock import patch

AI_SERVICES_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, AI_SERVICES_DIR)

import db_adapter
import app as ai_app


class TestUnifiedPostgresDbAdapter(unittest.TestCase):
    def test_qmark_translation(self):
        sql = "SELECT * FROM customers WHERE business_id=? AND phone=?"
        self.assertEqual(
            db_adapter.translate_qmark_to_pyformat(sql),
            "SELECT * FROM customers WHERE business_id=%s AND phone=%s",
        )

    def test_postgres_detection(self):
        with patch.dict(os.environ, {"DATABASE_URL": "postgresql://user:pass@localhost:5432/dukaanmitra"}):
            self.assertTrue(db_adapter.is_postgres_configured())
        with patch.dict(os.environ, {"DATABASE_URL": ""}):
            self.assertFalse(db_adapter.is_postgres_configured())

    def test_shared_postgres_ddl_exists_with_canonical_entities(self):
        self.assertTrue(db_adapter.SHARED_POSTGRES_DDL.exists())
        ddl = db_adapter.SHARED_POSTGRES_DDL.read_text(encoding="utf-8")
        for table in ("businesses", "users", "customers", "products", "ledger_entries"):
            self.assertIn(f"CREATE TABLE IF NOT EXISTS {table}", ddl)

    def test_default_db_path_is_not_repo_sqlite_file(self):
        self.assertNotEqual(
            os.path.abspath(ai_app.DB_PATH),
            os.path.abspath(os.path.join(AI_SERVICES_DIR, "dukaanmitra.db")),
        )


if __name__ == "__main__":
    unittest.main()
