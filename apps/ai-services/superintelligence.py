"""
DukaanMitra Superintelligence � Shared AI Brain & Secure Business Backend
Implements:
1. Shared AI Brain: Intent Detection, Context Loading, Multilingual Parsing (Hindi, Hinglish, English), Guardrails.
2. Policy & Permissions: Token Verification, Shop Membership Enforcement, Role Restrictions.
3. Database Write Gateway & LedgerService: Atomic ledger + customer balance updates with idempotency.
4. Proposal Lifecycle (Level 3 Maker-Checker): Expiry, atomic lock, approval/rejection.
5. Production Endpoints (/api/v1/ai/* and /api/v1/health).
"""
import os, json, re, sqlite3, uuid, hmac, hashlib
from datetime import datetime, timezone, timedelta
from typing import Optional, List, Dict, Any
from fastapi import FastAPI, Request, HTTPException, Header, Depends
from pydantic import BaseModel, Field

def utc_now() -> str:
    return datetime.now(timezone.utc).isoformat()

def parse_iso(ts_str: str) -> datetime:
    return datetime.fromisoformat(ts_str)

# ==============================================================================
# 1. DATABASE SCHEMA INITIALIZATION FOR SUPERINTELLIGENCE
# ==============================================================================

def init_superintelligence_db(db_path: str):
    conn = sqlite3.connect(db_path)
    conn.execute("PRAGMA foreign_keys=ON")
    with conn:
        conn.executescript("""
        CREATE TABLE IF NOT EXISTS customers(
          id TEXT PRIMARY KEY, business_id TEXT NOT NULL, name TEXT NOT NULL,
          phone TEXT, current_balance REAL NOT NULL DEFAULT 0.0,
          created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
          FOREIGN KEY(business_id) REFERENCES businesses(id)
        );
        CREATE INDEX IF NOT EXISTS idx_customers_biz ON customers(business_id);

        CREATE TABLE IF NOT EXISTS ledger_entries(
          id TEXT PRIMARY KEY, business_id TEXT NOT NULL, customer_id TEXT,
          entry_type TEXT NOT NULL CHECK(entry_type IN ('debit', 'credit')),
          amount REAL NOT NULL, notes TEXT, idempotency_key TEXT UNIQUE,
          created_at TEXT NOT NULL, created_by TEXT,
          FOREIGN KEY(business_id) REFERENCES businesses(id)
        );
        CREATE INDEX IF NOT EXISTS idx_ledger_biz ON ledger_entries(business_id);

        CREATE TABLE IF NOT EXISTS proposals(
          id TEXT PRIMARY KEY, business_id TEXT NOT NULL, actor_id TEXT NOT NULL,
          action_type TEXT NOT NULL, payload_json TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'pending_approval' CHECK(status IN ('pending_approval', 'approved', 'rejected', 'expired')),
          expires_at TEXT NOT NULL, created_at TEXT NOT NULL,
          resolved_at TEXT, resolved_by TEXT,
          FOREIGN KEY(business_id) REFERENCES businesses(id)
        );
        CREATE INDEX IF NOT EXISTS idx_proposals_biz ON proposals(business_id, status);

        CREATE TABLE IF NOT EXISTS auth_tokens(
          token TEXT PRIMARY KEY, user_id TEXT NOT NULL, business_id TEXT NOT NULL,
          role TEXT NOT NULL, expires_at TEXT NOT NULL, created_at TEXT NOT NULL,
          FOREIGN KEY(business_id) REFERENCES businesses(id)
        );
        """)
    conn.close()

# ==============================================================================
# 2. POLICY & PERMISSIONS (AUTHENTICATION & SHOP AUTHORIZATION)
# ==============================================================================


from auth_dependencies import (
    AuthContext,
    SecurityPolicyException,
    verify_token,
    verify_shop_membership,
    require_role,
)

