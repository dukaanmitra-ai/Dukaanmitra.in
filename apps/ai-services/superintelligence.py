"""
DukaanMitra Superintelligence � Shared AI Brain & Secure Business Backend
Implements:
1. Shared AI Brain: Intent Detection, Context Loading, Multilingual Parsing (Hindi, Hinglish, English), Guardrails.
2. Policy & Permissions: Token Verification, Shop Membership Enforcement, Role Restrictions.
3. Database Write Gateway & LedgerService: Atomic ledger + customer balance updates with idempotency.
4. Proposal Lifecycle (Level 3 Maker-Checker): Expiry, atomic lock, approval/rejection.
5. Production Endpoints (/api/v1/ai/* and /api/v1/health).
"""
import os, json, re, sqlite3, uuid, hmac, hashlib, logging, urllib.request, urllib.error
from datetime import datetime, timezone, timedelta
from typing import Optional, List, Dict, Any, Tuple, Callable
from fastapi import FastAPI, HTTPException, Header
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

logger = logging.getLogger(__name__)

FIVE_TIER_ROLES = ("super_admin", "finance", "delivery_lead", "sales_rep", "client")
FORBIDDEN_APPROVER_ROLES = frozenset({"bot", "ai", "system", "sales_rep", "client", "viewer", "staff"})

TIER_ALLOWED_ROLES: Dict[str, set] = {
    "super_admin": {"super_admin"},
    "finance": {"super_admin", "finance", "owner", "merchant"},
    "delivery_lead": {"super_admin", "finance", "delivery_lead", "owner", "manager", "merchant"},
}

ACTION_REQUIRED_TIER: Dict[str, str] = {
    "ledger.debit": "finance",
    "ledger.credit": "finance",
    "ADD_LEDGER_ENTRY": "finance",
    "stock_change": "delivery_lead",
    "inventory.stock_change": "delivery_lead",
    "website.launch_handover": "super_admin",
    "mowglai.launch": "super_admin",
    "sandbox.procurement": "finance",
    "sandbox.pricing": "finance",
    "sandbox.credit_recovery": "finance",
}

def resolve_required_tier(action_type: str, explicit_tier: Optional[str] = None) -> str:
    if explicit_tier and explicit_tier in TIER_ALLOWED_ROLES:
        return explicit_tier
    if action_type in ACTION_REQUIRED_TIER:
        return ACTION_REQUIRED_TIER[action_type]
    if action_type.startswith("ledger."):
        return "finance"
    if action_type.startswith("stock") or action_type.startswith("inventory."):
        return "delivery_lead"
    if action_type.startswith("website.") or action_type.startswith("mowglai."):
        return "super_admin"
    if action_type.startswith("sandbox."):
        return "super_admin"
    return "finance"

