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
import sys
import time
import uuid
from typing import Optional
from fastapi import APIRouter, Depends, Header, HTTPException
from superintelligence import (
    AuthContext,
    SecurityPolicyException,
    verify_shop_membership,
    verify_token,
)
from .schemas import (
    AgentRecommendation,
    AgentRunRequest,
    AgentRunResponse,
    ApprovalDecisionRequest,
    ApprovalDecisionResponse,
    EvidenceItem,
    FeedbackRecordRequest,
    HealthStatus,
)
from .config import config
from .agents.registry import AGENTS, list_registered_agents
from .security.policy import APPROVER_ROLES, evaluate_request
from .security.rbac import (
    is_agent_allowed,
    normalize_role,
    audit_store,
)
from .feedback import feedback_store
from .providers.factory import get_model
from . import store
from .webhooks import emit_n8n_recommendation_webhook
from rbac_bridge import can_approve_proposals, emit_rbac_denial, is_canonical_role

_ADK_ROOT = os.path.abspath(
    os.path.join(os.path.dirname(__file__), "..", "..", "..", "sdks", "agent-development-kit")
)
if _ADK_ROOT not in sys.path:
    sys.path.insert(0, _ADK_ROOT)

from dukan_mitra_adk.recursion_guard import (
    advance_guard_context,
    create_guard_context,
)

router = APIRouter()


def get_sandbox_auth(
    authorization: Optional[str] = Header(default=None),
    x_core_auth_context: Optional[str] = Header(default=None),
    x_core_auth_signature: Optional[str] = Header(default=None),
) -> AuthContext:
    """
    Verifies caller identity & canonical 5-tier role from either:
    1. Signed internal gateway headers (`X-Core-Auth-Context` + `X-Core-Auth-Signature`), or
    2. Bearer token in SQLite `auth_tokens` with shop membership verification.
    Fails closed with HTTP 401/403 when missing, expired, or unrecognized.
    """
    # Path 1: Signed internal gateway context
    if (
        isinstance(x_core_auth_context, str)
        and x_core_auth_context
        and isinstance(x_core_auth_signature, str)
        and x_core_auth_signature
    ):
        secret = os.getenv("CORE_ENGINE_INTERNAL_SECRET", "").strip()
        if not secret:
            raise HTTPException(
                status_code=401,
                detail="Signed context verification secret is not configured.",
            )
        expected_sig = hmac.new(
            secret.encode("utf-8"),
            x_core_auth_context.encode("utf-8"),
            hashlib.sha256,
        ).hexdigest()
        if not hmac.compare_digest(expected_sig, x_core_auth_signature.strip()):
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
            padded = x_core_auth_context + "=" * (-len(x_core_auth_context) % 4)
            parsed = json.loads(base64.urlsafe_b64decode(padded.encode("utf-8")).decode("utf-8"))
        except Exception:
            raise HTTPException(status_code=401, detail="Malformed signed auth context.")
        exp = parsed.get("exp")
        if not isinstance(exp, (int, float)) or exp <= time.time():
            raise HTTPException(status_code=401, detail="Signed auth context has expired.")
        uid = parsed.get("uid")
        role = parsed.get("role")
        tenant = parsed.get("storeId") or parsed.get("shopId") or ""
        if not isinstance(uid, str) or not uid.strip():
            raise HTTPException(status_code=401, detail="Missing uid in signed auth context.")
        if not is_canonical_role(role):
            emit_rbac_denial(
                service="sandbox-api",
                surface="copilot",
                actor_id=uid,
                role=str(role),
                tenant_id=tenant or None,
                action="sandbox.auth",
                resource="/v1/agents/run",
                reason=f"Unrecognized role '{role}'",
                status_code=403,
            )
            raise HTTPException(status_code=403, detail=f"Unrecognized role '{role}'.")
        auth_ctx = AuthContext(user_id=uid.strip(), business_id=tenant, role=role)
        setattr(auth_ctx, "is_signed_gateway", True)
        return auth_ctx

    # Path 2: Bearer token lookup & shop membership verification in SQLite
    if isinstance(authorization, str) and authorization.startswith("Bearer "):
        conn = store.get_connection()
        try:
            auth_ctx = verify_token(conn, authorization)
            verify_shop_membership(conn, auth_ctx, None)
            return auth_ctx
        except SecurityPolicyException as spe:
            raise HTTPException(status_code=spe.code, detail=spe.message)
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
    raise HTTPException(
        status_code=401,
        detail="Authentication required. Provide a valid Bearer token or signed auth context.",
    )


