"""
DukaanMitra Phase 1 Vertical Slice Extensions:
- Atomic Sales & Inventory Ledger Transactions
- Transactional Outbox for Reliable Events
- Model Context Protocol (MCP) Tool Gateway
- Indian Compliance OS (GST Validation, GSTR-2B Matching, Calendar)
"""
import json, uuid, sqlite3
from datetime import datetime, timezone
from typing import Optional, List
from fastapi import FastAPI, HTTPException, Header, Depends
from pydantic import BaseModel, Field

from auth import AuthenticatedUser, get_current_user, require_business_role, lookup_business_role
from compliance_rules import match_gstr2b, get_compliance_calendar
from mcp_server import (
    execute_mcp_tool,
    validate_gst_invoice_data,
    MCP_TOOL_DEFINITIONS,
    SecurityPolicyException,
    get_db,
)
from superintelligence import AuthContext, verify_token

def now():
    return datetime.now(timezone.utc).isoformat()

SQLITE_IN_CHUNK_SIZE = 500

def _chunked(items, size: int = SQLITE_IN_CHUNK_SIZE):
    for i in range(0, len(items), size):
        yield items[i:i + size]

def migrate_canonical_sales_schema(conn: sqlite3.Connection):
    """
    Idempotently upgrades the canonical `sales` table to support multi-channel
    records (POS, CSV, voice), backfills any legacy `sales_log` table rows into
    `sales`, and exposes a read-only `sales_log` compatibility view.
    """
    conn.executescript("""
    CREATE TABLE IF NOT EXISTS sales(
      id TEXT PRIMARY KEY,
      business_id TEXT NOT NULL,
      idempotency_key TEXT UNIQUE,
      customer_id TEXT,
      customer_name TEXT,
      customer_phone TEXT,
      items_json TEXT NOT NULL DEFAULT '[]',
      total_amount REAL NOT NULL,
      payment_mode TEXT NOT NULL DEFAULT 'cash',
      status TEXT NOT NULL DEFAULT 'completed',
      sale_date TEXT,
      source TEXT NOT NULL DEFAULT 'pos',
      notes TEXT,
      created_at TEXT NOT NULL,
      FOREIGN KEY(business_id) REFERENCES businesses(id)
    );
    CREATE INDEX IF NOT EXISTS idx_sales_business ON sales(business_id);
    CREATE INDEX IF NOT EXISTS idx_sales_business_created ON sales(business_id, created_at DESC);
    """)

    existing_cols = {row[1] for row in conn.execute("PRAGMA table_info(sales)").fetchall()}
    migrations = [
        ("customer_id", "ALTER TABLE sales ADD COLUMN customer_id TEXT"),
        ("items_json", "ALTER TABLE sales ADD COLUMN items_json TEXT NOT NULL DEFAULT '[]'"),
        ("sale_date", "ALTER TABLE sales ADD COLUMN sale_date TEXT"),
        ("source", "ALTER TABLE sales ADD COLUMN source TEXT NOT NULL DEFAULT 'pos'"),
        ("notes", "ALTER TABLE sales ADD COLUMN notes TEXT"),
    ]
    for col_name, ddl in migrations:
        if col_name not in existing_cols:
            conn.execute(ddl)

    conn.execute(
        "UPDATE sales SET sale_date = substr(created_at, 1, 10) WHERE sale_date IS NULL AND created_at IS NOT NULL"
    )
    conn.execute("CREATE INDEX IF NOT EXISTS idx_sales_biz_date ON sales(business_id, sale_date)")

    # Backfill legacy sales_log table into canonical sales, then replace with read-only view
    legacy = conn.execute(
        "SELECT type FROM sqlite_master WHERE name='sales_log'"
    ).fetchone()
    if legacy and legacy[0] == "table":
        conn.execute(
            """
            INSERT OR IGNORE INTO sales (
                id, business_id, idempotency_key, customer_id, customer_name, customer_phone,
                items_json, total_amount, payment_mode, status, sale_date, source, notes, created_at
            )
            SELECT
                id,
                business_id,
                'legacy_sales_log_' || id,
                customer_id,
                customer_name,
                customer_phone,
                COALESCE(items_json, '[]'),
                total_amount,
                COALESCE(payment_mode, 'cash'),
                'completed',
                COALESCE(sale_date, substr(created_at, 1, 10)),
                'legacy_sales_log',
                notes,
                created_at
            FROM sales_log
            """
        )
        conn.execute("DROP TABLE sales_log")

    conn.execute(
        """
        CREATE VIEW IF NOT EXISTS sales_log AS
        SELECT
            id,
            business_id,
            customer_id,
            COALESCE(customer_name, '') AS customer_name,
            customer_phone,
            COALESCE(items_json, '[]') AS items_json,
            total_amount,
            payment_mode,
            COALESCE(sale_date, substr(created_at, 1, 10)) AS sale_date,
            notes,
            created_at
        FROM sales
        """
    )