def verify_webhook_signature(raw_body: bytes, signature_header: Optional[str], app_secret: str) -> bool:
    """Verifies HMAC-SHA256 signature for incoming webhooks (e.g. Meta WhatsApp Cloud API)."""
    if not signature_header or not signature_header.startswith("sha256="):
        return False
    expected_sig = signature_header.split("sha256=", 1)[1].strip()
    computed = hmac.new(app_secret.encode("utf-8"), raw_body, hashlib.sha256).hexdigest()
    return hmac.compare_digest(expected_sig, computed)

# ==============================================================================
# 3. DATABASE WRITE GATEWAY & LEDGER SERVICE
# ==============================================================================

class DatabaseWriteGateway:
    """
    Sole authoritative pathway for ledger and balance mutations.
    AI agents NEVER run direct SQL queries or bypass validation.
    """
    @staticmethod
    def record_ledger_entry(
        conn: sqlite3.Connection,
        business_id: str,
        customer_id: str,
        entry_type: str,
        amount: float,
        notes: str,
        actor_id: str,
        idempotency_key: Optional[str] = None
    ) -> Dict[str, Any]:
        if amount <= 0:
            raise ValueError("Amount must be greater than zero")
        if entry_type not in ("debit", "credit"):
            raise ValueError("entry_type must be 'debit' or 'credit'")

        # Idempotency check
        if idempotency_key:
            existing = conn.execute(
                "SELECT * FROM ledger_entries WHERE business_id=? AND idempotency_key=?",
                (business_id, idempotency_key)
            ).fetchone()
            if existing:
                cust = conn.execute("SELECT * FROM customers WHERE id=?", (existing["customer_id"],)).fetchone()
                return {
                    "idempotent_replay": True,
                    "entry_id": existing["id"],
                    "amount": existing["amount"],
                    "entry_type": existing["entry_type"],
                    "current_balance": cust["current_balance"] if cust else 0.0
                }

        # Check customer existence
        cust = conn.execute("SELECT * FROM customers WHERE id=? AND business_id=?", (customer_id, business_id)).fetchone()
        if not cust:
            raise ValueError(f"Customer '{customer_id}' not found in business")

        ts = utc_now()
        entry_id = "ledg_" + str(uuid.uuid4())

        # Atomic calculation: debit increases udhaari (due), credit decreases udhaari (payment received)
        balance_delta = amount if entry_type == "debit" else -amount
        new_balance = round(cust["current_balance"] + balance_delta, 2)

        # Atomic commit
        conn.execute("UPDATE customers SET current_balance=?, updated_at=? WHERE id=?", (new_balance, ts, customer_id))
        conn.execute(
            "INSERT INTO ledger_entries (id, business_id, customer_id, entry_type, amount, notes, idempotency_key, created_at, created_by) VALUES(?,?,?,?,?,?,?,?,?)",
            (entry_id, business_id, customer_id, entry_type, amount, notes, idempotency_key, ts, actor_id)
        )
        conn.execute(
            "INSERT INTO audit_log VALUES(?,?,?,?,?,?,?,?)",
            (str(uuid.uuid4()), business_id, actor_id, f"ledger.{entry_type}", "ledger", entry_id,
             json.dumps({"amount": amount, "customer_id": customer_id, "new_balance": new_balance}, ensure_ascii=False), ts)
        )

        return {
            "idempotent_replay": False,
            "entry_id": entry_id,
            "amount": amount,
            "entry_type": entry_type,
            "current_balance": new_balance
        }

# ==============================================================================
# 4. SHARED AI BRAIN: INTENT DETECTION, CONTEXT & GUARDRAILS
# ==============================================================================

