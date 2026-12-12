"""
DukaanMitra Phase 1 Vertical Slice Extensions:
- Atomic Sales & Inventory Ledger Transactions
- Transactional Outbox for Reliable Events
- Model Context Protocol (MCP) Tool Gateway
- Indian Compliance OS (GST Validation, GSTR-2B Matching, Calendar)
"""
import json, uuid, os, sqlite3, hmac, hashlib, urllib.request, urllib.error
from datetime import datetime, timezone, timedelta
from typing import Optional, List, Dict, Any, Callable, Tuple
from fastapi import FastAPI, HTTPException, Header
from pydantic import BaseModel, Field

from compliance_rules import match_gstr2b, get_compliance_calendar
from mcp_server import (
    execute_mcp_tool,
    validate_gst_invoice_data,
    MCP_TOOL_DEFINITIONS,
    SecurityPolicyException,
    get_db,
)
from superintelligence import verify_token

def now():
    return datetime.now(timezone.utc).isoformat()

def sign_webhook_payload(raw_body: bytes, secret: str) -> str:
    """Compute HMAC-SHA256 signature header value for outbound n8n webhook payloads."""
    digest = hmac.new(secret.encode("utf-8"), raw_body, hashlib.sha256).hexdigest()
    return f"sha256={digest}"

def enqueue_outbox_event(conn: sqlite3.Connection, business_id: str, event_type: str, payload: Dict[str, Any]) -> str:
    """Insert a pending transactional outbox event row using explicit column names."""
    outbox_id = "evt_" + str(uuid.uuid4())
    ts = now()
    conn.execute(
        """INSERT INTO outbox_events
           (id, business_id, event_type, payload_json, status, created_at, processed_at, attempts, last_error, last_attempt_at, next_retry_at)
           VALUES (?, ?, ?, ?, 'pending', ?, NULL, 0, NULL, NULL, NULL)""",
        (outbox_id, business_id, event_type, json.dumps(payload, ensure_ascii=False), ts),
    )
    return outbox_id

def _default_http_post(url: str, body: bytes, headers: Dict[str, str], timeout: float) -> Tuple[int, str]:
    req = urllib.request.Request(url, data=body, headers=headers, method="POST")
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            status_code = getattr(resp, "status", resp.getcode())
            resp_body = resp.read().decode("utf-8", errors="replace")
            return int(status_code), resp_body
    except urllib.error.HTTPError as http_err:
        err_body = ""
        try:
            err_body = http_err.read().decode("utf-8", errors="replace")
        except Exception:
            err_body = str(http_err)
        return int(http_err.code), err_body

