"""
DukaanMitra AI Engineering Sandbox - Pydantic Data Contracts & Schemas
Enforces strict typing, schema validation, and audit readiness for all agent interactions.
"""

from typing import Any
from pydantic import BaseModel, ConfigDict, Field
from datetime import datetime, UTC

class ExecutionGuardContextModel(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    correlation_id: str | None = Field(default=None, alias="correlationId")
    causation_id: str | None = Field(default=None, alias="causationId")
    depth: int = Field(default=0, ge=0)
    max_depth: int = Field(default=3, alias="maxDepth", ge=1, le=10)
    visited_nodes: list[str] = Field(default_factory=list, alias="visitedNodes")
    remaining_budget_usd: float | None = Field(default=None, alias="remainingBudgetUsd", ge=0.0)

class AgentRunRequest(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    agent: str = Field(..., description="Target agent identifier: inventory, procurement, pricing, marketing, shopping, credit_recovery")
    question: str = Field(..., description="User query or business problem to solve")
    tenant_id: str | None = Field(None, description="Optional multi-tenant shop identifier (must match authenticated tenant)")
    user_id: str | None = Field(None, description="Ignored client field; derived from authenticated Bearer token")
    role: str | None = Field(None, description="Optional 5-tier RBAC role hint (authoritative role derived from Bearer token)")
    feedback_categories: list[str] | None = Field(None, description="Optional feedback categories to retrieve for prompt assembly")
    context: dict[str, Any] | None = Field(default_factory=dict, description="Optional tenant or runtime context")
    guard_context: ExecutionGuardContextModel | None = Field(default=None, alias="guardContext", description="Optional recursion guard lineage context")

class FeedbackRecordRequest(BaseModel):
    tenant_id: str = Field(..., min_length=1)
    category: str = Field(..., description="hinglish_khata | mrr_variance | approval_outcome | sales_ops | fulfillment_ops")
    input_text: str = Field(..., min_length=1)
    correction_text: str = Field(..., min_length=1)
    user_id: str = Field("user_sandbox_operator")
    role: str = Field(..., description="5-tier RBAC role")
    metadata: dict[str, Any] | None = Field(default_factory=dict)

class PolicyEvaluationResult(BaseModel):
    allowed: bool
    approval_required: bool
    requires_maker_checker: bool = False
    flagged_terms: list[str] = []
    reason: str

class EvidenceItem(BaseModel):
    source: str
    key: str
    value: Any
    confidence: float = 1.0

class AgentRecommendation(BaseModel):
    agent: str
    summary: str
    recommendation: str
    action_type: str = "RECOMMENDATION_ONLY"
    structured_payload: dict[str, Any] = Field(default_factory=dict)
    evidence: list[EvidenceItem] = Field(default_factory=list)
    confidence_score: float = 0.95

class AgentRunResponse(BaseModel):
    run_id: str
    agent: str
    tenant_id: str
    status: str  # "COMPLETED", "APPROVAL_REQUIRED", "REJECTED"
    policy: PolicyEvaluationResult
    recommendation: AgentRecommendation | None = None
    approval_ticket_id: str | None = None
    simulated_action_taken: bool = False
    webhook_dispatched: bool = False
    audit_logged: bool = False
    guard_context: dict[str, Any] | None = None
    timestamp: str = Field(default_factory=lambda: datetime.now(UTC).isoformat())

class ApprovalDecisionRequest(BaseModel):
    decision: str = Field(..., description="Approval decision: 'APPROVED' or 'REJECTED'")
    notes: str | None = Field(None, description="Optional reviewer decision notes")

class ApprovalDecisionResponse(BaseModel):
    ticket_id: str
    run_id: str
    tenant_id: str
    status: str
    requested_by_user: str
    decided_by_user: str
    decision_notes: str | None = None
    audit_logged: bool = False
    resolved_at: str

class HealthStatus(BaseModel):
    status: str
    execution_mode: str
    provider: str
    registered_agents: list[str]
    timestamp: str = Field(default_factory=lambda: datetime.now(UTC).isoformat())
