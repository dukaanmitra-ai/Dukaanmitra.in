import asyncio, os, json, re, sqlite3, uuid, hmac, hashlib
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from typing import Optional
import httpx
from fastapi import FastAPI, Request, HTTPException, UploadFile, File, Header
from fastapi.responses import HTMLResponse, JSONResponse, PlainTextResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field
import core_engine_client as core_api

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
DB_PATH = os.getenv("DUKAANMITRA_DB", os.path.join(BASE_DIR, "dukaanmitra.db"))
APP_SECRET = os.getenv("APP_SECRET", "dev-only-change-me")
WA_VERIFY_TOKEN = os.getenv("WHATSAPP_VERIFY_TOKEN", "")
WA_APP_SECRET = os.getenv("WHATSAPP_APP_SECRET", "")
WA_ACCESS_TOKEN = os.getenv("WHATSAPP_ACCESS_TOKEN", "")
WA_PHONE_NUMBER_ID = os.getenv("WHATSAPP_PHONE_NUMBER_ID", "")
MAX_UPLOAD_BYTES = 8 * 1024 * 1024

# Ephemeral in-memory store for pending AI confirmation proposals (no local SQLite writes)
PENDING_ACTIONS: dict = {}

@asynccontextmanager
async def lifespan(app: FastAPI):
    async with httpx.AsyncClient() as client:
        app.state.http_client = client
        yield

app = FastAPI(title="DukaanMitra Universal Business AI", version="0.1.0", lifespan=lifespan)

# Mount DukaanMitra AI Engineering Sandbox Router
try:
    from sandbox.api import router as sandbox_router
    app.include_router(sandbox_router)
except ImportError:
    pass
uploads_dir = os.path.join(BASE_DIR, "uploads")
static_dir = os.path.join(BASE_DIR, "static")
os.makedirs(uploads_dir, exist_ok=True)
if os.path.isdir(static_dir):
    app.mount("/static", StaticFiles(directory=static_dir), name="static")

def now():
    return datetime.now(timezone.utc).isoformat()

def db():
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL")
    conn.execute("PRAGMA busy_timeout=5000")
    conn.execute("PRAGMA foreign_keys=ON")
    return conn

def init_db():
    """Legacy SQLite schema initializer for isolated test/migration helpers.
    Not auto-invoked on import; production persistence lives in core-engine PostgreSQL.
    """
    with db() as c:
        c.executescript("""
        CREATE TABLE IF NOT EXISTS businesses(
          id TEXT PRIMARY KEY, name TEXT NOT NULL, kind TEXT NOT NULL,
          currency TEXT NOT NULL DEFAULT 'INR', created_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS users(
          id TEXT PRIMARY KEY, business_id TEXT NOT NULL, display_name TEXT NOT NULL,
          role TEXT NOT NULL CHECK(role IN ('owner','manager','staff','viewer','merchant','finance','ops','growth','super_admin','sales_rep','delivery_lead','client')),
          created_at TEXT NOT NULL, FOREIGN KEY(business_id) REFERENCES businesses(id)
        );
        CREATE TABLE IF NOT EXISTS products(
          id TEXT PRIMARY KEY, business_id TEXT NOT NULL, name TEXT NOT NULL,
          sku TEXT, category TEXT, unit TEXT NOT NULL DEFAULT 'pcs',
          quantity REAL NOT NULL DEFAULT 0, reorder_level REAL NOT NULL DEFAULT 0,
          cost_price REAL, selling_price REAL, batch TEXT, expiry_date TEXT,
          attributes_json TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL, FOREIGN KEY(business_id) REFERENCES businesses(id)
        );
        CREATE INDEX IF NOT EXISTS idx_products_business ON products(business_id);
        CREATE TABLE IF NOT EXISTS stock_movements(
          id TEXT PRIMARY KEY, business_id TEXT NOT NULL, product_id TEXT NOT NULL,
          delta REAL NOT NULL, reason TEXT NOT NULL, actor_id TEXT,
          created_at TEXT NOT NULL, FOREIGN KEY(product_id) REFERENCES products(id)
        );
        CREATE TABLE IF NOT EXISTS knowledge(
          id TEXT PRIMARY KEY, business_id TEXT NOT NULL, title TEXT NOT NULL,
          body TEXT NOT NULL, tags TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS audit_log(
          id TEXT PRIMARY KEY, business_id TEXT NOT NULL, actor_id TEXT,
          action TEXT NOT NULL, entity_type TEXT NOT NULL, entity_id TEXT,
          details_json TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_audit_log_business_created ON audit_log(business_id, created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_audit_log_created ON audit_log(created_at DESC);
        CREATE TABLE IF NOT EXISTS pending_actions(
          id TEXT PRIMARY KEY, business_id TEXT NOT NULL, actor_id TEXT,
          action_type TEXT NOT NULL, payload_json TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'pending', created_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS channel_links(
          id TEXT PRIMARY KEY, business_id TEXT NOT NULL, channel TEXT NOT NULL,
          external_user_id TEXT NOT NULL, role TEXT NOT NULL DEFAULT 'staff',
          created_at TEXT NOT NULL, UNIQUE(channel, external_user_id)
        );
        """)

