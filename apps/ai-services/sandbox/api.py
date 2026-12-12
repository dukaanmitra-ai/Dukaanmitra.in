"""
DukaanMitra AI Engineering Sandbox - Fast-API Router
Exposes the controlled 7-step Agent Execution Lifecycle and Policy Gates.
"""

import base64
import hashlib
import hmac
import json
import os
import sqlite3
import time
import uuid
from datetime import datetime, timezone
from typing import Optional, Tuple
from fastapi import APIRouter, HTTPException, Header
from .schemas import (
    AgentRunRequest,
    AgentRunResponse,
    HealthStatus,
    AgentRecommendation,
    EvidenceItem,
)
from .config import config
from .agents.registry import AGENTS, list_registered_agents
from .security.policy import evaluate_request
from .providers.factory import get_model
from rbac_bridge import emit_rbac_denial, is_canonical_role
from .webhooks import emit_n8n_recommendation_webhook

router = APIRouter()


def _verify_sandbox_caller(
    authorization: Optional[str],
    core_auth_context: Optional[str],
    core_auth_signature: Optional[str],
) -> Tuple[str, str, Optional[str]]:
    """
    Verifies caller identity & 5-tier role from either:
    1. Signed internal gateway headers (`X-Core-Auth-Context` + `X-Core-Auth-Signature`), or
    2. Bearer token in SQLite `auth_tokens`.
    Fails closed with HTTP 401/403 when missing, expired, or unrecognized.
    Returns (user_id, verified_role, tenant_id).
    """
    # Path 1: Signed internal gateway context
    if isinstance(core_auth_context, str) and core_auth_context and isinstance(core_auth_signature, str) and core_auth_signature:
        secret = os.getenv("CORE_ENGINE_INTERNAL_SECRET", "").strip()
        if not secret:
            raise HTTPException(status_code=401, detail="Signed context verification secret is not configured.")
        expected_sig = hmac.new(secret.encode("utf-8"), core_auth_context.encode("utf-8"), hashlib.sha256).hexdigest()
        if not hmac.compare_digest(expected_sig, core_auth_signature.strip()):
            emit_rbac_denial(
                service="sandbox-api",
                surface="copilot",
                action="sandbox.auth",
                resource="/v1/agents/run",
                reason="Invalid signed auth context signature",
                status_code=401,
            )
            raise HTTPException(status_code=401, detail="Invalid signed auth context signature.")
        try:
            padded = core_auth_context + "=" * (-len(core_auth_context) % 4)
            parsed = json.loads(base64.urlsafe_b64decode(padded.encode("utf-8")).decode("utf-8"))
        except Exception:
            raise HTTPException(status_code=401, detail="Malformed signed auth context.")
        exp = parsed.get("exp")
        if not isinstance(exp, (int, float)) or exp <= time.time():
            raise HTTPException(status_code=401, detail="Signed auth context has expired.")
        uid = parsed.get("uid")
        role = parsed.get("role")
        tenant = parsed.get("storeId") or parsed.get("shopId")
        if not isinstance(uid, str) or not uid.strip():
            raise HTTPException(status_code=401, detail="Missing uid in signed auth context.")
        if not is_canonical_role(role):
            emit_rbac_denial(
                service="sandbox-api",
                surface="copilot",
                actor_id=uid,
                role=str(role),
                tenant_id=tenant,
                action="sandbox.auth",
                resource="/v1/agents/run",
                reason=f"Unrecognized role '{role}'",
                status_code=403,
            )
            raise HTTPException(status_code=403, detail=f"Unrecognized role '{role}'.")
        return uid.strip(), role, tenant

    # Path 2: Bearer token lookup in SQLite auth_tokens
    if isinstance(authorization, str) and authorization.startswith("Bearer "):
        token = authorization.split(" ", 1)[1].strip()
        db_path = os.getenv(
            "DUKAANMITRA_DB",
            os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "dukaanmitra.db"),
        )
        if os.path.exists(db_path):
            conn = sqlite3.connect(db_path)
            conn.row_factory = sqlite3.Row
            try:
                row = conn.execute("SELECT * FROM auth_tokens WHERE token=?", (token,)).fetchone()
                if not row:
                    emit_rbac_denial(
                        service="sandbox-api",
                        surface="copilot",
                        action="sandbox.auth",
                        resource="/v1/agents/run",
                        reason="Invalid or expired Bearer token",
                        status_code=401,
                        conn=conn,
                    )
                    raise HTTPException(status_code=401, detail="Invalid or expired token.")
                exp_dt = datetime.fromisoformat(row["expires_at"])
                if datetime.now(timezone.utc) > exp_dt:
                    raise HTTPException(status_code=401, detail="Token has expired.")
                role = row["role"]
                if not is_canonical_role(role):
                    emit_rbac_denial(
                        service="sandbox-api",
                        surface="copilot",
                        actor_id=row["user_id"],
                        role=str(role),
                        tenant_id=row["business_id"],
                        action="sandbox.auth",
                        resource="/v1/agents/run",
                        reason=f"Unrecognized role '{role}'",
                        status_code=403,
                        conn=conn,
                    )
                    raise HTTPException(status_code=403, detail=f"Unrecognized role '{role}'.")
                return row["user_id"], role, row["business_id"]
            finally:
                conn.close()

    emit_rbac_denial(
        service="sandbox-api",
        surface="copilot",
        action="sandbox.auth",
        resource="/v1/agents/run",
        reason="Missing verified authentication credentials",
        status_code=401,
    )
    raise HTTPException(status_code=401, detail="Authentication required. Provide a valid Bearer token or signed auth context.")