@router.get("/health", response_model=HealthStatus)
def sandbox_health():
    """Returns sandbox runtime environment health and active provider."""
    active_provider = os.getenv("MODEL_PROVIDER", config.get_model_provider()).lower()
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
def run_agent(req: AgentRunRequest, auth_ctx: AuthContext = Depends(get_sandbox_auth)):
    """
    Executes the controlled 7-step Agent Execution Lifecycle:
    1. Authenticate, enforce 5-tier RBAC & validate tenant context
    2. Retrieve tenant- and role-isolated feedback + evidence
    3. Validate security policy (5-tier role + sensitive keywords) & recursion guard
    4. Generate recommendation via Model Provider (Groq / Mock / Ollama / Vertex)
    5. Evaluate approval gate (maker-checker requirement)
    6. Simulate sandbox action
    7. Generate immutable audit record
    """
    conn = store.get_connection()
    try:
        if getattr(auth_ctx, "is_signed_gateway", False):
            if (
                req.tenant_id
                and auth_ctx.business_id
                and req.tenant_id != auth_ctx.business_id
                and auth_ctx.role != "super_admin"
            ):
                emit_rbac_denial(
                    service="sandbox-api",
                    surface="copilot",
                    actor_id=auth_ctx.user_id,
                    role=auth_ctx.role,
                    tenant_id=req.tenant_id,
                    action="shop.membership",
                    resource="/v1/agents/run",
                    reason=f"Access denied: User is not authorized for shop '{req.tenant_id}'",
                    status_code=403,
                    conn=conn,
                )
                raise HTTPException(
                    status_code=403,
                    detail=f"Access denied: User is not authorized for shop '{req.tenant_id}'",
                )
            tenant_id = auth_ctx.business_id or req.tenant_id or "tenant_sandbox_default"
        else:
            try:
                tenant_id = verify_shop_membership(conn, auth_ctx, req.tenant_id)
            except SecurityPolicyException as spe:
                raise HTTPException(status_code=spe.code, detail=spe.message)

        user_id = auth_ctx.user_id
        role = auth_ctx.role
        effective_role = normalize_role(role)

        run_id = f"run_{uuid.uuid4().hex[:12]}"
        agent_id = req.agent.lower()

        if agent_id not in AGENTS:
            raise HTTPException(
                status_code=400,
                detail=f"Unknown agent '{req.agent}'. Available: {list_registered_agents()}"
            )

        raw_guard = req.guard_context.model_dump(by_alias=True) if req.guard_context else None
        guard_ctx = create_guard_context(raw_guard, mode="agent")
        # 2. Retrieve Evidence & Tenant/RBAC-Isolated Feedback Examples
        feedback_examples = feedback_store.query_feedback(
            tenant_id=tenant_id,
            role=effective_role,
            categories=req.feedback_categories,
            limit=10,
        )
        evidence = [
            {"source": "local_pos_snapshot", "key": "query", "value": req.question, "confidence": 1.0},
            {"source": "tenant_context", "key": "tenant_id", "value": tenant_id, "confidence": 1.0},
            {"source": "rbac_context", "key": "role", "value": effective_role, "confidence": 1.0},
        ]

        # 3. Security Policy & Recursion Guard Evaluation (with verified caller 5-tier role)
        policy_result = evaluate_request(
            agent_id,
            req.question,
            role=role,
            guard_context=guard_ctx,
        )

        # 4a. Block unauthorized roles with HTTP 403 and persist structured audit records
        if not policy_result.allowed and policy_result.denied_by_rbac:
            audit_store.record(
                tenant_id=tenant_id,
                actor_id=user_id,
                role=effective_role,
                action=f"agent.run.{agent_id}",
                outcome="DENIED",
                details={"reason": policy_result.reason, "agent": agent_id},
            )
            try:
                store.init_sandbox_db(conn)
                store.record_audit_event(
                    conn,
                    tenant_id=tenant_id,
                    run_id=run_id,
                    actor_id=user_id,
                    actor_type="human",
                    event_type="sandbox.agent.run",
                    action=f"agent.{agent_id}",
                    status="REJECTED",
                    payload={
                        "agent": agent_id,
                        "role": role,
                        "question": req.question,
                        "denied_by_rbac": True,
                    },
                    reasoning=[policy_result.reason],
                )
                conn.commit()
            except sqlite3.Error:
                conn.rollback()

            emit_rbac_denial(
                service="sandbox-api",
                surface="copilot",
                actor_id=user_id,
                role=role,
                tenant_id=tenant_id,
                action=f"sandbox.agent.{agent_id}",
                resource="/v1/agents/run",
                reason=policy_result.reason,
                status_code=403,
                conn=conn,
            )
            raise HTTPException(status_code=403, detail=policy_result.reason)

        # 4b. Check whether action is blocked pending human approval (sensitive keywords)
        if not policy_result.allowed:
            approval_ticket = f"ticket_{uuid.uuid4().hex[:8]}" if policy_result.approval_required else None
            status_str = "APPROVAL_REQUIRED" if policy_result.approval_required else "REJECTED"
            audit_store.record(
                tenant_id=tenant_id,
                actor_id=user_id,
                role=effective_role,
                action=f"agent.run.{agent_id}",
                outcome=status_str,
                details={"flagged_terms": policy_result.flagged_terms, "approval_ticket_id": approval_ticket},
            )
            audit_logged = False
            try:
                store.init_sandbox_db(conn)
                if approval_ticket:
                    store.create_approval_ticket(
                        conn,
                        ticket_id=approval_ticket,
                        tenant_id=tenant_id,
                        run_id=run_id,
                        requested_by_agent=agent_id,
                        requested_by_user=user_id,
                        action_proposed=req.question,
                        payload={
                            "agent": agent_id,
                            "question": req.question,
                            "role": role,
                            "policy": policy_result.model_dump(),
                        },
                    )
                store.record_audit_event(
                    conn,
                    tenant_id=tenant_id,
                    run_id=run_id,
                    actor_id=user_id,
                    actor_type="human",
                    event_type="sandbox.agent.run",
                    action=f"agent.{agent_id}",
                    status=status_str,
                    payload={
                        "agent": agent_id,
                        "role": role,
                        "question": req.question,
                        "approval_ticket_id": approval_ticket,
                    },
                    reasoning=[policy_result.reason],
                )
                conn.commit()
                audit_logged = True
            except sqlite3.Error:
                conn.rollback()
                raise HTTPException(
                    status_code=500,
                    detail="Failed to persist sandbox audit or approval record",
                )

            return AgentRunResponse(
                run_id=run_id,
                agent=agent_id,
                tenant_id=tenant_id,
                status=status_str,
                policy=policy_result,
                approval_ticket_id=approval_ticket,
                simulated_action_taken=False,
                audit_logged=audit_logged,
                guard_context=guard_ctx.to_dict(),
            )

        next_guard = advance_guard_context(
            guard_ctx,
            f"sandbox_agent:{agent_id}",
            causation_id=run_id,
            mode="agent",
        )

        # 5. Generate Recommendation via Model Provider (with tenant-isolated feedback context)
        model = get_model()
        merged_context = dict(req.context or {})
        merged_context["tenant_id"] = tenant_id
        merged_context["role"] = effective_role
        if feedback_examples:
            merged_context["feedback_examples"] = feedback_examples

        raw_rec = model.generate_recommendation(agent_id, req.question, evidence, merged_context)

        recommendation = AgentRecommendation(
            agent=agent_id,
            summary=raw_rec.get("summary", ""),
            recommendation=raw_rec.get("recommendation", ""),
            action_type=raw_rec.get("action_type", "RECOMMENDATION_ONLY"),
            structured_payload=raw_rec.get("structured_payload", {}),
            evidence=[EvidenceItem(**e) for e in raw_rec.get("evidence", [])],
            confidence_score=raw_rec.get("confidence_score", 0.95)
        )

        # 6 & 7. Execution status, approval ticket persistence, and immutable audit record
        is_approval_needed = policy_result.approval_required
        status_str = "APPROVAL_REQUIRED" if is_approval_needed else "COMPLETED"
        approval_ticket = f"ticket_{uuid.uuid4().hex[:8]}" if is_approval_needed else None
        audit_logged = False

        try:
            store.init_sandbox_db(conn)
            if approval_ticket:
                store.create_approval_ticket(
                    conn,
                    ticket_id=approval_ticket,
                    tenant_id=tenant_id,
                    run_id=run_id,
                    requested_by_agent=agent_id,
                    requested_by_user=user_id,
                    action_proposed=recommendation.action_type,
                    payload={
                        "agent": agent_id,
                        "question": req.question,
                        "role": role,
                        "recommendation": recommendation.model_dump(),
                        "policy": policy_result.model_dump(),
                    },
                )
            store.record_audit_event(
                conn,
                tenant_id=tenant_id,
                run_id=run_id,
                actor_id=user_id,
                actor_type="human",
                event_type="sandbox.agent.run",
                action=f"agent.{agent_id}",
                status=status_str,
                payload={
                    "agent": agent_id,
                    "role": role,
                    "question": req.question,
                    "action_type": recommendation.action_type,
                    "approval_ticket_id": approval_ticket,
                    "feedback_count": len(feedback_examples),
                },
                reasoning=[policy_result.reason],
            )
            conn.commit()
            audit_logged = True
        except sqlite3.Error:
            conn.rollback()
            raise HTTPException(
                status_code=500,
                detail="Failed to persist sandbox audit or approval record",
            )

        audit_store.record(
            tenant_id=tenant_id,
            actor_id=user_id,
            role=effective_role,
            action=f"agent.run.{agent_id}",
            outcome=status_str,
            details={"run_id": run_id, "provider": config.get_model_provider(), "feedback_count": len(feedback_examples)},
        )

        active_provider = os.getenv("MODEL_PROVIDER", config.get_model_provider()).lower()
        webhook_dispatched = False
        if status_str == "COMPLETED" and not is_approval_needed:
            webhook_dispatched, _ = emit_n8n_recommendation_webhook(
                run_id=run_id,
                tenant_id=tenant_id,
                agent=agent_id,
                model_provider=active_provider,
                policy=policy_result,
                recommendation=recommendation,
            )

        return AgentRunResponse(
            run_id=run_id,
            agent=agent_id,
            tenant_id=tenant_id,
            status=status_str,
            policy=policy_result,
            recommendation=recommendation,
            approval_ticket_id=approval_ticket,
            simulated_action_taken=not is_approval_needed,
            webhook_dispatched=webhook_dispatched,
            audit_logged=audit_logged,
            guard_context=next_guard.to_dict(),
        )
    finally:
        conn.close()