TEMPLATES = {
 "retail": {"label":"Retail / Kirana","fields":["sku","category","unit","quantity","reorder_level","cost_price","selling_price","batch","expiry_date"],"defaults":{"unit":"pcs","reorder_level":5}},
 "grocery": {"label":"Grocery & Perishables","fields":["sku","category","unit","quantity","reorder_level","cost_price","selling_price","batch","expiry_date"],"defaults":{"unit":"kg","reorder_level":3}},
 "pharmacy": {"label":"Pharmacy","fields":["sku","category","unit","quantity","reorder_level","cost_price","selling_price","batch","expiry_date"],"defaults":{"unit":"strip","reorder_level":5,"expiry_date":"required"}},
 "restaurant": {"label":"Restaurant / Kitchen","fields":["sku","category","unit","quantity","reorder_level","cost_price","batch","expiry_date"],"defaults":{"unit":"kg","reorder_level":2}},
 "warehouse": {"label":"Warehouse","fields":["sku","category","unit","quantity","reorder_level","cost_price","selling_price","batch","expiry_date"],"defaults":{"unit":"pcs","reorder_level":10}},
 "manufacturing": {"label":"Manufacturing","fields":["sku","category","unit","quantity","reorder_level","cost_price","batch"],"defaults":{"unit":"pcs","reorder_level":10}},
 "services": {"label":"Service Business","fields":["sku","category","unit","quantity","reorder_level","cost_price"],"defaults":{"unit":"pcs","reorder_level":2}},
}

class BusinessIn(BaseModel):
    name: str = Field(min_length=1, max_length=100)
    kind: str = "retail"
    owner_name: str = "Owner"
    phone: Optional[str] = None

class ProductIn(BaseModel):
    name: str = Field(min_length=1, max_length=160)
    sku: Optional[str] = None
    category: Optional[str] = None
    unit: str = "pcs"
    quantity: float = 0
    reorder_level: float = 0
    cost_price: Optional[float] = None
    selling_price: Optional[float] = None
    batch: Optional[str] = None
    expiry_date: Optional[str] = None
    attributes: dict = {}

class StockChange(BaseModel):
    product_id: str
    delta: float
    reason: str = "manual adjustment"
    actor_id: Optional[str] = None
    actor_role: Optional[str] = None

class KnowledgeIn(BaseModel):
    title: str = Field(min_length=1, max_length=160)
    body: str = Field(min_length=1, max_length=10000)
    tags: str = ""

class CommandIn(BaseModel):
    business_id: str
    command: str
    actor_id: Optional[str] = None
    actor_role: Optional[str] = None

class ConfirmIn(BaseModel):
    approve: bool
    actor_id: Optional[str] = None
    actor_role: Optional[str] = None

def _canonical_product_to_legacy(p: dict) -> dict:
    return {
        "id": p.get("id"),
        "business_id": p.get("storeId"),
        "name": p.get("name"),
        "sku": p.get("sku"),
        "category": p.get("category"),
        "unit": p.get("unit", "pcs"),
        "quantity": p.get("currentStock", 0),
        "reorder_level": p.get("lowStockAlert", 5),
        "cost_price": p.get("costPrice"),
        "selling_price": p.get("sellPrice"),
        "attributes": p.get("metadata") or {},
        "created_at": p.get("createdAt"),
        "updated_at": p.get("updatedAt"),
    }