def init_extended_db(db_path: str):
    conn = sqlite3.connect(db_path)
    conn.execute("PRAGMA foreign_keys=ON")
    with conn:
        migrate_canonical_sales_schema(conn)
        conn.executescript("""
        CREATE TABLE IF NOT EXISTS sale_items(
          id TEXT PRIMARY KEY, sale_id TEXT NOT NULL, product_id TEXT NOT NULL,
          quantity REAL NOT NULL, unit_price REAL NOT NULL, total_price REAL NOT NULL,
          FOREIGN KEY(sale_id) REFERENCES sales(id), FOREIGN KEY(product_id) REFERENCES products(id)
        );
        CREATE INDEX IF NOT EXISTS idx_sale_items_sale ON sale_items(sale_id);
        CREATE TABLE IF NOT EXISTS outbox_events(
          id TEXT PRIMARY KEY, business_id TEXT NOT NULL, event_type TEXT NOT NULL,
          payload_json TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending',
          created_at TEXT NOT NULL, processed_at TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_outbox_pending ON outbox_events(status);
        CREATE INDEX IF NOT EXISTS idx_outbox_business_status_created ON outbox_events(business_id, status, created_at ASC);
        CREATE INDEX IF NOT EXISTS idx_outbox_business_created ON outbox_events(business_id, created_at ASC);
        CREATE TABLE IF NOT EXISTS purchase_orders(
          id TEXT PRIMARY KEY, business_id TEXT NOT NULL, supplier_name TEXT NOT NULL,
          items_json TEXT NOT NULL, total_amount REAL NOT NULL, status TEXT NOT NULL DEFAULT 'draft',
          created_at TEXT NOT NULL, updated_at TEXT, FOREIGN KEY(business_id) REFERENCES businesses(id)
        );
        CREATE TABLE IF NOT EXISTS gst_invoices(
          id TEXT PRIMARY KEY, business_id TEXT NOT NULL, invoice_number TEXT NOT NULL,
          supplier_gstin TEXT NOT NULL, recipient_gstin TEXT NOT NULL, taxable_value REAL NOT NULL,
          tax_rate REAL NOT NULL, cgst_amount REAL NOT NULL DEFAULT 0, sgst_amount REAL NOT NULL DEFAULT 0,
          igst_amount REAL NOT NULL DEFAULT 0, total_amount REAL NOT NULL, status TEXT NOT NULL DEFAULT 'recorded',
          created_at TEXT NOT NULL, FOREIGN KEY(business_id) REFERENCES businesses(id)
        );
        """)
    conn.close()

class SaleItemIn(BaseModel):
    product_id: str
    quantity: float = Field(gt=0)
    unit_price: Optional[float] = None

class SaleIn(BaseModel):
    items: List[SaleItemIn]
    customer_name: Optional[str] = None
    customer_phone: Optional[str] = None
    payment_mode: str = 'cash'
    actor_id: Optional[str] = None

class McpCallIn(BaseModel):
    tool: str
    arguments: dict