def dispatch_outbox_batch(
    conn: sqlite3.Connection,
    business_id: str,
    webhook_url: Optional[str] = None,
    webhook_secret: Optional[str] = None,
    max_attempts: Optional[int] = None,
    timeout_sec: Optional[float] = None,
    http_sender: Optional[Callable[[str, bytes, Dict[str, str], float], Tuple[int, str]]] = None,
    limit: Optional[int] = None,
) -> Dict[str, Any]:
    """
    Deliver pending and retry_pending outbox_events rows via signed HTTP POST to n8n.
    Marks rows processed ONLY on HTTP 2xx; otherwise records attempts and last_error
    and transitions to retry_pending or failed.
    """
    target_url = webhook_url if webhook_url is not None else os.getenv("N8N_WEBHOOK_URL", "").strip()
    secret = webhook_secret if webhook_secret is not None else (
        os.getenv("N8N_WEBHOOK_SECRET") or os.getenv("APP_SECRET") or "dev-only-change-me"
    )
    attempts_limit = max_attempts if max_attempts is not None else int(os.getenv("N8N_OUTBOX_MAX_ATTEMPTS", "5"))
    timeout = timeout_sec if timeout_sec is not None else float(os.getenv("N8N_WEBHOOK_TIMEOUT_SEC", "10"))
    sender = http_sender or _default_http_post

    if limit is not None:
        clamped_limit = min(max(int(limit), 1), 1000)
        rows = conn.execute(
            """SELECT * FROM outbox_events
               WHERE business_id=? AND status IN ('pending', 'retry_pending')
               ORDER BY created_at ASC
               LIMIT ?""",
            (business_id, clamped_limit),
        ).fetchall()
    else:
        rows = conn.execute(
            """SELECT * FROM outbox_events
               WHERE business_id=? AND status IN ('pending', 'retry_pending')
               ORDER BY created_at ASC""",
            (business_id,),
        ).fetchall()

    dispatched: List[str] = []
    failed: List[Dict[str, Any]] = []

    for r in rows:
        ts = now()
        prev_attempts = int(r["attempts"]) if "attempts" in r.keys() and r["attempts"] is not None else 0
        next_attempt = prev_attempts + 1

        if not target_url:
            err_msg = "N8N_WEBHOOK_URL is not configured"
            new_status = "failed" if next_attempt >= attempts_limit else "retry_pending"
            next_retry = None if new_status == "failed" else (
                datetime.now(timezone.utc) + timedelta(seconds=min(300, 2 ** next_attempt))
            ).isoformat()
            conn.execute(
                """UPDATE outbox_events
                   SET status=?, attempts=?, last_error=?, last_attempt_at=?, next_retry_at=?
                   WHERE id=?""",
                (new_status, next_attempt, err_msg, ts, next_retry, r["id"]),
            )
            failed.append({
                "event_id": r["id"],
                "event_type": r["event_type"],
                "status": new_status,
                "attempts": next_attempt,
                "error": err_msg,
            })
            continue

        envelope = {
            "event_id": r["id"],
            "business_id": r["business_id"],
            "event_type": r["event_type"],
            "payload": json.loads(r["payload_json"]),
            "created_at": r["created_at"],
        }
        raw_body = json.dumps(envelope, separators=(",", ":"), sort_keys=True, ensure_ascii=False).encode("utf-8")
        signature = sign_webhook_payload(raw_body, secret)
        headers = {
            "Content-Type": "application/json",
            "X-DukaanMitra-Signature": signature,
            "X-Idempotency-Key": r["id"],
            "X-Event-Type": r["event_type"],
        }

        try:
            status_code, resp_text = sender(target_url, raw_body, headers, timeout)
            if 200 <= status_code < 300:
                dispatched.append(r["id"])
            else:
                err_msg = f"HTTP {status_code}: {(resp_text or '')[:300]}".strip()
                new_status = "failed" if next_attempt >= attempts_limit else "retry_pending"
                next_retry = None if new_status == "failed" else (
                    datetime.now(timezone.utc) + timedelta(seconds=min(300, 2 ** next_attempt))
                ).isoformat()
                conn.execute(
                    """UPDATE outbox_events
                       SET status=?, attempts=?, last_error=?, last_attempt_at=?, next_retry_at=?
                       WHERE id=?""",
                    (new_status, next_attempt, err_msg, ts, next_retry, r["id"]),
                )
                failed.append({
                    "event_id": r["id"],
                    "event_type": r["event_type"],
                    "status": new_status,
                    "attempts": next_attempt,
                    "error": err_msg,
                })
        except Exception as exc:
            err_msg = str(exc)[:300]
            new_status = "failed" if next_attempt >= attempts_limit else "retry_pending"
            next_retry = None if new_status == "failed" else (
                datetime.now(timezone.utc) + timedelta(seconds=min(300, 2 ** next_attempt))
            ).isoformat()
            conn.execute(
                """UPDATE outbox_events
                   SET status=?, attempts=?, last_error=?, last_attempt_at=?, next_retry_at=?
                   WHERE id=?""",
                (new_status, next_attempt, err_msg, ts, next_retry, r["id"]),
            )
            failed.append({
                "event_id": r["id"],
                "event_type": r["event_type"],
                "status": new_status,
                "attempts": next_attempt,
                "error": err_msg,
            })

    if dispatched:
        processed_ts = now()
        for chunk in _chunked(dispatched):
            placeholders = ",".join("?" for _ in chunk)
            conn.execute(
                f"""UPDATE outbox_events
                    SET status='processed', processed_at=?, attempts=COALESCE(attempts, 0) + 1,
                        last_error=NULL, last_attempt_at=?, next_retry_at=NULL
                    WHERE id IN ({placeholders})""",
                [processed_ts, processed_ts, *chunk],
            )

    return {
        "dispatched_count": len(dispatched),
        "failed_count": len(failed),
        "event_ids": dispatched,
        "failed_events": failed,
    }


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
          created_at TEXT NOT NULL, processed_at TEXT,
          attempts INTEGER NOT NULL DEFAULT 0, last_error TEXT,
          last_attempt_at TEXT, next_retry_at TEXT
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
        existing_cols = {row[1] for row in conn.execute("PRAGMA table_info(outbox_events)").fetchall()}
        if "attempts" not in existing_cols:
            conn.execute("ALTER TABLE outbox_events ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0")
        if "last_error" not in existing_cols:
            conn.execute("ALTER TABLE outbox_events ADD COLUMN last_error TEXT")
        if "last_attempt_at" not in existing_cols:
            conn.execute("ALTER TABLE outbox_events ADD COLUMN last_attempt_at TEXT")
        if "next_retry_at" not in existing_cols:
            conn.execute("ALTER TABLE outbox_events ADD COLUMN next_retry_at TEXT")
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

