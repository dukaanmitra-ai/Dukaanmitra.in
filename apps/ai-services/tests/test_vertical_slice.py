"""
DukaanMitra Master Blueprint Phase 1: Vertical Slice & Compliance OS Test Suite
Validates:
1. Zero Trust Multi-Tenant Isolation
2. Atomic Sales & Inventory Ledger Transactions (Stock movement + Sale + Outbox)
3. Idempotency (Deduplication of repeated sales/events)
4. Transactional Outbox Event Emission & Dispatch
5. Model Context Protocol (MCP) Tool Gateway & Security Policies
6. Maker-Checker Approval (Purchase Order Drafts cannot be executed without owner approval)
7. GST Intelligence Engine & GSTR-2B ITC Matching
"""
import unittest, os, sys, uuid

# Ensure apps/ai-services is in Python path
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import app
from mcp_server import execute_mcp_tool, SecurityPolicyException
from superintelligence import AuthContext

class TestVerticalSlice(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        app.init_db()
        app.extensions.init_extended_db(app.DB_PATH)

    def setUp(self):
        self.conn = app.db()
        # Create two distinct businesses to test tenant isolation
        self.biz_a_id = f"test_biz_a_{uuid.uuid4().hex[:6]}"
        self.biz_b_id = f"test_biz_b_{uuid.uuid4().hex[:6]}"
        now_ts = app.now()

        self.conn.execute("INSERT INTO businesses VALUES(?,?,?,?,?)", (self.biz_a_id, "Shop A Kirana", "retail", "INR", now_ts))
        self.conn.execute("INSERT INTO businesses VALUES(?,?,?,?,?)", (self.biz_b_id, "Shop B Pharmacy", "pharmacy", "INR", now_ts))

        # Create authenticated users for Shop A and Shop B
        self.owner_a_id = f"owner_a_{uuid.uuid4().hex[:6]}"
        self.staff_a_id = f"staff_a_{uuid.uuid4().hex[:6]}"
        self.owner_b_id = f"owner_b_{uuid.uuid4().hex[:6]}"
        self.conn.execute("INSERT INTO users VALUES(?,?,?,?,?)", (self.owner_a_id, self.biz_a_id, "Owner A", "owner", now_ts))
        self.conn.execute("INSERT INTO users VALUES(?,?,?,?,?)", (self.staff_a_id, self.biz_a_id, "Staff A", "staff", now_ts))
        self.conn.execute("INSERT INTO users VALUES(?,?,?,?,?)", (self.owner_b_id, self.biz_b_id, "Owner B", "owner", now_ts))
        self.owner_a_ctx = AuthContext(user_id=self.owner_a_id, business_id=self.biz_a_id, role="owner")
        self.staff_a_ctx = AuthContext(user_id=self.staff_a_id, business_id=self.biz_a_id, role="staff")
        self.owner_b_ctx = AuthContext(user_id=self.owner_b_id, business_id=self.biz_b_id, role="owner")

        # Create products in Shop A
        self.prod_a_id = f"prod_a_{uuid.uuid4().hex[:6]}"
        self.conn.execute(
            """INSERT INTO products (id, business_id, name, sku, category, unit, quantity, reorder_level, cost_price, selling_price, attributes_json, created_at, updated_at)
               VALUES (?, ?, 'Tata Salt 1kg', 'SALT01', 'groceries', 'pcs', 50, 10, 20.0, 28.0, '{}', ?, ?)""",
            (self.prod_a_id, self.biz_a_id, now_ts, now_ts)
        )

        # Create products in Shop B
        self.prod_b_id = f"prod_b_{uuid.uuid4().hex[:6]}"
        self.conn.execute(
            """INSERT INTO products (id, business_id, name, sku, category, unit, quantity, reorder_level, cost_price, selling_price, attributes_json, created_at, updated_at)
               VALUES (?, ?, 'Paracetamol 650', 'PCM650', 'medicines', 'strip', 20, 5, 15.0, 30.0, '{}', ?, ?)""",
            (self.prod_b_id, self.biz_b_id, now_ts, now_ts)
        )
        self.conn.commit()

    def tearDown(self):
        # Clean up test businesses
        self.conn.execute("DELETE FROM sale_items WHERE sale_id IN (SELECT id FROM sales WHERE business_id IN (?, ?))", (self.biz_a_id, self.biz_b_id))
        self.conn.execute("DELETE FROM sales WHERE business_id IN (?, ?)", (self.biz_a_id, self.biz_b_id))
        self.conn.execute("DELETE FROM outbox_events WHERE business_id IN (?, ?)", (self.biz_a_id, self.biz_b_id))
        self.conn.execute("DELETE FROM stock_movements WHERE business_id IN (?, ?)", (self.biz_a_id, self.biz_b_id))
        self.conn.execute("DELETE FROM purchase_orders WHERE business_id IN (?, ?)", (self.biz_a_id, self.biz_b_id))
        self.conn.execute("DELETE FROM audit_log WHERE business_id IN (?, ?)", (self.biz_a_id, self.biz_b_id))
        self.conn.execute("DELETE FROM products WHERE business_id IN (?, ?)", (self.biz_a_id, self.biz_b_id))
        self.conn.execute("DELETE FROM users WHERE business_id IN (?, ?)", (self.biz_a_id, self.biz_b_id))
        self.conn.execute("DELETE FROM businesses WHERE id IN (?, ?)", (self.biz_a_id, self.biz_b_id))
        self.conn.commit()
        self.conn.close()

    def test_tenant_isolation(self):
        """Shop A cannot access or query products belonging to Shop B."""
        # Querying products for Shop A returns only Shop A products
        prods_a = self.conn.execute("SELECT * FROM products WHERE business_id=?", (self.biz_a_id,)).fetchall()
        prod_ids_a = [p["id"] for p in prods_a]
        self.assertIn(self.prod_a_id, prod_ids_a)
        self.assertNotIn(self.prod_b_id, prod_ids_a)

        # Unauthenticated MCP access rejection (401)
        with self.assertRaises(SecurityPolicyException) as ctx_unauth:
            execute_mcp_tool("get_inventory_summary", {"tenant_id": self.biz_a_id})
        self.assertEqual(ctx_unauth.exception.code, 401)

        # Cross-tenant MCP access rejection (403)
        with self.assertRaises(SecurityPolicyException) as ctx_cross:
            execute_mcp_tool("get_inventory_summary", {"tenant_id": self.biz_a_id}, auth_ctx=self.owner_b_ctx)
        self.assertEqual(ctx_cross.exception.code, 403)

        with self.assertRaises(SecurityPolicyException) as ctx_nonexistent:
            execute_mcp_tool("get_inventory_summary", {"tenant_id": "non_existent_or_unauthorized_shop"}, auth_ctx=self.owner_a_ctx)
        self.assertEqual(ctx_nonexistent.exception.code, 403)

    def test_atomic_sale_and_inventory_ledger(self):
        """Sale, stock movement, outbox event and audit log commit atomically."""
        # Initial stock of Tata Salt = 50
        initial_stock = self.conn.execute("SELECT quantity FROM products WHERE id=?", (self.prod_a_id,)).fetchone()["quantity"]
        self.assertEqual(initial_stock, 50)

        # Execute sale of 5 packets
        sale_body = app.extensions.SaleIn(
            items=[app.extensions.SaleItemIn(product_id=self.prod_a_id, quantity=5, unit_price=28.0)],
            customer_name="Ramesh Kumar",
            payment_mode="cash"
        )
        res = app.extensions.record_sale(self.biz_a_id, sale_body)

        self.assertFalse(res["idempotent_replay"])
        self.assertEqual(res["total_amount"], 140.0)

        # Check stock decremented to 45
        new_stock = self.conn.execute("SELECT quantity FROM products WHERE id=?", (self.prod_a_id,)).fetchone()["quantity"]
        self.assertEqual(new_stock, 45)

        # Check stock movement recorded with reference to sale
        movement = self.conn.execute("SELECT * FROM stock_movements WHERE business_id=? AND product_id=?", (self.biz_a_id, self.prod_a_id)).fetchone()
        self.assertIsNotNone(movement)
        self.assertEqual(movement["delta"], -5)
        self.assertTrue(movement["reason"].startswith("sale:"))

        # Check Transactional Outbox event created
        outbox = self.conn.execute("SELECT * FROM outbox_events WHERE business_id=? AND event_type='sale.completed'", (self.biz_a_id,)).fetchone()
        self.assertIsNotNone(outbox)
        self.assertEqual(outbox["status"], "pending")

    def test_sale_idempotency(self):
        """Submitting sale with identical idempotency key prevents duplicate transactions."""
        key = f"idemp_{uuid.uuid4().hex}"
        sale_body = app.extensions.SaleIn(
            items=[app.extensions.SaleItemIn(product_id=self.prod_a_id, quantity=2, unit_price=28.0)],
            customer_name="Sita Devi",
            payment_mode="upi"
        )

        res1 = app.extensions.record_sale(self.biz_a_id, sale_body, x_idempotency_key=key)
        self.assertFalse(res1["idempotent_replay"])
        first_stock = self.conn.execute("SELECT quantity FROM products WHERE id=?", (self.prod_a_id,)).fetchone()["quantity"]
        self.assertEqual(first_stock, 48)

        # Re-submit with same idempotency key
        res2 = app.extensions.record_sale(self.biz_a_id, sale_body, x_idempotency_key=key)
        self.assertTrue(res2["idempotent_replay"])

        # Stock should NOT have decremented a second time
        second_stock = self.conn.execute("SELECT quantity FROM products WHERE id=?", (self.prod_a_id,)).fetchone()["quantity"]
        self.assertEqual(second_stock, 48)

    def test_mcp_stockout_risk_and_evidence(self):
        """MCP detect_stockout_risk returns verified evidence based on safety thresholds."""
        # Set stock below reorder level (quantity=8, reorder_level=10)
        self.conn.execute("UPDATE products SET quantity=8 WHERE id=?", (self.prod_a_id,))
        self.conn.commit()

        result = execute_mcp_tool("detect_stockout_risk", {"tenant_id": self.biz_a_id}, auth_ctx=self.owner_a_ctx)
        self.assertEqual(result["at_risk_count"], 1)
        item = result["items_at_risk"][0]
        self.assertEqual(item["product_id"], self.prod_a_id)
        self.assertEqual(item["shortfall"], 2)
        self.assertTrue("safety stock" in item["evidence"])

    def test_maker_checker_purchase_order_approval(self):
        """Draft PO cannot be approved by staff; requires owner or manager role from AuthContext."""
        draft = execute_mcp_tool("create_purchase_order_draft", {
            "tenant_id": self.biz_a_id,
            "supplier_name": "Tata Consumer Products",
            "items": [{"product_id": self.prod_a_id, "quantity": 50, "unit_cost": 18.0}]
        }, auth_ctx=self.staff_a_ctx)
        self.assertEqual(draft["status"], "draft")
        po_id = draft["order_id"]

        draft_audit = self.conn.execute(
            "SELECT actor_id FROM audit_log WHERE entity_id=? AND action='PO_DRAFT_CREATED'",
            (po_id,)
        ).fetchone()
        self.assertIsNotNone(draft_audit)
        self.assertEqual(draft_audit["actor_id"], self.staff_a_id)

        # Staff approval fails policy check with 403 even if approver_role is spoofed as owner
        with self.assertRaises(SecurityPolicyException) as ctx_staff:
            execute_mcp_tool("approve_purchase_order", {
                "tenant_id": self.biz_a_id,
                "order_id": po_id,
                "action": "approve",
                "approver_role": "owner"
            }, auth_ctx=self.staff_a_ctx)
        self.assertEqual(ctx_staff.exception.code, 403)

        po_status = self.conn.execute("SELECT status FROM purchase_orders WHERE id=?", (po_id,)).fetchone()["status"]
        self.assertEqual(po_status, "draft")

        # Owner approval succeeds using server-derived role
        owner_approval = execute_mcp_tool("approve_purchase_order", {
            "tenant_id": self.biz_a_id,
            "order_id": po_id,
            "action": "approve"
        }, auth_ctx=self.owner_a_ctx)
        self.assertTrue(owner_approval["success"])
        self.assertEqual(owner_approval["status"], "approved")
        self.assertEqual(owner_approval["approved_by_role"], "owner")

        approval_audit = self.conn.execute(
            "SELECT actor_id FROM audit_log WHERE entity_id=? AND action='PO_APPROVED'",
            (po_id,)
        ).fetchone()
        self.assertIsNotNone(approval_audit)
        self.assertEqual(approval_audit["actor_id"], self.owner_a_id)

    def test_gst_invoice_validation(self):
        """Validates GSTIN formatting and calculates intra-state vs inter-state tax breakdown."""
        # Intra-state (Maharashtra to Maharashtra - 27)
        res_intra = execute_mcp_tool("validate_gst_invoice", {
            "tenant_id": self.biz_a_id,
            "supplier_gstin": "27AAPFU0939F1ZV",
            "recipient_gstin": "27AABCS1429B1ZB",
            "taxable_value": 1000.0,
            "gst_rate": 18.0
        }, auth_ctx=self.owner_a_ctx)
        self.assertTrue(res_intra["valid"])
        tax = res_intra["tax_breakdown"]
        self.assertFalse(tax["is_interstate"])
        self.assertEqual(tax["cgst_amount"], 90.0)
        self.assertEqual(tax["sgst_amount"], 90.0)
        self.assertEqual(tax["igst_amount"], 0.0)
        self.assertEqual(tax["total_invoice_value"], 1180.0)

        # Inter-state (Maharashtra 27 to Delhi 07)
        res_inter = execute_mcp_tool("validate_gst_invoice", {
            "tenant_id": self.biz_a_id,
            "supplier_gstin": "27AAPFU0939F1ZV",
            "recipient_gstin": "07AAAAA0000A1Z5",
            "taxable_value": 1000.0,
            "gst_rate": 18.0
        }, auth_ctx=self.owner_a_ctx)
        self.assertTrue(res_inter["valid"])
        tax_inter = res_inter["tax_breakdown"]
        self.assertTrue(tax_inter["is_interstate"])
        self.assertEqual(tax_inter["igst_amount"], 180.0)
        self.assertEqual(tax_inter["cgst_amount"], 0.0)

    def test_gstr2b_reconciliation(self):
        """Matches purchase register against GSTR-2B with mismatch and missing-bill detection."""
        purchase_register = [
            {"supplier_gstin": "27AAPFU0939F1ZV", "invoice_number": "INV-101", "taxable_value": 5000.0, "tax_amount": 900.0},
            {"supplier_gstin": "07AAAAA0000A1Z5", "invoice_number": "INV-202", "taxable_value": 2000.0, "tax_amount": 360.0},
            {"supplier_gstin": "24ABCDE1234F1Z5", "invoice_number": "INV-303", "taxable_value": 1500.0, "tax_amount": 75.0} # Not filed by supplier
        ]
        gstr2b_download = [
            {"supplier_gstin": "27AAPFU0939F1ZV", "invoice_number": "INV-101", "taxable_value": 5000.0, "tax_amount": 900.0}, # Matched
            {"supplier_gstin": "07AAAAA0000A1Z5", "invoice_number": "INV-202", "taxable_value": 1800.0, "tax_amount": 324.0}, # Value Mismatch
            {"supplier_gstin": "33XYZAB9876C1Z1", "invoice_number": "INV-999", "taxable_value": 3000.0, "tax_amount": 540.0}  # In 2B but Missing in Books
        ]

        result = execute_mcp_tool("reconcile_gstr2b", {
            "tenant_id": self.biz_a_id,
            "purchase_register": purchase_register,
            "gstr2b_records": gstr2b_download
        }, auth_ctx=self.owner_a_ctx)

        summary = result["summary"]
        self.assertEqual(summary["matched_count"], 1)
        self.assertEqual(summary["value_mismatch_count"], 1)
        self.assertEqual(summary["missing_in_2b_count"], 1)
        self.assertEqual(summary["missing_in_books_count"], 1)
        self.assertEqual(summary["itc_at_risk_amount"], 75.0)

    def test_compliance_calendar(self):
        """Returns statutory compliance obligations with law citations."""
        res = execute_mcp_tool("get_compliance_deadlines", {"financial_year": "2026-27"})
        obligations = res["obligations"]
        categories = {o["category"] for o in obligations}
        self.assertIn("GST", categories)
        self.assertIn("Direct Tax", categories)
        # Check specific statutory reference
        gstr1 = next(o for o in obligations if "GSTR-1" in o["obligation"])
        self.assertIn("Section 37", gstr1["statutory_reference"])


class TestQueryBatchingAndIndexes(unittest.TestCase):
    """Regression tests for batched queries, bulk outbox updates, composite indexes, and limit clamping."""

    def setUp(self):
        import sqlite3, tempfile
        from fastapi import FastAPI
        import dukaanmitra_platform, superintelligence

        self._tmpdir = tempfile.TemporaryDirectory()
        self.db_path = os.path.join(self._tmpdir.name, "test_perf.db")
        self._orig_db_path = app.DB_PATH
        app.DB_PATH = self.db_path

        app.init_db()
        app.extensions.init_extended_db(self.db_path)
        superintelligence.init_superintelligence_db(self.db_path)
        dukaanmitra_platform.init_platform_db(self.db_path)

        self.traced_queries = []

        def traced_db():
            conn = sqlite3.connect(self.db_path)
            conn.row_factory = sqlite3.Row
            conn.execute("PRAGMA foreign_keys=ON")
            conn.set_trace_callback(self.traced_queries.append)
            return conn

        self.traced_db = traced_db
        self.test_app = FastAPI()
        app.extensions.register_extensions(
            self.test_app, traced_db, app.audit, app.get_business, self.db_path
        )

        route_map = {
            (r.path, tuple(sorted(r.methods or []))): r.endpoint
            for r in self.test_app.routes
            if hasattr(r, "endpoint") and hasattr(r, "path")
        }
        self.list_sales = route_map[("/api/businesses/{business_id}/sales", ("GET",))]
        self.dispatch_outbox = route_map[("/api/businesses/{business_id}/outbox/dispatch", ("POST",))]

        # Seed two businesses and products
        self.biz_a = "biz_perf_a"
        self.biz_b = "biz_perf_b"
        self.biz_empty = "biz_perf_empty"
        ts = app.now()
        with sqlite3.connect(self.db_path) as conn:
            conn.execute("INSERT INTO businesses VALUES(?,?,?,?,?)", (self.biz_a, "Shop A", "retail", "INR", ts))
            conn.execute("INSERT INTO businesses VALUES(?,?,?,?,?)", (self.biz_b, "Shop B", "retail", "INR", ts))
            conn.execute("INSERT INTO businesses VALUES(?,?,?,?,?)", (self.biz_empty, "Empty Shop", "retail", "INR", ts))
            conn.execute(
                """INSERT INTO products(id,business_id,name,sku,category,unit,quantity,reorder_level,cost_price,selling_price,attributes_json,created_at,updated_at)
                   VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                ("prod_a1", self.biz_a, "Tata Salt 1kg", "SALT1", "grocery", "pcs", 1000, 10, 20.0, 28.0, "{}", ts, ts),
            )
            conn.execute(
                """INSERT INTO products(id,business_id,name,sku,category,unit,quantity,reorder_level,cost_price,selling_price,attributes_json,created_at,updated_at)
                   VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                ("prod_a2", self.biz_a, "Maggi Noodles", "MAG1", "grocery", "pcs", 1000, 10, 10.0, 14.0, "{}", ts, ts),
            )
            conn.execute(
                """INSERT INTO products(id,business_id,name,sku,category,unit,quantity,reorder_level,cost_price,selling_price,attributes_json,created_at,updated_at)
                   VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                ("prod_b1", self.biz_b, "Paracetamol 650", "PCM1", "pharmacy", "strip", 1000, 5, 15.0, 30.0, "{}", ts, ts),
            )

    def tearDown(self):
        app.DB_PATH = self._orig_db_path
        self._tmpdir.cleanup()

    def _seed_sales(self, business_id: str, product_ids, count: int):
        import sqlite3
        from datetime import datetime, timedelta, timezone

        base = datetime(2026, 1, 1, 0, 0, 0, tzinfo=timezone.utc)
        with sqlite3.connect(self.db_path) as conn:
            for i in range(count):
                sid = f"{business_id}_sale_{i:04d}"
                ts = (base + timedelta(seconds=i)).isoformat()
                conn.execute(
                    """INSERT INTO sales(id, business_id, idempotency_key, customer_name, customer_phone, total_amount, payment_mode, status, created_at)
                       VALUES(?,?,?,?,?,?,?,?,?)""",
                    (sid, business_id, None, f"Customer {i}", "9999999999", 42.0, "cash", "completed", ts),
                )
                for idx, pid in enumerate(product_ids):
                    conn.execute(
                        "INSERT INTO sale_items VALUES(?,?,?,?,?,?)",
                        (f"{sid}_item_{idx}", sid, pid, 1.0, 21.0, 21.0),
                    )

    def test_list_sales_runs_at_most_two_selects_and_batches_items(self):
        """list_sales must execute at most 2 SELECTs (plus tenant lookup) regardless of sale count."""
        self._seed_sales(self.biz_a, ["prod_a1", "prod_a2"], count=15)
        self._seed_sales(self.biz_b, ["prod_b1"], count=3)

        self.traced_queries.clear()
        result = self.list_sales(self.biz_a, limit=50)

        self.assertEqual(len(result), 15)
        # Verify descending created_at order and nested items with product_name
        self.assertEqual(result[0]["id"], f"{self.biz_a}_sale_0014")
        self.assertEqual(result[-1]["id"], f"{self.biz_a}_sale_0000")
        for sale in result:
            self.assertEqual(sale["business_id"], self.biz_a)
            self.assertEqual(len(sale["items"]), 2)
            names = {item["product_name"] for item in sale["items"]}
            self.assertEqual(names, {"Tata Salt 1kg", "Maggi Noodles"})

        selects = [q for q in self.traced_queries if q.strip().upper().startswith("SELECT")]
        # 1 tenant lookup (businesses) + 1 sales query + 1 batched sale_items query = 3 total
        self.assertLessEqual(len(selects), 3, f"Expected <=3 SELECTs (incl. tenant lookup), got {len(selects)}: {selects}")
        non_tenant_selects = [q for q in selects if "FROM businesses" not in q]
        self.assertLessEqual(len(non_tenant_selects), 2)

    def test_list_sales_edge_cases_zero_sales_and_limit_clamping(self):
        """list_sales handles zero sales and out-of-range limits (0, -1, 10000) without errors."""
        # Zero sales business
        self.traced_queries.clear()
        empty_res = self.list_sales(self.biz_empty, limit=50)
        self.assertEqual(empty_res, [])
        non_tenant_selects = [
            q for q in self.traced_queries
            if q.strip().upper().startswith("SELECT") and "FROM businesses" not in q
        ]
        self.assertEqual(len(non_tenant_selects), 1)

        # Out-of-range limits
        self._seed_sales(self.biz_a, ["prod_a1"], count=5)
        self.assertEqual(len(self.list_sales(self.biz_a, limit=0)), 1)
        self.assertEqual(len(self.list_sales(self.biz_a, limit=-1)), 1)
        self.assertEqual(len(self.list_sales(self.biz_a, limit=10000)), 5)

    def test_dispatch_outbox_events_single_bulk_update_and_chunking(self):
        """dispatch_outbox_events uses 1 bulk UPDATE per 500-ID chunk and clamps limit to [1, 1000]."""
        import sqlite3
        from datetime import datetime, timedelta, timezone
        from unittest.mock import patch
        import extensions

        base = datetime(2026, 1, 1, 0, 0, 0, tzinfo=timezone.utc)
        with sqlite3.connect(self.db_path) as conn:
            for i in range(10):
                ts = (base + timedelta(seconds=i)).isoformat()
                conn.execute(
                    "INSERT INTO outbox_events (id, business_id, event_type, payload_json, status, created_at, processed_at) VALUES(?,?,?,?,?,?,?)",
                    (f"evt_a_{i:04d}", self.biz_a, "sale.completed", "{}", "pending", ts, None),
                )
            for i in range(2):
                ts = (base + timedelta(seconds=i)).isoformat()
                conn.execute(
                    "INSERT INTO outbox_events (id, business_id, event_type, payload_json, status, created_at, processed_at) VALUES(?,?,?,?,?,?,?)",
                    (f"evt_b_{i:04d}", self.biz_b, "sale.completed", "{}", "pending", ts, None),
                )

        with patch.dict(os.environ, {"N8N_WEBHOOK_URL": "https://n8n.test.local/webhook"}), \
             patch.object(extensions, "_default_http_post", return_value=(200, '{"ok": true}')):
            # Dispatch bounded batch of 6
            self.traced_queries.clear()
            res = self.dispatch_outbox(self.biz_a, limit=6)
            self.assertEqual(res["dispatched_count"], 6)
            self.assertEqual(res["event_ids"], [f"evt_a_{i:04d}" for i in range(6)])
            updates = [q for q in self.traced_queries if q.strip().upper().startswith("UPDATE")]
            self.assertEqual(len(updates), 1, f"Expected 1 bulk UPDATE, got {len(updates)}: {updates}")

            # Out-of-range limit <= 0 clamps to 1
            self.traced_queries.clear()
            res_clamped = self.dispatch_outbox(self.biz_a, limit=0)
            self.assertEqual(res_clamped["dispatched_count"], 1)

            # Dispatch remaining 3 for biz_a
            res_rest = self.dispatch_outbox(self.biz_a)
            self.assertEqual(res_rest["dispatched_count"], 3)

            # Zero pending events -> 0 UPDATEs
            self.traced_queries.clear()
            res_empty = self.dispatch_outbox(self.biz_a)
            self.assertEqual(res_empty["dispatched_count"], 0)
            self.assertEqual(res_empty["event_ids"], [])
            updates_empty = [q for q in self.traced_queries if q.strip().upper().startswith("UPDATE")]
            self.assertEqual(len(updates_empty), 0)

            # Tenant isolation: biz_b events remain untouched
            with sqlite3.connect(self.db_path) as conn:
                b_pending = conn.execute(
                    "SELECT COUNT(*) FROM outbox_events WHERE business_id=? AND status='pending'",
                    (self.biz_b,),
                ).fetchone()[0]
                self.assertEqual(b_pending, 2)

            # Chunking > 500 events: 550 events with limit=5000 (clamped to 1000) -> 2 bulk UPDATEs
            with sqlite3.connect(self.db_path) as conn:
                rows = [
                    (f"evt_bulk_{i:04d}", self.biz_a, "sale.completed", "{}", "pending", (base + timedelta(seconds=i)).isoformat(), None)
                    for i in range(550)
                ]
                conn.executemany(
                    "INSERT INTO outbox_events (id, business_id, event_type, payload_json, status, created_at, processed_at) VALUES(?,?,?,?,?,?,?)",
                    rows,
                )

            self.traced_queries.clear()
            res_bulk = self.dispatch_outbox(self.biz_a, limit=5000)
            self.assertEqual(res_bulk["dispatched_count"], 550)
            updates_bulk = [q for q in self.traced_queries if q.strip().upper().startswith("UPDATE")]
            self.assertEqual(len(updates_bulk), 2)

    def test_explain_query_plans_and_telemetry_limit_clamping(self):
        """EXPLAIN QUERY PLAN uses composite indexes without full table scans or temp B-tree sorts."""
        import sqlite3
        from datetime import datetime, timedelta, timezone
        from dukaanmitra_platform import WhatsAppAdminDevConsoleService

        base = datetime(2026, 1, 1, 0, 0, 0, tzinfo=timezone.utc)
        with sqlite3.connect(self.db_path) as conn:
            conn.row_factory = sqlite3.Row
            audit_rows = [
                (f"aud_{i:04d}", self.biz_a, "owner", "test.action", "sale", f"s_{i}", "{}", (base + timedelta(seconds=i)).isoformat())
                for i in range(250)
            ]
            conn.executemany("INSERT INTO audit_log VALUES(?,?,?,?,?,?,?,?)", audit_rows)
            conn.commit()

            # Telemetry clamping to [1, 200]
            self.assertEqual(len(WhatsAppAdminDevConsoleService.get_telemetry(conn, limit=0)["recent_audit_logs"]), 1)
            self.assertEqual(len(WhatsAppAdminDevConsoleService.get_telemetry(conn, limit=-5)["recent_audit_logs"]), 1)
            self.assertEqual(len(WhatsAppAdminDevConsoleService.get_telemetry(conn, limit=500)["recent_audit_logs"]), 200)

            def plan(sql, params=()):
                return [r[3] for r in conn.execute(f"EXPLAIN QUERY PLAN {sql}", params).fetchall()]

            sales_plan = plan("SELECT * FROM sales WHERE business_id=? ORDER BY created_at DESC LIMIT ?", (self.biz_a, 50))
            items_plan = plan(
                "SELECT si.*, p.name AS product_name FROM sale_items si JOIN products p ON si.product_id = p.id WHERE si.sale_id IN (?, ?)",
                ("s1", "s2"),
            )
            outbox_dispatch_plan = plan(
                "SELECT id FROM outbox_events WHERE business_id=? AND status='pending' ORDER BY created_at ASC LIMIT ?",
                (self.biz_a, 500),
            )
            outbox_list_plan = plan(
                "SELECT * FROM outbox_events WHERE business_id=? ORDER BY created_at ASC",
                (self.biz_a,),
            )
            audit_biz_plan = plan(
                "SELECT * FROM audit_log WHERE business_id=? ORDER BY created_at DESC LIMIT ?",
                (self.biz_a, 100),
            )
            audit_global_plan = plan(
                "SELECT id, business_id, actor_id, action, entity_type, entity_id, details_json, created_at FROM audit_log ORDER BY created_at DESC LIMIT ?",
                (30,),
            )

            for name, lines in [
                ("sales", sales_plan),
                ("sale_items", items_plan),
                ("outbox_dispatch", outbox_dispatch_plan),
                ("outbox_list", outbox_list_plan),
                ("audit_biz", audit_biz_plan),
                ("audit_global", audit_global_plan),
            ]:
                joined = " | ".join(lines)
                self.assertNotIn("USE TEMP B-TREE FOR ORDER BY", joined, f"{name} used temp B-tree: {lines}")

            self.assertIn("idx_sales_business_created", " | ".join(sales_plan))
            self.assertIn("idx_sale_items_sale", " | ".join(items_plan))
            self.assertIn("idx_outbox_business_status_created", " | ".join(outbox_dispatch_plan))
            self.assertIn("idx_outbox_business_created", " | ".join(outbox_list_plan))
            self.assertIn("idx_audit_log_business_created", " | ".join(audit_biz_plan))
            self.assertIn("idx_audit_log_created", " | ".join(audit_global_plan))

            for name, lines in [
                ("sales", sales_plan),
                ("sale_items", items_plan),
                ("outbox_dispatch", outbox_dispatch_plan),
                ("outbox_list", outbox_list_plan),
                ("audit_biz", audit_biz_plan),
            ]:
                self.assertFalse(any(l.startswith("SCAN ") for l in lines), f"{name} had table SCAN: {lines}")


if __name__ == "__main__":
    unittest.main()