def record_sale(
    business_id: str,
    body: SaleIn,
    x_idempotency_key: Optional[str] = None,
    conn: Optional[sqlite3.Connection] = None,
    actor_id: Optional[str] = None,
):
    effective_actor_id = actor_id if actor_id is not None else body.actor_id
    if not body.items:
        raise HTTPException(400, "Sale must include at least one item")
    
    close_at_end = False
    if conn is None:
        conn = get_db()
        close_at_end = True

    try:
        biz = conn.execute("SELECT * FROM businesses WHERE id=?", (business_id,)).fetchone()
        if not biz:
            raise HTTPException(404, "Business not found")

        if x_idempotency_key:
            existing = conn.execute("SELECT * FROM sales WHERE business_id=? AND idempotency_key=?", (business_id, x_idempotency_key)).fetchone()
            if existing:
                sale_id = existing["id"]
                items = conn.execute("SELECT * FROM sale_items WHERE sale_id=?", (sale_id,)).fetchall()
                return {
                    "idempotent_replay": True,
                    "sale": dict(existing),
                    "items": [dict(i) for i in items]
                }

        sale_id = "sal_" + str(uuid.uuid4())
        ts = now()
        total_sale_amount = 0.0
        processed_items = []

        for item in body.items:
            prod = conn.execute("SELECT * FROM products WHERE id=? AND business_id=?", (item.product_id, business_id)).fetchone()
            if not prod:
                raise HTTPException(404, f"Product '{item.product_id}' not found in business")
            if prod["quantity"] < item.quantity:
                raise HTTPException(400, f"Insufficient stock for '{prod['name']}'. Available: {prod['quantity']}, Requested: {item.quantity}")

            unit_price = item.unit_price if item.unit_price is not None else (prod["selling_price"] or 0.0)
            line_total = round(unit_price * item.quantity, 2)
            total_sale_amount += line_total

            new_stock = prod["quantity"] - item.quantity
            conn.execute("UPDATE products SET quantity=?, updated_at=? WHERE id=?", (new_stock, ts, item.product_id))

            conn.execute("INSERT INTO stock_movements VALUES(?,?,?,?,?,?,?)",
                (str(uuid.uuid4()), business_id, item.product_id, -item.quantity, f"sale:{sale_id}", effective_actor_id, ts))

            processed_items.append({
                "id": str(uuid.uuid4()),
                "sale_id": sale_id,
                "product_id": item.product_id,
                "product_name": prod["name"],
                "quantity": item.quantity,
                "unit_price": unit_price,
                "total_price": line_total
            })

        items_summary = [
            {
                "name": pi["product_name"],
                "product_id": pi["product_id"],
                "quantity": pi["quantity"],
                "price": pi["total_price"],
            }
            for pi in processed_items
        ]
        conn.execute(
            """
            INSERT INTO sales (
                id, business_id, idempotency_key, customer_id, customer_name, customer_phone,
                items_json, total_amount, payment_mode, status, sale_date, source, notes, created_at
            ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)
            """,
            (
                sale_id,
                business_id,
                x_idempotency_key,
                None,
                body.customer_name,
                body.customer_phone,
                json.dumps(items_summary, ensure_ascii=False),
                round(total_sale_amount, 2),
                body.payment_mode,
                "completed",
                ts[:10],
                "pos",
                None,
                ts,
            ),
        )

        for pi in processed_items:
            conn.execute("INSERT INTO sale_items VALUES(?,?,?,?,?,?)",
                (pi["id"], sale_id, pi["product_id"], pi["quantity"], pi["unit_price"], pi["total_price"]))

        outbox_payload = {
            "sale_id": sale_id,
            "business_id": business_id,
            "total_amount": round(total_sale_amount, 2),
            "payment_mode": body.payment_mode,
            "items_count": len(processed_items),
            "timestamp": ts
        }
        outbox_id = "evt_" + str(uuid.uuid4())
        conn.execute("INSERT INTO outbox_events VALUES(?,?,?,?,?,?,?)",
            (outbox_id, business_id, "sale.completed", json.dumps(outbox_payload), "pending", ts, None))

        conn.execute("INSERT INTO audit_log VALUES(?,?,?,?,?,?,?,?)",
            (str(uuid.uuid4()), business_id, effective_actor_id, "sale.completed", "sale", sale_id,
             json.dumps({"total_amount": round(total_sale_amount, 2), "items": len(processed_items)}, ensure_ascii=False), ts))

        conn.commit()

        return {
            "idempotent_replay": False,
            "sale_id": sale_id,
            "total_amount": round(total_sale_amount, 2),
            "payment_mode": body.payment_mode,
            "outbox_event_id": outbox_id,
            "items": processed_items
        }
    finally:
        if close_at_end:
            conn.close()