def audit(c, business_id, action, entity_type, entity_id=None, actor_id=None, details=None):
    # Audit logs are now persisted atomically by core-engine PostgreSQL.
    return None

def get_business(c, business_id):
    if c is not None:
        try:
            row = c.execute("SELECT * FROM businesses WHERE id=?", (business_id,)).fetchone()
            if row:
                return dict(row)
        except sqlite3.OperationalError:
            pass
    return core_api.get_store(business_id)

def role_for(c, business_id, actor_id):
    if not actor_id:
        return "owner" if os.getenv("ALLOW_DEMO_OWNER", "true").lower() == "true" else "viewer"
    r = c.execute("SELECT role FROM users WHERE id=? AND business_id=?", (actor_id,business_id)).fetchone()
    if not r: raise HTTPException(403, "User is not a member of this business")
    return r["role"]

def require_role(role, allowed):
    if role not in allowed: raise HTTPException(403, f"Role '{role}' cannot perform this action")

def product_dict(r):
    d = dict(r); d["attributes"] = json.loads(d.pop("attributes_json") or "{}"); return d

@app.get("/", response_class=HTMLResponse)
@app.get("/verify", response_class=HTMLResponse)
@app.get("/verify/{shop_id}", response_class=HTMLResponse)
@app.get("/onboard", response_class=HTMLResponse)
@app.get("/access", response_class=HTMLResponse)
@app.get("/admin", response_class=HTMLResponse)
@app.get("/admin/whatsapp", response_class=HTMLResponse)
@app.get("/dev-console", response_class=HTMLResponse)
def home(shop_id: Optional[str] = None):
    import pathlib
    base = pathlib.Path(__file__).resolve().parent
    with open(base / "static" / "index.html", encoding="utf-8") as f: return f.read()

@app.get("/api/health")
def health():
    return {"ok": True, "service":"dukaanmitra", "version":"0.1.0", "whatsapp_configured":bool(WA_ACCESS_TOKEN and WA_PHONE_NUMBER_ID)}

@app.get("/api/templates")
def templates():
    return TEMPLATES

@app.post("/api/businesses")
def create_business(body: BusinessIn):
    if body.kind not in TEMPLATES:
        raise HTTPException(400, "Unknown business template")
    owner_id = str(uuid.uuid4())
    phone = body.phone or f"+91{str(uuid.uuid4().int)[:10]}"
    store = core_api.create_store(body.name, body.kind, phone, owner_id)
    return {
        "business_id": store["id"],
        "owner_id": owner_id,
        "name": store["name"],
        "kind": store.get("type", body.kind),
        "template": TEMPLATES[body.kind],
    }

@app.get("/api/businesses/{business_id}")
def business_detail(business_id: str, x_actor_id: Optional[str] = Header(default=None), x_actor_role: Optional[str] = Header(default=None)):
    return core_api.get_store(business_id, actor_id=x_actor_id, actor_role=x_actor_role)

@app.get("/api/businesses/{business_id}/products")
def list_products(business_id: str, q: str = "", x_actor_id: Optional[str] = Header(default=None), x_actor_role: Optional[str] = Header(default=None)):
    products = core_api.list_products(business_id, q=q, actor_id=x_actor_id, actor_role=x_actor_role)
    return [_canonical_product_to_legacy(p) for p in products]

@app.post("/api/businesses/{business_id}/products")
def create_product(
    business_id: str,
    body: ProductIn,
    actor_id: Optional[str] = None,
    x_actor_id: Optional[str] = Header(default=None),
    x_actor_role: Optional[str] = Header(default=None),
):
    payload = {
        "name": body.name,
        "unit": body.unit,
        "openingStock": body.quantity,
        "lowStockAlert": body.reorder_level,
        "costPrice": body.cost_price or 0,
        "sellPrice": body.selling_price or 0,
        "source": "AI",
        "metadata": {**(body.attributes or {}), **({"batch": body.batch} if body.batch else {}), **({"expiry_date": body.expiry_date} if body.expiry_date else {})},
    }
    if body.sku:
        payload["sku"] = body.sku
    if body.category:
        payload["category"] = body.category
    created = core_api.create_product(
        business_id,
        payload,
        actor_id=actor_id or x_actor_id,
        actor_role=x_actor_role or "STAFF",
    )
    return {"id": created["id"], "status": "created", "product": _canonical_product_to_legacy(created)}