@router.post("/v1/agents/approvals/{ticket_id}/decision", response_model=ApprovalDecisionResponse)
def decide_approval_ticket(
    ticket_id: str,
    req: ApprovalDecisionRequest,
    auth_ctx: AuthContext = Depends(get_sandbox_auth),
):
    """
    Records a maker-checker approval or rejection decision for a persisted sandbox approval ticket.
    Restricted to canonical 5-tier approver roles (super_admin, finance, client);
    rejects self-approval and duplicate decisions.
    """
    caller_role = (auth_ctx.role or "").strip().lower()
    if caller_role not in APPROVER_ROLES or not can_approve_proposals(caller_role):
        reason = f"Role '{auth_ctx.role}' is not authorized to decide approval tickets. Required: {sorted(APPROVER_ROLES)}"
        emit_rbac_denial(
            service="sandbox-api",
            surface="copilot",
            actor_id=auth_ctx.user_id,
            role=auth_ctx.role,
            tenant_id=auth_ctx.business_id,
            action="sandbox.approval.decision",
            resource=f"/v1/agents/approvals/{ticket_id}/decision",
            reason=reason,
            status_code=403,
        )
        raise HTTPException(status_code=403, detail=reason)

    normalized_decision = (req.decision or "").strip().upper()
    if normalized_decision in ("APPROVE", "APPROVED"):
        final_status = "APPROVED"
    elif normalized_decision in ("REJECT", "REJECTED"):
        final_status = "REJECTED"
    else:
        raise HTTPException(
            status_code=400,
            detail="Invalid decision. Must be 'APPROVED' or 'REJECTED'.",
        )

    conn = store.get_connection()
    try:
        try:
            store.init_sandbox_db(conn)
            ticket = store.get_approval_ticket(conn, ticket_id)
        except sqlite3.Error:
            raise HTTPException(status_code=500, detail="Failed to query sandbox approval ticket")

        if not ticket:
            raise HTTPException(status_code=404, detail=f"Approval ticket '{ticket_id}' not found")

        if ticket["tenant_id"] != auth_ctx.business_id:
            raise HTTPException(
                status_code=403,
                detail="Access denied: Approval ticket belongs to another tenant",
            )

        if ticket["requested_by_user"] == auth_ctx.user_id:
            raise HTTPException(
                status_code=403,
                detail="Maker-checker violation: Requester cannot approve or decide their own ticket",
            )

        if ticket["status"] != "PENDING":
            raise HTTPException(
                status_code=409,
                detail=f"Approval ticket '{ticket_id}' has already been resolved with status '{ticket['status']}'",
            )

        audit_logged = False
        try:
            resolved_at = store.resolve_approval_ticket(
                conn,
                ticket_id=ticket_id,
                status=final_status,
                approved_by_user=auth_ctx.user_id,
                decision_notes=req.notes,
            )
            if not resolved_at:
                conn.rollback()
                raise HTTPException(
                    status_code=409,
                    detail=f"Approval ticket '{ticket_id}' has already been resolved",
                )

            store.record_audit_event(
                conn,
                tenant_id=ticket["tenant_id"],
                run_id=ticket["run_id"],
                actor_id=auth_ctx.user_id,
                actor_type="human",
                event_type="sandbox.approval.decision",
                action=f"approval.{final_status.lower()}",
                status=final_status,
                payload={
                    "ticket_id": ticket_id,
                    "requested_by_user": ticket["requested_by_user"],
                    "decided_by_user": auth_ctx.user_id,
                    "decided_by_role": auth_ctx.role,
                    "decision_notes": req.notes,
                },
                reasoning=[req.notes or f"Ticket {final_status.lower()} by {auth_ctx.role}"],
            )
            conn.commit()
            audit_logged = True
        except HTTPException:
            raise
        except sqlite3.Error:
            conn.rollback()
            raise HTTPException(
                status_code=500,
                detail="Failed to persist approval decision and audit event",
            )

        return ApprovalDecisionResponse(
            ticket_id=ticket_id,
            run_id=ticket["run_id"],
            tenant_id=ticket["tenant_id"],
            status=final_status,
            requested_by_user=ticket["requested_by_user"],
            decided_by_user=auth_ctx.user_id,
            decision_notes=req.notes,
            audit_logged=audit_logged,
            resolved_at=resolved_at,
        )
    finally:
        conn.close()


