"""
DukaanMitra Superintelligence � Shared AI Brain & Secure Business Backend
Implements:
1. Shared AI Brain: Intent Detection, Context Loading, Multilingual Parsing (Hindi, Hinglish, English), Guardrails.
2. Policy & Permissions: Token Verification, Shop Membership Enforcement, Role Restrictions.
3. Database Write Gateway & LedgerService: Atomic ledger + customer balance updates with idempotency.
4. Proposal Lifecycle (Level 3 Maker-Checker): Expiry, atomic lock, approval/rejection.
5. Production Endpoints (/api/v1/ai/* and /api/v1/health).
"""
import json, re, sqlite3, uuid, hmac, hashlib
from datetime import datetime, timezone, timedelta
from typing import Optional, Dict, Any, List
from fastapi import FastAPI, HTTPException, Header
from pydantic import BaseModel, Field

from hinglish_parser import parse_hinglish_command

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

        CREATE TABLE IF NOT EXISTS outbox_events(
          id TEXT PRIMARY KEY, business_id TEXT NOT NULL, event_type TEXT NOT NULL,
          payload_json TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending',
          created_at TEXT NOT NULL, processed_at TEXT,
          attempts INTEGER NOT NULL DEFAULT 0, last_error TEXT,
          last_attempt_at TEXT, next_retry_at TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_outbox_pending ON outbox_events(status);
        """)
    conn.close()

def _emit_outbox_event(conn: sqlite3.Connection, business_id: str, event_type: str, payload: Dict[str, Any]) -> str:
    """Persist a transactional outbox event inside the active SQLite transaction."""
    outbox_id = "evt_" + str(uuid.uuid4())
    ts = utc_now()
    conn.execute(
        """INSERT INTO outbox_events
           (id, business_id, event_type, payload_json, status, created_at, processed_at, attempts, last_error, last_attempt_at, next_retry_at)
           VALUES (?, ?, ?, ?, 'pending', ?, NULL, 0, NULL, NULL, NULL)""",
        (outbox_id, business_id, event_type, json.dumps(payload, ensure_ascii=False), ts),
    )
    return outbox_id

# ==============================================================================
# 2. POLICY & PERMISSIONS (AUTHENTICATION & SHOP AUTHORIZATION)
# ==============================================================================


def verify_webhook_signature(raw_body: bytes, signature_header: Optional[str], app_secret: str) -> bool:
    """Verifies HMAC-SHA256 signature for incoming webhooks (e.g. Meta WhatsApp Cloud API)."""
    if not signature_header or not signature_header.startswith("sha256="):
        return False
    expected_sig = signature_header.split("sha256=", 1)[1].strip()
    computed = hmac.new(app_secret.encode("utf-8"), raw_body, hashlib.sha256).hexdigest()
    return hmac.compare_digest(expected_sig, computed)

class AuthContext:
    def __init__(self, user_id: str, business_id: str, role: str):
        self.user_id = user_id
        self.business_id = business_id
        self.role = role

class SecurityPolicyException(Exception):
    def __init__(self, code: int, message: str):
        super().__init__(message)
        self.code = code
        self.message = message

def verify_token(conn: sqlite3.Connection, auth_header: Optional[str]) -> AuthContext:
    """Verifies Bearer token, checks expiration and returns authenticated user context."""
    if not auth_header or not auth_header.startswith("Bearer "):
        raise SecurityPolicyException(401, "Invalid or missing Bearer token")
    token = auth_header.split(" ", 1)[1].strip()

    row = conn.execute("SELECT * FROM auth_tokens WHERE token=?", (token,)).fetchone()
    if not row:
        raise SecurityPolicyException(401, "Invalid or expired token")

    exp = parse_iso(row["expires_at"])
    if datetime.now(timezone.utc) > exp:
        raise SecurityPolicyException(401, "Token has expired")

    return AuthContext(user_id=row["user_id"], business_id=row["business_id"], role=row["role"])

def verify_proxy_or_token(
    conn: sqlite3.Connection,
    auth_header: Optional[str],
    proxy_user_id: Optional[str] = None,
    proxy_shop_id: Optional[str] = None,
    proxy_role: Optional[str] = None,
    proxy_signature: Optional[str] = None,
) -> AuthContext:
    """Verify either HMAC-signed trusted Next.js proxy headers or a Bearer auth_token."""
    if proxy_signature and proxy_user_id and proxy_role:
        secret = os.getenv("AI_SERVICES_PROXY_SECRET") or os.getenv("APP_SECRET") or "dev-only-change-me"
        canonical = f"{proxy_user_id}:{proxy_shop_id or ''}:{proxy_role}".encode("utf-8")
        if verify_webhook_signature(canonical, proxy_signature, secret):
            return AuthContext(
                user_id=proxy_user_id,
                business_id=proxy_shop_id or "",
                role=proxy_role,
            )
        raise SecurityPolicyException(401, "Invalid proxy authentication signature")
    return verify_token(conn, auth_header)

def verify_shop_membership(conn: sqlite3.Connection, auth_ctx: AuthContext, requested_shop_id: Optional[str]) -> str:
    """
    P1 Hardening: Client cannot bypass authorization by just passing an arbitrary shopId.
    Verifies that the authenticated user is an active member of the requested shop.
    """
    if auth_ctx.role == "super_admin":
        if requested_shop_id and requested_shop_id != "all":
            return requested_shop_id
        return auth_ctx.business_id

    target_shop = requested_shop_id or auth_ctx.business_id

    # Check database membership
    row = conn.execute("SELECT role FROM users WHERE business_id=? AND id=?", (target_shop, auth_ctx.user_id)).fetchone()
    if not row or target_shop != auth_ctx.business_id:
        raise SecurityPolicyException(403, f"Access denied: User is not authorized for shop '{target_shop}'")

    return target_shop

def require_role(auth_ctx: AuthContext, allowed_roles: set):
    if auth_ctx.role not in allowed_roles:
        raise SecurityPolicyException(403, f"Role '{auth_ctx.role}' is not authorized. Required: {allowed_roles}")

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

    @staticmethod
    def record_canonical_sale(
        conn: sqlite3.Connection,
        business_id: str,
        total_amount: float,
        payment_mode: str,
        actor_id: str,
        customer_id: Optional[str] = None,
        customer_name: Optional[str] = None,
        customer_phone: Optional[str] = None,
        items: Optional[List[Dict[str, Any]]] = None,
        sale_date: Optional[str] = None,
        source: str = "voice",
        notes: Optional[str] = None,
        idempotency_key: Optional[str] = None,
    ) -> Dict[str, Any]:
        if total_amount <= 0:
            raise ValueError("Sale total_amount must be greater than zero")

        if idempotency_key:
            existing = conn.execute(
                "SELECT * FROM sales WHERE business_id=? AND idempotency_key=?",
                (business_id, idempotency_key),
            ).fetchone()
            if existing:
                return {
                    "idempotent_replay": True,
                    "sale_id": existing["id"],
                    "total_amount": existing["total_amount"],
                    "payment_mode": existing["payment_mode"],
                    "source": existing["source"] if "source" in existing.keys() else source,
                }

        ts = utc_now()
        sale_id = "sal_" + str(uuid.uuid4())
        effective_date = (sale_date or ts[:10])[:10]
        items_json = json.dumps(items or [], ensure_ascii=False)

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
                idempotency_key,
                customer_id,
                customer_name,
                customer_phone,
                items_json,
                round(total_amount, 2),
                payment_mode,
                "completed",
                effective_date,
                source,
                notes,
                ts,
            ),
        )
        conn.execute(
            "INSERT INTO audit_log VALUES(?,?,?,?,?,?,?,?)",
            (
                str(uuid.uuid4()),
                business_id,
                actor_id,
                f"sale.{source}",
                "sale",
                sale_id,
                json.dumps(
                    {
                        "total_amount": round(total_amount, 2),
                        "payment_mode": payment_mode,
                        "customer_id": customer_id,
                        "source": source,
                    },
                    ensure_ascii=False,
                ),
                ts,
            ),
        )
        return {
            "idempotent_replay": False,
            "sale_id": sale_id,
            "total_amount": round(total_amount, 2),
            "payment_mode": payment_mode,
            "source": source,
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

        parsed = parse_hinglish_command(message)

        # 1. Total Sales Query ("Aaj ki total sales batao", "today sales", "sales report")
        if parsed.intent == "total_sales_query":
            rows = conn.execute("SELECT SUM(total_amount) as total, COUNT(*) as count FROM sales WHERE business_id=?", (business_id,)).fetchone()
            total = rows["total"] or 0.0
            count = rows["count"] or 0
            return {
                "type": "answer",
                "message": f"Dukaan ki kul sales ₹{total:,.2f} hai ({count} transactions).",
                "data": {"total_sales": total, "transaction_count": count},
                "locale": locale
            }

        # 2. Financial Proposal: Payment (Credit) or Udhaari (Debit)
        if parsed.intent in ("ledger_credit", "ledger_debit"):
            if parsed.needs_clarification or parsed.amount is None:
                return {
                    "type": "clarification_needed",
                    "message": "Kripya nishchit rashi (exact amount) batayein. Udhaaran ke liye: 'Ramesh ka ₹500 udhaari likho' ya 'Ramesh ka ₹500 jama likho'.",
                    "locale": locale
                }

            cname = parsed.customer_name or ""
            amount = float(parsed.amount)
            entry_type = parsed.entry_type or ("credit" if parsed.intent == "ledger_credit" else "debit")

            cust = SharedAIBrain.find_customer_live(conn, business_id, cname)
            if not cust:
                return {
                    "type": "customer_not_found",
                    "message": f"Grahak '{cname}' records mein nahi mila. Naya customer add karein ya exact naam check karein.",
                    "locale": locale
                }

            return ProposalEngine.create_ledger_proposal(
                conn=conn,
                business_id=business_id,
                actor_id=actor_id,
                customer_id=cust["id"],
                customer_name=cust["name"],
                current_balance=cust["current_balance"],
                entry_type=entry_type,
                amount=amount,
                notes=f"AI command: {message}",
                locale=locale,
                source=channel,
            )

        # 3. Customer Balance Check ("Ramesh ka balance kitna hai", "how much balance does Ramesh have")
        if parsed.intent == "balance_query" and parsed.customer_name:
            cust = SharedAIBrain.find_customer_live(conn, business_id, parsed.customer_name)
            if cust:
                return {
                    "type": "answer",
                    "message": f"{cust['name']} ka vartaman khata balance: ₹{cust['current_balance']:,.2f}.",
                    "data": cust,
                    "locale": locale
                }

        return {
            "type": "fallback",
            "message": "Aapka aadesh samajh nahi aaya. Try karein: 'Aaj ki total sales batao', 'Ramesh ka 500 udhaari likho', 'Ramesh ka 500 jama likho', ya kisi grahak ka balance poochhein.",
            "locale": locale
        }

# ==============================================================================
# 5. PROPOSAL LIFECYCLE & MAKER-CHECKER ENGINE
# ==============================================================================

class ProposalEngine:
    ALLOWED_DECISION_ROLES = {"owner", "manager", "super_admin"}
    BLOCKED_DECISION_ROLES = {"bot", "ai", "system"}

    @staticmethod
    def _enforce_decision_role(ctx: AuthContext):
        if ctx.role in ProposalEngine.BLOCKED_DECISION_ROLES:
            raise SecurityPolicyException(403, "Security Policy Violation: System or AI bot role is not authorized to approve or reject proposals")
        require_role(ctx, ProposalEngine.ALLOWED_DECISION_ROLES)

    @staticmethod
    def create(
        conn: sqlite3.Connection,
        business_id: str,
        actor_id: str,
        action_type: str,
        payload: Dict[str, Any],
        expires_in_minutes: int = 60,
    ) -> Dict[str, Any]:
        proposal_id = "prop_" + str(uuid.uuid4())
        ts = utc_now()
        expires_at = (datetime.now(timezone.utc) + timedelta(minutes=max(1, min(expires_in_minutes, 1440)))).isoformat()
        conn.execute(
            "INSERT INTO proposals VALUES(?,?,?,?,?,?,?,?,?,?)",
            (proposal_id, business_id, actor_id, action_type, json.dumps(payload, ensure_ascii=False),
             "pending_approval", expires_at, ts, None, None)
        )
        outbox_id = _emit_outbox_event(
            conn,
            business_id,
            "proposal.created",
            {
                "proposal_id": proposal_id,
                "business_id": business_id,
                "actor_id": actor_id,
                "action_type": action_type,
                "payload": payload,
                "expires_at": expires_at,
                "created_at": ts,
            },
        )
        return {
            "id": proposal_id,
            "business_id": business_id,
            "actor_id": actor_id,
            "action_type": action_type,
            "payload": payload,
            "status": "pending_approval",
            "expires_at": expires_at,
            "created_at": ts,
            "outbox_event_id": outbox_id,
        }

    @staticmethod
    def create_ledger_proposal(
        conn: sqlite3.Connection,
        business_id: str,
        actor_id: str,
        customer_name: str,
        entry_type: str,
        amount: float,
        notes: str,
        customer_id: Optional[str] = None,
        current_balance: float = 0.0,
        locale: str = "hi-IN",
        source: str = "web",
        record_sale: bool = False,
        sale_items: Optional[List[Dict[str, Any]]] = None,
        payment_mode: str = "udhaar",
        sale_date: Optional[str] = None,
        item_recorded: Optional[str] = None,
    ) -> Dict[str, Any]:
        if amount <= 0:
            raise ValueError("Amount must be greater than zero")
        if entry_type not in ("debit", "credit"):
            raise ValueError("entry_type must be 'debit' or 'credit'")

        proposal_id = "prop_" + str(uuid.uuid4())
        ts = utc_now()
        expires_at = (datetime.now(timezone.utc) + timedelta(hours=1)).isoformat()
        action_type = f"ledger.{entry_type}"
        balance_delta = amount if entry_type == "debit" else -amount
        new_balance = round(current_balance + balance_delta, 2)
        idempotency_key = f"prop_{proposal_id}"

        payload: Dict[str, Any] = {
            "action": "record_ledger_entry",
            "customer_id": customer_id,
            "customer_name": customer_name,
            "entry_type": entry_type,
            "amount": amount,
            "notes": notes,
            "source": source,
            "idempotency_key": idempotency_key,
        }
        if record_sale:
            payload["record_sale"] = True
            payload["sale_items"] = sale_items or []
            payload["payment_mode"] = payment_mode
            payload["sale_date"] = (sale_date or ts[:10])[:10]
            payload["sale_idempotency_key"] = f"sale_prop_{proposal_id}"
            if item_recorded:
                payload["item_recorded"] = item_recorded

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
        outbox_id = _emit_outbox_event(
            conn,
            business_id,
            "proposal.created",
            {
                "proposal_id": proposal_id,
                "business_id": business_id,
                "actor_id": actor_id,
                "action_type": action_type,
                "payload": payload,
                "expires_at": expires_at,
                "created_at": ts,
            },
        )

        label = "udhaari" if entry_type == "debit" else "jama (payment)"
        msg = f"Prastav tayyar hai: {customer_name} ke khate mein ₹{amount:.2f} {label} darj karne ke liye approval chahiye."
        proposal_summary: Dict[str, Any] = {
            "id": proposal_id,
            "action_type": action_type,
            "entry_type": entry_type,
            "customer_id": customer_id,
            "customer_name": customer_name,
            "amount": amount,
            "current_balance": current_balance,
            "new_balance": new_balance,
            "idempotency_key": idempotency_key,
            "expires_at": expires_at,
        }
        if item_recorded:
            proposal_summary["item_recorded"] = item_recorded

        return {
            "type": "proposal_created",
            "action": "proposal_created",
            "proposal_id": proposal_id,
            "action_type": action_type,
            "entry_type": entry_type,
            "requires_approval": True,
            "message": msg,
            "reply": msg,
            "proposal": proposal_summary,
            "outbox_event_id": outbox_id,
            "locale": locale,
        }

    @staticmethod
    def approve(conn: sqlite3.Connection, proposal_id: str, approver_ctx: AuthContext) -> Dict[str, Any]:
        ProposalEngine._enforce_decision_role(approver_ctx)

        # Fetch proposal
        p = conn.execute("SELECT * FROM proposals WHERE id=?", (proposal_id,)).fetchone()
        if not p:
            raise SecurityPolicyException(404, "Proposal not found")

        # Tenant isolation (super_admin may approve cross-shop proposals)
        if approver_ctx.role != "super_admin" and p["business_id"] != approver_ctx.business_id:
            raise SecurityPolicyException(403, "Access denied: Proposal belongs to another shop")

        # Expiry check
        if datetime.now(timezone.utc) > parse_iso(p["expires_at"]):
            conn.execute("UPDATE proposals SET status='expired' WHERE id=?", (proposal_id,))
            raise SecurityPolicyException(400, "Proposal has expired and cannot be approved")

        # Atomic concurrency lock: status must be 'pending_approval'
        resolved_ts = utc_now()
        cur = conn.cursor()
        cur.execute(
            "UPDATE proposals SET status='approved', resolved_at=?, resolved_by=? WHERE id=? AND status='pending_approval'",
            (resolved_ts, approver_ctx.user_id, proposal_id)
        )
        if cur.rowcount == 0:
            raise SecurityPolicyException(409, "Conflict: Proposal has already been resolved or processed concurrently")

        # Execute write through DatabaseWriteGateway
        payload = json.loads(p["payload_json"])
        execution_result = None
        sale_result = None
        if payload.get("action") == "record_ledger_entry":
            customer_id = payload.get("customer_id")
            customer_name = payload.get("customer_name")
            if not customer_id and customer_name:
                existing_cust = SharedAIBrain.find_customer_live(conn, p["business_id"], customer_name)
                if existing_cust:
                    customer_id = existing_cust["id"]
                    customer_name = existing_cust["name"]
                else:
                    ts = utc_now()
                    customer_id = "cst_" + str(uuid.uuid4())
                    conn.execute(
                        "INSERT INTO customers (id, business_id, name, phone, current_balance, created_at, updated_at) VALUES(?,?,?,?,?,?,?)",
                        (customer_id, p["business_id"], customer_name, None, 0.0, ts, ts),
                    )

            idempotency_key = payload.get("idempotency_key") or f"prop_{proposal_id}"
            execution_result = DatabaseWriteGateway.record_ledger_entry(
                conn=conn,
                business_id=p["business_id"],
                customer_id=customer_id,
                entry_type=payload["entry_type"],
                amount=payload["amount"],
                notes=payload.get("notes", "Approved via proposal"),
                actor_id=approver_ctx.user_id,
                idempotency_key=idempotency_key
            )

            if payload.get("record_sale"):
                sale_result = DatabaseWriteGateway.record_canonical_sale(
                    conn=conn,
                    business_id=p["business_id"],
                    total_amount=payload["amount"],
                    payment_mode=payload.get("payment_mode", "udhaar"),
                    actor_id=approver_ctx.user_id,
                    customer_id=customer_id,
                    customer_name=customer_name,
                    items=payload.get("sale_items") or [],
                    sale_date=payload.get("sale_date"),
                    source=payload.get("source", "voice"),
                    notes=payload.get("notes"),
                    idempotency_key=payload.get("sale_idempotency_key") or f"sale_prop_{proposal_id}",
                )

        conn.execute(
            "INSERT INTO audit_log VALUES(?,?,?,?,?,?,?,?)",
            (str(uuid.uuid4()), p["business_id"], approver_ctx.user_id, "proposal.approved", "proposal",
             proposal_id, json.dumps({"action_type": p["action_type"], "execution_result": execution_result}, ensure_ascii=False), resolved_ts)
        )
        outbox_id = _emit_outbox_event(
            conn,
            p["business_id"],
            "proposal.approved",
            {
                "proposal_id": proposal_id,
                "business_id": p["business_id"],
                "action_type": p["action_type"],
                "payload": payload,
                "resolved_by": approver_ctx.user_id,
                "resolved_at": resolved_ts,
                "execution_result": execution_result,
            },
        )

        resp: Dict[str, Any] = {
            "success": True,
            "proposal_id": proposal_id,
            "status": "approved",
            "outbox_event_id": outbox_id,
        }
        if execution_result is not None:
            resp["execution_result"] = execution_result
        if sale_result is not None:
            resp["sale_result"] = sale_result
        return resp

    @staticmethod
    def reject(conn: sqlite3.Connection, proposal_id: str, actor_ctx: AuthContext, reason: str = "User rejected") -> Dict[str, Any]:
        ProposalEngine._enforce_decision_role(actor_ctx)

        p = conn.execute("SELECT * FROM proposals WHERE id=?", (proposal_id,)).fetchone()
        if not p:
            raise SecurityPolicyException(404, "Proposal not found")

        if actor_ctx.role != "super_admin" and p["business_id"] != actor_ctx.business_id:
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
        outbox_id = _emit_outbox_event(
            conn,
            p["business_id"],
            "proposal.rejected",
            {
                "proposal_id": proposal_id,
                "business_id": p["business_id"],
                "action_type": p["action_type"],
                "payload": json.loads(p["payload_json"]),
                "resolved_by": actor_ctx.user_id,
                "resolved_at": ts,
                "reason": reason,
            },
        )
        return {"success": True, "proposal_id": proposal_id, "status": "rejected", "outbox_event_id": outbox_id}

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

class ProposalCreateIn(BaseModel):
    action_type: str = Field(min_length=1)
    payload: Dict[str, Any] = Field(default_factory=dict)
    shopId: Optional[str] = None
    expires_in_minutes: int = 60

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

    # 3. Proposals List (supports status filter and super_admin cross-shop view)
    @app.get("/api/v1/ai/proposals")
    def list_proposals(
        shopId: Optional[str] = None,
        status: Optional[str] = "pending_approval",
        authorization: Optional[str] = Header(default=None),
        x_verified_user_id: Optional[str] = Header(default=None),
        x_verified_shop_id: Optional[str] = Header(default=None),
        x_verified_role: Optional[str] = Header(default=None),
        x_proxy_signature: Optional[str] = Header(default=None),
    ):
        with get_conn() as conn:
            try:
                auth_ctx = verify_proxy_or_token(
                    conn, authorization, x_verified_user_id, x_verified_shop_id, x_verified_role, x_proxy_signature
                )
                params: List[Any] = []
                where_clauses: List[str] = []

                if auth_ctx.role == "super_admin" and (not shopId or shopId == "all"):
                    pass
                else:
                    target_shop = verify_shop_membership(conn, auth_ctx, shopId)
                    where_clauses.append("p.business_id=?")
                    params.append(target_shop)

                if status and status != "all":
                    where_clauses.append("p.status=?")
                    params.append(status)

                where_sql = (" WHERE " + " AND ".join(where_clauses)) if where_clauses else ""
                rows = conn.execute(
                    f"""SELECT p.*, b.name AS shop_name
                        FROM proposals p
                        LEFT JOIN businesses b ON b.id = p.business_id
                        {where_sql}
                        ORDER BY p.created_at DESC""",
                    params,
                ).fetchall()

                result = []
                for r in rows:
                    outbox_row = conn.execute(
                        """SELECT status, attempts, last_error, event_type
                           FROM outbox_events
                           WHERE business_id=? AND payload_json LIKE ?
                           ORDER BY created_at DESC LIMIT 1""",
                        (r["business_id"], f'%{r["id"]}%'),
                    ).fetchone()
                    result.append({
                        "id": r["id"],
                        "business_id": r["business_id"],
                        "shop_name": r["shop_name"] or r["business_id"],
                        "actor_id": r["actor_id"],
                        "action_type": r["action_type"],
                        "payload": json.loads(r["payload_json"]),
                        "status": r["status"],
                        "expires_at": r["expires_at"],
                        "created_at": r["created_at"],
                        "resolved_at": r["resolved_at"],
                        "resolved_by": r["resolved_by"],
                        "webhook_status": outbox_row["status"] if outbox_row else "pending",
                        "webhook_attempts": outbox_row["attempts"] if outbox_row else 0,
                        "webhook_last_error": outbox_row["last_error"] if outbox_row else None,
                    })
                return {"proposals": result}
            except SecurityPolicyException as spe:
                raise HTTPException(status_code=spe.code, detail=spe.message)

    # 3b. Create Proposal Endpoint (for agents & companion apps)
    @app.post("/api/v1/ai/proposals")
    def create_proposal(
        body: ProposalCreateIn,
        authorization: Optional[str] = Header(default=None),
        x_verified_user_id: Optional[str] = Header(default=None),
        x_verified_shop_id: Optional[str] = Header(default=None),
        x_verified_role: Optional[str] = Header(default=None),
        x_proxy_signature: Optional[str] = Header(default=None),
    ):
        with get_conn() as conn:
            try:
                auth_ctx = verify_proxy_or_token(
                    conn, authorization, x_verified_user_id, x_verified_shop_id, x_verified_role, x_proxy_signature
                )
                target_shop = verify_shop_membership(conn, auth_ctx, body.shopId)
                proposal = ProposalEngine.create(
                    conn=conn,
                    business_id=target_shop,
                    actor_id=auth_ctx.user_id,
                    action_type=body.action_type,
                    payload=body.payload,
                    expires_in_minutes=body.expires_in_minutes,
                )
                conn.commit()
                return {"success": True, "proposal": proposal}
            except SecurityPolicyException as spe:
                raise HTTPException(status_code=spe.code, detail=spe.message)

    # 4. Proposal Approval Endpoint
    @app.post("/api/v1/ai/proposals/{proposal_id}/approve")
    def approve_proposal(
        proposal_id: str,
        authorization: Optional[str] = Header(default=None),
        x_verified_user_id: Optional[str] = Header(default=None),
        x_verified_shop_id: Optional[str] = Header(default=None),
        x_verified_role: Optional[str] = Header(default=None),
        x_proxy_signature: Optional[str] = Header(default=None),
    ):
        with get_conn() as conn:
            try:
                auth_ctx = verify_proxy_or_token(
                    conn, authorization, x_verified_user_id, x_verified_shop_id, x_verified_role, x_proxy_signature
                )
                res = ProposalEngine.approve(conn, proposal_id, auth_ctx)
                conn.commit()
                return res
            except SecurityPolicyException as spe:
                raise HTTPException(status_code=spe.code, detail=spe.message)

    # 5. Proposal Rejection Endpoint
    @app.post("/api/v1/ai/proposals/{proposal_id}/reject")
    def reject_proposal(
        proposal_id: str,
        body: Optional[ProposalRejectIn] = None,
        authorization: Optional[str] = Header(default=None),
        x_verified_user_id: Optional[str] = Header(default=None),
        x_verified_shop_id: Optional[str] = Header(default=None),
        x_verified_role: Optional[str] = Header(default=None),
        x_proxy_signature: Optional[str] = Header(default=None),
    ):
        with get_conn() as conn:
            try:
                auth_ctx = verify_proxy_or_token(
                    conn, authorization, x_verified_user_id, x_verified_shop_id, x_verified_role, x_proxy_signature
                )
                reason = body.reason if body else "Rejected by user"
                res = ProposalEngine.reject(conn, proposal_id, auth_ctx, reason=reason)
                conn.commit()
                return res
            except SecurityPolicyException as spe:
                raise HTTPException(status_code=spe.code, detail=spe.message)