def record_sale(business_id: str, body: SaleIn, x_idempotency_key: Optional[str] = None, conn: Optional[sqlite3.Connection] = None):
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
                (str(uuid.uuid4()), business_id, item.product_id, -item.quantity, f"sale:{sale_id}", body.actor_id, ts))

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
        outbox_id = enqueue_outbox_event(conn, business_id, "sale.completed", outbox_payload)

        conn.execute("INSERT INTO audit_log VALUES(?,?,?,?,?,?,?,?)",
            (str(uuid.uuid4()), business_id, body.actor_id, "sale.completed", "sale", sale_id,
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
    def api_record_sale(business_id: str, body: SaleIn, x_idempotency_key: Optional[str] = Header(default=None)):
        with db_getter() as c:
            return record_sale(business_id, body, x_idempotency_key=x_idempotency_key, conn=c)

    @app.get("/api/businesses/{business_id}/sales")
    def list_sales(business_id: str, limit: int = 50):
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
    def list_outbox_events(business_id: str, status: Optional[str] = None):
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
    def dispatch_outbox_events(business_id: str, limit: int = 500):
        clamped_limit = min(max(limit, 1), 1000)
        with db_getter() as c:
            get_biz_func(c, business_id)
            return dispatch_outbox_batch(c, business_id, limit=clamped_limit)

    @app.get("/api/mcp/tools")
    def mcp_tools():
        return {"tools": MCP_TOOL_DEFINITIONS}

    @app.post("/api/mcp/call")
    def mcp_call(body: McpCallIn, authorization: Optional[str] = Header(default=None)):
        try:
            with get_db() as conn:
                auth_ctx = verify_token(conn, authorization)
            result = execute_mcp_tool(body.tool, body.arguments, auth_ctx=auth_ctx)
            return {"success": True, "result": result}
        except SecurityPolicyException as spe:
            raise HTTPException(status_code=spe.code, detail=spe.message)
        except HTTPException:
            raise
        except Exception as e:
            raise HTTPException(400, f"MCP execution error: {str(e)}")

    @app.post("/api/compliance/validate-invoice")
    def compliance_validate_invoice(body: dict):
        return validate_gst_invoice_data(body)

    @app.post("/api/compliance/reconcile-gstr2b")
    def compliance_reconcile_2b(body: dict):
        return match_gstr2b(body.get("purchase_register", []), body.get("gstr2b_records", []))

    @app.get("/api/compliance/calendar")
    def compliance_calendar(financial_year: str = "2026-27"):
        return {"financial_year": financial_year, "obligations": get_compliance_calendar(financial_year)}
