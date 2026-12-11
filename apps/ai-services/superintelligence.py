"""
DukaanMitra Superintelligence � Shared AI Brain & Secure Business Backend
Implements:
1. Shared AI Brain: Intent Detection, Context Loading, Multilingual Parsing (Hindi, Hinglish, English), Guardrails.
2. Policy & Permissions: Token Verification, Shop Membership Enforcement, Role Restrictions.
3. Database Write Gateway & LedgerService: Atomic ledger + customer balance updates with idempotency.
4. Proposal Lifecycle (Level 3 Maker-Checker): Expiry, atomic lock, approval/rejection.
5. Production Endpoints (/api/v1/ai/* and /api/v1/health).
"""
import os, json, re, sqlite3, uuid, hmac, hashlib, urllib.request, urllib.error
from datetime import datetime, timezone, timedelta
from typing import Optional, List, Dict, Any, Callable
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

        CREATE TABLE IF NOT EXISTS mrr_daily_snapshots(
          id TEXT PRIMARY KEY,
          business_id TEXT NOT NULL,
          snapshot_date TEXT NOT NULL,
          mrr REAL NOT NULL DEFAULT 0.0,
          active_plan_count INTEGER NOT NULL DEFAULT 0,
          plan_tier TEXT NOT NULL DEFAULT 'free',
          reconciled_ledger_total REAL NOT NULL DEFAULT 0.0,
          reconciled_sales_total REAL NOT NULL DEFAULT 0.0,
          reconciliation_status TEXT NOT NULL DEFAULT 'reconciled',
          created_at TEXT NOT NULL,
          UNIQUE(business_id, snapshot_date),
          FOREIGN KEY(business_id) REFERENCES businesses(id)
        );
        CREATE INDEX IF NOT EXISTS idx_mrr_snapshots_biz_date ON mrr_daily_snapshots(business_id, snapshot_date);
        """)
    conn.close()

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

def verify_shop_membership(conn: sqlite3.Connection, auth_ctx: AuthContext, requested_shop_id: Optional[str]) -> str:
    """
    P1 Hardening: Client cannot bypass authorization by just passing an arbitrary shopId.
    Verifies that the authenticated user is an active member of the requested shop.
    """
    target_shop = requested_shop_id or auth_ctx.business_id

    # Check database membership
    row = conn.execute("SELECT role FROM users WHERE business_id=? AND id=?", (target_shop, auth_ctx.user_id)).fetchone()
    if not row or target_shop != auth_ctx.business_id:
        raise SecurityPolicyException(403, f"Access denied: User is not authorized for shop '{target_shop}'")

    return target_shop

def require_role(auth_ctx: AuthContext, allowed_roles: set):
    if auth_ctx.role not in allowed_roles:
        raise SecurityPolicyException(403, f"Role '{auth_ctx.role}' is not authorized. Required: {allowed_roles}")


# 5-tier RBAC role boundaries across Studio OS, Desktop, and Consumer App surfaces
# (plus legacy shop roles: owner, manager, staff, viewer)
COPILOT_RBAC_PERMISSIONS: Dict[str, set] = {
    "mrr_forecast": {"owner", "manager", "merchant", "finance", "super_admin"},
    "pending_approvals": {"owner", "manager", "merchant", "finance", "ops", "super_admin"},
    "sales_query": {"owner", "manager", "staff", "merchant", "finance", "ops", "growth", "super_admin"},
    "customer_balance": {"owner", "manager", "staff", "merchant", "finance", "ops", "super_admin"},
    "create_proposal": {"owner", "manager", "staff", "merchant", "ops", "super_admin"},
    "approve_proposal": {"owner", "manager", "merchant", "finance", "super_admin"},
}

NON_HUMAN_ROLES = {"bot", "ai", "system"}


def require_copilot_permission(role: str, permission: str) -> None:
    allowed = COPILOT_RBAC_PERMISSIONS.get(permission, set())
    if role in NON_HUMAN_ROLES or role not in allowed:
        raise SecurityPolicyException(
            403,
            f"RBAC Policy Violation: Role '{role}' is not permitted to perform '{permission}'.",
        )


# ==============================================================================
# 2B. DETERMINISTIC FINANCIAL TOOLS & GROQ LLAMA-3.3-70B FORMATTER
# ==============================================================================

def compute_mrr_forecast(conn: sqlite3.Connection, business_id: str) -> Dict[str, Any]:
    """
    Deterministic Python MRR forecasting tool over `mrr_daily_snapshots`.
    Computes 7-day & 30-day moving averages, period deltas, and 30-day OLS linear
    projection. Never fabricates projections when fewer than 2 snapshots exist.
    """
    rows = conn.execute(
        """
        SELECT snapshot_date, mrr, active_plan_count, plan_tier,
               reconciled_ledger_total, reconciled_sales_total, reconciliation_status
        FROM mrr_daily_snapshots
        WHERE business_id=?
        ORDER BY snapshot_date ASC
        """,
        (business_id,),
    ).fetchall()

    snapshot_count = len(rows)
    if snapshot_count < 2:
        latest_mrr = round(float(rows[-1]["mrr"]), 2) if snapshot_count == 1 else 0.0
        latest_date = rows[-1]["snapshot_date"] if snapshot_count == 1 else None
        return {
            "tool": "mrr_forecast",
            "status": "insufficient_history",
            "business_id": business_id,
            "snapshot_count": snapshot_count,
            "required_snapshots": 2,
            "current_mrr": latest_mrr,
            "date_range": {"start": latest_date, "end": latest_date} if latest_date else None,
            "projected_30d_mrr": None,
            "trend": "not_measured",
            "reason": "At least two daily MRR snapshots are required to compute trends and a 30-day projection.",
        }

    dates = [datetime.strptime(r["snapshot_date"][:10], "%Y-%m-%d") for r in rows]
    mrrs = [float(r["mrr"]) for r in rows]
    base_date = dates[0]
    xs = [float((d - base_date).days) for d in dates]

    current_mrr = round(mrrs[-1], 2)
    previous_mrr = round(mrrs[-2], 2)
    first_mrr = round(mrrs[0], 2)

    period_delta = round(current_mrr - previous_mrr, 2)
    if previous_mrr > 0:
        period_delta_pct: Optional[float] = round((period_delta / previous_mrr) * 100.0, 2)
    elif period_delta == 0:
        period_delta_pct = 0.0
    else:
        period_delta_pct = None

    total_delta = round(current_mrr - first_mrr, 2)
    if first_mrr > 0:
        total_delta_pct: Optional[float] = round((total_delta / first_mrr) * 100.0, 2)
    elif total_delta == 0:
        total_delta_pct = 0.0
    else:
        total_delta_pct = None

    window_7 = mrrs[-7:]
    window_30 = mrrs[-30:]
    moving_avg_7d = round(sum(window_7) / len(window_7), 2)
    moving_avg_30d = round(sum(window_30) / len(window_30), 2)

    # Ordinary Least Squares (OLS) linear regression for deterministic 30-day projection
    n = len(xs)
    mean_x = sum(xs) / n
    mean_y = sum(mrrs) / n
    denom = sum((x - mean_x) ** 2 for x in xs)
    if denom > 0:
        slope = sum((x - mean_x) * (y - mean_y) for x, y in zip(xs, mrrs)) / denom
    else:
        slope = 0.0
    intercept = mean_y - slope * mean_x

    projected_30d_mrr = round(max(0.0, intercept + slope * (xs[-1] + 30.0)), 2)
    projected_30d_delta = round(projected_30d_mrr - current_mrr, 2)
    if current_mrr > 0:
        projected_30d_growth_pct: Optional[float] = round((projected_30d_delta / current_mrr) * 100.0, 2)
    elif projected_30d_delta == 0:
        projected_30d_growth_pct = 0.0
    else:
        projected_30d_growth_pct = None

    if slope > 0.01 or (abs(slope) <= 0.01 and period_delta > 0):
        trend = "up"
    elif slope < -0.01 or (abs(slope) <= 0.01 and period_delta < 0):
        trend = "down"
    else:
        trend = "flat"

    latest = rows[-1]
    return {
        "tool": "mrr_forecast",
        "status": "ok",
        "business_id": business_id,
        "snapshot_count": snapshot_count,
        "date_range": {
            "start": rows[0]["snapshot_date"],
            "end": latest["snapshot_date"],
        },
        "current_mrr": current_mrr,
        "previous_mrr": previous_mrr,
        "period_delta": period_delta,
        "period_delta_pct": period_delta_pct,
        "total_delta": total_delta,
        "total_delta_pct": total_delta_pct,
        "moving_avg_7d": moving_avg_7d,
        "moving_avg_30d": moving_avg_30d,
        "daily_slope": round(slope, 4),
        "projected_30d_mrr": projected_30d_mrr,
        "projected_30d_delta": projected_30d_delta,
        "projected_30d_growth_pct": projected_30d_growth_pct,
        "trend": trend,
        "active_plan_count": int(latest["active_plan_count"]),
        "reconciled_ledger_total": round(float(latest["reconciled_ledger_total"]), 2),
        "reconciled_sales_total": round(float(latest["reconciled_sales_total"]), 2),
    }


def query_pending_approvals(conn: sqlite3.Connection, business_id: str) -> Dict[str, Any]:
    """
    Read-only deterministic query returning active `pending_approval` records from
    `proposals` for `business_id`. Never mutates proposal status.
    """
    rows = conn.execute(
        """
        SELECT id, business_id, actor_id, action_type, payload_json, status, expires_at, created_at
        FROM proposals
        WHERE business_id=? AND status='pending_approval'
        ORDER BY created_at DESC
        """,
        (business_id,),
    ).fetchall()

    now_utc = datetime.now(timezone.utc)
    active_items: List[Dict[str, Any]] = []
    for r in rows:
        try:
            exp_dt = parse_iso(r["expires_at"])
            if exp_dt <= now_utc:
                continue
        except Exception:
            pass
        payload = json.loads(r["payload_json"] or "{}")
        active_items.append({
            "id": r["id"],
            "action_type": r["action_type"],
            "customer_name": payload.get("customer_name") or payload.get("customer_id") or "Unknown",
            "amount": payload.get("amount"),
            "entry_type": payload.get("entry_type"),
            "status": r["status"],
            "expires_at": r["expires_at"],
            "created_at": r["created_at"],
        })

    return {
        "tool": "pending_approvals",
        "status": "ok",
        "business_id": business_id,
        "pending_count": len(active_items),
        "proposals": active_items,
        "requires_human_confirmation": True,
        "approval_instruction": (
            "Approve or reject each item explicitly via POST /api/v1/ai/proposals/{proposal_id}/approve "
            "or /reject. AI Copilot never self-approves financial proposals."
        ),
    }


class GroqResponseFormatter:
    """
    Formats ONLY verified deterministic tool outputs using Groq Llama-3.3-70b
    so the LLM explains grounded numbers without performing arithmetic.
    Falls back to deterministic templates when GROQ_API_KEY is unset or unavailable.
    """

    DEFAULT_MODEL = os.getenv("GROQ_MODEL", "llama-3.3-70b-versatile")
    API_URL = os.getenv("GROQ_API_URL", "https://api.groq.com/openai/v1/chat/completions")

    SYSTEM_PROMPT = (
        "You are the DukaanMitra AI Copilot response formatter. "
        "Explain ONLY the verified JSON numbers provided in the tool output. "
        "NEVER perform arithmetic, estimate missing figures, invent numbers, or approve financial actions. "
        "If status is 'insufficient_history', explicitly state that snapshot history is insufficient. "
        "For pending approvals, list each proposal ID, customer name, amount, and expiry time, and instruct "
        "the owner to approve or reject through the human-confirmed approval action."
    )

    @classmethod
    def _call_groq_api(
        cls,
        verified_tool_output: Dict[str, Any],
        locale: str,
        api_key: str,
    ) -> Optional[str]:
        payload = {
            "model": cls.DEFAULT_MODEL,
            "temperature": 0.0,
            "max_tokens": 350,
            "messages": [
                {"role": "system", "content": cls.SYSTEM_PROMPT},
                {
                    "role": "user",
                    "content": json.dumps(
                        {
                            "locale": locale,
                            "verified_tool_output": verified_tool_output,
                        },
                        ensure_ascii=False,
                    ),
                },
            ],
        }
        req = urllib.request.Request(
            cls.API_URL,
            data=json.dumps(payload).encode("utf-8"),
            headers={
                "Authorization": f"Bearer {api_key}",
                "Content-Type": "application/json",
            },
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=8) as resp:
            data = json.loads(resp.read().decode("utf-8"))
            choices = data.get("choices") or []
            if choices and choices[0].get("message", {}).get("content"):
                return str(choices[0]["message"]["content"]).strip()
        return None

    @classmethod
    def format_deterministic_fallback(cls, verified_tool_output: Dict[str, Any], locale: str = "hi-IN") -> str:
        tool = verified_tool_output.get("tool")

        if tool == "mrr_forecast":
            if verified_tool_output.get("status") == "insufficient_history":
                count = verified_tool_output.get("snapshot_count", 0)
                return (
                    f"Insufficient MRR snapshot history ({count} daily snapshot(s) recorded). "
                    "At least 2 daily snapshots in mrr_daily_snapshots are required before a deterministic "
                    "30-day MRR forecast can be computed."
                )
            dr = verified_tool_output["date_range"]
            delta = verified_tool_output["period_delta"]
            delta_sign = "+" if delta >= 0 else ""
            pct = verified_tool_output.get("period_delta_pct")
            pct_str = f" ({delta_sign}{pct:.2f}%)" if pct is not None else ""
            return (
                f"MRR Forecast ({dr['start']} to {dr['end']}, {verified_tool_output['snapshot_count']} snapshots): "
                f"Current MRR ₹{verified_tool_output['current_mrr']:,.2f} "
                f"(period delta {delta_sign}₹{delta:,.2f}{pct_str}), "
                f"7-day avg ₹{verified_tool_output['moving_avg_7d']:,.2f}, "
                f"30-day avg ₹{verified_tool_output['moving_avg_30d']:,.2f}, "
                f"Projected 30-day MRR ₹{verified_tool_output['projected_30d_mrr']:,.2f} "
                f"[trend: {verified_tool_output['trend']}]."
            )

        if tool == "pending_approvals":
            proposals = verified_tool_output.get("proposals") or []
            if not proposals:
                return "No active pending approvals found for your shop."
            lines = [f"Found {len(proposals)} active pending approval(s):"]
            for p in proposals:
                amt = f"₹{float(p['amount']):,.2f}" if p.get("amount") is not None else "N/A"
                lines.append(
                    f"- {p['id']}: {p['customer_name']} | {amt} | expires {p['expires_at']}"
                )
            lines.append(
                "Please approve or reject each item through the human-confirmed approval action."
            )
            return "\n".join(lines)

        return json.dumps(verified_tool_output, ensure_ascii=False)

    @classmethod
    def format(
        cls,
        verified_tool_output: Dict[str, Any],
        locale: str = "hi-IN",
        transport: Optional[Callable[[Dict[str, Any], str, str], Optional[str]]] = None,
    ) -> Dict[str, Any]:
        """
        Formats verified deterministic tool output. Returns both the formatted message
        and metadata showing which formatter backend was used.
        """
        api_key = os.getenv("GROQ_API_KEY", "").strip()
        if api_key or transport is not None:
            try:
                fn = transport or cls._call_groq_api
                formatted = fn(verified_tool_output, locale, api_key)
                if formatted:
                    return {
                        "message": formatted,
                        "formatter": "groq_llama_3_3_70b",
                        "model": cls.DEFAULT_MODEL,
                    }
            except Exception:
                pass

        return {
            "message": cls.format_deterministic_fallback(verified_tool_output, locale=locale),
            "formatter": "deterministic_template",
            "model": None,
        }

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
    def _is_mrr_forecast_query(low: str) -> bool:
        mrr_keywords = [
            "mrr forecast", "forecast mrr", "mrr projection", "projected mrr",
            "next month mrr", "next-month mrr", "mrr growth", "mrr trend",
            "revenue forecast", "revenue projection", "mrr predict",
            "mrr kitna hoga", "agle mahine ka mrr", "mrr anuman", "mrr batao",
        ]
        return any(k in low for k in mrr_keywords)

    @staticmethod
    def _is_pending_approvals_query(low: str) -> bool:
        approval_keywords = [
            "pending approval", "pending approvals", "pending proposal", "pending proposals",
            "waiting for approval", "awaiting approval", "proposals to approve",
            "approvals pending", "check approvals", "list approvals", "show approvals",
            "approval baki", "approvals baki", "kitne approval", "pending prastav",
            "prastav baki", "manjuri baki", "approval dikhao", "baki approval",
        ]
        return any(k in low for k in approval_keywords)

    @staticmethod
    def process_command(
        conn: sqlite3.Connection,
        business_id: str,
        actor_id: str,
        message: str,
        locale: str = "hi-IN",
        channel: str = "web",
        actor_role: str = "owner",
        formatter_transport: Optional[Callable[[Dict[str, Any], str, str], Optional[str]]] = None,
    ) -> Dict[str, Any]:
        Guardrails.check_prompt_injection(message)

        low = message.lower().strip()

        # 0A. Deterministic MRR Forecast Query (English & Hinglish)
        if SharedAIBrain._is_mrr_forecast_query(low):
            require_copilot_permission(actor_role, "mrr_forecast")
            forecast = compute_mrr_forecast(conn, business_id)
            formatted = GroqResponseFormatter.format(
                forecast, locale=locale, transport=formatter_transport
            )
            return {
                "type": "insufficient_history" if forecast["status"] == "insufficient_history" else "answer",
                "tool": "mrr_forecast",
                "message": formatted["message"],
                "formatter": formatted["formatter"],
                "data": forecast,
                "locale": locale,
            }

        # 0B. Pending Approvals Query (English & Hinglish, read-only, shop-isolated)
        if SharedAIBrain._is_pending_approvals_query(low):
            require_copilot_permission(actor_role, "pending_approvals")
            pending = query_pending_approvals(conn, business_id)
            formatted = GroqResponseFormatter.format(
                pending, locale=locale, transport=formatter_transport
            )
            return {
                "type": "answer",
                "tool": "pending_approvals",
                "message": formatted["message"],
                "formatter": formatted["formatter"],
                "data": pending,
                "proposals": pending["proposals"],
                "locale": locale,
            }

        if Guardrails.check_ambiguous_amount(message):
            return {
                "type": "clarification_needed",
                "message": "Kripya nishchit rashi (exact amount) batayein. Udhaaran ke liye: 'Ramesh ka ?500 udhaari likho'.",
                "locale": locale
            }

        # 1. Total Sales Query ("Aaj ki total sales batao", "today sales", "sales report")
        if any(x in low for x in ["sales batao", "total sale", "today's sale", "kitni bikri hui", "aaj ki bikri"]):
            require_copilot_permission(actor_role, "sales_query")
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
            require_copilot_permission(actor_role, "create_proposal")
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
            require_copilot_permission(actor_role, "customer_balance")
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
            "message": "Aapka aadesh samajh nahi aaya. Try karein: 'Aaj ki total sales batao', 'Ramesh ka 500 udhaari likho', 'MRR forecast', ya 'pending approvals'.",
            "locale": locale
        }

# ==============================================================================
# 5. PROPOSAL LIFECYCLE & MAKER-CHECKER ENGINE
# ==============================================================================

class ProposalEngine:
    @staticmethod
    def approve(conn: sqlite3.Connection, proposal_id: str, approver_ctx: AuthContext) -> Dict[str, Any]:
        # AI/system cannot self-approve high-risk actions
        if approver_ctx.role in NON_HUMAN_ROLES:
            raise SecurityPolicyException(403, "Security Policy Violation: System or AI bot role cannot approve proposals")
        require_role(approver_ctx, COPILOT_RBAC_PERMISSIONS["approve_proposal"])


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
            result = DatabaseWriteGateway.record_ledger_entry(
                conn=conn,
                business_id=p["business_id"],
                customer_id=payload["customer_id"],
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
        if actor_ctx.role in NON_HUMAN_ROLES:
            raise SecurityPolicyException(403, "Security Policy Violation: System or AI bot role cannot reject proposals")
        require_role(actor_ctx, COPILOT_RBAC_PERMISSIONS["approve_proposal"])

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
                    channel=body.channel,
                    actor_role=auth_ctx.role,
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
                require_copilot_permission(auth_ctx.role, "pending_approvals")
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
