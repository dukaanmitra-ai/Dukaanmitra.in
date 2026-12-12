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
from typing import Optional, List, Dict, Any, Literal, Callable
from fastapi import FastAPI, Request, HTTPException, Header, Depends
from pydantic import BaseModel, Field

from sandbox.config import config as sandbox_config
from sandbox.providers.factory import get_model
from sandbox.feedback import feedback_store
from sandbox.security.rbac import (
    can_approve_financial_proposal,
    normalize_role,
    audit_store,
)
from hinglish_parser import parse_hinglish_command
from shared_runtime import SecurityPolicyException, ensure_role_allowed, open_db, utc_now, verify_hmac_sha256_signature

def parse_iso(ts_str: str) -> datetime:
    return datetime.fromisoformat(ts_str)

# ==============================================================================
# 1. DATABASE SCHEMA INITIALIZATION FOR SUPERINTELLIGENCE
# ==============================================================================

def init_superintelligence_db(db_path: str):
    conn = open_db(db_path)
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

        CREATE TABLE IF NOT EXISTS proposal_feedback(
          id TEXT PRIMARY KEY,
          proposal_id TEXT NOT NULL,
          business_id TEXT NOT NULL,
          actor_id TEXT NOT NULL,
          action_type TEXT NOT NULL,
          decision TEXT NOT NULL CHECK(decision IN ('approved', 'rejected')),
          reason TEXT,
          payload_json TEXT NOT NULL,
          fingerprint TEXT NOT NULL,
          channel TEXT NOT NULL DEFAULT 'web',
          created_at TEXT NOT NULL,
          FOREIGN KEY(business_id) REFERENCES businesses(id) ON DELETE CASCADE
        );
        CREATE INDEX IF NOT EXISTS idx_proposal_feedback_biz ON proposal_feedback(business_id, created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_proposal_feedback_fp ON proposal_feedback(business_id, fingerprint, decision, created_at DESC);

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

MAX_FEEDBACK_CONTEXT_ITEMS = 5
DEFAULT_REJECTION_COOLDOWN_HOURS = 24

def _ensure_feedback_table(conn: sqlite3.Connection):
    conn.executescript("""
    CREATE TABLE IF NOT EXISTS proposal_feedback(
      id TEXT PRIMARY KEY,
      proposal_id TEXT NOT NULL,
      business_id TEXT NOT NULL,
      actor_id TEXT NOT NULL,
      action_type TEXT NOT NULL,
      decision TEXT NOT NULL CHECK(decision IN ('approved', 'rejected')),
      reason TEXT,
      payload_json TEXT NOT NULL,
      fingerprint TEXT NOT NULL,
      channel TEXT NOT NULL DEFAULT 'web',
      created_at TEXT NOT NULL,
      FOREIGN KEY(business_id) REFERENCES businesses(id) ON DELETE CASCADE
    );
    """)

def compute_proposal_fingerprint(action_type: str, payload: Dict[str, Any]) -> str:
    canonical = {
        "action_type": action_type,
        "action": payload.get("action"),
        "customer_id": payload.get("customer_id"),
        "entry_type": payload.get("entry_type"),
        "amount": round(float(payload["amount"]), 2) if payload.get("amount") is not None else None,
    }
    return hashlib.sha256(json.dumps(canonical, sort_keys=True).encode("utf-8")).hexdigest()[:24]

# ==============================================================================
# 2. POLICY & PERMISSIONS (AUTHENTICATION & SHOP AUTHORIZATION)
# ==============================================================================


def verify_webhook_signature(raw_body: bytes, signature_header: Optional[str], app_secret: Optional[str]) -> bool:
    """Verifies HMAC-SHA256 signature for incoming webhooks (e.g. Meta WhatsApp Cloud API or n8n)."""
    return verify_hmac_sha256_signature(raw_body, signature_header, app_secret or "")


def sign_n8n_payload(raw_body: bytes, secret: str) -> str:
    """Computes HMAC-SHA256 signature header value for outbound n8n/core-engine events."""
    digest = hmac.new(secret.encode("utf-8"), raw_body, hashlib.sha256).hexdigest()
    return f"sha256={digest}"


def dispatch_signed_n8n_event(
    event_type: str,
    tenant_id: str,
    role: str,
    payload: Dict[str, Any],
    workflow_node: str = "proposal_engine",
    correlation_id: Optional[str] = None,
) -> Dict[str, Any]:
    """
    Constructs and dispatches a signed event to core-engine's n8n_dispatcher bridge.
    Never leaks secrets in the returned metadata; returns dispatch status + signature envelope.
    """
    corr_id = correlation_id or f"corr_{uuid.uuid4().hex[:12]}"
    event_body = {
        "type": event_type,
        "source": "SYSTEM",
        "payload": {
            **payload,
            "tenantId": tenant_id,
            "scope": "finance",
        },
        "metadata": {
            "correlationId": corr_id,
            "recursionDepth": 1,
            "visitedNodes": [workflow_node],
            "workflowNode": workflow_node,
            "tenantId": tenant_id,
            "role": normalize_role(role),
        },
    }
    raw_bytes = json.dumps(event_body, sort_keys=True, separators=(",", ":")).encode("utf-8")
    secret = sandbox_config.get_n8n_webhook_secret() or "dev-n8n-webhook-secret"
    signature = sign_n8n_payload(raw_bytes, secret)

    dispatch_result: Dict[str, Any] = {
        "queued": False,
        "event_type": event_type,
        "correlation_id": corr_id,
        "signature": signature,
        "target_url": f"{sandbox_config.get_core_engine_url()}/api/integration/events",
    }

    if os.getenv("DISABLE_LIVE_N8N_DISPATCH", "false").lower() == "true":
        return dispatch_result

    try:
        req = urllib.request.Request(
            dispatch_result["target_url"],
            data=raw_bytes,
            headers={
                "Content-Type": "application/json",
                "X-DukaanMitra-Signature": signature,
                "X-Correlation-Id": corr_id,
                "X-User-Role": normalize_role(role),
            },
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=3) as resp:
            dispatch_result["queued"] = 200 <= resp.status < 300
            dispatch_result["http_status"] = resp.status
    except Exception as exc:
        dispatch_result["queued"] = False
        dispatch_result["error"] = str(exc)

    return dispatch_result

class AuthContext:
    def __init__(self, user_id: str, business_id: str, role: str):
        self.user_id = user_id
        self.business_id = business_id
        self.role = role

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
    ensure_role_allowed(auth_ctx.role, allowed_roles, lambda: SecurityPolicyException(403, f"Role '{auth_ctx.role}' is not authorized. Required: {allowed_roles}"))


# 5-tier RBAC role boundaries across Studio OS, Desktop, and Consumer App surfaces
# (plus legacy shop roles: owner, manager, staff, viewer)
COPILOT_RBAC_PERMISSIONS: Dict[str, set] = {
    "mrr_forecast": {"owner", "manager", "merchant", "finance", "super_admin"},
    "pending_approvals": {"owner", "manager", "merchant", "finance", "ops", "super_admin"},
    "sales_query": {"owner", "manager", "staff", "merchant", "finance", "ops", "growth", "super_admin"},
    "customer_balance": {"owner", "manager", "staff", "merchant", "finance", "ops", "super_admin"},
    "create_proposal": {"owner", "manager", "staff", "merchant", "finance", "ops", "super_admin"},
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

DEVANAGARI_DIGIT_TRANSLATION = str.maketrans("०१२३४५६७८९", "0123456789")

_DEVANAGARI_VOWELS = {
    "अ": "a", "आ": "a", "इ": "i", "ई": "i", "उ": "u", "ऊ": "u",
    "ऋ": "ri", "ए": "e", "ऐ": "ai", "ओ": "o", "औ": "au",
}

_DEVANAGARI_CONSONANTS = {
    "क": "k", "ख": "kh", "ग": "g", "घ": "gh", "ङ": "ng",
    "च": "ch", "छ": "chh", "ज": "j", "झ": "jh", "ञ": "ny",
    "ट": "t", "ठ": "th", "ड": "d", "ढ": "dh", "ण": "n",
    "त": "t", "थ": "th", "द": "d", "ध": "dh", "न": "n",
    "प": "p", "फ": "ph", "ब": "b", "भ": "bh", "म": "m",
    "य": "y", "र": "r", "ल": "l", "व": "v", "श": "sh",
    "ष": "sh", "स": "s", "ह": "h",
}

_DEVANAGARI_NUKTA_CONSONANTS = {
    "क": "q", "ख": "kh", "ग": "g", "ज": "z", "ड": "d", "ढ": "dh", "फ": "f",
}

_DEVANAGARI_MATRAS = {
    "ा": "a", "ि": "i", "ी": "i", "ु": "u", "ू": "u",
    "ृ": "ri", "े": "e", "ै": "ai", "ो": "o", "ौ": "au",
}

_DEVANAGARI_LABIALS = {"प", "फ", "ब", "भ", "म"}


def normalize_command_text(text: str) -> str:
    """Converts Devanagari numerals to ASCII digits and collapses extra whitespace."""
    if not text:
        return ""
    translated = text.translate(DEVANAGARI_DIGIT_TRANSLATION)
    return re.sub(r"\s+", " ", translated).strip()


def transliterate_devanagari_to_latin(text: str) -> str:
    """Lightweight deterministic Devanagari-to-Latin transliteration for customer name lookup."""
    if not text or not re.search(r"[\u0900-\u097F]", text):
        return text.lower().strip() if text else ""

    out: List[str] = []
    n = len(text)
    i = 0
    while i < n:
        ch = text[i]
        if ch in _DEVANAGARI_CONSONANTS:
            if i + 1 < n and text[i + 1] == "़":
                base = _DEVANAGARI_NUKTA_CONSONANTS.get(ch, _DEVANAGARI_CONSONANTS[ch])
                i += 2
            else:
                base = _DEVANAGARI_CONSONANTS[ch]
                i += 1

            if i < n and text[i] == "्":
                out.append(base)
                i += 1
            elif i < n and text[i] in _DEVANAGARI_MATRAS:
                out.append(base + _DEVANAGARI_MATRAS[text[i]])
                i += 1
            else:
                # Hindi word-final schwa deletion
                next_ch = text[i] if i < n else ""
                if not next_ch or not ("\u0900" <= next_ch <= "\u097F"):
                    out.append(base)
                else:
                    out.append(base + "a")
        elif ch in _DEVANAGARI_VOWELS:
            out.append(_DEVANAGARI_VOWELS[ch])
            i += 1
        elif ch in _DEVANAGARI_MATRAS:
            out.append(_DEVANAGARI_MATRAS[ch])
            i += 1
        elif ch == "ं":
            next_ch = text[i + 1] if i + 1 < n else ""
            out.append("m" if next_ch in _DEVANAGARI_LABIALS else "n")
            i += 1
        elif ch == "ँ":
            out.append("n")
            i += 1
        elif ch == "ः":
            out.append("h")
            i += 1
        elif ch in ("्", "़"):
            i += 1
        else:
            out.append(ch)
            i += 1

    return re.sub(r"\s+", " ", "".join(out)).lower().strip()


def _fold_latin_vowels(text: str) -> str:
    """Folds common Hindi-to-Latin vowel spelling variants (ee->i, oo->u, aa->a)."""
    folded = text.lower().strip()
    folded = re.sub(r"aa+", "a", folded)
    folded = re.sub(r"ee+", "i", folded)
    folded = re.sub(r"oo+", "u", folded)
    return folded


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
        "kuch", "thoda", "thode", "some", "few", "bahut", "kaafi", "andaaza", "approx", "around",
        "कुछ", "थोड़ा", "थोडा", "थोड़े", "थोडे", "थोड़ी", "थोडी", "बहुत", "काफी", "काफ़ी",
        "अंदाजा", "अंदाज़ा", "लगभग"
    ]

    @classmethod
    def check_prompt_injection(cls, text: str):
        low = text.lower()
        for pat in cls.INJECTION_PATTERNS:
            if re.search(pat, low):
                raise SecurityPolicyException(400, "Safety Alert: Prompt injection or unauthorized instruction override detected.")

    @classmethod
    def check_ambiguous_amount(cls, text: str) -> bool:
        normalized = normalize_command_text(text).lower()
        has_amount_word = any(w in normalized for w in cls.AMBIGUOUS_AMOUNT_WORDS)
        has_digits = bool(re.search(r"\d+", normalized))
        # If words like "kuch paise" or "कुछ उधारी" are used without explicit digits -> ambiguous
        return has_amount_word and not has_digits

class KhataParseResult(BaseModel):
    intent: Literal[
        "UDHAAR_ENTRY",
        "JAMA_ENTRY",
        "INSTANT_SALE",
        "BALANCE_INQUIRY",
        "CLARIFICATION_REQUIRED",
    ]
    entry_type: Optional[Literal["debit", "credit"]] = None
    customer_name: Optional[str] = None
    phone: Optional[str] = None
    amount: Optional[float] = None
    items: List[str] = Field(default_factory=list)
    mode: str = "UNKNOWN"
    confidence: float = Field(ge=0.0, le=1.0)
    requires_approval: bool = False
    message: Optional[str] = None
    parser_source: str = "deterministic"


class KhataParseIn(BaseModel):
    message: Optional[str] = None
    query: Optional[str] = None
    locale: str = "hi-IN"
    channel: str = "web"
    context: Optional[str] = None
    phone: Optional[str] = None


class CanonicalKhataParser:
    """
    Canonical Hinglish/Hindi/English khata parser backed by Groq Llama-3.3-70b
    with deterministic Hinglish regex fallback and strict guardrails.
    """
    GROQ_API_URL = "https://api.groq.com/openai/v1/chat/completions"
    DEFAULT_GROQ_MODEL = "llama-3.3-70b-versatile"
    MAX_TIMEOUT_SECONDS = 1.8
    MIN_WRITE_CONFIDENCE = 0.7

    QUANTITY_UNITS = (
        "kg", "kilo", "kilos", "g", "gm", "gms", "gram", "grams",
        "l", "ltr", "liter", "liters", "litre", "litres", "ml",
        "pkt", "pkts", "packet", "packets", "pcs", "pc", "piece", "pieces",
        "bag", "bags", "box", "boxes", "dozen", "bottle", "bottles", "crate", "crates"
    )

    STOPWORDS = {
        "udhaar", "udhari", "udhaari", "udhar", "baaki", "baki", "debt", "credit",
        "jama", "vasooli", "paid", "received", "payment", "chukaaye", "chukaye",
        "settle", "settled", "sale", "sales", "bikri", "cash", "upi", "online",
        "phonepe", "gpay", "paytm", "card", "khata", "khate", "hisab", "balance",
        "likho", "likh", "likhlena", "chadhao", "darj", "karo", "kar", "karwaye",
        "kiya", "kiye", "diya", "diye", "li", "liya", "le", "gaye", "gaya", "mila",
        "aaya", "batao", "dikhao", "check", "kitna", "hai", "hain", "ka", "ki",
        "ke", "ko", "ne", "se", "me", "mein", "for", "to", "from", "of", "by",
        "via", "add", "record", "rs", "inr", "rupee", "rupees", "rupaye", "rupaiya",
        "ji", "back", "aaj", "today", "total", "summary"
    }

    SYSTEM_PROMPT = (
        "You are DukaanMitra's canonical Indian Kirana Hinglish khata parser. "
        "Extract structured JSON from a merchant's Hindi, Hinglish, or English message. "
        "Return ONLY valid JSON with keys: "
        "intent (one of UDHAAR_ENTRY, JAMA_ENTRY, INSTANT_SALE, BALANCE_INQUIRY, CLARIFICATION_REQUIRED), "
        "entry_type ('debit' for UDHAAR_ENTRY, 'credit' for JAMA_ENTRY or INSTANT_SALE, null otherwise), "
        "customer_name (string or null), phone (10-digit string or null), "
        "amount (positive number in INR or null — NEVER invent or default an amount and NEVER treat weight/quantity like 5kg as rupees), "
        "items (array of item strings), mode ('UDHAAR', 'CASH', 'UPI', 'ONLINE', or 'UNKNOWN'), "
        "confidence (float 0.0 to 1.0), requires_approval (boolean, true for UDHAAR_ENTRY and JAMA_ENTRY), "
        "message (short Hinglish confirmation or clarification prompt). "
        "Classification rules: "
        "- udhaar/udhari/udhar/baaki/baki/debt/credit -> UDHAAR_ENTRY with entry_type='debit'. "
        "- jama/vasooli/paid/received/chukaaye/settle/payment -> JAMA_ENTRY with entry_type='credit'. "
        "- cash/upi instant sale without udhaar/jama -> INSTANT_SALE with entry_type='credit'. "
        "- balance/hisab/kitna baki -> BALANCE_INQUIRY with entry_type=null. "
        "- If amount is missing or ambiguous for a khata entry -> CLARIFICATION_REQUIRED with amount=null."
    )

    @classmethod
    def _extract_phone(cls, text: str) -> Optional[str]:
        m = re.search(r"(?:\+?91[\s-]?)?([6-9]\d{9})\b", text)
        return m.group(1) if m else None

    @classmethod
    def _extract_rupee_amount(cls, text: str, phone: Optional[str]) -> Optional[float]:
        cleaned = text
        if phone:
            cleaned = re.sub(rf"(?:\+?91[\s-]?)?{re.escape(phone)}\b", " ", cleaned)

        # Strip quantity expressions like "5kg", "2.5 kilo", "3 packet", "1L"
        unit_pat = "|".join(cls.QUANTITY_UNITS)
        cleaned_no_qty = re.sub(
            rf"\b\d+(?:\.\d+)?\s*(?:{unit_pat})\b",
            " ",
            cleaned,
            flags=re.IGNORECASE,
        )

        # Prefer explicit currency-prefixed or suffixed amounts first
        currency_match = re.search(
            r"(?:₹|rs\.?|inr|rupees?|rupaye)\s*(\d+(?:,\d+)*(?:\.\d{1,2})?)|(\d+(?:,\d+)*(?:\.\d{1,2})?)\s*(?:₹|rs\.?|inr|rupees?|rupaye)\b",
            cleaned_no_qty,
            flags=re.IGNORECASE,
        )
        if currency_match:
            val_str = currency_match.group(1) or currency_match.group(2)
            val = float(val_str.replace(",", ""))
            return val if val > 0 else None

        # Fallback to standalone numeric token
        num_match = re.search(r"\b(\d+(?:,\d+)*(?:\.\d{1,2})?)\b", cleaned_no_qty)
        if num_match:
            val = float(num_match.group(1).replace(",", ""))
            return val if val > 0 else None

        return None

    @classmethod
    def _detect_mode(cls, low: str, intent: str) -> str:
        if intent == "UDHAAR_ENTRY":
            return "UDHAAR"
        if any(k in low for k in ("upi", "online", "phonepe", "gpay", "paytm")):
            return "UPI"
        if "card" in low:
            return "CARD"
        if "cash" in low or intent in ("JAMA_ENTRY", "INSTANT_SALE"):
            return "CASH"
        return "UNKNOWN"

    @classmethod
    def _extract_customer_and_items(cls, raw_text: str, phone: Optional[str]) -> tuple[Optional[str], List[str]]:
        text_wo_phone = raw_text
        if phone:
            text_wo_phone = re.sub(rf"(?:\+?91[\s-]?)?{re.escape(phone)}\b", " ", text_wo_phone)

        # Preserve quantity+item phrases for items list (e.g., "5kg daal")
        unit_pat = "|".join(cls.QUANTITY_UNITS)
        qty_items = [
            m.group(0).strip()
            for m in re.finditer(
                rf"\b\d+(?:\.\d+)?\s*(?:{unit_pat})\s+[a-zA-Z\u0900-\u097F]+\b",
                text_wo_phone,
                flags=re.IGNORECASE,
            )
        ]

        customer_name: Optional[str] = None

        # Pattern 1: "... for/to/from <Name>"
        m_prep = re.search(r"\b(?:for|to|from)\s+([a-zA-Z\u0900-\u097F]+(?:\s+[a-zA-Z\u0900-\u097F]+)?)", text_wo_phone, flags=re.IGNORECASE)
        if m_prep:
            cand_tokens = [
                t for t in m_prep.group(1).split()
                if t.lower() not in cls.STOPWORDS and not t.isdigit()
            ]
            if cand_tokens:
                customer_name = " ".join(cand_tokens)

        # Pattern 2: Leading name before Hinglish postposition (ne/ko/ka/ki) or amount
        if not customer_name:
            m_lead = re.match(
                r"^\s*([a-zA-Z\u0900-\u097F]+(?:\s+ji)?)(?=\s+(?:ne|ko|ka|ki|ji|paid|udhaar|udhari|udhaari|udhar|jama|balance|hisab|\d|₹|rs\b))",
                text_wo_phone,
                flags=re.IGNORECASE,
            )
            if m_lead:
                cand = m_lead.group(1).strip()
                first_tok = cand.split()[0].lower()
                if first_tok not in cls.STOPWORDS:
                    customer_name = cand

        # Pattern 3: First non-stopword alphabetic token
        tokens = re.findall(r"[a-zA-Z\u0900-\u097F]+", text_wo_phone)
        if not customer_name:
            for tok in tokens:
                if tok.lower() not in cls.STOPWORDS and tok.lower() not in cls.QUANTITY_UNITS:
                    customer_name = tok
                    break

        # Extract remaining content tokens as items
        items: List[str] = list(qty_items)
        qty_item_words = {w.lower() for qi in qty_items for w in re.findall(r"[a-zA-Z\u0900-\u097F]+", qi)}
        cust_words = {w.lower() for w in (customer_name or "").split()}
        for tok in tokens:
            tl = tok.lower()
            if (
                tl not in cls.STOPWORDS
                and tl not in cls.QUANTITY_UNITS
                and tl not in cust_words
                and tl not in qty_item_words
            ):
                if tok not in items:
                    items.append(tok)

        return customer_name, items

    @classmethod
    def _enforce_contract(cls, result: KhataParseResult) -> KhataParseResult:
        """Enforces canonical invariants: entry_type mapping, positive amount, and >= 0.7 confidence."""
        if result.intent == "UDHAAR_ENTRY":
            if result.amount is None or result.amount <= 0 or result.confidence < cls.MIN_WRITE_CONFIDENCE:
                return KhataParseResult(
                    intent="CLARIFICATION_REQUIRED",
                    entry_type=None,
                    customer_name=result.customer_name,
                    phone=result.phone,
                    amount=None,
                    items=result.items,
                    mode="UNKNOWN",
                    confidence=min(result.confidence, 0.5),
                    requires_approval=False,
                    message="Kripya nishchit rashi (exact rupee amount) batayein. Udhaaran: 'Mishra ji ne 500 udhaar li'.",
                    parser_source=result.parser_source,
                )
            return result.model_copy(update={"entry_type": "debit", "requires_approval": True, "mode": "UDHAAR"})

        if result.intent == "JAMA_ENTRY":
            if result.amount is None or result.amount <= 0 or result.confidence < cls.MIN_WRITE_CONFIDENCE:
                return KhataParseResult(
                    intent="CLARIFICATION_REQUIRED",
                    entry_type=None,
                    customer_name=result.customer_name,
                    phone=result.phone,
                    amount=None,
                    items=result.items,
                    mode="UNKNOWN",
                    confidence=min(result.confidence, 0.5),
                    requires_approval=False,
                    message="Kripya nishchit jama rashi (exact rupee amount) batayein. Udhaaran: 'Ramesh ne 200 jama kiye'.",
                    parser_source=result.parser_source,
                )
            mode = result.mode if result.mode in ("CASH", "UPI", "ONLINE", "CARD") else "CASH"
            return result.model_copy(update={"entry_type": "credit", "requires_approval": True, "mode": mode})

        if result.intent == "INSTANT_SALE":
            if result.amount is None or result.amount <= 0 or result.confidence < cls.MIN_WRITE_CONFIDENCE:
                return KhataParseResult(
                    intent="CLARIFICATION_REQUIRED",
                    entry_type=None,
                    customer_name=result.customer_name,
                    phone=result.phone,
                    amount=None,
                    items=result.items,
                    mode="UNKNOWN",
                    confidence=min(result.confidence, 0.5),
                    requires_approval=False,
                    message="Kripya bikri ki sahi rashi batayein.",
                    parser_source=result.parser_source,
                )
            mode = result.mode if result.mode in ("CASH", "UPI", "ONLINE", "CARD") else "CASH"
            return result.model_copy(update={"entry_type": "credit", "requires_approval": False, "mode": mode})

        if result.intent == "BALANCE_INQUIRY":
            return result.model_copy(update={"entry_type": None, "amount": None, "requires_approval": False, "mode": "UNKNOWN"})

        return result.model_copy(update={"entry_type": None, "amount": None, "requires_approval": False})

    @classmethod
    def parse_deterministic(cls, text: str, default_phone: Optional[str] = None) -> KhataParseResult:
        raw = text.strip()
        low = raw.lower()
        phone = cls._extract_phone(raw) or default_phone
        amount = cls._extract_rupee_amount(raw, phone)
        customer_name, items = cls._extract_customer_and_items(raw, phone)

        has_jama = bool(re.search(r"\b(jama|vasooli|chukaaye|chukaye|settle|settled|payment)\b", low))
        has_udhaar = bool(re.search(r"\b(udhaar|udhari|udhaari|udhar|baaki|baki|debt|credit)\b", low))
        has_paid_received = bool(re.search(r"\b(paid|received)\b", low)) or bool(re.search(r"\bne\b.*\b(diye|diya)\b", low))
        has_sale = bool(re.search(r"\b(sale|sales|bikri)\b", low)) or (
            any(k in low for k in ("phonepe", "gpay", "paytm", "upi", "online", "cash"))
            and any(k in low for k in ("mila", "aaya", "sale", "bikri"))
        )
        has_balance = bool(re.search(r"\b(balance|hisab|khata\s+check|khata\s+dikhao|kitna\s+baki)\b", low))

        # 1. Explicit Jama / Repayment
        if has_jama:
            if amount is None:
                return cls._enforce_contract(KhataParseResult(
                    intent="CLARIFICATION_REQUIRED",
                    entry_type=None,
                    customer_name=customer_name,
                    phone=phone,
                    amount=None,
                    items=items,
                    mode="UNKNOWN",
                    confidence=0.4,
                    requires_approval=False,
                    message="Kripya nishchit jama rashi (exact rupee amount) batayein.",
                    parser_source="deterministic",
                ))
            return cls._enforce_contract(KhataParseResult(
                intent="JAMA_ENTRY",
                entry_type="credit",
                customer_name=customer_name,
                phone=phone,
                amount=amount,
                items=items,
                mode=cls._detect_mode(low, "JAMA_ENTRY"),
                confidence=0.94,
                requires_approval=True,
                message=f"{customer_name or 'Customer'} se ₹{amount:g} jama (credit) darj karne ke liye tayyar hai.",
                parser_source="deterministic",
            ))

        # 2. Explicit Udhaar / Debt
        if has_udhaar and not (has_balance and amount is None):
            if amount is None:
                return cls._enforce_contract(KhataParseResult(
                    intent="CLARIFICATION_REQUIRED",
                    entry_type=None,
                    customer_name=customer_name,
                    phone=phone,
                    amount=None,
                    items=items,
                    mode="UNKNOWN",
                    confidence=0.4,
                    requires_approval=False,
                    message="Kripya nishchit udhaar rashi (exact rupee amount) batayein.",
                    parser_source="deterministic",
                ))
            return cls._enforce_contract(KhataParseResult(
                intent="UDHAAR_ENTRY",
                entry_type="debit",
                customer_name=customer_name,
                phone=phone,
                amount=amount,
                items=items,
                mode="UDHAAR",
                confidence=0.92,
                requires_approval=True,
                message=f"{customer_name or 'Customer'} ke khate mein ₹{amount:g} udhaar (debit) darj karne ke liye tayyar hai.",
                parser_source="deterministic",
            ))

        # 3. Instant Sale (Cash / UPI) — check before generic "paid" so "Sale ₹450 paid via cash" is INSTANT_SALE
        if has_sale and amount is not None:
            return cls._enforce_contract(KhataParseResult(
                intent="INSTANT_SALE",
                entry_type="credit",
                customer_name=customer_name,
                phone=phone,
                amount=amount,
                items=items,
                mode=cls._detect_mode(low, "INSTANT_SALE"),
                confidence=0.90,
                requires_approval=False,
                message=f"₹{amount:g} ki bikri ({cls._detect_mode(low, 'INSTANT_SALE')}) darj karne ke liye tayyar hai.",
                parser_source="deterministic",
            ))

        # 4. Paid / Received repayment ("Sunita paid 500", "Received 500 cash from Suresh", "Ramesh ne 500 diye")
        if has_paid_received:
            if amount is None:
                return cls._enforce_contract(KhataParseResult(
                    intent="CLARIFICATION_REQUIRED",
                    entry_type=None,
                    customer_name=customer_name,
                    phone=phone,
                    amount=None,
                    items=items,
                    mode="UNKNOWN",
                    confidence=0.4,
                    requires_approval=False,
                    message="Kripya nishchit rashi (exact rupee amount) batayein.",
                    parser_source="deterministic",
                ))
            return cls._enforce_contract(KhataParseResult(
                intent="JAMA_ENTRY",
                entry_type="credit",
                customer_name=customer_name,
                phone=phone,
                amount=amount,
                items=items,
                mode=cls._detect_mode(low, "JAMA_ENTRY"),
                confidence=0.92,
                requires_approval=True,
                message=f"{customer_name or 'Customer'} se ₹{amount:g} jama (credit) darj karne ke liye tayyar hai.",
                parser_source="deterministic",
            ))

        # 5. Balance / Hisab Inquiry
        if has_balance:
            return cls._enforce_contract(KhataParseResult(
                intent="BALANCE_INQUIRY",
                entry_type=None,
                customer_name=customer_name,
                phone=phone,
                amount=None,
                items=[],
                mode="UNKNOWN",
                confidence=0.88,
                requires_approval=False,
                message=f"{customer_name or 'Customer'} ka khata balance check kiya ja raha hai.",
                parser_source="deterministic",
            ))

        # 6. Implicit khata entry with customer + amount + khata/likho/liya
        if amount is not None and customer_name and any(k in low for k in ("khata", "khate", "likho", "likh", "liya", "li")):
            return cls._enforce_contract(KhataParseResult(
                intent="UDHAAR_ENTRY",
                entry_type="debit",
                customer_name=customer_name,
                phone=phone,
                amount=amount,
                items=items,
                mode="UDHAAR",
                confidence=0.85,
                requires_approval=True,
                message=f"{customer_name} ke khate mein ₹{amount:g} udhaar (debit) darj karne ke liye tayyar hai.",
                parser_source="deterministic",
            ))

        return KhataParseResult(
            intent="CLARIFICATION_REQUIRED",
            entry_type=None,
            customer_name=customer_name,
            phone=phone,
            amount=None,
            items=items,
            mode="UNKNOWN",
            confidence=0.35,
            requires_approval=False,
            message="Kripya spasht karein: customer ka naam, exact rupee amount, aur udhaar ya jama batayein.",
            parser_source="deterministic",
        )

    @classmethod
    def _parse_with_groq(cls, text: str, context: Optional[str] = None, default_phone: Optional[str] = None) -> Optional[KhataParseResult]:
        api_key = os.environ.get("GROQ_API_KEY", "").strip()
        if not api_key:
            return None

        model = os.environ.get("GROQ_MODEL", cls.DEFAULT_GROQ_MODEL)
        try:
            configured_timeout = float(os.environ.get("GROQ_TIMEOUT_SECONDS", str(cls.MAX_TIMEOUT_SECONDS)))
        except ValueError:
            configured_timeout = cls.MAX_TIMEOUT_SECONDS
        timeout = max(0.1, min(configured_timeout, cls.MAX_TIMEOUT_SECONDS))

        user_prompt = text if not context else f"Context: {context}\nMessage: {text}"
        payload = json.dumps({
            "model": model,
            "temperature": 0.0,
            "response_format": {"type": "json_object"},
            "messages": [
                {"role": "system", "content": cls.SYSTEM_PROMPT},
                {"role": "user", "content": user_prompt},
            ],
        }).encode("utf-8")

        req = urllib.request.Request(
            cls.GROQ_API_URL,
            data=payload,
            headers={
                "Content-Type": "application/json",
                "Authorization": f"Bearer {api_key}",
            },
            method="POST",
        )

        try:
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                body = json.loads(resp.read().decode("utf-8"))
            content = body["choices"][0]["message"]["content"]
            raw_parsed = json.loads(content)
            items_val = raw_parsed.get("items") or []
            if isinstance(items_val, str):
                items_val = [i.strip() for i in items_val.split(",") if i.strip()]
            result = KhataParseResult(
                intent=raw_parsed.get("intent", "CLARIFICATION_REQUIRED"),
                entry_type=raw_parsed.get("entry_type"),
                customer_name=raw_parsed.get("customer_name"),
                phone=raw_parsed.get("phone") or cls._extract_phone(text) or default_phone,
                amount=raw_parsed.get("amount"),
                items=items_val,
                mode=str(raw_parsed.get("mode") or "UNKNOWN").upper(),
                confidence=float(raw_parsed.get("confidence", 0.0)),
                requires_approval=bool(raw_parsed.get("requires_approval", False)),
                message=raw_parsed.get("message"),
                parser_source="groq",
            )
            return cls._enforce_contract(result)
        except Exception:
            return None

    @classmethod
    def parse(cls, text: str, context: Optional[str] = None, default_phone: Optional[str] = None) -> KhataParseResult:
        """
        Canonical parse entry point:
        1. Guardrails (prompt injection & ambiguous amount) run BEFORE LLM invocation.
        2. Attempts Groq Llama-3.3-70b structured extraction within <2s timeout.
        3. Falls back deterministically when Groq is unavailable, slow, or invalid.
        """
        Guardrails.check_prompt_injection(text)

        if Guardrails.check_ambiguous_amount(text):
            return KhataParseResult(
                intent="CLARIFICATION_REQUIRED",
                entry_type=None,
                customer_name=None,
                phone=cls._extract_phone(text) or default_phone,
                amount=None,
                items=[],
                mode="UNKNOWN",
                confidence=0.0,
                requires_approval=False,
                message="Kripya nishchit rashi (exact amount) batayein. Udhaaran ke liye: 'Ramesh ka ₹500 udhaari likho'.",
                parser_source="deterministic",
            )

        groq_result = cls._parse_with_groq(text, context=context, default_phone=default_phone)
        if groq_result is not None:
            return groq_result

        return cls.parse_deterministic(text, default_phone=default_phone)


class SharedAIBrain:
    """
    Multi-channel intelligence brain handling Hindi, Hinglish and English commands.
    Reads live store context without hardcoding. Proposes actions for financial changes.
    """
    # Distinct payment (credit) and debt (debit) keyword patterns.
    # Note: 'jama' is strictly payment (credit), and bare 'likho' is excluded from debit patterns.
    PAYMENT_LATIN_PATTERN = re.compile(
        r"\b(?:jama|jamaa|diye|diya|de\s+diya|de\s+diye|paid|payment|received|receive|"
        r"chukaaye|chukaye|chukaya|wapas|vapas|returned|clear|cleared|settled|"
        r"hisaab-saaf|hisab\s+saaf|vasool|vasuli)\b",
        re.IGNORECASE,
    )
    PAYMENT_DEVANAGARI_PATTERN = re.compile(
        r"(?<![\u0900-\u097F])(?:जमा|दिए|दिये|दिया|दे\s+दिया|दे\s+दिए|"
        r"चुकाए|चुकाये|चुकाया|वापस|भुगतान|पेमेंट|वसूल|वसूली)(?![\u0900-\u097F])"
    )
    DEBIT_LATIN_PATTERN = re.compile(
        r"\b(?:udhaari|udhari|udhaar|udhar|debt|baaki|baki|de-baaki|paisa-baaki|"
        r"credit|due|dues|owe|owes|owed)\b",
        re.IGNORECASE,
    )
    DEBIT_DEVANAGARI_PATTERN = re.compile(
        r"(?<![\u0900-\u097F])(?:उधारी|उधार|बाकी|बाक़ी|कर्ज|कर्ज़|बकाया)(?![\u0900-\u097F])"
    )
    PHONE_NUMBER_PATTERN = re.compile(r"(?:\+?91[\s-]?)?\b(\d{10,})\b")
    MONETARY_NUMBER_PATTERN = re.compile(
        r"(?P<sign>-)?(?P<currency>₹|rs\.?\s*|inr\s*)?(?P<num>\d+(?:\.\d+)?)"
        r"(?:\s*(?P<unit>kg|kilo|g|gm|gram|grams|l|ltr|liter|litre|ml|pkt|packet|packets|"
        r"pcs|piece|pieces|unit|units|bottle|bottles|bag|bags|box|boxes|dozen|"
        r"किलो|ग्राम|लीटर|पैकेट)(?![a-z\u0900-\u097F]))?",
        re.IGNORECASE,
    )

    @staticmethod
    def _match_customer_rows(rows: List[sqlite3.Row], query: str) -> Optional[Dict[str, Any]]:
        q = normalize_command_text(query).lower()
        if not q:
            return None

        # 1. Exact name or phone match
        for r in rows:
            if r["name"].lower() == q or (r["phone"] and r["phone"].strip() == q):
                return dict(r)

        # 2. Single substring match
        matches = [r for r in rows if q in r["name"].lower()]
        if len(matches) == 1:
            return dict(matches[0])
        if len(matches) > 1:
            return None

        # 3. Phonetic vowel-folding fallback (e.g. 'dipak' -> 'Deepak', 'puja' -> 'Pooja')
        q_folded = _fold_latin_vowels(q)
        if q_folded and q_folded != q:
            for r in rows:
                if _fold_latin_vowels(r["name"]) == q_folded:
                    return dict(r)
            folded_matches = [r for r in rows if q_folded in _fold_latin_vowels(r["name"])]
            if len(folded_matches) == 1:
                return dict(folded_matches[0])
        return None

    @staticmethod
    def find_customer_live(conn: sqlite3.Connection, business_id: str, query: str) -> Optional[Dict[str, Any]]:
        rows = conn.execute("SELECT * FROM customers WHERE business_id=?", (business_id,)).fetchall()
        q = normalize_command_text(query).lower()
        if not q:
            return None

        direct = SharedAIBrain._match_customer_rows(rows, q)
        if direct:
            return direct

        # Fallback: Devanagari-to-Latin transliteration
        if re.search(r"[\u0900-\u097F]", q):
            latin_q = transliterate_devanagari_to_latin(q)
            if latin_q:
                translit_match = SharedAIBrain._match_customer_rows(rows, latin_q)
                if translit_match:
                    return translit_match
                stripped_latin = re.sub(r"\bji\b", "", latin_q).strip()
                if stripped_latin and stripped_latin != latin_q:
                    return SharedAIBrain._match_customer_rows(rows, stripped_latin)
        else:
            stripped_q = re.sub(r"\bji\b", "", q).strip()
            if stripped_q and stripped_q != q:
                return SharedAIBrain._match_customer_rows(rows, stripped_q)

        return None

    @classmethod
    def _has_payment_keyword(cls, text: str) -> bool:
        return bool(cls.PAYMENT_LATIN_PATTERN.search(text) or cls.PAYMENT_DEVANAGARI_PATTERN.search(text))

    @classmethod
    def _has_debit_keyword(cls, text: str) -> bool:
        return bool(cls.DEBIT_LATIN_PATTERN.search(text) or cls.DEBIT_DEVANAGARI_PATTERN.search(text))

    @classmethod
    def _extract_amounts(cls, text: str) -> List[float]:
        """Extracts positive monetary amounts while excluding phone numbers and unit quantities."""
        cleaned = cls.PHONE_NUMBER_PATTERN.sub(" ", text)
        amounts: List[float] = []
        for m in cls.MONETARY_NUMBER_PATTERN.finditer(cleaned):
            if m.group("unit") and not m.group("currency"):
                continue
            val = float(m.group("num"))
            if m.group("sign") == "-":
                val = -val
            if val > 0:
                amounts.append(val)
        return amounts

    @classmethod
    def _extract_customer_candidates(cls, text: str) -> List[str]:
        """Extracts candidate customer names or phone numbers from Hinglish, English, or Devanagari commands."""
        candidates: List[str] = []
        phones = cls.PHONE_NUMBER_PATTERN.findall(text)
        text_no_phone = cls.PHONE_NUMBER_PATTERN.sub(" ", text)
        text_no_phone = re.sub(r"\s+", " ", text_no_phone).strip()

        def _clean_name(raw: str) -> str:
            cleaned = raw.strip(" ,.:;-")
            cleaned = re.sub(
                r"^(?:add|record|log|note|enter|mark|please|kripya|कृपया)\s+",
                "",
                cleaned,
                flags=re.IGNORECASE,
            )
            cleaned = re.sub(
                r"(?:\s+(?:ki|ka|ke|ko|ne|se|for|from|to|by|of|की|का|के|को|ने|से))+$",
                "",
                cleaned,
                flags=re.IGNORECASE,
            )
            return cleaned.strip(" ,.:;-")

        # 1. Suffix pattern: e.g. "Add 500 debt for Ramesh", "Received 200 from Ramesh Kumar"
        m_suffix = re.search(
            r"\b(?:for|from|to|by)\s+([a-z\u0900-\u097F][a-z\u0900-\u097F\s.'-]*?)"
            r"(?:\s+(?:ka|ki|ke|ko|ne|udhaari|udhari|udhaar|udhar|debt|baaki|baki|"
            r"jama|paid|payment|received|likho|likh|karo|kiye|karen|do|"
            r"दिया|दिए|जमा|उधारी|उधार|बाकी|लिखो|किए)\b.*)?$",
            text_no_phone,
            flags=re.IGNORECASE,
        )
        if m_suffix:
            cand = _clean_name(m_suffix.group(1))
            if cand:
                candidates.append(cand)

        # 2. Prefix pattern: text before first amount, currency symbol, or ledger keyword
        m_split = re.search(
            r"(?:\b(?:rs\.?|inr|rupees|rupaye|udhaari|udhari|udhaar|udhar|debt|baaki|baki|"
            r"jama|jamaa|paid|payment|received|receive|diye|diya|chukaaye|chukaye|chukaya|"
            r"wapas|vapas|clear|cleared|settled|credit|due|dues)\b|"
            r"₹|\d+|(?<![\u0900-\u097F])(?:रुपये|रुपए|रु|उधारी|उधार|बाकी|बाक़ी|कर्ज|कर्ज़|बकाया|"
            r"जमा|दिए|दिये|दिया|चुकाए|चुकाये|चुकाया|वापस|भुगतान|पेमेंट)(?![\u0900-\u097F]))",
            text_no_phone,
            flags=re.IGNORECASE,
        )
        if m_split and m_split.start() > 0:
            cand = _clean_name(text_no_phone[:m_split.start()])
            if cand and cand not in candidates:
                candidates.append(cand)

        for ph in phones:
            if ph not in candidates:
                candidates.append(ph)

        return candidates

    @classmethod
    def _find_unique_customer_in_message(
        cls, conn: sqlite3.Connection, business_id: str, text: str
    ) -> Optional[Dict[str, Any]]:
        rows = conn.execute("SELECT * FROM customers WHERE business_id=?", (business_id,)).fetchall()
        low = text.lower()
        translit = transliterate_devanagari_to_latin(text) if re.search(r"[\u0900-\u097F]", text) else low
        matched: List[sqlite3.Row] = []
        for r in rows:
            full_name = r["name"].lower().strip()
            first_token = full_name.split()[0] if full_name else ""
            if (full_name and (full_name in low or full_name in translit)) or (
                first_token and len(first_token) >= 2 and (
                    re.search(rf"\b{re.escape(first_token)}\b", low)
                    or re.search(rf"\b{re.escape(first_token)}\b", translit)
                )
            ):
                matched.append(r)
        return dict(matched[0]) if len(matched) == 1 else None

    @staticmethod
    def load_recent_feedback(
        conn: sqlite3.Connection,
        business_id: str,
        limit: int = MAX_FEEDBACK_CONTEXT_ITEMS
    ) -> List[Dict[str, Any]]:
        """Loads up to MAX_FEEDBACK_CONTEXT_ITEMS recent resolved proposal outcomes strictly for business_id."""
        _ensure_feedback_table(conn)
        bounded = min(max(int(limit), 1), MAX_FEEDBACK_CONTEXT_ITEMS)
        rows = conn.execute(
            """
            SELECT proposal_id, action_type, decision, reason, payload_json, fingerprint, channel, created_at
            FROM proposal_feedback
            WHERE business_id = ?
            ORDER BY created_at DESC
            LIMIT ?
            """,
            (business_id, bounded),
        ).fetchall()
        outcomes: List[Dict[str, Any]] = []
        for r in rows:
            outcomes.append({
                "proposal_id": r["proposal_id"],
                "action_type": r["action_type"],
                "decision": r["decision"],
                "reason": r["reason"],
                "payload": json.loads(r["payload_json"]) if r["payload_json"] else {},
                "fingerprint": r["fingerprint"],
                "channel": r["channel"],
                "created_at": r["created_at"],
            })
        return outcomes

    @staticmethod
    def check_rejected_cycle(
        conn: sqlite3.Connection,
        business_id: str,
        fingerprint: str,
        cooldown_hours: int = DEFAULT_REJECTION_COOLDOWN_HOURS
    ) -> Optional[Dict[str, Any]]:
        """Circuit breaker: returns prior rejection if identical proposal was rejected within cooldown window."""
        _ensure_feedback_table(conn)
        row = conn.execute(
            """
            SELECT proposal_id, reason, created_at, channel
            FROM proposal_feedback
            WHERE business_id = ? AND fingerprint = ? AND decision = 'rejected'
            ORDER BY created_at DESC
            LIMIT 1
            """,
            (business_id, fingerprint),
        ).fetchone()
        if not row:
            return None
        try:
            rejected_at = parse_iso(row["created_at"])
            if datetime.now(timezone.utc) - rejected_at <= timedelta(hours=cooldown_hours):
                return {
                    "proposal_id": row["proposal_id"],
                    "reason": row["reason"] or "Previously rejected",
                    "created_at": row["created_at"],
                    "channel": row["channel"],
                }
        except Exception:
            return None
        return None

    @staticmethod
    def _create_ledger_proposal(
        conn: sqlite3.Connection,
        business_id: str,
        actor_id: str,
        cust: Dict[str, Any],
        amount: float,
        message: str,
        locale: str,
        entry_type: str = "debit",
        parsed_via: str = "regex",
    ) -> Dict[str, Any]:
        proposal_id = "prop_" + str(uuid.uuid4())
        ts = utc_now()
        expires_at = (datetime.now(timezone.utc) + timedelta(hours=1)).isoformat()
        payload = {
            "action": "record_ledger_entry",
            "customer_id": cust["id"],
            "customer_name": cust["name"],
            "entry_type": entry_type if entry_type in ("debit", "credit") else "debit",
            "amount": amount,
            "notes": f"AI command ({parsed_via}): {message}",
            "original_message": message,
            "parsed_via": parsed_via,
        }

        conn.execute(
            "INSERT INTO proposals VALUES(?,?,?,?,?,?,?,?,?,?)",
            (proposal_id, business_id, actor_id, f"ledger.{payload['entry_type']}", json.dumps(payload),
             "pending_approval", expires_at, ts, None, None)
        )

        delta = amount if payload["entry_type"] == "debit" else -amount
        return {
            "type": "proposal_created",
            "proposal_id": proposal_id,
            "requires_approval": True,
            "parsed_via": parsed_via,
            "message": f"Prastav tayyar hai: {cust['name']} ke khate mein ₹{amount:.2f} {payload['entry_type']} darj karne ke liye approval chahiye.",
            "proposal": {
                "id": proposal_id,
                "customer_name": cust["name"],
                "amount": amount,
                "entry_type": payload["entry_type"],
                "current_balance": cust["current_balance"],
                "new_balance": round(cust["current_balance"] + delta, 2),
                "expires_at": expires_at
            },
            "locale": locale
        }

    @staticmethod
    def _parse_via_groq_gateway(
        conn: sqlite3.Connection,
        business_id: str,
        actor_id: str,
        message: str,
        locale: str,
        role: str = "finance",
    ) -> Optional[Dict[str, Any]]:
        """
        Routes Hinglish khata commands that fail regex matching through the
        shared Groq gateway with tenant- and role-isolated feedback context.
        """
        provider = sandbox_config.get_model_provider()
        if provider == "mock":
            return None

        feedback_examples = feedback_store.query_feedback(
            tenant_id=business_id,
            role=role,
            categories=["hinglish_khata", "mrr_variance", "approval_outcome"],
            limit=5,
        )
        customers = [
            dict(r)["name"]
            for r in conn.execute("SELECT name FROM customers WHERE business_id=?", (business_id,)).fetchall()
        ]
        evidence = [
            {"source": "hinglish_command", "key": "message", "value": message, "confidence": 1.0},
            {"source": "tenant_customers", "key": "known_customers", "value": customers, "confidence": 1.0},
        ]
        context = {
            "tenant_id": business_id,
            "role": normalize_role(role),
            "locale": locale,
            "feedback_examples": feedback_examples,
        }

        try:
            model = get_model(provider)
            raw_rec = model.generate_recommendation("credit_recovery", message, evidence, context)
        except Exception:
            return None

        structured = raw_rec.get("structured_payload") or {}
        action = structured.get("action")
        cname = structured.get("customer_name")
        amount_val = structured.get("amount")
        entry_type = structured.get("entry_type", "debit")

        if action == "record_ledger_entry" and cname and amount_val is not None:
            try:
                amount = float(amount_val)
            except (TypeError, ValueError):
                return None
            if amount <= 0:
                return None
            cust = SharedAIBrain.find_customer_live(conn, business_id, str(cname))
            if not cust:
                return {
                    "type": "customer_not_found",
                    "message": f"Grahak '{cname}' records mein nahi mila. Naya customer add karein ya exact naam check karein.",
                    "parsed_via": "groq_gateway",
                    "locale": locale,
                }
            return SharedAIBrain._create_ledger_proposal(
                conn=conn,
                business_id=business_id,
                actor_id=actor_id,
                cust=cust,
                amount=amount,
                message=message,
                locale=locale,
                entry_type=str(entry_type),
                parsed_via="groq_gateway",
            )

        if raw_rec.get("recommendation"):
            return {
                "type": "answer",
                "message": raw_rec["recommendation"],
                "data": structured,
                "parsed_via": "groq_gateway",
                "locale": locale,
            }
        return None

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
        actor_role: Optional[str] = None,
        role: Optional[str] = None,
        formatter_transport: Optional[Callable[[Dict[str, Any], str, str], Optional[str]]] = None,
    ) -> Dict[str, Any]:
        effective_role = actor_role or role or "owner"
        Guardrails.check_prompt_injection(message)
        recent_feedback = SharedAIBrain.load_recent_feedback(conn, business_id, limit=MAX_FEEDBACK_CONTEXT_ITEMS)

        normalized = normalize_command_text(message)
        low = normalized.lower().strip()

        # 0A. Deterministic MRR Forecast Query (English & Hinglish)
        if SharedAIBrain._is_mrr_forecast_query(low):
            require_copilot_permission(effective_role, "mrr_forecast")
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
            require_copilot_permission(effective_role, "pending_approvals")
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

        if Guardrails.check_ambiguous_amount(normalized):
            return {
                "type": "clarification_needed",
                "message": "Kripya nishchit rashi (exact amount) batayein. Udhaaran ke liye: 'Ramesh ka ₹500 udhaari likho'.",
                "feedback_context": recent_feedback,
                "locale": locale
            }

        parsed = parse_hinglish_command(normalized)

        # 1. Total Sales Query ("Aaj ki total sales batao", "today sales", "sales report")
        if parsed.intent == "total_sales_query":
            require_copilot_permission(effective_role, "sales_query")
            rows = conn.execute("SELECT SUM(total_amount) as total, COUNT(*) as count FROM sales WHERE business_id=?", (business_id,)).fetchone()
            total = rows["total"] or 0.0
            count = rows["count"] or 0
            return {
                "type": "answer",
                "message": f"Dukaan ki kul sales ₹{total:,.2f} hai ({count} transactions).",
                "data": {"total_sales": total, "transaction_count": count},
                "feedback_context": recent_feedback,
                "locale": locale
            }

        # 2. Financial Proposal: Distinct Payment (credit) vs Debt/Udhaari (debit) classification
        hinglish_parsed = parsed
        has_payment = SharedAIBrain._has_payment_keyword(low)
        has_debit = SharedAIBrain._has_debit_keyword(low)
        is_balance_query = any(w in low for w in ["balance", "khata", "hisab", "kitna", "how much", "batao", "बैलेंस", "खाता", "हिसाब", "कितना", "बताओ"])

        if has_payment and has_debit:
            return {
                "type": "clarification_needed",
                "message": "Aapke sandesh mein udhaari (debit) aur jama/payment (credit) dono shabd hain. Kripya alag-alag ya spasht aadesh dein.",
                "feedback_context": recent_feedback,
                "locale": locale
            }

        parsed = CanonicalKhataParser.parse(normalized)

        if has_payment or has_debit:
            amounts = SharedAIBrain._extract_amounts(low)
            if not amounts:
                # Allow balance queries like "Ramesh ka baaki kitna hai" to fall through to balance check
                if not (is_balance_query and not re.search(r"\d+", low)):
                    return {
                        "type": "clarification_needed",
                        "message": "Kripya nishchit rashi (exact positive amount) batayein. Udhaaran ke liye: 'Ramesh ne ₹200 jama kiye' ya 'Ramesh ki ₹500 udhaari likho'.",
                        "feedback_context": recent_feedback,
                        "locale": locale
                    }
            else:
                require_copilot_permission(effective_role, "create_proposal")
                entry_type = "credit" if has_payment else "debit"
                if (
                    parsed.parser_source == "groq"
                    and parsed.intent in ("UDHAAR_ENTRY", "JAMA_ENTRY")
                    and parsed.amount
                    and parsed.amount > 0
                ):
                    amount = round(float(parsed.amount), 2)
                else:
                    amount = round(sum(amounts), 2)

                candidates = SharedAIBrain._extract_customer_candidates(low)
                if parsed.customer_name and parsed.customer_name not in candidates:
                    candidates.insert(0, parsed.customer_name)
                if parsed.phone and parsed.phone not in candidates:
                    candidates.append(parsed.phone)

                cust = None
                for cand in candidates:
                    cust = SharedAIBrain.find_customer_live(conn, business_id, cand)
                    if cust:
                        break
                if not cust and not candidates:
                    cust = SharedAIBrain._find_unique_customer_in_message(conn, business_id, low)

                if not cust:
                    missing_name = candidates[0] if candidates else ""
                    if not missing_name:
                        return {
                            "type": "clarification_needed",
                            "message": "Kripya grahak ka naam batayein. Udhaaran ke liye: 'Ramesh ne ₹200 jama kiye'.",
                            "feedback_context": recent_feedback,
                            "locale": locale
                        }
                    return {
                        "type": "customer_not_found",
                        "message": f"Grahak '{missing_name}' records mein nahi mila. Naya customer add karein ya exact naam check karein.",
                        "feedback_context": recent_feedback,
                        "locale": locale
                    }

                action_type = f"ledger.{entry_type}"
                fingerprint = compute_proposal_fingerprint(
                    action_type,
                    {
                        "action": "record_ledger_entry",
                        "customer_id": cust["id"],
                        "entry_type": entry_type,
                        "amount": amount,
                    },
                )
                prior_rejection = SharedAIBrain.check_rejected_cycle(conn, business_id, fingerprint)
                if prior_rejection:
                    label = "udhaari" if entry_type == "debit" else "jama (payment)"
                    return {
                        "type": "proposal_blocked_by_feedback",
                        "cycle_breaker_triggered": True,
                        "requires_approval": False,
                        "message": (
                            f"Prastav roka gaya: {cust['name']} ke liye ₹{amount:.2f} {label} prastav "
                            f"haal hi mein reject kiya gaya tha ({prior_rejection['reason']})."
                        ),
                        "prior_rejection": prior_rejection,
                        "feedback_context": recent_feedback,
                        "locale": locale,
                    }

                proposal_resp = ProposalEngine.create_ledger_proposal(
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
                proposal_resp["parsed"] = parsed.model_dump()
                proposal_resp["feedback_context"] = recent_feedback
                return proposal_resp
        elif (
            parsed.parser_source == "groq"
            and parsed.intent in ("UDHAAR_ENTRY", "JAMA_ENTRY")
            and parsed.amount
            and parsed.amount > 0
        ):
            require_copilot_permission(effective_role, "create_proposal")
            cname = parsed.customer_name or ""
            amount = round(float(parsed.amount), 2)
            entry_type = "credit" if parsed.intent == "JAMA_ENTRY" else "debit"
            cust = SharedAIBrain.find_customer_live(conn, business_id, cname)
            if not cust and parsed.phone:
                cust = SharedAIBrain.find_customer_live(conn, business_id, parsed.phone)
            if not cust:
                return {
                    "type": "customer_not_found",
                    "message": f"Grahak '{cname}' records mein nahi mila. Naya customer add karein ya exact naam check karein.",
                    "feedback_context": recent_feedback,
                    "locale": locale
                }

            action_type = f"ledger.{entry_type}"
            fingerprint = compute_proposal_fingerprint(
                action_type,
                {
                    "action": "record_ledger_entry",
                    "customer_id": cust["id"],
                    "entry_type": entry_type,
                    "amount": amount,
                },
            )
            prior_rejection = SharedAIBrain.check_rejected_cycle(conn, business_id, fingerprint)
            if prior_rejection:
                label = "udhaari" if entry_type == "debit" else "jama (payment)"
                return {
                    "type": "proposal_blocked_by_feedback",
                    "cycle_breaker_triggered": True,
                    "requires_approval": False,
                    "message": (
                        f"Prastav roka gaya: {cust['name']} ke liye ₹{amount:.2f} {label} prastav "
                        f"haal hi mein reject kiya gaya tha ({prior_rejection['reason']})."
                    ),
                    "prior_rejection": prior_rejection,
                    "feedback_context": recent_feedback,
                    "locale": locale,
                }

            proposal_resp = ProposalEngine.create_ledger_proposal(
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
            proposal_resp["parsed"] = parsed.model_dump()
            proposal_resp["feedback_context"] = recent_feedback
            return proposal_resp

        # 3. Customer Balance Check ("Ramesh ka balance kitna hai", "how much balance does Ramesh have")
        if (
            parsed.intent == "BALANCE_INQUIRY"
            or hinglish_parsed.intent == "balance_query"
            or any(w in low for w in ["balance", "khata", "hisab"])
        ):
            require_copilot_permission(effective_role, "customer_balance")
            query_name = (
                parsed.customer_name
                or hinglish_parsed.customer_name
                or low.replace("ka", "").replace("balance", "").replace("kitna", "").replace("hai", "").replace("batao", "").strip()
            )
            if query_name:
                cust = SharedAIBrain.find_customer_live(conn, business_id, query_name)
                if cust:
                    return {
                        "type": "answer",
                        "message": f"{cust['name']} ka vartaman khata balance: ₹{cust['current_balance']:,.2f}.",
                        "data": cust,
                        "feedback_context": recent_feedback,
                        "locale": locale
                    }

        if parsed.intent == "CLARIFICATION_REQUIRED" and any(
            k in low for k in ("udhaar", "udhari", "udhaari", "udhar", "baaki", "debt", "jama", "vasooli", "paid", "received")
        ):
            return {
                "type": "clarification_needed",
                "message": parsed.message or "Kripya nishchit rashi (exact amount) batayein.",
                "locale": locale
            }

        if any(w in low for w in ["balance", "khata", "hisab", "बैलेंस", "खाता", "हिसाब"]):
            require_copilot_permission(effective_role, "customer_balance")
            words = re.sub(
                r"\b(?:ka|ki|ke|balance|khata|hisab|kitna|hai|batao|how|much|does|have|what|is|the|of)\b|"
                r"(?<![\u0900-\u097F])(?:का|की|के|बैलेंस|खाता|हिसाब|कितना|है|बताओ)(?![\u0900-\u097F])",
                " ",
                low,
                flags=re.IGNORECASE,
            )
            words = re.sub(r"\s+", " ", words).strip(" ?.")
            if words:
                cust = SharedAIBrain.find_customer_live(conn, business_id, words)
                if cust:
                    return {
                        "type": "answer",
                        "message": f"{cust['name']} ka vartaman khata balance: ₹{cust['current_balance']:,.2f}.",
                        "data": cust,
                        "locale": locale
                    }

        # 4. Shared Groq Gateway fallback for natural Hinglish khata & copilot queries
        gateway_res = SharedAIBrain._parse_via_groq_gateway(
            conn=conn,
            business_id=business_id,
            actor_id=actor_id,
            message=message,
            locale=locale,
            role=effective_role,
        )
        if gateway_res is not None:
            return gateway_res

        return {
            "type": "fallback",
            "message": "Aapka aadesh samajh nahi aaya. Try karein: 'Aaj ki total sales batao', 'Ramesh ka 500 udhaari likho', 'Ramesh ka 500 jama likho', 'MRR forecast', ya 'pending approvals'.",
            "feedback_context": recent_feedback,
            "locale": locale
        }

# ==============================================================================
# 5. PROPOSAL LIFECYCLE & MAKER-CHECKER ENGINE
# ==============================================================================

class ProposalEngine:
    @staticmethod
    def _record_feedback(
        conn: sqlite3.Connection,
        proposal_row: sqlite3.Row,
        actor_id: str,
        decision: str,
        reason: str,
        channel: str = "web",
        ts: Optional[str] = None,
    ) -> str:
        _ensure_feedback_table(conn)
        payload = json.loads(proposal_row["payload_json"]) if proposal_row["payload_json"] else {}
        fingerprint = compute_proposal_fingerprint(proposal_row["action_type"], payload)
        feedback_id = "fb_" + str(uuid.uuid4())
        created_at = ts or utc_now()
        conn.execute(
            """
            INSERT INTO proposal_feedback
            (id, proposal_id, business_id, actor_id, action_type, decision, reason, payload_json, fingerprint, channel, created_at)
            VALUES(?,?,?,?,?,?,?,?,?,?,?)
            """,
            (
                feedback_id,
                proposal_row["id"],
                proposal_row["business_id"],
                actor_id,
                proposal_row["action_type"],
                decision,
                reason,
                proposal_row["payload_json"],
                fingerprint,
                channel,
                created_at,
            ),
        )
        return feedback_id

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
        expires_in_hours: int = 1,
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
        expires_at = (datetime.now(timezone.utc) + timedelta(hours=expires_in_hours)).isoformat()
        action_type = f"ledger.{entry_type}"
        action_title = f"{customer_name} Payment (Jama)" if entry_type == "credit" else f"{customer_name} Udhaari (Debit)"
        balance_delta = amount if entry_type == "debit" else -amount
        new_balance = round(current_balance + balance_delta, 2)
        idempotency_key = f"prop_{proposal_id}"

        payload: Dict[str, Any] = {
            "action": "record_ledger_entry",
            "action_title": action_title,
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

        label = "udhaari" if entry_type == "debit" else "jama (payment)"
        msg = f"Prastav tayyar hai: {customer_name} ke khate mein ₹{amount:.2f} {label} darj karne ke liye approval chahiye."
        proposal_summary: Dict[str, Any] = {
            "id": proposal_id,
            "action_type": action_type,
            "action_title": action_title,
            "entry_type": entry_type,
            "customer_id": customer_id,
            "customer_name": customer_name,
            "amount": amount,
            "current_balance": current_balance,
            "new_balance": new_balance,
            "status": "pending_approval",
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
            "locale": locale,
        }

    @staticmethod
    def approve(
        conn: sqlite3.Connection,
        proposal_id: str,
        approver_ctx: AuthContext,
        reason: str = "Approved by authorized reviewer",
        channel: str = "web",
    ) -> Dict[str, Any]:
        # Enforce 5-tier RBAC + zero autonomous/bot self-approval (MAX_UNAPPROVED_SPENDING = 0)
        if approver_ctx.role in NON_HUMAN_ROLES or not can_approve_financial_proposal(approver_ctx.role):
            ts = utc_now()
            details = {
                "proposal_id": proposal_id,
                "role": approver_ctx.role,
                "reason": "Role not authorized to approve financial proposals (requires super_admin, finance, merchant, owner, or manager)",
            }
            conn.execute(
                "INSERT INTO audit_log VALUES(?,?,?,?,?,?,?,?)",
                (
                    str(uuid.uuid4()),
                    approver_ctx.business_id,
                    approver_ctx.user_id,
                    "proposal.approval_denied",
                    "proposal",
                    proposal_id,
                    json.dumps(details, ensure_ascii=False),
                    ts,
                ),
            )
            conn.commit()
            audit_store.record(
                tenant_id=approver_ctx.business_id,
                actor_id=approver_ctx.user_id,
                role=normalize_role(approver_ctx.role),
                action="proposal.approve",
                outcome="DENIED",
                details=details,
            )
            raise SecurityPolicyException(
                403,
                f"Security Policy Violation: Role '{approver_ctx.role}' is not authorized to approve financial proposals. Required: super_admin or finance",
            )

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

        ts = utc_now()
        # Atomic concurrency lock: status must be 'pending_approval'
        cur = conn.cursor()
        cur.execute(
            "UPDATE proposals SET status='approved', resolved_at=?, resolved_by=? WHERE id=? AND status='pending_approval'",
            (ts, approver_ctx.user_id, proposal_id)
        )
        if cur.rowcount == 0:
            raise SecurityPolicyException(409, "Conflict: Proposal has already been resolved or processed concurrently")

        feedback_id = ProposalEngine._record_feedback(
            conn=conn,
            proposal_row=p,
            actor_id=approver_ctx.user_id,
            decision="approved",
            reason=reason,
            channel=channel,
            ts=ts,
        )

        # Execute write through DatabaseWriteGateway
        payload = json.loads(p["payload_json"])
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
            result = DatabaseWriteGateway.record_ledger_entry(
                conn=conn,
                business_id=p["business_id"],
                customer_id=customer_id,
                entry_type=payload["entry_type"],
                amount=payload["amount"],
                notes=payload.get("notes", "Approved via proposal"),
                actor_id=approver_ctx.user_id,
                idempotency_key=idempotency_key
            )

            sale_result = None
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

            # Capture verified Hinglish khata correction & cleared approval outcome for recursive prompts
            original_msg = payload.get("original_message") or payload.get("notes", "")
            verified_summary = (
                f"customer={customer_name or customer_id}, "
                f"entry_type={payload['entry_type']}, amount={payload['amount']}"
            )
            feedback_entry = feedback_store.record_feedback(
                tenant_id=p["business_id"],
                category="hinglish_khata",
                input_text=original_msg,
                correction_text=verified_summary,
                created_by=approver_ctx.user_id,
                created_role=approver_ctx.role,
                metadata={
                    "proposal_id": proposal_id,
                    "entry_id": result["entry_id"],
                    "customer_name": customer_name,
                    "amount": payload["amount"],
                    "entry_type": payload["entry_type"],
                },
            )
            feedback_store.record_feedback(
                tenant_id=p["business_id"],
                category="approval_outcome",
                input_text=f"proposal:{proposal_id}",
                correction_text=f"approved by {approver_ctx.role}: {verified_summary}",
                created_by=approver_ctx.user_id,
                created_role=approver_ctx.role,
                metadata={"proposal_id": proposal_id, "status": "approved"},
            )

            # Enqueue signed n8n accounting sync event via core-engine
            n8n_dispatch = dispatch_signed_n8n_event(
                event_type="LEDGER_PROPOSAL_APPROVED",
                tenant_id=p["business_id"],
                role=approver_ctx.role,
                payload={
                    "proposal_id": proposal_id,
                    "entry_id": result["entry_id"],
                    "customer_id": customer_id,
                    "customer_name": customer_name,
                    "entry_type": payload["entry_type"],
                    "amount": payload["amount"],
                    "current_balance": result["current_balance"],
                },
            )

            response: Dict[str, Any] = {
                "success": True,
                "proposal_id": proposal_id,
                "status": "approved",
                "feedback_id": feedback_id,
                "sandbox_feedback_id": feedback_entry["id"],
                "action_type": p["action_type"],
                "execution_result": result,
                "n8n_dispatch": n8n_dispatch,
            }
            if sale_result is not None:
                response["sale_result"] = sale_result
            return response

        return {"success": True, "proposal_id": proposal_id, "status": "approved", "feedback_id": feedback_id}

    @staticmethod
    def reject(
        conn: sqlite3.Connection,
        proposal_id: str,
        actor_ctx: AuthContext,
        reason: str = "User rejected",
        channel: str = "web",
    ) -> Dict[str, Any]:
        if actor_ctx.role in NON_HUMAN_ROLES or not can_approve_financial_proposal(actor_ctx.role):
            raise SecurityPolicyException(
                403,
                f"Security Policy Violation: Role '{actor_ctx.role}' is not authorized to reject financial proposals. Required: super_admin or finance",
            )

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
             proposal_id, json.dumps({"reason": reason, "channel": channel}, ensure_ascii=False), ts)
        )
        feedback_id = ProposalEngine._record_feedback(
            conn=conn,
            proposal_row=p,
            actor_id=actor_ctx.user_id,
            decision="rejected",
            reason=reason,
            channel=channel,
            ts=ts,
        )
        return {"success": True, "proposal_id": proposal_id, "status": "rejected", "feedback_id": feedback_id}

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
        return open_db(db_path)

    # 1. Health Endpoint (Minimal check, no secrets exposed)
    @app.get("/api/v1/health")
    def superintelligence_health():
        return {
            "status": "healthy",
            "service": "dukaanmitra-superintelligence",
            "version": "1.0.0",
            "timestamp": utc_now()
        }

    # 1b. Canonical Hinglish Khata Parse Endpoint
    @app.post("/api/v1/ai/khata/parse", response_model=KhataParseResult)
    def parse_khata(body: KhataParseIn):
        text = (body.message or body.query or "").strip()
        if not text:
            raise HTTPException(status_code=400, detail="message is required")
        try:
            return CanonicalKhataParser.parse(text, context=body.context, default_phone=body.phone)
        except SecurityPolicyException as spe:
            raise HTTPException(status_code=spe.code, detail=spe.message)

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