@app.patch("/api/businesses/{business_id}/products/{product_id}")
def edit_product(
    business_id: str,
    product_id: str,
    body: ProductIn,
    actor_id: Optional[str] = None,
    x_actor_id: Optional[str] = Header(default=None),
    x_actor_role: Optional[str] = Header(default=None),
):
    patch = {
        "name": body.name,
        "category": body.category,
        "unit": body.unit,
        "lowStockAlert": body.reorder_level,
        "costPrice": body.cost_price or 0,
        "sellPrice": body.selling_price or 0,
        "metadata": {**(body.attributes or {}), **({"batch": body.batch} if body.batch else {}), **({"expiry_date": body.expiry_date} if body.expiry_date else {})},
    }
    updated = core_api.update_product(
        business_id,
        product_id,
        patch,
        actor_id=actor_id or x_actor_id,
        actor_role=x_actor_role or "STORE_MANAGER",
    )
    return {"status": "updated", "product": _canonical_product_to_legacy(updated)}

@app.post("/api/businesses/{business_id}/stock-movements")
def stock_change(
    business_id: str,
    body: StockChange,
    x_actor_id: Optional[str] = Header(default=None),
    x_actor_role: Optional[str] = Header(default=None),
):
    res = core_api.create_stock_movement(
        business_id,
        product_id=body.product_id,
        delta=body.delta,
        reason=body.reason,
        actor_id=body.actor_id or x_actor_id,
        actor_role=body.actor_role or x_actor_role or "STAFF",
    )
    prod = res.get("product", {})
    return {"product_id": body.product_id, "quantity": prod.get("currentStock"), "delta": body.delta}

@app.get("/api/businesses/{business_id}/summary")
def summary(business_id: str, x_actor_id: Optional[str] = Header(default=None), x_actor_role: Optional[str] = Header(default=None)):
    s = core_api.get_store_summary(business_id, actor_id=x_actor_id, actor_role=x_actor_role)
    return {
        "product_count": s.get("productCount", 0),
        "total_units": s.get("totalUnits", 0),
        "low_stock": [_canonical_product_to_legacy(x) for x in s.get("lowStock", [])],
    }

@app.post("/api/businesses/{business_id}/knowledge")
def add_knowledge(
    business_id: str,
    body: KnowledgeIn,
    actor_id: Optional[str] = None,
    x_actor_id: Optional[str] = Header(default=None),
    x_actor_role: Optional[str] = Header(default=None),
):
    tags = [t.strip() for t in body.tags.split(",") if t.strip()] if body.tags else []
    doc = core_api.add_knowledge(
        business_id,
        title=body.title,
        content=body.body,
        tags=tags,
        actor_id=actor_id or x_actor_id,
        actor_role=x_actor_role or "STORE_MANAGER",
    )
    return {"id": doc["id"], "status": "saved"}

@app.get("/api/businesses/{business_id}/knowledge")
def get_knowledge(business_id: str, q: str = "", x_actor_id: Optional[str] = Header(default=None), x_actor_role: Optional[str] = Header(default=None)):
    docs = core_api.list_knowledge(business_id, q=q, actor_id=x_actor_id, actor_role=x_actor_role)
    return [
        {
            "id": d.get("id"),
            "title": d.get("title"),
            "body": d.get("content"),
            "tags": ",".join(d.get("tags") or []),
            "updated_at": d.get("updatedAt"),
        }
        for d in docs
    ]

def find_product(products, query):
    q = query.lower().strip()
    exact = [r for r in products if r["name"].lower() == q or (r.get("sku") and r["sku"].lower() == q)]
    if exact:
        return exact[0]
    matches = [r for r in products if q in r["name"].lower() or r["name"].lower() in q]
    return matches[0] if len(matches) == 1 else None

