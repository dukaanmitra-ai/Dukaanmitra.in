"""
DukaanMitra AI Engineering Sandbox - Fast-API Router
Exposes the controlled 7-step Agent Execution Lifecycle and Policy Gates.
"""

import os
import sqlite3
import uuid
from typing import Optional
from fastapi import APIRouter, Depends, Header, HTTPException
from superintelligence import (
    AuthContext,
    ProposalEngine,
    SecurityPolicyException,
    emit_approval_webhook,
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
    HealthStatus,
)
from .config import config
from .agents.registry import AGENTS, list_registered_agents
from .security.policy import APPROVER_ROLES, evaluate_request
from .providers.factory import get_model
from . import store
from .webhooks import emit_n8n_recommendation_webhook

router = APIRouter()


def get_sandbox_auth(authorization: Optional[str] = Header(default=None)) -> AuthContext:
    """Verifies Bearer token and shop membership for authenticated sandbox routes."""
    conn = store.get_connection()
    try:
        auth_ctx = verify_token(conn, authorization)
        verify_shop_membership(conn, auth_ctx, None)
        return auth_ctx
    except SecurityPolicyException as spe:
        raise HTTPException(status_code=spe.code, detail=spe.message)
    finally:
        conn.close()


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
def run_agent(req: AgentRunRequest, auth_ctx: AuthContext = Depends(get_sandbox_auth)):
    """
    Executes the controlled 7-step Agent Execution Lifecycle:
    1. Authenticate & validate tenant context
    2. Retrieve evidence (sandbox snapshot)
    3. Generate recommendation via Model Provider (Mock / Ollama / Vertex)
    4. Validate security policy
    5. Evaluate approval gate (maker-checker requirement)
    6. Simulate sandbox action
    7. Generate immutable audit record
    """
    conn = store.get_connection()
    try:
        try:
            tenant_id = verify_shop_membership(conn, auth_ctx, req.tenant_id)
        except SecurityPolicyException as spe:
            raise HTTPException(status_code=spe.code, detail=spe.message)

        user_id = auth_ctx.user_id
        role = auth_ctx.role

        run_id = f"run_{uuid.uuid4().hex[:12]}"
        agent_id = req.agent.lower()

        if agent_id not in AGENTS:
            raise HTTPException(
                status_code=400,
                detail=f"Unknown agent '{req.agent}'. Available: {list_registered_agents()}"
            )

        # 1 & 2. Retrieve Evidence & Context
        evidence = [
            {"source": "local_pos_snapshot", "key": "query", "value": req.question, "confidence": 1.0},
            {"source": "tenant_context", "key": "tenant_id", "value": tenant_id, "confidence": 1.0},
        ]

        # 3. Security Policy Evaluation (with authenticated caller role)
        policy_result = evaluate_request(agent_id, req.question, role=role)

        # 4. Check whether action is rejected or blocked pending approval
        if not policy_result.allowed:
            approval_ticket = f"ticket_{uuid.uuid4().hex[:8]}" if policy_result.approval_required else None
            status_str = "APPROVAL_REQUIRED" if policy_result.approval_required else "REJECTED"
            audit_logged = False
            created_proposal = None
            try:
                store.init_sandbox_db(conn)
                if approval_ticket:
                    ticket_payload = {
                        "run_id": run_id,
                        "agent": agent_id,
                        "question": req.question,
                        "role": role,
                        "policy": policy_result.model_dump(),
                    }
                    created_proposal = ProposalEngine.create_proposal(
                        conn=conn,
                        business_id=tenant_id,
                        actor_id=user_id,
                        action_type=f"sandbox.{agent_id}",
                        payload=ticket_payload,
                        source_system="agent_sandbox",
                        required_tier="super_admin",
                        proposal_id=approval_ticket,
                        actor_role=role,
                        creation_note=policy_result.reason,
                    )
                    store.create_approval_ticket(
                        conn,
                        ticket_id=approval_ticket,
                        tenant_id=tenant_id,
                        run_id=run_id,
                        requested_by_agent=agent_id,
                        requested_by_user=user_id,
                        action_proposed=req.question,
                        payload=ticket_payload,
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

            if created_proposal:
                emit_approval_webhook("approval.created", created_proposal, created_proposal.get("transition"))

            return AgentRunResponse(
                run_id=run_id,
                agent=agent_id,
                tenant_id=tenant_id,
                status=status_str,
                policy=policy_result,
                approval_ticket_id=approval_ticket,
                simulated_action_taken=False,
                audit_logged=audit_logged,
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

        # 6 & 7. Execution status, approval ticket persistence, and immutable audit record
        is_approval_needed = policy_result.approval_required
        status_str = "APPROVAL_REQUIRED" if is_approval_needed else "COMPLETED"
        approval_ticket = f"ticket_{uuid.uuid4().hex[:8]}" if is_approval_needed else None
        audit_logged = False
        created_proposal = None

        try:
            store.init_sandbox_db(conn)
            if approval_ticket:
                ticket_payload = {
                    "run_id": run_id,
                    "agent": agent_id,
                    "question": req.question,
                    "role": role,
                    "recommendation": recommendation.model_dump(),
                    "policy": policy_result.model_dump(),
                }
                created_proposal = ProposalEngine.create_proposal(
                    conn=conn,
                    business_id=tenant_id,
                    actor_id=user_id,
                    action_type=f"sandbox.{agent_id}",
                    payload=ticket_payload,
                    source_system="agent_sandbox",
                    required_tier="finance",
                    proposal_id=approval_ticket,
                    actor_role=role,
                    creation_note=policy_result.reason,
                )
                store.create_approval_ticket(
                    conn,
                    ticket_id=approval_ticket,
                    tenant_id=tenant_id,
                    run_id=run_id,
                    requested_by_agent=agent_id,
                    requested_by_user=user_id,
                    action_proposed=recommendation.action_type,
                    payload=ticket_payload,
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

        if created_proposal:
            emit_approval_webhook("approval.created", created_proposal, created_proposal.get("transition"))

        active_provider = os.getenv("MODEL_PROVIDER", config.MODEL_PROVIDER).lower()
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
    Restricted to super_admin, finance, and owner roles; rejects self-approval and duplicate decisions.
    """
    caller_role = (auth_ctx.role or "").strip().lower()
    if caller_role not in APPROVER_ROLES:
        raise HTTPException(
            status_code=403,
            detail=f"Role '{auth_ctx.role}' is not authorized to decide approval tickets. Required: {sorted(APPROVER_ROLES)}",
        )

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
        proposal_res = None
        try:
            existing_proposal = conn.execute("SELECT id FROM proposals WHERE id = ?", (ticket_id,)).fetchone()
            if existing_proposal:
                try:
                    if final_status == "APPROVED":
                        proposal_res = ProposalEngine.approve(
                            conn,
                            ticket_id,
                            auth_ctx,
                            decision_notes=req.notes,
                            disallow_self_approval=True,
                        )
                    else:
                        proposal_res = ProposalEngine.reject(
                            conn,
                            ticket_id,
                            auth_ctx,
                            reason=req.notes or "Rejected via sandbox approval decision",
                            decision_notes=req.notes,
                            disallow_self_approval=True,
                        )
                except SecurityPolicyException as spe:
                    conn.commit()
                    if spe.code == 400 and "expired" in spe.message.lower():
                        emit_approval_webhook("approval.expired", {"proposal_id": ticket_id, "status": "expired"})
                    raise HTTPException(status_code=spe.code, detail=spe.message)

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

        emit_approval_webhook(
            "approval.approved" if final_status == "APPROVED" else "approval.rejected",
            {
                "proposal_id": ticket_id,
                "business_id": ticket["tenant_id"],
                "status": "approved" if final_status == "APPROVED" else "rejected",
                "resolved_by": auth_ctx.user_id,
                "decision_notes": req.notes,
            },
            proposal_res.get("transition") if proposal_res else None,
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
