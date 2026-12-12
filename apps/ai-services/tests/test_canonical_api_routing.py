import os
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import app as ai_app


class TestCanonicalApiRouting(unittest.TestCase):
    def test_no_sqlite_file_created_on_product_and_stock_ops(self):
        original_db_path = ai_app.DB_PATH
        try:
            with tempfile.TemporaryDirectory() as tmpdir:
                temp_db = os.path.join(tmpdir, "should_not_exist.db")
                ai_app.DB_PATH = temp_db

                with patch.object(ai_app.core_api, "create_store", return_value={"id": "store_123", "name": "Test Kirana", "type": "retail"}) as mock_store, \
                     patch.object(ai_app.core_api, "create_product", return_value={"id": "prod_1", "storeId": "store_123", "name": "Maggi", "sku": "MAGGI-1", "currentStock": 10, "lowStockAlert": 3}) as mock_prod, \
                     patch.object(ai_app.core_api, "create_stock_movement", return_value={"product": {"id": "prod_1", "currentStock": 15}}) as mock_move:

                    biz = ai_app.create_business(ai_app.BusinessIn(name="Test Kirana", kind="retail", phone="+919876543210"))
                    self.assertEqual(biz["business_id"], "store_123")
                    mock_store.assert_called_once()

                    prod = ai_app.create_product(
                        "store_123",
                        ai_app.ProductIn(name="Maggi", sku="MAGGI-1", quantity=10, reorder_level=3),
                        actor_id="staff-9",
                        x_actor_id=None,
                        x_actor_role="STAFF",
                    )
                    self.assertEqual(prod["id"], "prod_1")
                    mock_prod.assert_called_once()

                    mv = ai_app.stock_change(
                        "store_123",
                        ai_app.StockChange(product_id="prod_1", delta=5, reason="Restock", actor_id="staff-9", actor_role="STAFF"),
                        x_actor_id=None,
                        x_actor_role=None,
                    )
                    self.assertEqual(mv["quantity"], 15)
                    mock_move.assert_called_once_with(
                        "store_123",
                        product_id="prod_1",
                        delta=5.0,
                        reason="Restock",
                        actor_id="staff-9",
                        actor_role="STAFF",
                    )

                self.assertFalse(os.path.exists(temp_db), "ai-services must not create or mutate local SQLite dukaanmitra.db")
        finally:
            ai_app.DB_PATH = original_db_path


if __name__ == "__main__":
    unittest.main()