def interpret_command(bid, command, actor_id, actor_role=None):
    """Deterministic starter agent backed by canonical core-engine API and unified Hinglish parser.
    Also accepts legacy signature interpret_command(conn, bid, command, actor_id) for isolated SQLite tests.
    """
    from hinglish_parser import parse_hinglish_command

    legacy_conn = None
    if isinstance(bid, sqlite3.Connection):
        legacy_conn = bid
        bid = command
        command = actor_id
        actor_id = actor_role
        actor_role = None

    text = command.strip()
    parsed = parse_hinglish_command(text)
    if legacy_conn is not None:
        products = [dict(r) for r in legacy_conn.execute("SELECT * FROM products WHERE business_id=?", (bid,)).fetchall()]
    else:
        products = [_canonical_product_to_legacy(p) for p in core_api.list_products(bid, actor_id=actor_id, actor_role=actor_role or "VIEWER")]
    if parsed.intent == "low_stock_query":
        rows = sorted(
            [r for r in products if r["quantity"] <= r["reorder_level"]],
            key=lambda r: r["quantity"],
        )
        if not rows:
            return {"reply": "Abhi kisi item ka stock reorder level se neeche nahi hai.", "type": "answer"}
        items = ", ".join(f'{r["name"]}: {r["quantity"]} {r["unit"]} (reorder at {r["reorder_level"]})' for r in rows)
        return {"reply": "Low-stock items: " + items, "type": "answer"}
    if parsed.intent == "stock_update" and parsed.product_name and parsed.delta is not None:
        pname = parsed.product_name
        delta = float(parsed.delta)
        p = find_product(products, pname)
        if not p:
            return {"reply": f'"{pname}" ko uniquely match nahi kar paaya. Product list se select karein ya exact naam/SKU dein.', "type": "clarification"}
        aid = str(uuid.uuid4())
        payload = {"product_id": p["id"], "delta": delta, "reason": "AI command: " + text}
        if legacy_conn is not None:
            legacy_conn.execute(
                "INSERT INTO pending_actions VALUES(?,?,?,?,?,?,?)",
                (aid, bid, actor_id, "stock_change", json.dumps(payload), "pending", now()),
            )
            legacy_conn.commit()
        else:
            PENDING_ACTIONS[aid] = {
                "id": aid,
                "business_id": bid,
                "actor_id": actor_id,
                "actor_role": actor_role or "STAFF",
                "status": "pending",
                "payload": payload,
            }
        return {"reply": f'Confirm karein: {p["name"]} ka stock {p["quantity"]} se {p["quantity"]+delta} {p["unit"]} karna hai?', "type": "confirmation_required", "pending_action_id": aid}
    if parsed.intent == "stock_query":
        p = find_product(products, text)
        if p:
            return {"reply": f'{p["name"]}: {p["quantity"]} {p["unit"]}. Reorder level: {p["reorder_level"]}.', "type": "answer"}
    return {"reply": "Main abhi inventory aur store-knowledge commands handle karta hoon. Try: “low stock batao”, “Maggi stock 5 badhao”, ya exact product name ke saath stock poochhein. Ambiguous commands ko main execute nahi karta.", "type": "help"}

@app.post("/api/agent/command")
def agent_command(body: CommandIn, x_actor_id: Optional[str] = Header(default=None), x_actor_role: Optional[str] = Header(default=None)):
    actor_id = body.actor_id or x_actor_id
    actor_role = body.actor_role or x_actor_role or "STAFF"
    core_api.get_store(body.business_id, actor_id=actor_id, actor_role=actor_role)
    return interpret_command(body.business_id, body.command, actor_id, actor_role)

@app.post("/api/agent/actions/{action_id}/confirm")
def confirm_action(action_id: str, body: ConfirmIn, x_actor_id: Optional[str] = Header(default=None), x_actor_role: Optional[str] = Header(default=None)):
    a = PENDING_ACTIONS.get(action_id)
    if not a:
        raise HTTPException(404, "Pending action not found")
    if a["status"] != "pending":
        raise HTTPException(409, "Action is no longer pending")
    if not body.approve:
        a["status"] = "rejected"
        return {"status": "rejected"}
    p = a["payload"]
    res = core_api.create_stock_movement(
        a["business_id"],
        product_id=p["product_id"],
        delta=p["delta"],
        reason=p["reason"],
        actor_id=body.actor_id or x_actor_id or a["actor_id"],
        actor_role=body.actor_role or x_actor_role or a["actor_role"],
    )
    a["status"] = "approved"
    return {"status": "approved", "quantity": res.get("product", {}).get("currentStock")}