def register_extensions(app: FastAPI, db_getter, audit_func, get_biz_func, db_path: str):
    init_extended_db(db_path)

    @app.post("/api/businesses/{business_id}/sales")
    def api_record_sale(
        business_id: str,
        body: SaleIn,
        x_idempotency_key: Optional[str] = Header(default=None),
        auth: AuthenticatedUser = Depends(require_business_role({"owner", "manager", "staff"})),
    ):
        with db_getter() as c:
            return record_sale(business_id, body, x_idempotency_key=x_idempotency_key, conn=c, actor_id=auth.user_id)

    @app.get("/api/businesses/{business_id}/sales")
    def list_sales(
        business_id: str,
        limit: int = 50,
        _auth: AuthenticatedUser = Depends(require_business_role({"owner", "manager", "staff", "viewer"})),
    ):
        clamped_limit = min(max(limit, 1), 500)
        with db_getter() as c:
            get_biz_func(c, business_id)
            rows = c.execute(
                "SELECT * FROM sales WHERE business_id=? ORDER BY created_at DESC LIMIT ?",
                (business_id, clamped_limit),
            ).fetchall()
            if not rows:
                return []
            sale_ids = [r["id"] for r in rows]
            items_by_sale = {}
            for chunk in _chunked(sale_ids):
                placeholders = ",".join("?" for _ in chunk)
                items = c.execute(
                    f"SELECT si.*, p.name AS product_name FROM sale_items si JOIN products p ON si.product_id = p.id WHERE si.sale_id IN ({placeholders})",
                    chunk,
                ).fetchall()
                for item in items:
                    items_by_sale.setdefault(item["sale_id"], []).append(dict(item))
            return [{**dict(r), "items": items_by_sale.get(r["id"], [])} for r in rows]

    @app.get("/api/businesses/{business_id}/outbox")
    def list_outbox_events(
        business_id: str,
        status: Optional[str] = None,
        _auth: AuthenticatedUser = Depends(require_business_role({"owner", "manager", "staff", "viewer"})),
    ):
        with db_getter() as c:
            get_biz_func(c, business_id)
            q = "SELECT * FROM outbox_events WHERE business_id=?"
            params = [business_id]
            if status:
                q += " AND status=?"
                params.append(status)
            q += " ORDER BY created_at ASC"
            rows = c.execute(q, params).fetchall()
            return [{**dict(r), "payload": json.loads(r["payload_json"])} for r in rows]

    @app.post("/api/businesses/{business_id}/outbox/dispatch")
    def dispatch_outbox_events(
        business_id: str,
        limit: int = 500,
        _auth: AuthenticatedUser = Depends(require_business_role({"owner", "manager"})),
    ):
        clamped_limit = min(max(limit, 1), 1000)
        with db_getter() as c:
            get_biz_func(c, business_id)
            rows = c.execute(
                "SELECT id FROM outbox_events WHERE business_id=? AND status='pending' ORDER BY created_at ASC LIMIT ?",
                (business_id, clamped_limit),
            ).fetchall()
            dispatched = [r["id"] for r in rows]
            if dispatched:
                ts = now()
                for chunk in _chunked(dispatched):
                    placeholders = ",".join("?" for _ in chunk)
                    c.execute(
                        f"UPDATE outbox_events SET status='processed', processed_at=? WHERE id IN ({placeholders})",
                        [ts, *chunk],
                    )
            return {"dispatched_count": len(dispatched), "event_ids": dispatched}

    @app.get("/api/mcp/tools")
    def mcp_tools(_current_user: AuthenticatedUser = Depends(get_current_user)):
        return {"tools": MCP_TOOL_DEFINITIONS}

    @app.post("/api/mcp/call")
    def mcp_call(body: McpCallIn, authorization: Optional[str] = Header(default=None)):
        try:
            with get_db() as conn:
                try:
                    auth_ctx = verify_token(conn, authorization)
                except SecurityPolicyException as token_err:
                    if token_err.code != 401:
                        raise
                    current_user = get_current_user(authorization)
                    tenant_id = body.arguments.get("tenant_id") or body.arguments.get("business_id")
                    if tenant_id:
                        role = lookup_business_role(conn, str(tenant_id), current_user.user_id)
                        auth_ctx = AuthContext(
                            user_id=current_user.user_id,
                            business_id=str(tenant_id),
                            role=role,
                        )
                    else:
                        row = conn.execute(
                            "SELECT business_id, role FROM users WHERE id=? LIMIT 1",
                            (current_user.user_id,),
                        ).fetchone()
                        auth_ctx = AuthContext(
                            user_id=current_user.user_id,
                            business_id=row["business_id"] if row else "",
                            role=row["role"] if row else (current_user.role or "viewer"),
                        )
            result = execute_mcp_tool(body.tool, body.arguments, auth_ctx=auth_ctx)
            return {"success": True, "result": result}
        except SecurityPolicyException as spe:
            raise HTTPException(status_code=spe.code, detail=spe.message)
        except HTTPException:
            raise
        except Exception as e:
            raise HTTPException(400, f"MCP execution error: {str(e)}")

    @app.post("/api/compliance/validate-invoice")
    def compliance_validate_invoice(body: dict, _current_user: AuthenticatedUser = Depends(get_current_user)):
        return validate_gst_invoice_data(body)

    @app.post("/api/compliance/reconcile-gstr2b")
    def compliance_reconcile_2b(body: dict, _current_user: AuthenticatedUser = Depends(get_current_user)):
        return match_gstr2b(body.get("purchase_register", []), body.get("gstr2b_records", []))

    @app.get("/api/compliance/calendar")
    def compliance_calendar(financial_year: str = "2026-27", _current_user: AuthenticatedUser = Depends(get_current_user)):
        return {"financial_year": financial_year, "obligations": get_compliance_calendar(financial_year)}