@router.get("/health", response_model=HealthStatus)
def sandbox_health():
    """Returns sandbox runtime environment health and active provider."""
    active_provider = os.getenv("MODEL_PROVIDER", config.MODEL_PROVIDER).lower()
    return HealthStatus(
        status="ok",
        execution_mode=config.EXECUTION_MODE,
        provider=active_provider,
        registered_agents=list_registered_agents()
    )

@router.get("/v1/agents/list")
def list_agents():
    """Returns all registered agents, capabilities, and permission constraints."""
    return {
        "execution_mode": config.EXECUTION_MODE,
        "count": len(AGENTS),
        "agents": AGENTS
    }

@router.post("/v1/agents/run", response_model=AgentRunResponse)
def run_agent(
    req: AgentRunRequest,
    authorization: Optional[str] = Header(default=None),
    x_core_auth_context: Optional[str] = Header(default=None),
    x_core_auth_signature: Optional[str] = Header(default=None),
):
    """
    Executes the controlled 7-step Agent Execution Lifecycle:
    1. Authenticate & validate tenant context and 5-tier RBAC role
    2. Retrieve evidence (sandbox snapshot)
    3. Generate recommendation via Model Provider (Mock / Ollama / Vertex)
    4. Validate security policy (role + sensitive keywords)
    5. Evaluate approval gate (maker-checker requirement)
    6. Simulate sandbox action
    7. Generate immutable audit record
    """
    run_id = f"run_{uuid.uuid4().hex[:12]}"
    agent_id = req.agent.lower()

    if agent_id not in AGENTS:
        raise HTTPException(
            status_code=400,
            detail=f"Unknown agent '{req.agent}'. Available: {list_registered_agents()}"
        )

    # 1. Authenticate & extract verified caller role (fail closed)
    verified_uid, verified_role, verified_tenant = _verify_sandbox_caller(
        authorization,
        x_core_auth_context,
        x_core_auth_signature,
    )
    effective_tenant = verified_tenant or req.tenant_id or "tenant_sandbox_default"

    # 2. Retrieve Evidence & Context
    evidence = [
        {"source": "local_pos_snapshot", "key": "query", "value": req.question, "confidence": 1.0},
        {"source": "tenant_context", "key": "tenant_id", "value": effective_tenant, "confidence": 1.0}
    ]

    # 3. Security Policy Evaluation (with verified caller role)
    policy_result = evaluate_request(agent_id, req.question, role=verified_role)

    # 4. Block unauthorized roles with HTTP 403 and emit structured audit record
    if not policy_result.allowed and policy_result.denied_by_rbac:
        emit_rbac_denial(
            service="sandbox-api",
            surface="copilot",
            actor_id=verified_uid,
            role=verified_role,
            tenant_id=effective_tenant,
            action=f"sandbox.agent.{agent_id}",
            resource="/v1/agents/run",
            reason=policy_result.reason,
            status_code=403,
        )
        raise HTTPException(status_code=403, detail=policy_result.reason)

    # 4b. Check whether action requires maker-checker approval
    if not policy_result.allowed:
        approval_ticket = f"ticket_{uuid.uuid4().hex[:8]}" if policy_result.approval_required else None
        return AgentRunResponse(
            run_id=run_id,
            agent=agent_id,
            tenant_id=effective_tenant,
            status="APPROVAL_REQUIRED" if policy_result.approval_required else "REJECTED",
            policy=policy_result,
            approval_ticket_id=approval_ticket,
            simulated_action_taken=False,
            audit_logged=True
        )

    # 5. Generate Recommendation via Model Provider
    model = get_model()
    raw_rec = model.generate_recommendation(agent_id, req.question, evidence, req.context or {})

    recommendation = AgentRecommendation(
        agent=agent_id,
        summary=raw_rec.get("summary", ""),
        recommendation=raw_rec.get("recommendation", ""),
        action_type=raw_rec.get("action_type", "RECOMMENDATION_ONLY"),
        structured_payload=raw_rec.get("structured_payload", {}),
        evidence=[EvidenceItem(**e) for e in raw_rec.get("evidence", [])],
        confidence_score=raw_rec.get("confidence_score", 0.95)
    )

    # 6 & 7. Execution status, approved webhook emission, and simulated action
    is_approval_needed = policy_result.approval_required
    status_str = "APPROVAL_REQUIRED" if is_approval_needed else "COMPLETED"
    approval_ticket = f"ticket_{uuid.uuid4().hex[:8]}" if is_approval_needed else None
    active_provider = os.getenv("MODEL_PROVIDER", config.MODEL_PROVIDER).lower()

    webhook_dispatched = False
    if status_str == "COMPLETED" and not is_approval_needed:
        webhook_dispatched, _ = emit_n8n_recommendation_webhook(
            run_id=run_id,
            tenant_id=effective_tenant,
            agent=agent_id,
            model_provider=active_provider,
            policy=policy_result,
            recommendation=recommendation,
        )

    return AgentRunResponse(
        run_id=run_id,
        agent=agent_id,
        tenant_id=effective_tenant,
        status=status_str,
        policy=policy_result,
        recommendation=recommendation,
        approval_ticket_id=approval_ticket,
        simulated_action_taken=not is_approval_needed,
        webhook_dispatched=webhook_dispatched,
        audit_logged=True
    )