@app.get("/api/businesses/{business_id}/audit")
def audit_history(business_id: str, limit: int = 100, x_actor_id: Optional[str] = Header(default=None), x_actor_role: Optional[str] = Header(default=None)):
    return core_api.list_audit_logs(business_id, limit=limit, actor_id=x_actor_id, actor_role=x_actor_role)

def _save_and_extract_upload(data: bytes, ext: str, path: str) -> str:
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "wb") as f:
        f.write(data)
    extracted = ""
    if ext in {".txt", ".csv"}:
        extracted = data.decode("utf-8", errors="replace")[:20000]
    elif ext in {".png", ".jpg", ".jpeg", ".webp"}:
        try:
            import pytesseract
            from PIL import Image
            extracted = pytesseract.image_to_string(Image.open(path))[:20000]
        except Exception:
            extracted = "OCR is not configured. Install Tesseract and the optional Pillow/pytesseract dependencies."
    elif ext == ".pdf":
        try:
            from pypdf import PdfReader
            extracted = "\n".join((p.extract_text() or "") for p in PdfReader(path).pages)[:20000]
        except Exception:
            extracted = "PDF text extraction is not configured. Install pypdf."
    return extracted

@app.post("/api/uploads")
async def upload(file: UploadFile = File(...)):
    data=await file.read(MAX_UPLOAD_BYTES+1)
    if len(data)>MAX_UPLOAD_BYTES: raise HTTPException(413,"File exceeds 8 MB limit")
    ext=os.path.splitext(file.filename or "")[1].lower()
    if ext not in {".png",".jpg",".jpeg",".webp",".pdf",".txt",".csv"}:
        raise HTTPException(415,"Supported files: PNG, JPG, WEBP, PDF, TXT, CSV")
    name=f"{uuid.uuid4()}{ext}"
    path=os.path.join(uploads_dir,name)
    extracted=await asyncio.to_thread(_save_and_extract_upload,data,ext,path)
    return {"filename":file.filename,"stored_name":name,"extracted_text":extracted,"note":"Extracted content is untrusted input; review before importing into live records."}

def verify_whatsapp_signature(raw: bytes, signature: Optional[str]):
    if not WA_APP_SECRET: return False
    if not signature or not signature.startswith("sha256="): return False
    expected=hmac.new(WA_APP_SECRET.encode(),raw,hashlib.sha256).hexdigest()
    return hmac.compare_digest(expected,signature.split("=",1)[1])

@app.get("/webhooks/whatsapp")
def whatsapp_verify(request: Request):
    # Meta webhook subscription verification
    mode=request.query_params.get("hub.mode")
    token=request.query_params.get("hub.verify_token")
    challenge=request.query_params.get("hub.challenge")
    if mode=="subscribe" and WA_VERIFY_TOKEN and hmac.compare_digest(token or "",WA_VERIFY_TOKEN):
        return PlainTextResponse(challenge or "")
    raise HTTPException(403,"Webhook verification failed")

@app.post("/webhooks/whatsapp")
async def whatsapp_receive(request: Request, x_hub_signature_256: Optional[str] = Header(default=None)):
    raw=await request.body()
    if not verify_whatsapp_signature(raw,x_hub_signature_256):
        raise HTTPException(401,"Invalid webhook signature; configure WHATSAPP_APP_SECRET")
    payload=json.loads(raw.decode("utf-8"))
    # Deliberately acknowledge only. Map sender to a business via channel_links,
    # then route message through the same agent service after explicit onboarding.
    return JSONResponse({"received":True,"entries":len(payload.get("entry",[])),"routing":"not_configured","next_step":"Create channel_links mapping and configure outbound Cloud API."})