@router.post("/v1/feedback")
def record_feedback(req: FeedbackRecordRequest, auth_ctx: AuthContext = Depends(get_sandbox_auth)):
    """Records verified tenant-isolated feedback (Hinglish khata, MRR variance, approvals)."""
    if req.tenant_id != auth_ctx.business_id:
        raise HTTPException(status_code=403, detail="Access denied: tenant_id mismatch")
    effective_role = normalize_role(auth_ctx.role)
    try:
        entry = feedback_store.record_feedback(
            tenant_id=auth_ctx.business_id,
            category=req.category,
            input_text=req.input_text,
            correction_text=req.correction_text,
            created_by=auth_ctx.user_id,
            created_role=effective_role,
            metadata=req.metadata,
        )
        return {"status": "recorded", "feedback": entry}
    except PermissionError as pe:
        audit_store.record(
            tenant_id=auth_ctx.business_id,
            actor_id=auth_ctx.user_id,
            role=effective_role,
            action=f"feedback.record.{req.category}",
            outcome="DENIED",
            details={"reason": str(pe)},
        )
        raise HTTPException(status_code=403, detail=str(pe))
    except ValueError as ve:
        raise HTTPException(status_code=400, detail=str(ve))


@router.get("/v1/feedback")
def list_feedback(
    category: Optional[str] = None,
    limit: int = 10,
    auth_ctx: AuthContext = Depends(get_sandbox_auth),
):
    """Queries tenant- and RBAC-isolated feedback examples for the authenticated tenant."""
    cats = [category] if category else None
    effective_role = normalize_role(auth_ctx.role)
    items = feedback_store.query_feedback(
        tenant_id=auth_ctx.business_id,
        role=effective_role,
        categories=cats,
        limit=limit,
    )
    return {"tenant_id": auth_ctx.business_id, "role": effective_role, "count": len(items), "items": items}


@router.get("/v1/audit")
def list_audit_records(auth_ctx: AuthContext = Depends(get_sandbox_auth)):
    """Returns immutable gateway RBAC & policy audit records for the authenticated tenant."""
    records = audit_store.list_records(tenant_id=auth_ctx.business_id)
    return {"count": len(records), "records": records}