def emit_approval_webhook(
    event_type: str,
    proposal_data: Dict[str, Any],
    transition_data: Optional[Dict[str, Any]] = None,
    webhook_url: Optional[str] = None,
    webhook_secret: Optional[str] = None,
    timeout: float = 5.0,
) -> Tuple[bool, Optional[str]]:
    """
    Emits a standardized HMAC-SHA256 signed webhook event to n8n after a committed transition.
    Supported event types: approval.created, approval.approved, approval.rejected, approval.expired.
    """
    allowed_events = {
        "approval.created",
        "approval.approved",
        "approval.rejected",
        "approval.expired",
    }
    if event_type not in allowed_events:
        return False, f"Unsupported approval event type: {event_type}"

    target_url = (
        webhook_url
        if webhook_url is not None
        else (os.getenv("N8N_APPROVAL_WEBHOOK_URL") or "")
    ).strip()
    if not target_url:
        return False, "N8N_APPROVAL_WEBHOOK_URL not configured"

    payload = {
        "schema_version": "1.0.0",
        "event_type": event_type,
        "proposal": proposal_data,
        "transition": transition_data or {},
        "emitted_at": utc_now(),
    }
    body_bytes = json.dumps(payload, sort_keys=True, separators=(",", ":"), default=str).encode("utf-8")
    secret = (
        webhook_secret
        if webhook_secret is not None
        else (os.getenv("N8N_WEBHOOK_SECRET") or "")
    ).strip()

    headers = {
        "Content-Type": "application/json",
        "X-DukaanMitra-Event": event_type,
        "X-DukaanMitra-Tenant-Id": str(proposal_data.get("business_id", "")),
        "X-DukaanMitra-Schema-Version": "1.0.0",
    }
    if secret:
        sig = hmac.new(secret.encode("utf-8"), body_bytes, hashlib.sha256).hexdigest()
        headers["X-DukaanMitra-Signature"] = f"sha256={sig}"

    try:
        req = urllib.request.Request(target_url, data=body_bytes, headers=headers, method="POST")
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            status_code = getattr(resp, "status", 200)
            if 200 <= status_code < 300:
                return True, None
            return False, f"n8n webhook returned HTTP {status_code}"
    except Exception as exc:
        logger.warning("Failed to dispatch n8n approval webhook (%s): %s", event_type, exc)
        return False, str(exc)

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
          source_system TEXT NOT NULL DEFAULT 'proposal_engine',
          required_tier TEXT NOT NULL DEFAULT 'finance',
          decision_notes TEXT,
          FOREIGN KEY(business_id) REFERENCES businesses(id)
        );
        CREATE INDEX IF NOT EXISTS idx_proposals_biz ON proposals(business_id, status);

        CREATE TABLE IF NOT EXISTS approval_transitions(
          id TEXT PRIMARY KEY,
          proposal_id TEXT NOT NULL,
          business_id TEXT NOT NULL,
          from_status TEXT,
          to_status TEXT NOT NULL,
          actor_id TEXT NOT NULL,
          actor_role TEXT NOT NULL,
          notes TEXT,
          created_at TEXT NOT NULL,
          FOREIGN KEY(proposal_id) REFERENCES proposals(id) ON DELETE CASCADE,
          FOREIGN KEY(business_id) REFERENCES businesses(id) ON DELETE CASCADE
        );
        CREATE INDEX IF NOT EXISTS idx_approval_transitions_proposal ON approval_transitions(proposal_id, created_at);
        CREATE INDEX IF NOT EXISTS idx_approval_transitions_biz ON approval_transitions(business_id, created_at);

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
        existing_cols = {
            row[1] for row in conn.execute("PRAGMA table_info(proposals)").fetchall()
        }
        if "source_system" not in existing_cols:
            conn.execute("ALTER TABLE proposals ADD COLUMN source_system TEXT NOT NULL DEFAULT 'proposal_engine'")
        if "required_tier" not in existing_cols:
            conn.execute("ALTER TABLE proposals ADD COLUMN required_tier TEXT NOT NULL DEFAULT 'finance'")
        if "decision_notes" not in existing_cols:
            conn.execute("ALTER TABLE proposals ADD COLUMN decision_notes TEXT")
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
    "pending_approvals": {"owner", "manager", "merchant", "finance", "ops", "delivery_lead", "super_admin"},
    "sales_query": {"owner", "manager", "staff", "merchant", "finance", "ops", "growth", "sales_rep", "super_admin"},
    "customer_balance": {"owner", "manager", "staff", "merchant", "finance", "ops", "sales_rep", "super_admin"},
    "create_proposal": {"owner", "manager", "staff", "merchant", "finance", "ops", "sales_rep", "delivery_lead", "super_admin"},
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

        created = ProposalEngine.create_proposal(
            conn=conn,
            business_id=business_id,
            actor_id=actor_id,
            action_type=f"ledger.{payload['entry_type']}",
            payload=payload,
            source_system="whatsapp_ai",
            required_tier="finance",
            expires_in_minutes=60,
            proposal_id=proposal_id,
            actor_role="system",
            creation_note=f"AI command ({parsed_via}): {message}",
        )
        expires_at = created["expires_at"]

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
                amount = round(sum(amounts), 2)
                candidates = SharedAIBrain._extract_customer_candidates(low)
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
                proposal_resp["feedback_context"] = recent_feedback
                return proposal_resp
        # 3. Customer Balance Check ("Ramesh ka balance kitna hai", "how much balance does Ramesh have")
        if parsed.intent == "balance_query" and parsed.customer_name:
            require_copilot_permission(effective_role, "customer_balance")
            cust = SharedAIBrain.find_customer_live(conn, business_id, parsed.customer_name)
            if cust:
                return {
                    "type": "answer",
                    "message": f"{cust['name']} ka vartaman khata balance: ₹{cust['current_balance']:,.2f}.",
                    "data": cust,
                    "feedback_context": recent_feedback,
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
    def record_transition(
        conn: sqlite3.Connection,
        proposal_id: str,
        business_id: str,
        from_status: Optional[str],
        to_status: str,
        actor_id: str,
        actor_role: str,
        notes: Optional[str] = None,
        created_at: Optional[str] = None,
    ) -> Dict[str, Any]:
        transition_id = "tr_" + str(uuid.uuid4())
        ts = created_at or utc_now()
        conn.execute(
            """
            INSERT INTO approval_transitions (
                id, proposal_id, business_id, from_status, to_status,
                actor_id, actor_role, notes, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (transition_id, proposal_id, business_id, from_status, to_status, actor_id, actor_role, notes, ts),
        )
        return {
            "id": transition_id,
            "proposal_id": proposal_id,
            "business_id": business_id,
            "from_status": from_status,
            "to_status": to_status,
            "actor_id": actor_id,
            "actor_role": actor_role,
            "notes": notes,
            "created_at": ts,
        }

    @staticmethod
    def _enforce_approver_rbac(
        conn: sqlite3.Connection,
        proposal_row: sqlite3.Row,
        actor_ctx: AuthContext,
        disallow_self_approval: bool = False,
    ) -> None:
        role = (actor_ctx.role or "").strip().lower()
        required_tier = proposal_row["required_tier"] if "required_tier" in proposal_row.keys() and proposal_row["required_tier"] else resolve_required_tier(proposal_row["action_type"])
        allowed_roles = TIER_ALLOWED_ROLES.get(required_tier, {"super_admin"})

        if role in ("bot", "ai", "system"):
            ts_deny = utc_now()
            details = {
                "proposal_id": proposal_row["id"],
                "role": actor_ctx.role,
                "required_tier": required_tier,
                "reason": f"Blocked self-approval attempt by {role} role",
            }
            ProposalEngine.record_transition(
                conn, proposal_row["id"], proposal_row["business_id"],
                proposal_row["status"], "blocked_unauthorized",
                actor_ctx.user_id, actor_ctx.role,
                notes=details["reason"],
                created_at=ts_deny,
            )
            conn.execute(
                "INSERT INTO audit_log VALUES(?,?,?,?,?,?,?,?)",
                (
                    str(uuid.uuid4()),
                    proposal_row["business_id"],
                    actor_ctx.user_id,
                    "proposal.approval_denied",
                    "proposal",
                    proposal_row["id"],
                    json.dumps(details, ensure_ascii=False),
                    ts_deny,
                ),
            )
            audit_store.record(
                tenant_id=proposal_row["business_id"],
                actor_id=actor_ctx.user_id,
                role=normalize_role(actor_ctx.role),
                action="proposal.approve",
                outcome="DENIED",
                details=details,
            )
            raise SecurityPolicyException(403, "Security Policy Violation: System or AI bot role is not authorized to approve proposals")

        if role in FORBIDDEN_APPROVER_ROLES or role not in allowed_roles:
            ts_deny = utc_now()
            details = {
                "proposal_id": proposal_row["id"],
                "role": actor_ctx.role,
                "required_tier": required_tier,
                "reason": f"Blocked unauthorized role '{actor_ctx.role}' for required tier '{required_tier}'",
            }
            ProposalEngine.record_transition(
                conn, proposal_row["id"], proposal_row["business_id"],
                proposal_row["status"], "blocked_unauthorized",
                actor_ctx.user_id, actor_ctx.role,
                notes=details["reason"],
                created_at=ts_deny,
            )
            conn.execute(
                "INSERT INTO audit_log VALUES(?,?,?,?,?,?,?,?)",
                (
                    str(uuid.uuid4()),
                    proposal_row["business_id"],
                    actor_ctx.user_id,
                    "proposal.approval_denied",
                    "proposal",
                    proposal_row["id"],
                    json.dumps(details, ensure_ascii=False),
                    ts_deny,
                ),
            )
            audit_store.record(
                tenant_id=proposal_row["business_id"],
                actor_id=actor_ctx.user_id,
                role=normalize_role(actor_ctx.role),
                action="proposal.approve",
                outcome="DENIED",
                details=details,
            )
            raise SecurityPolicyException(
                403,
                f"Role '{actor_ctx.role}' is not authorized for required tier '{required_tier}'. Allowed: {sorted(allowed_roles)}",
            )

        if disallow_self_approval and proposal_row["actor_id"] == actor_ctx.user_id:
            ProposalEngine.record_transition(
                conn, proposal_row["id"], proposal_row["business_id"],
                proposal_row["status"], "blocked_self_approval",
                actor_ctx.user_id, actor_ctx.role,
                notes="Blocked maker-checker self-approval attempt",
            )
            raise SecurityPolicyException(
                403,
                "Maker-checker violation: Requester cannot approve or reject their own proposal",
            )

    @staticmethod
    def create_proposal(
        conn: sqlite3.Connection,
        *,
        business_id: str,
        actor_id: str,
        action_type: str,
        payload: Dict[str, Any],
        source_system: str = "proposal_engine",
        required_tier: Optional[str] = None,
        expires_in_minutes: int = 60,
        proposal_id: Optional[str] = None,
        actor_role: str = "system",
        creation_note: Optional[str] = None,
    ) -> Dict[str, Any]:
        pid = proposal_id or ("prop_" + str(uuid.uuid4()))
        ts = utc_now()
        expires_at = (datetime.now(timezone.utc) + timedelta(minutes=expires_in_minutes)).isoformat()
        tier = resolve_required_tier(action_type, explicit_tier=required_tier)

        conn.execute(
            """
            INSERT INTO proposals (
                id, business_id, actor_id, action_type, payload_json,
                status, expires_at, created_at, resolved_at, resolved_by,
                source_system, required_tier, decision_notes
            ) VALUES (?, ?, ?, ?, ?, 'pending_approval', ?, ?, NULL, NULL, ?, ?, NULL)
            """,
            (
                pid,
                business_id,
                actor_id,
                action_type,
                json.dumps(payload, ensure_ascii=False, default=str),
                expires_at,
                ts,
                source_system,
                tier,
            ),
        )
        transition = ProposalEngine.record_transition(
            conn=conn,
            proposal_id=pid,
            business_id=business_id,
            from_status=None,
            to_status="pending_approval",
            actor_id=actor_id,
            actor_role=actor_role,
            notes=creation_note or f"Created by {source_system}; routed to {tier} tier for maker-checker review",
            created_at=ts,
        )
        return {
            "id": pid,
            "proposal_id": pid,
            "business_id": business_id,
            "actor_id": actor_id,
            "action_type": action_type,
            "payload": payload,
            "status": "pending_approval",
            "expires_at": expires_at,
            "created_at": ts,
            "source_system": source_system,
            "required_tier": tier,
            "decision_notes": None,
            "transition": transition,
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
            "current_balance": current_balance,
            "new_balance": new_balance,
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

        source_sys = "whatsapp_ai" if source in ("whatsapp", "whatsapp-ai", "whatsapp_ai") else (source or "proposal_engine")
        created = ProposalEngine.create_proposal(
            conn=conn,
            business_id=business_id,
            actor_id=actor_id,
            action_type=action_type,
            payload=payload,
            source_system=source_sys,
            required_tier="finance",
            expires_in_minutes=60,
            proposal_id=proposal_id,
            actor_role="ai",
            creation_note=f"Created by Munim AI ({source_sys}); routed to finance tier for maker-checker review",
        )
        expires_at = created["expires_at"]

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
            "idempotency_key": idempotency_key,
            "expires_at": expires_at,
            "source_system": source_sys,
            "required_tier": "finance",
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
            "required_tier": "finance",
            "source_system": source_sys,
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
        decision_notes: Optional[str] = None,
        disallow_self_approval: bool = False,
        reason: str = "Approved by authorized reviewer",
        channel: str = "web",
    ) -> Dict[str, Any]:
        # Fetch proposal
        p = conn.execute("SELECT * FROM proposals WHERE id=?", (proposal_id,)).fetchone()
        if not p:
            role = (approver_ctx.role or "").strip().lower()
            if role in ("bot", "ai", "system"):
                ts_deny = utc_now()
                details = {
                    "proposal_id": proposal_id,
                    "role": approver_ctx.role,
                    "reason": f"Blocked self-approval attempt by {role} role",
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
                        ts_deny,
                    ),
                )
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
                    "Security Policy Violation: System or AI bot role is not authorized to approve proposals",
                )
            raise SecurityPolicyException(404, "Proposal not found")

        # Tenant isolation
        if approver_ctx.business_id != "*" and p["business_id"] != approver_ctx.business_id:
            ProposalEngine.record_transition(
                conn, p["id"], p["business_id"], p["status"], "blocked_tenant_mismatch",
                approver_ctx.user_id, approver_ctx.role,
                notes=f"Blocked cross-tenant approval attempt from shop '{approver_ctx.business_id}'",
            )
            raise SecurityPolicyException(403, "Access denied: Proposal belongs to another shop")

        # 5-tier RBAC enforcement (never trusts requester or bot roles)
        ProposalEngine._enforce_approver_rbac(conn, p, approver_ctx, disallow_self_approval=disallow_self_approval)

        # Expiry check
        if datetime.now(timezone.utc) > parse_iso(p["expires_at"]):
            ts_exp = utc_now()
            cur_exp = conn.execute(
                "UPDATE proposals SET status='expired', resolved_at=? WHERE id=? AND status='pending_approval'",
                (ts_exp, proposal_id),
            )
            if cur_exp.rowcount > 0:
                ProposalEngine.record_transition(
                    conn, p["id"], p["business_id"], "pending_approval", "expired",
                    approver_ctx.user_id, approver_ctx.role,
                    notes="Proposal expired prior to approval attempt",
                    created_at=ts_exp,
                )
            raise SecurityPolicyException(400, "Proposal has expired and cannot be approved")

        # Atomic concurrency lock: status must be 'pending_approval'
        ts = utc_now()
        cur = conn.cursor()
        cur.execute(
            "UPDATE proposals SET status='approved', resolved_at=?, resolved_by=?, decision_notes=? WHERE id=? AND status='pending_approval'",
            (ts, approver_ctx.user_id, decision_notes, proposal_id),
        )
        if cur.rowcount == 0:
            raise SecurityPolicyException(409, "Conflict: Proposal has already been resolved or processed concurrently")

        transition = ProposalEngine.record_transition(
            conn=conn,
            proposal_id=proposal_id,
            business_id=p["business_id"],
            from_status="pending_approval",
            to_status="approved",
            actor_id=approver_ctx.user_id,
            actor_role=approver_ctx.role,
            notes=decision_notes or f"Approved by {approver_ctx.role}",
            created_at=ts,
        )

        feedback_id = ProposalEngine._record_feedback(
            conn=conn,
            proposal_row=p,
            actor_id=approver_ctx.user_id,
            decision="approved",
            reason=decision_notes or reason,
            channel=channel,
            ts=ts,
        )

        # Execute domain write through authoritative gateway
        payload = json.loads(p["payload_json"])
        action_type = p["action_type"]
        source_system = p["source_system"] if "source_system" in p.keys() else "proposal_engine"
        required_tier = p["required_tier"] if "required_tier" in p.keys() else resolve_required_tier(action_type)

        if payload.get("action") == "record_ledger_entry" or action_type in ("ledger.debit", "ledger.credit"):
            customer_id = payload.get("customer_id")
            customer_name = payload.get("customer_name")
            if not customer_id and customer_name:
                existing_cust = SharedAIBrain.find_customer_live(conn, p["business_id"], customer_name)
                if existing_cust:
                    customer_id = existing_cust["id"]
                    customer_name = existing_cust["name"]
                else:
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
                idempotency_key=idempotency_key,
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
                "action_type": action_type,
                "source_system": source_system,
                "required_tier": required_tier,
                "resolved_by": approver_ctx.user_id,
                "resolved_at": ts,
                "decision_notes": decision_notes,
                "transition": transition,
                "feedback_id": feedback_id,
                "sandbox_feedback_id": feedback_entry["id"],
                "execution_result": result,
                "n8n_dispatch": n8n_dispatch,
            }
            if sale_result is not None:
                response["sale_result"] = sale_result
            return response

        if action_type in ("stock_change", "inventory.stock_change"):
            product_id = payload["product_id"]
            delta = float(payload["delta"])
            stock_reason = payload.get("reason", "Approved stock change")
            prod = conn.execute(
                "SELECT * FROM products WHERE id=? AND business_id=?",
                (product_id, p["business_id"]),
            ).fetchone()
            if not prod:
                raise SecurityPolicyException(404, "Product no longer exists")
            newq = prod["quantity"] + delta
            if newq < 0:
                raise SecurityPolicyException(400, "Stock cannot become negative")
            conn.execute("UPDATE products SET quantity=?, updated_at=? WHERE id=?", (newq, ts, product_id))
            conn.execute(
                "INSERT INTO stock_movements VALUES(?,?,?,?,?,?,?)",
                (str(uuid.uuid4()), p["business_id"], product_id, delta, stock_reason, approver_ctx.user_id, ts),
            )
            conn.execute(
                "INSERT INTO audit_log VALUES(?,?,?,?,?,?,?,?)",
                (
                    str(uuid.uuid4()),
                    p["business_id"],
                    approver_ctx.user_id,
                    "agent.action.approved",
                    "product",
                    product_id,
                    json.dumps({"delta": delta, "new_quantity": newq, "proposal_id": proposal_id}, ensure_ascii=False),
                    ts,
                ),
            )
            return {
                "success": True,
                "proposal_id": proposal_id,
                "status": "approved",
                "action_type": action_type,
                "source_system": source_system,
                "required_tier": required_tier,
                "resolved_by": approver_ctx.user_id,
                "resolved_at": ts,
                "decision_notes": decision_notes,
                "transition": transition,
                "feedback_id": feedback_id,
                "quantity": newq,
                "execution_result": {"product_id": product_id, "delta": delta, "quantity": newq},
            }

        if action_type in ("website.launch_handover", "mowglai.launch"):
            project_id = payload.get("project_id", "")
            cert_id = f"CERT-{uuid.uuid4().hex[:12].upper()}"
            handover_url = payload.get("handover_url") or f"/api/v1/mowglai/preview/{project_id}"
            exec_res = {
                "project_id": project_id,
                "certificate_id": cert_id,
                "handover_url": handover_url,
                "status": "approved_for_launch",
            }
            conn.execute(
                "INSERT INTO audit_log VALUES(?,?,?,?,?,?,?,?)",
                (
                    str(uuid.uuid4()),
                    p["business_id"],
                    approver_ctx.user_id,
                    "website.launch.approved",
                    "mowglai_project",
                    project_id,
                    json.dumps(exec_res, ensure_ascii=False),
                    ts,
                ),
            )
            return {
                "success": True,
                "proposal_id": proposal_id,
                "status": "approved",
                "action_type": action_type,
                "source_system": source_system,
                "required_tier": required_tier,
                "resolved_by": approver_ctx.user_id,
                "resolved_at": ts,
                "decision_notes": decision_notes,
                "transition": transition,
                "feedback_id": feedback_id,
                "execution_result": exec_res,
            }

        conn.execute(
            "INSERT INTO audit_log VALUES(?,?,?,?,?,?,?,?)",
            (
                str(uuid.uuid4()),
                p["business_id"],
                approver_ctx.user_id,
                "proposal.approved",
                "proposal",
                proposal_id,
                json.dumps({"action_type": action_type, "decision_notes": decision_notes}, ensure_ascii=False),
                ts,
            ),
        )
        return {
            "success": True,
            "proposal_id": proposal_id,
            "status": "approved",
            "action_type": action_type,
            "source_system": source_system,
            "required_tier": required_tier,
            "resolved_by": approver_ctx.user_id,
            "resolved_at": ts,
            "decision_notes": decision_notes,
            "transition": transition,
            "feedback_id": feedback_id,
        }

    @staticmethod
    def reject(
        conn: sqlite3.Connection,
        proposal_id: str,
        actor_ctx: AuthContext,
        reason: str = "User rejected",
        decision_notes: Optional[str] = None,
        disallow_self_approval: bool = False,
        channel: str = "web",
    ) -> Dict[str, Any]:
        p = conn.execute("SELECT * FROM proposals WHERE id=?", (proposal_id,)).fetchone()
        if not p:
            raise SecurityPolicyException(404, "Proposal not found")

        if actor_ctx.business_id != "*" and p["business_id"] != actor_ctx.business_id:
            ProposalEngine.record_transition(
                conn, p["id"], p["business_id"], p["status"], "blocked_tenant_mismatch",
                actor_ctx.user_id, actor_ctx.role,
                notes=f"Blocked cross-tenant rejection attempt from shop '{actor_ctx.business_id}'",
            )
            raise SecurityPolicyException(403, "Access denied: Proposal belongs to another shop")

        ProposalEngine._enforce_approver_rbac(conn, p, actor_ctx, disallow_self_approval=disallow_self_approval)

        ts = utc_now()
        final_notes = decision_notes if decision_notes is not None else reason
        cur = conn.execute(
            "UPDATE proposals SET status='rejected', resolved_at=?, resolved_by=?, decision_notes=? WHERE id=? AND status='pending_approval'",
            (ts, actor_ctx.user_id, final_notes, proposal_id),
        )
        if cur.rowcount == 0:
            raise SecurityPolicyException(409, f"Proposal is already {p['status']}")

        transition = ProposalEngine.record_transition(
            conn=conn,
            proposal_id=proposal_id,
            business_id=p["business_id"],
            from_status="pending_approval",
            to_status="rejected",
            actor_id=actor_ctx.user_id,
            actor_role=actor_ctx.role,
            notes=final_notes,
            created_at=ts,
        )
        conn.execute(
            "INSERT INTO audit_log VALUES(?,?,?,?,?,?,?,?)",
            (
                str(uuid.uuid4()),
                p["business_id"],
                actor_ctx.user_id,
                "proposal.rejected",
                "proposal",
                proposal_id,
                json.dumps({"reason": final_notes, "channel": channel}, ensure_ascii=False),
                ts,
            ),
        )
        feedback_id = ProposalEngine._record_feedback(
            conn=conn,
            proposal_row=p,
            actor_id=actor_ctx.user_id,
            decision="rejected",
            reason=final_notes,
            channel=channel,
            ts=ts,
        )
        return {
            "success": True,
            "proposal_id": proposal_id,
            "status": "rejected",
            "resolved_by": actor_ctx.user_id,
            "resolved_at": ts,
            "decision_notes": final_notes,
            "transition": transition,
            "feedback_id": feedback_id,
        }

# ==============================================================================
# 6. FASTAPI PRODUCTION ROUTE REGISTRATION (/api/v1/ai/*)
# ==============================================================================

class AiCommandIn(BaseModel):
    message: str = Field(min_length=1)
    locale: str = "hi-IN"
    channel: str = "web"
    shopId: Optional[str] = None

class ProposalCreateIn(BaseModel):
    action_type: str = Field(min_length=1)
    payload: Dict[str, Any] = Field(default_factory=dict)
    source_system: str = "proposal_engine"
    required_tier: Optional[str] = None
    expires_in_minutes: int = 60
    shopId: Optional[str] = None
    creation_note: Optional[str] = None

class ProposalApproveIn(BaseModel):
    decision_notes: Optional[str] = None

class ProposalRejectIn(BaseModel):
    reason: Optional[str] = "Rejected by authorized reviewer"
    decision_notes: Optional[str] = None

def _matches_domain(action_type: str, source_system: str, domain: str) -> bool:
    d = (domain or "all").strip().lower()
    if d in ("", "all"):
        return True
    if d == "khata":
        return action_type.startswith("ledger.") or action_type == "ADD_LEDGER_ENTRY" or source_system in ("whatsapp_ai", "dukaan_in_next")
    if d == "stock":
        return action_type in ("stock_change", "inventory.stock_change") or source_system == "inventory_agent"
    if d == "sandbox":
        return action_type.startswith("sandbox.") or source_system == "agent_sandbox"
    if d == "website":
        return action_type in ("website.launch_handover", "mowglai.launch") or source_system == "mowglai_agent"
    return True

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
                if res.get("type") == "proposal_created":
                    emit_approval_webhook(
                        "approval.created",
                        {
                            "proposal_id": res["proposal_id"],
                            "business_id": target_shop,
                            "action_type": res["action_type"],
                            "source_system": res.get("source_system", body.channel),
                            "required_tier": res.get("required_tier", "finance"),
                            "status": "pending_approval",
                        },
                    )
                return res
            except SecurityPolicyException as spe:
                raise HTTPException(status_code=spe.code, detail=spe.message)

    # 3. Unified Proposal Submission Endpoint
    @app.post("/api/v1/ai/proposals")
    def create_proposal_endpoint(body: ProposalCreateIn, authorization: Optional[str] = Header(default=None)):
        with get_conn() as conn:
            try:
                auth_ctx = verify_token(conn, authorization)
                target_shop = verify_shop_membership(conn, auth_ctx, body.shopId)
                created = ProposalEngine.create_proposal(
                    conn=conn,
                    business_id=target_shop,
                    actor_id=auth_ctx.user_id,
                    action_type=body.action_type,
                    payload=body.payload,
                    source_system=body.source_system,
                    required_tier=body.required_tier,
                    expires_in_minutes=body.expires_in_minutes,
                    actor_role=auth_ctx.role,
                    creation_note=body.creation_note,
                )
                conn.commit()
                emit_approval_webhook("approval.created", created, created.get("transition"))
                return created
            except SecurityPolicyException as spe:
                raise HTTPException(status_code=spe.code, detail=spe.message)

    # 4. Unified Proposals Queue List
    @app.get("/api/v1/ai/proposals")
    def list_proposals(
        shopId: Optional[str] = None,
        status: str = "pending_approval",
        domain: str = "all",
        authorization: Optional[str] = Header(default=None),
    ):
        with get_conn() as conn:
            try:
                auth_ctx = verify_token(conn, authorization)
                require_copilot_permission(auth_ctx.role, "pending_approvals")
                if auth_ctx.role == "super_admin" and not shopId:
                    where_clauses = []
                    params: List[Any] = []
                    if status and status != "all":
                        where_clauses.append("p.status = ?")
                        params.append(status)
                    where_sql = ("WHERE " + " AND ".join(where_clauses)) if where_clauses else ""
                    rows = conn.execute(
                        f"""
                        SELECT p.*, b.name AS store_name, u.display_name AS requester_name
                        FROM proposals p
                        LEFT JOIN businesses b ON b.id = p.business_id
                        LEFT JOIN users u ON u.id = p.actor_id
                        {where_sql}
                        ORDER BY p.created_at DESC
                        """,
                        tuple(params),
                    ).fetchall()
                    pending_count = conn.execute(
                        "SELECT COUNT(*) AS c FROM proposals WHERE status='pending_approval'"
                    ).fetchone()["c"]
                else:
                    target_shop = verify_shop_membership(conn, auth_ctx, shopId)
                    if status and status != "all":
                        rows = conn.execute(
                            """
                            SELECT p.*, b.name AS store_name, u.display_name AS requester_name
                            FROM proposals p
                            LEFT JOIN businesses b ON b.id = p.business_id
                            LEFT JOIN users u ON u.id = p.actor_id
                            WHERE p.business_id=? AND p.status=?
                            ORDER BY p.created_at DESC
                            """,
                            (target_shop, status),
                        ).fetchall()
                    else:
                        rows = conn.execute(
                            """
                            SELECT p.*, b.name AS store_name, u.display_name AS requester_name
                            FROM proposals p
                            LEFT JOIN businesses b ON b.id = p.business_id
                            LEFT JOIN users u ON u.id = p.actor_id
                            WHERE p.business_id=?
                            ORDER BY p.created_at DESC
                            """,
                            (target_shop,),
                        ).fetchall()
                    pending_count = conn.execute(
                        "SELECT COUNT(*) AS c FROM proposals WHERE business_id=? AND status='pending_approval'",
                        (target_shop,),
                    ).fetchone()["c"]
                result = []
                for r in rows:
                    source_sys = r["source_system"] if "source_system" in r.keys() else "proposal_engine"
                    if not _matches_domain(r["action_type"], source_sys, domain):
                        continue
                    transitions = conn.execute(
                        "SELECT id, from_status, to_status, actor_id, actor_role, notes, created_at FROM approval_transitions WHERE proposal_id=? ORDER BY created_at ASC",
                        (r["id"],),
                    ).fetchall()
                    result.append({
                        "id": r["id"],
                        "business_id": r["business_id"],
                        "store_name": r["store_name"] or r["business_id"],
                        "actor_id": r["actor_id"],
                        "requester_name": r["requester_name"] or r["actor_id"],
                        "action_type": r["action_type"],
                        "source_system": source_sys,
                        "required_tier": r["required_tier"] if "required_tier" in r.keys() else resolve_required_tier(r["action_type"]),
                        "payload": json.loads(r["payload_json"]),
                        "status": r["status"],
                        "expires_at": r["expires_at"],
                        "created_at": r["created_at"],
                        "resolved_at": r["resolved_at"],
                        "resolved_by": r["resolved_by"],
                        "decision_notes": r["decision_notes"] if "decision_notes" in r.keys() else None,
                        "transitions": [dict(t) for t in transitions],
                    })
                return {"proposals": result, "pending_count": pending_count}
            except SecurityPolicyException as spe:
                raise HTTPException(status_code=spe.code, detail=spe.message)

    # 5. Proposal Approval Endpoint
    @app.post("/api/v1/ai/proposals/{proposal_id}/approve")
    def approve_proposal(
        proposal_id: str,
        body: Optional[ProposalApproveIn] = None,
        authorization: Optional[str] = Header(default=None),
    ):
        with get_conn() as conn:
            try:
                auth_ctx = verify_token(conn, authorization)
                notes = body.decision_notes if body else None
                res = ProposalEngine.approve(conn, proposal_id, auth_ctx, decision_notes=notes)
                conn.commit()
                emit_approval_webhook(
                    "approval.approved",
                    {
                        "proposal_id": proposal_id,
                        "business_id": auth_ctx.business_id,
                        "action_type": res.get("action_type"),
                        "source_system": res.get("source_system"),
                        "required_tier": res.get("required_tier"),
                        "status": "approved",
                        "resolved_by": auth_ctx.user_id,
                        "decision_notes": notes,
                    },
                    res.get("transition"),
                )
                return res
            except SecurityPolicyException as spe:
                conn.commit()
                if spe.code == 400 and "expired" in spe.message.lower():
                    emit_approval_webhook(
                        "approval.expired",
                        {"proposal_id": proposal_id, "status": "expired"},
                    )
                raise HTTPException(status_code=spe.code, detail=spe.message)

    # 6. Proposal Rejection Endpoint
    @app.post("/api/v1/ai/proposals/{proposal_id}/reject")
    def reject_proposal(
        proposal_id: str,
        body: Optional[ProposalRejectIn] = None,
        authorization: Optional[str] = Header(default=None),
    ):
        with get_conn() as conn:
            try:
                auth_ctx = verify_token(conn, authorization)
                reason = (body.decision_notes or body.reason) if body else "Rejected by user"
                res = ProposalEngine.reject(
                    conn,
                    proposal_id,
                    auth_ctx,
                    reason=reason or "Rejected by user",
                    decision_notes=reason,
                )
                conn.commit()
                emit_approval_webhook(
                    "approval.rejected",
                    {
                        "proposal_id": proposal_id,
                        "business_id": auth_ctx.business_id,
                        "status": "rejected",
                        "resolved_by": auth_ctx.user_id,
                        "decision_notes": reason,
                    },
                    res.get("transition"),
                )
                return res
            except SecurityPolicyException as spe:
                conn.commit()
                raise HTTPException(status_code=spe.code, detail=spe.message)