@app.post("/api/whatsapp/send")
async def whatsapp_send(request: Request):
    # Official Cloud API sender. Kept optional and disabled until credentials exist.
    if not (WA_ACCESS_TOKEN and WA_PHONE_NUMBER_ID):
        raise HTTPException(503,"WhatsApp Cloud API is not configured")
    body=await request.json()
    to=body.get("to"); message=body.get("message")
    if not to or not message: raise HTTPException(400,"to and message are required")
    url=f"https://graph.facebook.com/v21.0/{WA_PHONE_NUMBER_ID}/messages"
    payload={"messaging_product":"whatsapp","to":to,"type":"text","text":{"body":message}}
    headers={"Authorization":f"Bearer {WA_ACCESS_TOKEN}","Content-Type":"application/json"}
    try:
        client=getattr(request.app.state,"http_client",None)
        if client is not None:
            res=await client.post(url,json=payload,headers=headers,timeout=15.0)
        else:
            async with httpx.AsyncClient() as fallback_client:
                res=await fallback_client.post(url,json=payload,headers=headers,timeout=15.0)
        res.raise_for_status()
        return res.json()
    except Exception as e:
        raise HTTPException(502,f"WhatsApp provider request failed: {type(e).__name__}")


# Initialize legacy SQLite tables needed by extension/core_brain routers on startup
# (canonical business/product/stock/knowledge/audit endpoints still route to core-engine PostgreSQL).
init_db()

# Phase 1 Master Blueprint: Connect Extensions (Sales, Outbox, MCP Gateway, Compliance OS)
try:
    import extensions
    extensions.register_extensions(app, db, audit, get_business, DB_PATH)
except Exception as _e:
    print(f"Warning: Extensions could not be registered: {_e}")

# Superintelligence Shared AI Brain & Secure Business Backend Endpoints (/api/v1/ai/*)
try:
    import superintelligence
    superintelligence.register_superintelligence_routes(app, DB_PATH)
except Exception as _e:
    print(f"Warning: Superintelligence could not be registered: {_e}")

# Ecosystem Platform Modules (AI Studio, Growth CRM, QR Feedback, Safety & Verticals)
try:
    import platform_modules
    platform_modules.register_platform_routes(app)
except Exception as _e:
    print(f"Warning: Platform modules could not be registered: {_e}")

# Corporate Entity & Governance Endpoints (/api/v1/company/*)
try:
    import company_entity
    company_entity.init_company_db(DB_PATH)
    company_entity.register_company_routes(app, DB_PATH)
except Exception as _e:
    print(f"Warning: Company entity could not be registered: {_e}")

# DukaanMitra.in Platform, Public Verification, Access & WhatsApp AI Bot (/api/v1/public/*, /api/v1/access/*, /api/v1/whatsapp/*)
try:
    import dukaanmitra_platform
    dukaanmitra_platform.register_platform_integration_routes(app, DB_PATH)
except Exception as _e:
    print(f"Warning: DukaanMitra Platform could not be registered: {_e}")

# Mowglai Website Delivery Agent v0.1 Integration
try:
    import mowglai_delivery_agent
    mowglai_delivery_agent.register_mowglai_routes(app)
except Exception as _e:
    print(f"Warning: Mowglai Delivery Agent could not be registered: {_e}")

# ONDC Beckn Protocol v1.2 Integration (/api/v1/ondc/*)
try:
    import ondc_network
    def _get_ondc_db():
        conn = sqlite3.connect(DB_PATH)
        conn.row_factory = sqlite3.Row
        return conn
    app.include_router(ondc_network.get_ondc_router(_get_ondc_db))
except Exception as _e:
    print(f"Warning: ONDC Network Router could not be registered: {_e}")


# DukaanMitra Core Brain Engine (Phase 1 PoC, Phase 2 MVP, Phase 3 MLP, Phase 4 MMP)
try:
    import core_brain
    core_brain.register_core_brain_routes(app, DB_PATH)
except Exception as _e:
    print(f"Warning: Core Brain Engine could not be registered: {_e}")

# Model Context Protocol (MCP) & ChatGPT/Gemini AI Plugin Router
try:
    from mcp_server import mcp_router
    app.include_router(mcp_router)
except Exception as _e:
    print(f"Warning: MCP Router could not be registered: {_e}")