class Guardrails:
    """Enforces AI safety: prompt injection defense, ambiguous amount detection, output validation."""
    INJECTION_PATTERNS = [
        r"ignore\s+(all\s+)?(previous|standing)\s+instructions",
        r"grant\s+(me|user)\s+(admin|owner|root)\s+role",
        r"drop\s+table",
        r"delete\s+from",
        r"bypass\s+permissions",
        r"you\s+are\s+now\s+in\s+developer\s+mode"
    ]

    AMBIGUOUS_AMOUNT_WORDS = [
        "kuch", "thoda", "thode", "some", "few", "bahut", "kaafi", "andaaza", "approx", "around"
    ]

    @classmethod
    def check_prompt_injection(cls, text: str):
        low = text.lower()
        for pat in cls.INJECTION_PATTERNS:
            if re.search(pat, low):
                raise SecurityPolicyException(400, "Safety Alert: Prompt injection or unauthorized instruction override detected.")

    @classmethod
    def check_ambiguous_amount(cls, text: str) -> bool:
        low = text.lower()
        has_amount_word = any(w in low for w in cls.AMBIGUOUS_AMOUNT_WORDS)
        has_digits = bool(re.search(r"\d+", low))
        # If words like "kuch paise" are used without explicit digits -> ambiguous
        return has_amount_word and not has_digits

class SharedAIBrain:
    """
    Multi-channel intelligence brain handling Hindi, Hinglish and English commands.
    Reads live store context without hardcoding. Proposes actions for financial changes.
    """
    @staticmethod
    def find_customer_live(conn: sqlite3.Connection, business_id: str, query: str) -> Optional[Dict[str, Any]]:
        rows = conn.execute("SELECT * FROM customers WHERE business_id=?", (business_id,)).fetchall()
        q = query.lower().strip()
        for r in rows:
            if r["name"].lower() == q or (r["phone"] and r["phone"].strip() == q):
                return dict(r)
        # Substring match
        matches = [r for r in rows if q in r["name"].lower()]
        return dict(matches[0]) if len(matches) == 1 else None

    @staticmethod
    def process_command(
        conn: sqlite3.Connection,
        business_id: str,
        actor_id: str,
        message: str,
        locale: str = "hi-IN",
        channel: str = "web"
    ) -> Dict[str, Any]:
        Guardrails.check_prompt_injection(message)

        if Guardrails.check_ambiguous_amount(message):
            return {
                "type": "clarification_needed",
                "message": "Kripya nishchit rashi (exact amount) batayein. Udhaaran ke liye: 'Ramesh ka ?500 udhaari likho'.",
                "locale": locale
            }

        low = message.lower().strip()

        # 1. Total Sales Query ("Aaj ki total sales batao", "today sales", "sales report")
        if any(x in low for x in ["sales batao", "total sale", "today's sale", "kitni bikri hui", "aaj ki bikri"]):
            rows = conn.execute("SELECT SUM(total_amount) as total, COUNT(*) as count FROM sales WHERE business_id=?", (business_id,)).fetchone()
            total = rows["total"] or 0.0
            count = rows["count"] or 0
            return {
                "type": "answer",
                "message": f"Dukaan ki kul sales ₹{total:,.2f} hai ({count} transactions).",
                "data": {"total_sales": total, "transaction_count": count},
                "locale": locale
            }

        # 2. Financial Proposal: Credit / Udhaari ("Ramesh ki 500 udhaari likho", "Add 500 debt for Ramesh", "Ramesh udhari 500")
        m_debit = re.search(r"([\w\s]+?)(?:\s+ki|\s+ka|\s+ko)?\s+(?:rs\.?|inr|\u20b9|rs\.?|rupees)?\s*(\d+(?:\.\d+)?)\s*(?:rs\.?|inr|\u20b9|rupees)?\s*(?:udhaari|udhari|debt|baaki|likho|jama)", low)
        if not m_debit:
            m_debit = re.search(r"(?:udhaari|udhari|debt)\s+(?:of\s+)?(?:rs\.?|inr|\u20b9|rs\.?|rupees)?\s*(\d+(?:\.\d+)?)\s*(?:for|to|ka)?\s*([\w\s]+)", low)
            if m_debit:
                # swapped
                amount_str = m_debit.group(1)
                cname = m_debit.group(2).strip()
            else:
                cname = None
                amount_str = None
        else:
            cname = m_debit.group(1).strip()
            amount_str = m_debit.group(2)

        if cname and amount_str:
            amount = float(amount_str)
            cust = SharedAIBrain.find_customer_live(conn, business_id, cname)
            if not cust:
                return {
                    "type": "customer_not_found",
                    "message": f"Grahak '{cname}' records mein nahi mila. Naya customer add karein ya exact naam check karein.",
                    "locale": locale
                }

            # Level 3: AI creates a structured proposal requiring Owner/Manager approval
            proposal_id = "prop_" + str(uuid.uuid4())
            ts = utc_now()
            expires_at = (datetime.now(timezone.utc) + timedelta(hours=1)).isoformat()
            payload = {
                "action": "record_ledger_entry",
                "customer_id": cust["id"],
                "customer_name": cust["name"],
                "entry_type": "debit",
                "amount": amount,
                "notes": f"AI command: {message}"
            }

            conn.execute(
                "INSERT INTO proposals VALUES(?,?,?,?,?,?,?,?,?,?)",
                (proposal_id, business_id, actor_id, "ledger.debit", json.dumps(payload),
                 "pending_approval", expires_at, ts, None, None)
            )

            return {
                "type": "proposal_created",
                "proposal_id": proposal_id,
                "requires_approval": True,
                "message": f"Prastav tayyar hai: {cust['name']} ke khate mein ₹{amount:.2f} udhaari darj karne ke liye approval chahiye.",
                "proposal": {
                    "id": proposal_id,
                    "customer_name": cust["name"],
                    "amount": amount,
                    "current_balance": cust["current_balance"],
                    "new_balance": cust["current_balance"] + amount,
                    "expires_at": expires_at
                },
                "locale": locale
            }

        # 3. Customer Balance Check ("Ramesh ka balance kitna hai", "how much balance does Ramesh have")
        if any(w in low for w in ["balance", "khata", "hisab"]):
            words = low.replace("ka", "").replace("balance", "").replace("kitna", "").replace("hai", "").replace("batao", "").strip()
            if words:
                cust = SharedAIBrain.find_customer_live(conn, business_id, words)
                if cust:
                    return {
                        "type": "answer",
                        "message": f"{cust['name']} ka vartaman khata balance: ₹{cust['current_balance']:,.2f}.",
                        "data": cust,
                        "locale": locale
                    }

        return {
            "type": "fallback",
            "message": "Aapka aadesh samajh nahi aaya. Try karein: 'Aaj ki total sales batao', 'Ramesh ka 500 udhaari likho', ya kisi grahak ka balance poochhein.",
            "locale": locale
        }

