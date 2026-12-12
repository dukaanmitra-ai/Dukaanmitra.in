"""
DukaanMitra AI Engineering Sandbox - Fast-API Router
Exposes the controlled 7-step Agent Execution Lifecycle and Policy Gates.
"""

import os
import uuid
from typing import Optional
from fastapi import APIRouter, HTTPException, Header
from .schemas import (
    AgentRunRequest,
    AgentRunResponse,
    FeedbackRecordRequest,
    HealthStatus,
    AgentRecommendation,
    EvidenceItem,
)
from .config import config
from .agents.registry import AGENTS, list_registered_agents
from .security.policy import evaluate_request
from .security.rbac import (
    is_agent_allowed,
    normalize_role,
    audit_store,
)
from .feedback import feedback_store
from .providers.factory import get_model
from .webhooks import emit_n8n_recommendation_webhook

router = APIRouter()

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
def run_agent(
    req: AgentRunRequest,
    x_user_role: Optional[str] = Header(default=None, alias="X-User-Role"),
):
    """
    Executes the controlled 7-step Agent Execution Lifecycle:
    1. Authenticate, enforce 5-tier RBAC & validate tenant context
    2. Retrieve tenant- and role-isolated feedback + evidence
    3. Validate security policy
    4. Generate recommendation via Model Provider (Groq / Mock / Ollama / Vertex)
    5. Evaluate approval gate (maker-checker requirement)
    6. Simulate sandbox action
    7. Generate immutable audit record
    """
    run_id = f"run_{uuid.uuid4().hex[:12]}"
    agent_id = req.agent.lower()
    tenant_id = req.tenant_id or "tenant_sandbox_default"
    user_id = req.user_id or "user_sandbox_operator"

    if agent_id not in AGENTS:
        raise HTTPException(
            status_code=400,
            detail=f"Unknown agent '{req.agent}'. Available: {list_registered_agents()}"
        )

    # 1. 5-Tier RBAC Enforcement (if role is specified via body, header, or context)
    header_role = x_user_role if isinstance(x_user_role, str) else None
    explicit_role = req.role or header_role or (req.context or {}).get("role")
    effective_role = normalize_role(explicit_role) if explicit_role else "super_admin"

    if explicit_role and not is_agent_allowed(effective_role, agent_id):
        audit_store.record(
            tenant_id=tenant_id,
            actor_id=user_id,
            role=effective_role,
            action=f"agent.run.{agent_id}",
            outcome="DENIED",
            details={"reason": "RBAC policy denied agent access", "agent": agent_id},
        )
        raise HTTPException(
            status_code=403,
            detail=f"RBAC Denied: role '{effective_role}' cannot invoke agent '{agent_id}'."
        )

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

    # 3. Security Policy Evaluation
    policy_result = evaluate_request(agent_id, req.question, role=effective_role)

    # 4. Check whether action is rejected
    if not policy_result.allowed:
        approval_ticket = f"ticket_{uuid.uuid4().hex[:8]}" if policy_result.approval_required else None
        audit_store.record(
            tenant_id=tenant_id,
            actor_id=user_id,
            role=effective_role,
            action=f"agent.run.{agent_id}",
            outcome="APPROVAL_REQUIRED" if policy_result.approval_required else "REJECTED",
            details={"flagged_terms": policy_result.flagged_terms, "approval_ticket_id": approval_ticket},
        )
        return AgentRunResponse(
            run_id=run_id,
            agent=agent_id,
            tenant_id=tenant_id,
            status="APPROVAL_REQUIRED" if policy_result.approval_required else "REJECTED",
            policy=policy_result,
            approval_ticket_id=approval_ticket,
            simulated_action_taken=False,
            audit_logged=True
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

    # 6 & 7. Execution status, approved webhook emission, and immutable audit record
    is_approval_needed = policy_result.approval_required
    status_str = "APPROVAL_REQUIRED" if is_approval_needed else "COMPLETED"
    approval_ticket = f"ticket_{uuid.uuid4().hex[:8]}" if is_approval_needed else None
    tenant_id = req.tenant_id or "tenant_sandbox_default"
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

    audit_store.record(
        tenant_id=tenant_id,
        actor_id=user_id,
        role=effective_role,
        action=f"agent.run.{agent_id}",
        outcome=status_str,
        details={"run_id": run_id, "provider": config.get_model_provider(), "feedback_count": len(feedback_examples)},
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
        audit_logged=True
    )


@router.post("/v1/feedback")
def record_feedback(req: FeedbackRecordRequest):
    """Records verified tenant-isolated feedback (Hinglish khata, MRR variance, approvals)."""
    try:
        entry = feedback_store.record_feedback(
            tenant_id=req.tenant_id,
            category=req.category,
            input_text=req.input_text,
            correction_text=req.correction_text,
            created_by=req.user_id,
            created_role=req.role,
            metadata=req.metadata,
        )
        return {"status": "recorded", "feedback": entry}
    except PermissionError as pe:
        audit_store.record(
            tenant_id=req.tenant_id,
            actor_id=req.user_id,
            role=normalize_role(req.role),
            action=f"feedback.record.{req.category}",
            outcome="DENIED",
            details={"reason": str(pe)},
        )
        raise HTTPException(status_code=403, detail=str(pe))
    except ValueError as ve:
        raise HTTPException(status_code=400, detail=str(ve))


@router.get("/v1/feedback")
def list_feedback(tenant_id: str, role: str, category: Optional[str] = None, limit: int = 10):
    """Queries tenant- and RBAC-isolated feedback examples."""
    cats = [category] if category else None
    items = feedback_store.query_feedback(tenant_id=tenant_id, role=role, categories=cats, limit=limit)
    return {"tenant_id": tenant_id, "role": normalize_role(role), "count": len(items), "items": items}


@router.get("/v1/audit")
def list_audit_records(tenant_id: Optional[str] = None):
    """Returns immutable gateway RBAC & policy audit records."""
    records = audit_store.list_records(tenant_id=tenant_id)
    return {"count": len(records), "records": records}
