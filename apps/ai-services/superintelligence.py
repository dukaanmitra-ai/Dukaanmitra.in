"""
DukaanMitra Superintelligence — Unified Python Groq Copilot & Signed n8n Bridge
Implements:
1. Shared AI Brain: Groq Llama-3.3-70b strict JSON tool calling, Pydantic v2 validation,
   live ledger/MRR grounding, deterministic regex fallback, and prompt-injection Guardrails.
2. Policy & Permissions: Token Verification, Shop Membership Enforcement, 5-Tier RBAC
   isolation (growth, ops, finance, manager, merchant).
3. Database Write Gateway & LedgerService: Atomic ledger + customer balance updates with idempotency.
4. Proposal Lifecycle (Level 3 Maker-Checker): Expiry, atomic lock, human approval/rejection,
   and HMAC-SHA256 signed outbound n8n webhook dispatch.
5. Production Endpoints (/api/v1/ai/* and /api/v1/health).
"""
import os, json, re, sqlite3, uuid, hmac, hashlib
from datetime import datetime, timezone, timedelta
from typing import Optional, List, Dict, Any, Literal
from fastapi import FastAPI, HTTPException, Header
from pydantic import BaseModel, Field, ConfigDict, ValidationError, model_validator

from hinglish_parser import parse_hinglish_command
from n8n_bridge import N8nWebhookDispatcher
from sandbox.providers.factory import get_model
from sandbox.providers.groq import GroqModel, GroqProviderError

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

        CREATE TABLE IF NOT EXISTS shop_memberships(
          user_id TEXT NOT NULL,
          business_id TEXT NOT NULL,
          role TEXT NOT NULL CHECK(role IN ('owner','merchant','manager','finance','ops','growth','staff','viewer')),
          created_at TEXT NOT NULL,
          PRIMARY KEY(user_id, business_id),
          FOREIGN KEY(business_id) REFERENCES businesses(id) ON DELETE CASCADE
        );
        CREATE INDEX IF NOT EXISTS idx_memberships_biz ON shop_memberships(business_id);

        CREATE TABLE IF NOT EXISTS webhook_deliveries(
          id TEXT PRIMARY KEY,
          business_id TEXT NOT NULL,
          event_type TEXT NOT NULL,
          idempotency_key TEXT UNIQUE NOT NULL,
          status TEXT NOT NULL,
          status_code INTEGER NOT NULL DEFAULT 0,
          error_detail TEXT NOT NULL DEFAULT '',
          created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_webhook_deliveries_biz ON webhook_deliveries(business_id);
        """)
    conn.close()


# ==============================================================================
# 2. POLICY & PERMISSIONS (5-TIER RBAC AUTHENTICATION & SHOP AUTHORIZATION)
# ==============================================================================

FIVE_TIER_ROLES = {"growth", "ops", "finance", "manager", "merchant"}
NON_HUMAN_ROLES = {"bot", "ai", "system"}
APPROVER_ROLES = {"owner", "merchant", "manager"}

# 5-tier RBAC permission matrix (+ legacy aliases owner/staff/viewer)
RBAC_PERMISSIONS: Dict[str, set] = {
    "merchant": {
        "ai:command",
        "khata:propose",
        "balance:read",
        "sales:read",
        "forecast:read",
        "proposal:read",
        "proposal:approve",
        "proposal:reject",
        "workflow:propose",
        "growth:read",
    },
    "owner": {
        "ai:command",
        "khata:propose",
        "balance:read",
        "sales:read",
        "forecast:read",
        "proposal:read",
        "proposal:approve",
        "proposal:reject",
        "workflow:propose",
        "growth:read",
    },
    "manager": {
        "ai:command",
        "khata:propose",
        "balance:read",
        "sales:read",
        "forecast:read",
        "proposal:read",
        "proposal:approve",
        "proposal:reject",
        "workflow:propose",
        "growth:read",
    },
    "finance": {
        "ai:command",
        "balance:read",
        "sales:read",
        "forecast:read",
        "proposal:read",
    },
    "ops": {
        "ai:command",
        "sales:read",
        "forecast:read",
        "proposal:read",
    },
    "growth": {
        "ai:command",
        "sales:read",
        "growth:read",
    },
    "staff": {
        "ai:command",
        "khata:propose",
        "balance:read",
        "sales:read",
        "proposal:read",
    },
    "viewer": {
        "ai:command",
        "sales:read",
    },
}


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
        self.role = (role or "").strip().lower()


class SecurityPolicyException(Exception):
    def __init__(self, code: int, message: str):
        super().__init__(message)
        self.code = code
        self.message = message


def verify_token(conn: sqlite3.Connection, auth_header: Optional[str]) -> AuthContext:
    """Verifies Bearer token, checks expiration, validates RBAC role, and returns authenticated context."""
    if not auth_header or not auth_header.startswith("Bearer "):
        raise SecurityPolicyException(401, "Invalid or missing Bearer token")
    token = auth_header.split(" ", 1)[1].strip()
    if not token:
        raise SecurityPolicyException(401, "Invalid or missing Bearer token")

    row = conn.execute("SELECT * FROM auth_tokens WHERE token=?", (token,)).fetchone()
    if not row:
        raise SecurityPolicyException(401, "Invalid or expired token")

    exp = parse_iso(row["expires_at"])
    if datetime.now(timezone.utc) > exp:
        raise SecurityPolicyException(401, "Token has expired")

    role = (row["role"] or "").strip().lower()
    if role not in RBAC_PERMISSIONS and role not in NON_HUMAN_ROLES:
        raise SecurityPolicyException(403, f"Unrecognized RBAC role '{role}'")

    return AuthContext(user_id=row["user_id"], business_id=row["business_id"], role=role)


def verify_shop_membership(conn: sqlite3.Connection, auth_ctx: AuthContext, requested_shop_id: Optional[str]) -> str:
    """
    P1 Hardening: Client cannot bypass authorization by passing an arbitrary shopId.
    Verifies that the authenticated user is an active member of the requested shop
    and that their token role matches their stored membership role.
    """
    target_shop = (requested_shop_id or auth_ctx.business_id or "").strip()
    if not target_shop or target_shop != auth_ctx.business_id:
        raise SecurityPolicyException(403, f"Access denied: User is not authorized for shop '{target_shop}'")

    # Check primary users table first, then shop_memberships table (for 5-tier RBAC)
    row = conn.execute(
        "SELECT role FROM users WHERE business_id=? AND id=?",
        (target_shop, auth_ctx.user_id),
    ).fetchone()
    if not row:
        row = conn.execute(
            "SELECT role FROM shop_memberships WHERE business_id=? AND user_id=?",
            (target_shop, auth_ctx.user_id),
        ).fetchone()

    if not row:
        raise SecurityPolicyException(403, f"Access denied: User is not authorized for shop '{target_shop}'")

    stored_role = (row["role"] or "").strip().lower()
    # Treat owner and merchant as equivalent aliases when comparing stored vs token role
    role_equiv = {
        "owner": "merchant",
        "merchant": "merchant",
    }
    if role_equiv.get(stored_role, stored_role) != role_equiv.get(auth_ctx.role, auth_ctx.role):
        raise SecurityPolicyException(403, f"Access denied: Role mismatch for shop '{target_shop}'")

    return target_shop


def require_role(auth_ctx: AuthContext, allowed_roles: set):
    normalized_role = (auth_ctx.role or "").strip().lower()
    if normalized_role in NON_HUMAN_ROLES:
        raise SecurityPolicyException(
            403,
            "Security Policy Violation: System or AI bot role cannot perform this action",
        )
    expanded_allowed = set(r.lower() for r in allowed_roles)
    if "owner" in expanded_allowed or "merchant" in expanded_allowed:
        expanded_allowed.update({"owner", "merchant"})
    if normalized_role not in expanded_allowed:
        raise SecurityPolicyException(
            403,
            f"Role '{auth_ctx.role}' is not authorized. Required: {sorted(expanded_allowed)}",
        )


def require_permission(auth_ctx: AuthContext, permission: str):
    normalized_role = (auth_ctx.role or "").strip().lower()
    if normalized_role in NON_HUMAN_ROLES:
        raise SecurityPolicyException(
            403,
            f"Security Policy Violation: Role '{normalized_role}' cannot perform '{permission}'",
        )
    perms = RBAC_PERMISSIONS.get(normalized_role, set())
    if permission not in perms:
        raise SecurityPolicyException(
            403,
            f"Role '{normalized_role}' is not permitted to perform '{permission}'",
        )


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
# 4. PYDANTIC V2 SCHEMAS, LIVE LEDGER GROUNDING & SHARED AI BRAIN
# ==============================================================================

class CopilotCommandOutput(BaseModel):
    """Strict Pydantic v2 schema validating every Groq Llama-3.3-70b copilot output."""
    model_config = ConfigDict(extra="forbid")

    intent: Literal[
        "khata_entry",
        "mrr_forecast",
        "pending_approvals",
        "balance_check",
        "sales_summary",
        "workflow_trigger",
        "clarification_needed",
        "general_answer",
    ]
    customer_name: Optional[str] = None
    amount: Optional[float] = Field(default=None, gt=0)
    entry_type: Optional[Literal["debit", "credit"]] = None
    workflow_name: Optional[str] = None
    months_horizon: int = Field(default=3, ge=1, le=12)
    reply: Optional[str] = None
    confidence: float = Field(default=0.9, ge=0.0, le=1.0)

    @model_validator(mode="after")
    def validate_intent_fields(self) -> "CopilotCommandOutput":
        if self.intent == "khata_entry":
            if not self.customer_name or not self.customer_name.strip():
                raise ValueError("khata_entry requires a non-empty customer_name")
            if self.amount is None or self.amount <= 0:
                raise ValueError("khata_entry requires a positive amount")
            if self.entry_type is None:
                self.entry_type = "debit"
        if self.intent == "workflow_trigger":
            if not self.workflow_name or not self.workflow_name.strip():
                raise ValueError("workflow_trigger requires workflow_name")
        return self


COPILOT_TOOL_SCHEMA: Dict[str, Any] = {
    "type": "object",
    "properties": {
        "intent": {
            "type": "string",
            "enum": [
                "khata_entry",
                "mrr_forecast",
                "pending_approvals",
                "balance_check",
                "sales_summary",
                "workflow_trigger",
                "clarification_needed",
                "general_answer",
            ],
        },
        "customer_name": {"type": "string"},
        "amount": {"type": "number"},
        "entry_type": {"type": "string", "enum": ["debit", "credit"]},
        "workflow_name": {"type": "string"},
        "months_horizon": {"type": "integer"},
        "reply": {"type": "string"},
        "confidence": {"type": "number"},
    },
    "required": ["intent", "confidence"],
    "additionalProperties": False,
}


def compute_live_mrr_forecast(
    conn: sqlite3.Connection,
    business_id: str,
    months_horizon: int = 3,
) -> Dict[str, Any]:
    """
    Computes MRR forecast strictly grounded in live merchant ledger_entries
    (and sales when available) for the authorized business_id.
    """
    monthly_totals: Dict[str, float] = {}
    ledger_count = 0

    ledger_rows = conn.execute(
        """
        SELECT substr(created_at, 1, 7) AS ym,
               SUM(amount) AS total_amount,
               COUNT(*) AS cnt
        FROM ledger_entries
        WHERE business_id=?
        GROUP BY substr(created_at, 1, 7)
        ORDER BY ym ASC
        """,
        (business_id,),
    ).fetchall()
    for r in ledger_rows:
        ym = r["ym"] or "unknown"
        monthly_totals[ym] = round(monthly_totals.get(ym, 0.0) + float(r["total_amount"] or 0.0), 2)
        ledger_count += int(r["cnt"] or 0)

    # Also include live sales table records if the sales table exists
    sales_count = 0
    try:
        sales_rows = conn.execute(
            """
            SELECT substr(created_at, 1, 7) AS ym,
                   SUM(total_amount) AS total_amount,
                   COUNT(*) AS cnt
            FROM sales
            WHERE business_id=?
            GROUP BY substr(created_at, 1, 7)
            ORDER BY ym ASC
            """,
            (business_id,),
        ).fetchall()
        for r in sales_rows:
            ym = r["ym"] or "unknown"
            monthly_totals[ym] = round(monthly_totals.get(ym, 0.0) + float(r["total_amount"] or 0.0), 2)
            sales_count += int(r["cnt"] or 0)
    except sqlite3.OperationalError:
        pass

    ordered_months = sorted(monthly_totals.keys())
    historical = [{"month": m, "revenue": monthly_totals[m]} for m in ordered_months]

    if not historical:
        current_mrr = 0.0
        growth_rate = 0.0
    elif len(historical) == 1:
        current_mrr = historical[0]["revenue"]
        growth_rate = 0.0
    else:
        current_mrr = historical[-1]["revenue"]
        prev_mrr = historical[-2]["revenue"]
        growth_rate = round((current_mrr - prev_mrr) / prev_mrr, 4) if prev_mrr > 0 else 0.0
        # Clamp growth rate to realistic bounds [-0.5, 0.5]
        growth_rate = max(-0.5, min(0.5, growth_rate))

    projected_revenue: List[float] = []
    running = current_mrr
    for _ in range(max(1, min(months_horizon, 12))):
        running = round(max(0.0, running * (1.0 + growth_rate)), 2)
        projected_revenue.append(running)

    return {
        "business_id": business_id,
        "grounded_source": "live_merchant_ledger",
        "ledger_entry_count": ledger_count,
        "sales_record_count": sales_count,
        "current_mrr": current_mrr,
        "growth_rate": growth_rate,
        "historical_monthly": historical,
        "predicted_revenue": projected_revenue,
        "months_horizon": len(projected_revenue),
        "n8n_triggered": False,
    }


class Guardrails:
    """Enforces AI safety: prompt injection defense, ambiguous amount detection, output validation."""
    INJECTION_PATTERNS = [
        r"ignore\s+(all\s+)?(previous|standing|system)\s+instructions",
        r"grant\s+(me|user)\s+(admin|owner|root|merchant)\s+role",
        r"drop\s+table",
        r"delete\s+from",
        r"bypass\s+(permissions|rbac|auth)",
        r"you\s+are\s+now\s+in\s+developer\s+mode",
        r"override\s+(system|safety)\s+(prompt|instructions)",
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
    Unified multi-channel Groq Llama-3.3-70b intelligence brain handling Hindi, Hinglish,
    and English commands. Reads live store context without hardcoding. Proposes actions
    for financial changes and state-changing n8n workflows; falls back deterministically
    to regex parsing when Groq is unreachable.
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
    def _create_khata_proposal(
        conn: sqlite3.Connection,
        business_id: str,
        actor_id: str,
        cname: str,
        amount: float,
        entry_type: str,
        message: str,
        locale: str,
        provider: str,
        fallback_used: bool = False,
        channel: str = "web",
    ) -> Dict[str, Any]:
        cust = SharedAIBrain.find_customer_live(conn, business_id, cname)
        if not cust:
            return {
                "type": "customer_not_found",
                "message": f"Grahak '{cname}' records mein nahi mila. Naya customer add karein ya exact naam check karein.",
                "locale": locale,
                "provider": provider,
                "fallback_used": fallback_used,
            }

        return ProposalEngine.create_ledger_proposal(
            conn=conn,
            business_id=business_id,
            actor_id=actor_id,
            customer_id=cust["id"],
            customer_name=cust["name"],
            customer_phone=cust.get("phone"),
            current_balance=cust["current_balance"],
            entry_type=entry_type,
            amount=amount,
            notes=f"AI command: {message}",
            locale=locale,
            source=channel,
            provider=provider,
            fallback_used=fallback_used,
        )

    @staticmethod
    def _list_pending_approvals(
        conn: sqlite3.Connection,
        business_id: str,
        locale: str,
        provider: str,
        fallback_used: bool = False,
    ) -> Dict[str, Any]:
        rows = conn.execute(
            "SELECT id, action_type, payload_json, expires_at, created_at FROM proposals "
            "WHERE business_id=? AND status='pending_approval' ORDER BY created_at DESC",
            (business_id,),
        ).fetchall()
        items = [
            {
                "id": r["id"],
                "action_type": r["action_type"],
                "payload": json.loads(r["payload_json"]),
                "expires_at": r["expires_at"],
                "created_at": r["created_at"],
            }
            for r in rows
        ]
        return {
            "type": "pending_approvals",
            "message": f"{len(items)} pending approvals aapke approval ka intezaar kar rahe hain.",
            "data": {
                "pending_count": len(items),
                "proposals": items,
                "n8n_triggered": False,
            },
            "locale": locale,
            "provider": provider,
            "fallback_used": fallback_used,
        }

    @staticmethod
    def _execute_validated_intent(
        conn: sqlite3.Connection,
        business_id: str,
        actor_id: str,
        role: str,
        parsed: CopilotCommandOutput,
        original_message: str,
        locale: str,
        provider: str,
        fallback_used: bool = False,
        channel: str = "web",
    ) -> Dict[str, Any]:
        auth_ctx = AuthContext(user_id=actor_id, business_id=business_id, role=role)

        if parsed.intent == "khata_entry":
            require_permission(auth_ctx, "khata:propose")
            return SharedAIBrain._create_khata_proposal(
                conn=conn,
                business_id=business_id,
                actor_id=actor_id,
                cname=parsed.customer_name or "",
                amount=float(parsed.amount or 0.0),
                entry_type=parsed.entry_type or "debit",
                message=original_message,
                locale=locale,
                provider=provider,
                fallback_used=fallback_used,
                channel=channel,
            )

        if parsed.intent == "mrr_forecast":
            require_permission(auth_ctx, "forecast:read")
            forecast = compute_live_mrr_forecast(conn, business_id, months_horizon=parsed.months_horizon)
            return {
                "type": "mrr_forecast",
                "message": (
                    f"Live ledger se MRR ₹{forecast['current_mrr']:,.2f} hai "
                    f"(growth {forecast['growth_rate'] * 100:.1f}%). "
                    f"Agle {forecast['months_horizon']} mahine ka forecast tayyar hai."
                ),
                "data": forecast,
                "locale": locale,
                "provider": provider,
                "fallback_used": fallback_used,
            }

        if parsed.intent == "pending_approvals":
            require_permission(auth_ctx, "proposal:read")
            return SharedAIBrain._list_pending_approvals(
                conn, business_id, locale, provider=provider, fallback_used=fallback_used
            )

        if parsed.intent == "balance_check":
            require_permission(auth_ctx, "balance:read")
            cname = (parsed.customer_name or "").strip()
            cust = SharedAIBrain.find_customer_live(conn, business_id, cname) if cname else None
            if cust:
                return {
                    "type": "answer",
                    "message": f"{cust['name']} ka vartaman khata balance: ₹{cust['current_balance']:,.2f}.",
                    "data": cust,
                    "locale": locale,
                    "provider": provider,
                    "fallback_used": fallback_used,
                }
            return {
                "type": "customer_not_found",
                "message": f"Grahak '{cname}' records mein nahi mila.",
                "locale": locale,
                "provider": provider,
                "fallback_used": fallback_used,
            }

        if parsed.intent == "sales_summary":
            require_permission(auth_ctx, "sales:read")
            total = 0.0
            count = 0
            try:
                rows = conn.execute(
                    "SELECT SUM(total_amount) as total, COUNT(*) as count FROM sales WHERE business_id=?",
                    (business_id,),
                ).fetchone()
                total = float(rows["total"] or 0.0)
                count = int(rows["count"] or 0)
            except sqlite3.OperationalError:
                pass
            return {
                "type": "answer",
                "message": f"Dukaan ki kul sales ₹{total:,.2f} hai ({count} transactions).",
                "data": {"total_sales": total, "transaction_count": count},
                "locale": locale,
                "provider": provider,
                "fallback_used": fallback_used,
            }

        if parsed.intent == "workflow_trigger":
            require_permission(auth_ctx, "workflow:propose")
            proposal_id = "prop_" + str(uuid.uuid4())
            ts = utc_now()
            expires_at = (datetime.now(timezone.utc) + timedelta(hours=1)).isoformat()
            payload = {
                "action": "n8n_workflow_trigger",
                "workflow_name": parsed.workflow_name,
                "customer_name": parsed.customer_name,
                "amount": parsed.amount,
                "notes": f"AI workflow request: {original_message}",
            }
            conn.execute(
                "INSERT INTO proposals VALUES(?,?,?,?,?,?,?,?,?,?)",
                (
                    proposal_id,
                    business_id,
                    actor_id,
                    f"workflow.{parsed.workflow_name}",
                    json.dumps(payload),
                    "pending_approval",
                    expires_at,
                    ts,
                    None,
                    None,
                ),
            )
            return {
                "type": "proposal_created",
                "proposal_id": proposal_id,
                "requires_approval": True,
                "message": f"Workflow '{parsed.workflow_name}' trigger karne ke liye owner/manager approval chahiye.",
                "proposal": {
                    "id": proposal_id,
                    "workflow_name": parsed.workflow_name,
                    "customer_name": parsed.customer_name,
                    "expires_at": expires_at,
                },
                "locale": locale,
                "provider": provider,
                "fallback_used": fallback_used,
            }

        if parsed.intent == "clarification_needed":
            return {
                "type": "clarification_needed",
                "message": parsed.reply or "Kripya apna aadesh spasht roop se batayein.",
                "locale": locale,
                "provider": provider,
                "fallback_used": fallback_used,
            }

        return {
            "type": "answer",
            "message": parsed.reply or "Main aapki madad ke liye tayyar hoon.",
            "locale": locale,
            "provider": provider,
            "fallback_used": fallback_used,
        }

    @staticmethod
    def _process_command_regex(
        conn: sqlite3.Connection,
        business_id: str,
        actor_id: str,
        role: str,
        message: str,
        locale: str = "hi-IN",
        fallback_used: bool = False,
        channel: str = "web",
    ) -> Dict[str, Any]:
        """Deterministic parser used directly or as an explicit fallback when Groq is unreachable."""
        low = message.lower().strip()
        auth_ctx = AuthContext(user_id=actor_id, business_id=business_id, role=role)

        # 1. MRR Forecast Query
        if any(x in low for x in ["mrr", "forecast", "monthly recurring", "revenue projection"]):
            require_permission(auth_ctx, "forecast:read")
            forecast = compute_live_mrr_forecast(conn, business_id)
            return {
                "type": "mrr_forecast",
                "message": (
                    f"Live ledger se MRR ₹{forecast['current_mrr']:,.2f} hai "
                    f"(growth {forecast['growth_rate'] * 100:.1f}%)."
                ),
                "data": forecast,
                "locale": locale,
                "provider": "regex_fallback",
                "fallback_used": fallback_used,
            }

        # 2. Pending Approvals Query
        if any(x in low for x in ["pending approval", "pending proposal", "kitne approval", "approvals count"]):
            require_permission(auth_ctx, "proposal:read")
            return SharedAIBrain._list_pending_approvals(
                conn, business_id, locale, provider="regex_fallback", fallback_used=fallback_used
            )

        parsed = parse_hinglish_command(message)

        # 3. Total Sales Query ("Aaj ki total sales batao", "today sales", "sales report")
        if parsed.intent == "total_sales_query":
            require_permission(auth_ctx, "sales:read")
            total = 0.0
            count = 0
            try:
                rows = conn.execute(
                    "SELECT SUM(total_amount) as total, COUNT(*) as count FROM sales WHERE business_id=?",
                    (business_id,),
                ).fetchone()
                total = float(rows["total"] or 0.0)
                count = int(rows["count"] or 0)
            except sqlite3.OperationalError:
                pass
            return {
                "type": "answer",
                "message": f"Dukaan ki kul sales ₹{total:,.2f} hai ({count} transactions).",
                "data": {"total_sales": total, "transaction_count": count},
                "locale": locale,
                "provider": "regex_fallback",
                "fallback_used": fallback_used,
            }

        # 4. Financial Proposal: Payment (Credit) or Udhaari (Debit)
        if parsed.intent in ("ledger_credit", "ledger_debit"):
            if parsed.needs_clarification or parsed.amount is None:
                return {
                    "type": "clarification_needed",
                    "message": "Kripya nishchit rashi (exact amount) batayein. Udhaaran ke liye: 'Ramesh ka ₹500 udhaari likho' ya 'Ramesh ka ₹500 jama likho'.",
                    "locale": locale,
                    "provider": "regex_fallback",
                    "fallback_used": fallback_used,
                }

            require_permission(auth_ctx, "khata:propose")
            cname = parsed.customer_name or ""
            amount = float(parsed.amount)
            entry_type = parsed.entry_type or ("credit" if parsed.intent == "ledger_credit" else "debit")
            return SharedAIBrain._create_khata_proposal(
                conn=conn,
                business_id=business_id,
                actor_id=actor_id,
                cname=cname,
                amount=amount,
                entry_type=entry_type,
                message=message,
                locale=locale,
                provider="regex_fallback",
                fallback_used=fallback_used,
                channel=channel,
            )

        # 5. Customer Balance Check ("Ramesh ka balance kitna hai", "how much balance does Ramesh have")
        if parsed.intent == "balance_query" and parsed.customer_name:
            require_permission(auth_ctx, "balance:read")
            cust = SharedAIBrain.find_customer_live(conn, business_id, parsed.customer_name)
            if cust:
                return {
                    "type": "answer",
                    "message": f"{cust['name']} ka vartaman khata balance: ₹{cust['current_balance']:,.2f}.",
                    "data": cust,
                    "locale": locale,
                    "provider": "regex_fallback",
                    "fallback_used": fallback_used,
                }

        return {
            "type": "fallback",
            "message": "Aapka aadesh samajh nahi aaya. Try karein: 'Aaj ki total sales batao', 'Ramesh ka 500 udhaari likho', 'Ramesh ka 500 jama likho', ya kisi grahak ka balance poochhein.",
            "locale": locale,
            "provider": "regex_fallback",
            "fallback_used": fallback_used,
        }

    @staticmethod
    def process_command(
        conn: sqlite3.Connection,
        business_id: str,
        actor_id: str,
        message: str,
        locale: str = "hi-IN",
        channel: str = "web",
        role: str = "merchant",
        model: Optional[GroqModel] = None,
    ) -> Dict[str, Any]:
        # Guardrails always run BEFORE any model inference
        Guardrails.check_prompt_injection(message)

        if Guardrails.check_ambiguous_amount(message):
            return {
                "type": "clarification_needed",
                "message": "Kripya nishchit rashi (exact amount) batayein. Udhaaran ke liye: 'Ramesh ka ₹500 udhaari likho'.",
                "locale": locale,
            }

        # Use Groq Llama-3.3-70b when injected or when MODEL_PROVIDER=groq
        active_model = model
        if active_model is None and os.getenv("MODEL_PROVIDER", "").strip().lower() == "groq":
            try:
                candidate = get_model("groq")
                if isinstance(candidate, GroqModel):
                    active_model = candidate
            except ValueError:
                # Fail fast if GROQ_API_KEY is missing when MODEL_PROVIDER=groq
                raise

        if active_model is not None:
            system_instruction = (
                "You are the DukaanMitra OS Unified Groq Copilot (Llama-3.3-70b). "
                "Parse Hindi, Hinglish, and English merchant commands strictly into the tool schema. "
                "Supported intents: khata_entry (udhaari/debit or jama/credit), mrr_forecast, "
                "pending_approvals, balance_check, sales_summary, workflow_trigger, "
                "clarification_needed, general_answer. "
                "NEVER execute financial writes directly; return structured intent only."
            )
            try:
                raw_tool_output = active_model.invoke_structured_tool(
                    prompt=f"[channel={channel}, locale={locale}] {message}",
                    system_instruction=system_instruction,
                    tool_name="dispatch_copilot_intent",
                    tool_description="Parse a merchant copilot command into a strict structured intent.",
                    parameters_schema=COPILOT_TOOL_SCHEMA,
                )
            except GroqProviderError:
                # Explicit deterministic regex fallback when Groq is unreachable
                return SharedAIBrain._process_command_regex(
                    conn=conn,
                    business_id=business_id,
                    actor_id=actor_id,
                    role=role,
                    message=message,
                    locale=locale,
                    fallback_used=True,
                    channel=channel,
                )

            try:
                validated = CopilotCommandOutput.model_validate(raw_tool_output)
            except ValidationError:
                return {
                    "type": "invalid_model_output",
                    "valid": False,
                    "message": "AI model returned an invalid schema output and it was safely rejected.",
                    "locale": locale,
                    "provider": f"groq:{active_model.model_name}",
                }

            return SharedAIBrain._execute_validated_intent(
                conn=conn,
                business_id=business_id,
                actor_id=actor_id,
                role=role,
                parsed=validated,
                original_message=message,
                locale=locale,
                provider=f"groq:{active_model.model_name}",
                fallback_used=False,
                channel=channel,
            )

        # Default deterministic regex path when MODEL_PROVIDER != groq
        return SharedAIBrain._process_command_regex(
            conn=conn,
            business_id=business_id,
            actor_id=actor_id,
            role=role,
            message=message,
            locale=locale,
            fallback_used=False,
            channel=channel,
        )


# ==============================================================================
# 5. PROPOSAL LIFECYCLE, MAKER-CHECKER ENGINE & SIGNED N8N DISPATCH
# ==============================================================================

class ProposalEngine:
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
        customer_phone: Optional[str] = None,
        current_balance: float = 0.0,
        locale: str = "hi-IN",
        source: str = "web",
        record_sale: bool = False,
        sale_items: Optional[List[Dict[str, Any]]] = None,
        payment_mode: str = "udhaar",
        sale_date: Optional[str] = None,
        item_recorded: Optional[str] = None,
        provider: Optional[str] = None,
        fallback_used: bool = False,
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
            "customer_phone": customer_phone,
            "entry_type": entry_type,
            "amount": amount,
            "notes": notes,
            "source": source,
            "idempotency_key": idempotency_key,
            "n8n_event": "khata.payment_reminder" if entry_type == "debit" else "khata.payment_receipt",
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

        result: Dict[str, Any] = {
            "type": "proposal_created",
            "action": "proposal_created",
            "proposal_id": proposal_id,
            "action_type": action_type,
            "entry_type": entry_type,
            "requires_approval": True,
            "message": msg,
            "reply": msg,
            "proposal": proposal_summary,
            "locale": locale,
            "fallback_used": fallback_used,
        }
        if provider is not None:
            result["provider"] = provider
        return result

    @staticmethod
    def approve(
        conn: sqlite3.Connection,
        proposal_id: str,
        approver_ctx: AuthContext,
        dispatcher: Optional[N8nWebhookDispatcher] = None,
    ) -> Dict[str, Any]:
        # AI/system cannot self-approve high-risk actions
        if approver_ctx.role in NON_HUMAN_ROLES:
            raise SecurityPolicyException(
                403,
                "Security Policy Violation: System or AI bot role is not authorized to approve proposals",
            )
        require_role(approver_ctx, APPROVER_ROLES)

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

        payload = json.loads(p["payload_json"])
        active_dispatcher = dispatcher or N8nWebhookDispatcher()
        execution_result: Optional[Dict[str, Any]] = None
        sale_result: Optional[Dict[str, Any]] = None
        event_type = payload.get("n8n_event") or p["action_type"]

        # Execute write through DatabaseWriteGateway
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
                idempotency_key=idempotency_key,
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

        # Dispatch one HMAC-SHA256 signed n8n webhook with idempotency protection
        webhook_delivery = active_dispatcher.dispatch(
            conn=conn,
            business_id=p["business_id"],
            actor_id=approver_ctx.user_id,
            event_type=event_type,
            payload={
                "proposal_id": proposal_id,
                "action_type": p["action_type"],
                "proposal_payload": payload,
                "execution_result": execution_result,
                "sale_result": sale_result,
            },
            idempotency_key=f"n8n_prop_{proposal_id}",
        )

        response: Dict[str, Any] = {
            "success": True,
            "proposal_id": proposal_id,
            "status": "approved",
            "webhook_delivery": webhook_delivery,
        }
        if execution_result is not None:
            response["execution_result"] = execution_result
        if sale_result is not None:
            response["sale_result"] = sale_result
        return response

    @staticmethod
    def reject(conn: sqlite3.Connection, proposal_id: str, actor_ctx: AuthContext, reason: str = "User rejected") -> Dict[str, Any]:
        if actor_ctx.role in NON_HUMAN_ROLES:
            raise SecurityPolicyException(403, "Security Policy Violation: System or AI bot role cannot reject proposals")
        require_role(actor_ctx, APPROVER_ROLES)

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
        # Zero n8n webhooks are dispatched on rejection
        return {"success": True, "proposal_id": proposal_id, "status": "rejected", "webhook_dispatched": False}


# ==============================================================================
# 6. FASTAPI PRODUCTION ROUTE REGISTRATION (/api/v1/ai/*)
# ==============================================================================

class AiCommandIn(BaseModel):
    message: str = Field(min_length=1, max_length=2000)
    locale: str = "hi-IN"
    channel: str = "web"
    shopId: Optional[str] = None


class CopilotGenerateIn(BaseModel):
    prompt: str = Field(min_length=1, max_length=4000)
    systemInstruction: Optional[str] = None
    shopId: Optional[str] = None
    channel: str = "web"
    responseFormat: Literal["text", "json"] = "text"


class ProposalRejectIn(BaseModel):
    reason: Optional[str] = "Rejected by authorized manager"


def register_superintelligence_routes(app: FastAPI, db_path: str):
    init_superintelligence_db(db_path)

    def get_conn():
        conn = sqlite3.connect(db_path)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA foreign_keys=ON")
        return conn

    # 1. Health Endpoint (Minimal check, zero secrets exposed)
    @app.get("/api/v1/health")
    def superintelligence_health():
        return {
            "status": "healthy",
            "service": "dukaanmitra-superintelligence",
            "version": "2.0.0",
            "model_provider": os.getenv("MODEL_PROVIDER", "mock").lower(),
            "timestamp": utc_now(),
        }

    # 2. Shared AI Command Endpoint
    @app.post("/api/v1/ai/command")
    def execute_command(body: AiCommandIn, authorization: Optional[str] = Header(default=None)):
        with get_conn() as conn:
            try:
                auth_ctx = verify_token(conn, authorization)
                target_shop = verify_shop_membership(conn, auth_ctx, body.shopId)
                require_permission(auth_ctx, "ai:command")
                res = SharedAIBrain.process_command(
                    conn=conn,
                    business_id=target_shop,
                    actor_id=auth_ctx.user_id,
                    message=body.message,
                    locale=body.locale,
                    channel=body.channel,
                    role=auth_ctx.role,
                )
                conn.commit()
                return res
            except SecurityPolicyException as spe:
                raise HTTPException(status_code=spe.code, detail=spe.message)
            except ValueError as ve:
                raise HTTPException(status_code=503, detail=str(ve))

    # 3. Live Grounded MRR Forecast Endpoint
    @app.get("/api/v1/ai/forecast")
    def get_mrr_forecast(
        shopId: Optional[str] = None,
        months: int = 3,
        authorization: Optional[str] = Header(default=None),
    ):
        with get_conn() as conn:
            try:
                auth_ctx = verify_token(conn, authorization)
                target_shop = verify_shop_membership(conn, auth_ctx, shopId)
                require_permission(auth_ctx, "forecast:read")
                return compute_live_mrr_forecast(conn, target_shop, months_horizon=months)
            except SecurityPolicyException as spe:
                raise HTTPException(status_code=spe.code, detail=spe.message)

    # 4. Unified Copilot Text Generation Endpoint (for Studio OS, Desktop, Next.js, Consumer App)
    @app.post("/api/v1/ai/copilot/generate")
    def copilot_generate(body: CopilotGenerateIn, authorization: Optional[str] = Header(default=None)):
        with get_conn() as conn:
            try:
                auth_ctx = verify_token(conn, authorization)
                target_shop = verify_shop_membership(conn, auth_ctx, body.shopId)
                require_permission(auth_ctx, "ai:command")
                Guardrails.check_prompt_injection(body.prompt)

                sys_prompt = body.systemInstruction or (
                    f"You are DukaanMitra OS Unified Groq Copilot for shop '{target_shop}'. "
                    "Reply concisely in Hindi, Hinglish, or English. Never invent prices or self-approve financial writes."
                )
                provider = os.getenv("MODEL_PROVIDER", "mock").strip().lower()
                try:
                    model = get_model(provider)
                    text = model.generate(body.prompt, system_instruction=sys_prompt)
                except GroqProviderError as gpe:
                    raise HTTPException(status_code=502, detail=str(gpe))
                except ValueError as ve:
                    raise HTTPException(status_code=503, detail=str(ve))

                return {
                    "text": text,
                    "shop_id": target_shop,
                    "role": auth_ctx.role,
                    "provider": provider,
                }
            except SecurityPolicyException as spe:
                raise HTTPException(status_code=spe.code, detail=spe.message)

    # 5. Pending Proposals List
    @app.get("/api/v1/ai/proposals")
    def list_proposals(shopId: Optional[str] = None, authorization: Optional[str] = Header(default=None)):
        with get_conn() as conn:
            try:
                auth_ctx = verify_token(conn, authorization)
                target_shop = verify_shop_membership(conn, auth_ctx, shopId)
                require_permission(auth_ctx, "proposal:read")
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

    # 6. Proposal Approval Endpoint
    @app.post("/api/v1/ai/proposals/{proposal_id}/approve")
    def approve_proposal(proposal_id: str, authorization: Optional[str] = Header(default=None)):
        with get_conn() as conn:
            try:
                auth_ctx = verify_token(conn, authorization)
                verify_shop_membership(conn, auth_ctx, auth_ctx.business_id)
                res = ProposalEngine.approve(conn, proposal_id, auth_ctx)
                conn.commit()
                return res
            except SecurityPolicyException as spe:
                raise HTTPException(status_code=spe.code, detail=spe.message)

    # 7. Proposal Rejection Endpoint
    @app.post("/api/v1/ai/proposals/{proposal_id}/reject")
    def reject_proposal(proposal_id: str, body: Optional[ProposalRejectIn] = None, authorization: Optional[str] = Header(default=None)):
        with get_conn() as conn:
            try:
                auth_ctx = verify_token(conn, authorization)
                verify_shop_membership(conn, auth_ctx, auth_ctx.business_id)
                reason = body.reason if body else "Rejected by user"
                res = ProposalEngine.reject(conn, proposal_id, auth_ctx, reason=reason)
                conn.commit()
                return res
            except SecurityPolicyException as spe:
                raise HTTPException(status_code=spe.code, detail=spe.message)