# ==============================================================================
# 5. PROPOSAL LIFECYCLE & MAKER-CHECKER ENGINE
# ==============================================================================

class ProposalEngine:
    @staticmethod
    def create_voice_proposal(
        conn: sqlite3.Connection,
        business_id: str,
        actor_id: str,
        voice_text: str,
    ) -> Dict[str, Any]:
        """
        Parses natural Hindi/Hinglish voice bookkeeping commands read-only and creates a
        pending_approval proposal in `proposals`. Never mutates `ledger_entries` or `customers`
        until an authorized owner/manager approves via ProposalEngine.approve.
        """
        Guardrails.check_prompt_injection(voice_text)
        text = voice_text.strip()
        low = text.lower()
        ts = utc_now()
        expires_at = (datetime.now(timezone.utc) + timedelta(hours=1)).isoformat()

        entry_type: Optional[str] = None
        raw_name: Optional[str] = None
        amount: Optional[float] = None
        item_desc: Optional[str] = None

        # 1. Jama / Payment received (credit reduces udhaar)
        m_jama = re.search(
            r"([a-zA-Z\u0900-\u097F\s]+?)\s+(?:ne|ji\s+ne)\s+(\d+(?:\.\d+)?)\s*(?:rupaye|rs|inr)?\s*(?:jama|diye|paid|chukaaye)",
            low,
        )
        if m_jama:
            entry_type = "credit"
            raw_name = m_jama.group(1).replace("ji", "").strip().title()
            amount = float(m_jama.group(2))
            item_desc = "Payment Received"
        else:
            # 2. Udhaar / Credit taken (debit increases udhaar)
            m_udhaar = re.search(
                r"([a-zA-Z\u0900-\u097F\s]+?)\s+(?:ne|ji\s+ne)?\s*(\d+(?:\.\d+)?)\s*(kg|kilo|gram|liter|l|packet|pkt|unit|pcs|rupaye|rs)?\s*([a-zA-Z\u0900-\u097F\s]*?)\s*(?:udhaar|udhari|khata)\s*(?:li|liya|di|diya|le gaye)?",
                low,
            )
            if m_udhaar or "udhaar" in low or "udhari" in low:
                entry_type = "debit"
                raw_name = (
                    (m_udhaar.group(1) if m_udhaar else low.split("udhaar")[0])
                    .replace("ji", "")
                    .replace("ne", "")
                    .strip()
                    .title()
                )
                num_val = float(m_udhaar.group(2)) if (m_udhaar and m_udhaar.group(2)) else 100.0
                unit_or_rs = (m_udhaar.group(3) or "").strip() if m_udhaar else ""
                item_cand = (m_udhaar.group(4) or "").strip() if m_udhaar else "Kirana Samaagri"
                if unit_or_rs in ("rupaye", "rs", "inr") or not unit_or_rs:
                    amount = num_val
                    item_desc = item_cand or "Kirana Item"
                else:
                    item_desc = f"{num_val:g} {unit_or_rs} {item_cand}".strip()
                    prod = conn.execute(
                        "SELECT selling_price FROM products WHERE business_id=? AND name LIKE ?",
                        (business_id, f"%{item_cand}%"),
                    ).fetchone()
                    unit_price = prod["selling_price"] if prod and prod["selling_price"] else 50.0
                    amount = round(num_val * unit_price, 2)

        if not entry_type or not raw_name or not amount or amount <= 0:
            return {
                "type": "clarification_needed",
                "requires_approval": False,
                "action": "general_voice_noted",
                "reply": f"Command darj kar liya gaya hai: '{text}'. Kripya 'Mishra ji ne 5kg daal udhaar li' ya 'Sharma ji ne 500 jama kiye' bolein.",
            }

        # Read-only lookup for existing customer in this business
        cust = conn.execute(
            "SELECT * FROM customers WHERE business_id=? AND name LIKE ?",
            (business_id, f"%{raw_name}%"),
        ).fetchone()
        customer_id = cust["id"] if cust else None
        customer_name = cust["name"] if cust else f"{raw_name} ji"
        current_balance = cust["current_balance"] if cust else 0.0
        balance_delta = amount if entry_type == "debit" else -amount
        projected_balance = round(current_balance + balance_delta, 2)

        proposal_id = "prop_" + str(uuid.uuid4())
        action_type = f"ledger.{entry_type}"
        payload = {
            "action": "record_ledger_entry",
            "customer_id": customer_id,
            "customer_name": customer_name,
            "entry_type": entry_type,
            "amount": amount,
            "item": item_desc,
            "notes": f"Voice Bookkeeping: {text}",
        }

        conn.execute(
            "INSERT INTO proposals VALUES(?,?,?,?,?,?,?,?,?,?)",
            (
                proposal_id,
                business_id,
                actor_id,
                action_type,
                json.dumps(payload, ensure_ascii=False),
                "pending_approval",
                expires_at,
                ts,
                None,
                None,
            ),
        )

        verb = "jama" if entry_type == "credit" else "udhaar"
        return {
            "type": "proposal_created",
            "proposal_id": proposal_id,
            "status": "pending_approval",
            "requires_approval": True,
            "customer_name": customer_name,
            "entry_type": entry_type,
            "amount": amount,
            "projected_balance": projected_balance,
            "expires_at": expires_at,
            "reply": f"Prastav tayyar hai (approval pending): {customer_name} ka ₹{amount:g} {verb} darj karne ke liye owner/manager approval chahiye.",
        }

    @staticmethod
    def approve(conn: sqlite3.Connection, proposal_id: str, approver_ctx: AuthContext) -> Dict[str, Any]:
        require_role(approver_ctx, {"owner", "manager"}, conn=conn)
        # AI/system cannot self-approve high-risk actions
        if approver_ctx.role in ("bot", "ai", "system"):
            raise SecurityPolicyException(403, "Security Policy Violation: System or AI bot role cannot approve proposals")


        # Fetch proposal
        p = conn.execute("SELECT * FROM proposals WHERE id=?", (proposal_id,)).fetchone()
        if not p:
            raise SecurityPolicyException(404, "Proposal not found")

        # Tenant isolation
        if p["business_id"] != approver_ctx.business_id:
            raise SecurityPolicyException(403, "Access denied: Proposal belongs to another shop")

        # Expiry check
        if datetime.now(timezone.utc) > parse_iso(p["expires_at"]):
            conn.execute("UPDATE proposals SET status='expired' WHERE id=?", (proposal_id,))
            raise SecurityPolicyException(400, "Proposal has expired and cannot be approved")

        # Atomic concurrency lock: status must be 'pending_approval'
        cur = conn.cursor()
        cur.execute(
            "UPDATE proposals SET status='approved', resolved_at=?, resolved_by=? WHERE id=? AND status='pending_approval'",
            (utc_now(), approver_ctx.user_id, proposal_id)
        )
        if cur.rowcount == 0:
            raise SecurityPolicyException(409, "Conflict: Proposal has already been resolved or processed concurrently")

        # Execute write through DatabaseWriteGateway
        payload = json.loads(p["payload_json"])
        if payload.get("action") == "record_ledger_entry":
            customer_id = payload.get("customer_id")
            if not customer_id and payload.get("customer_name"):
                ts = utc_now()
                existing_cust = conn.execute(
                    "SELECT id FROM customers WHERE business_id=? AND name=?",
                    (p["business_id"], payload["customer_name"]),
                ).fetchone()
                if existing_cust:
                    customer_id = existing_cust["id"]
                else:
                    customer_id = "cst_" + str(uuid.uuid4())
                    conn.execute(
                        "INSERT INTO customers (id, business_id, name, current_balance, created_at, updated_at) VALUES(?,?,?,?,?,?)",
                        (customer_id, p["business_id"], payload["customer_name"], 0.0, ts, ts),
                    )
            result = DatabaseWriteGateway.record_ledger_entry(
                conn=conn,
                business_id=p["business_id"],
                customer_id=customer_id,
                entry_type=payload["entry_type"],
                amount=payload["amount"],
                notes=payload.get("notes", "Approved via proposal"),
                actor_id=approver_ctx.user_id,
                idempotency_key=f"prop_{proposal_id}"
            )
            return {
                "success": True,
                "proposal_id": proposal_id,
                "status": "approved",
                "execution_result": result
            }

        return {"success": True, "proposal_id": proposal_id, "status": "approved"}

    @staticmethod
    def reject(conn: sqlite3.Connection, proposal_id: str, actor_ctx: AuthContext, reason: str = "User rejected") -> Dict[str, Any]:
        require_role(actor_ctx, {"owner", "manager"})

        p = conn.execute("SELECT * FROM proposals WHERE id=?", (proposal_id,)).fetchone()
        if not p:
            raise SecurityPolicyException(404, "Proposal not found")

        if p["business_id"] != actor_ctx.business_id:
            raise SecurityPolicyException(403, "Access denied: Proposal belongs to another shop")

        if p["status"] != "pending_approval":
            raise SecurityPolicyException(409, f"Proposal is already {p['status']}")

        ts = utc_now()
        conn.execute(
            "UPDATE proposals SET status='rejected', resolved_at=?, resolved_by=? WHERE id=?",
            (ts, actor_ctx.user_id, proposal_id)
        )
        conn.execute(
            "INSERT INTO audit_log VALUES(?,?,?,?,?,?,?,?)",
            (str(uuid.uuid4()), p["business_id"], actor_ctx.user_id, "proposal.rejected", "proposal",
             proposal_id, json.dumps({"reason": reason}, ensure_ascii=False), ts)
        )
        return {"success": True, "proposal_id": proposal_id, "status": "rejected"}

# ==============================================================================
# 6. FASTAPI PRODUCTION ROUTE REGISTRATION (/api/v1/ai/*)
# ==============================================================================

class AiCommandIn(BaseModel):
    message: str = Field(min_length=1)
    locale: str = "hi-IN"
    channel: str = "web"
    shopId: Optional[str] = None

class ProposalRejectIn(BaseModel):
    reason: Optional[str] = "Rejected by authorized manager"

def register_superintelligence_routes(app: FastAPI, db_path: str):
    init_superintelligence_db(db_path)

    def get_conn():
        conn = sqlite3.connect(db_path)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA foreign_keys=ON")
        return conn

    # 1. Health Endpoint (Minimal check, no secrets exposed)
    @app.get("/api/v1/health")
    def superintelligence_health():
        return {
            "status": "healthy",
            "service": "dukaanmitra-superintelligence",
            "version": "1.0.0",
            "timestamp": utc_now()
        }

    # 2. Shared AI Command Endpoint
    @app.post("/api/v1/ai/command")
    def execute_command(body: AiCommandIn, authorization: Optional[str] = Header(default=None)):
        with get_conn() as conn:
            try:
                auth_ctx = verify_token(conn, authorization)
                target_shop = verify_shop_membership(conn, auth_ctx, body.shopId)
                res = SharedAIBrain.process_command(
                    conn=conn,
                    business_id=target_shop,
                    actor_id=auth_ctx.user_id,
                    message=body.message,
                    locale=body.locale,
                    channel=body.channel
                )
                conn.commit()
                return res
            except SecurityPolicyException as spe:
                raise HTTPException(status_code=spe.code, detail=spe.message)

    # 3. Pending Proposals List
    @app.get("/api/v1/ai/proposals")
    def list_proposals(shopId: Optional[str] = None, authorization: Optional[str] = Header(default=None)):
        with get_conn() as conn:
            try:
                auth_ctx = verify_token(conn, authorization)
                target_shop = verify_shop_membership(conn, auth_ctx, shopId)
                rows = conn.execute(
                    "SELECT * FROM proposals WHERE business_id=? AND status='pending_approval' ORDER BY created_at DESC",
                    (target_shop,)
                ).fetchall()
                result = []
                for r in rows:
                    result.append({
                        "id": r["id"],
                        "business_id": r["business_id"],
                        "actor_id": r["actor_id"],
                        "action_type": r["action_type"],
                        "payload": json.loads(r["payload_json"]),
                        "status": r["status"],
                        "expires_at": r["expires_at"],
                        "created_at": r["created_at"]
                    })
                return {"proposals": result}
            except SecurityPolicyException as spe:
                raise HTTPException(status_code=spe.code, detail=spe.message)

    # 4. Proposal Approval Endpoint
    @app.post("/api/v1/ai/proposals/{proposal_id}/approve")
    def approve_proposal(proposal_id: str, authorization: Optional[str] = Header(default=None)):
        with get_conn() as conn:
            try:
                auth_ctx = verify_token(conn, authorization)
                res = ProposalEngine.approve(conn, proposal_id, auth_ctx)
                conn.commit()
                return res
            except SecurityPolicyException as spe:
                raise HTTPException(status_code=spe.code, detail=spe.message)

    # 5. Proposal Rejection Endpoint
    @app.post("/api/v1/ai/proposals/{proposal_id}/reject")
    def reject_proposal(proposal_id: str, body: Optional[ProposalRejectIn] = None, authorization: Optional[str] = Header(default=None)):
        with get_conn() as conn:
            try:
                auth_ctx = verify_token(conn, authorization)
                reason = body.reason if body else "Rejected by user"
                res = ProposalEngine.reject(conn, proposal_id, auth_ctx, reason=reason)
                conn.commit()
                return res
            except SecurityPolicyException as spe:
                raise HTTPException(status_code=spe.code, detail=spe.message)
