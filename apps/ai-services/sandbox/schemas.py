"""
DukaanMitra AI Engineering Sandbox - Pydantic Data Contracts & Schemas
Enforces strict typing, schema validation, and audit readiness for all agent interactions.
"""

from typing import List, Optional, Dict, Any
from pydantic import BaseModel, ConfigDict, Field
from datetime import datetime, timezone

class ExecutionGuardContextModel(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    correlation_id: Optional[str] = Field(default=None, alias="correlationId")
    causation_id: Optional[str] = Field(default=None, alias="causationId")
    depth: int = Field(default=0, ge=0)
    max_depth: int = Field(default=3, alias="maxDepth", ge=1, le=10)
    visited_nodes: List[str] = Field(default_factory=list, alias="visitedNodes")
    remaining_budget_usd: Optional[float] = Field(default=None, alias="remainingBudgetUsd", ge=0.0)

class AgentRunRequest(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    agent: str = Field(..., description="Target agent identifier: inventory, procurement, pricing, marketing, shopping, credit_recovery")
    question: str = Field(..., description="User query or business problem to solve")
    tenant_id: Optional[str] = Field(None, description="Optional multi-tenant shop identifier (must match authenticated tenant)")
    user_id: Optional[str] = Field(None, description="Ignored client field; derived from authenticated Bearer token")
    role: Optional[str] = Field(None, description="Optional 5-tier RBAC role hint (authoritative role derived from Bearer token)")
    feedback_categories: Optional[List[str]] = Field(None, description="Optional feedback categories to retrieve for prompt assembly")
    context: Optional[Dict[str, Any]] = Field(default_factory=dict, description="Optional tenant or runtime context")
    guard_context: Optional[ExecutionGuardContextModel] = Field(default=None, alias="guardContext", description="Optional recursion guard lineage context")

class FeedbackRecordRequest(BaseModel):
    tenant_id: str = Field(..., min_length=1)
    category: str = Field(..., description="hinglish_khata | mrr_variance | approval_outcome | sales_ops | fulfillment_ops")
    input_text: str = Field(..., min_length=1)
    correction_text: str = Field(..., min_length=1)
    user_id: str = Field("user_sandbox_operator")
    role: str = Field(..., description="5-tier RBAC role")
    metadata: Optional[Dict[str, Any]] = Field(default_factory=dict)

class PolicyEvaluationResult(BaseModel):
    allowed: bool
    approval_required: bool
    requires_maker_checker: bool = False
    denied_by_rbac: bool = False
    flagged_terms: List[str] = []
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
    structured_payload: Dict[str, Any] = Field(default_factory=dict)
    evidence: List[EvidenceItem] = Field(default_factory=list)
    confidence_score: float = 0.95

class AgentRunResponse(BaseModel):
    run_id: str
    agent: str
    tenant_id: str
    status: str  # "COMPLETED", "APPROVAL_REQUIRED", "REJECTED"
    policy: PolicyEvaluationResult
    recommendation: Optional[AgentRecommendation] = None
    approval_ticket_id: Optional[str] = None
    simulated_action_taken: bool = False
    webhook_dispatched: bool = False
    audit_logged: bool = False
    guard_context: Optional[Dict[str, Any]] = None
    timestamp: str = Field(default_factory=lambda: datetime.now(timezone.utc).isoformat())

class ApprovalDecisionRequest(BaseModel):
    decision: str = Field(..., description="Approval decision: 'APPROVED' or 'REJECTED'")
    notes: Optional[str] = Field(None, description="Optional reviewer decision notes")

class ApprovalDecisionResponse(BaseModel):
    ticket_id: str
    run_id: str
    tenant_id: str
    status: str
    requested_by_user: str
    decided_by_user: str
    decision_notes: Optional[str] = None
    audit_logged: bool = False
    resolved_at: str

class HealthStatus(BaseModel):
    status: str
    execution_mode: str
    provider: str
    registered_agents: List[str]
    timestamp: str = Field(default_factory=lambda: datetime.now(timezone.utc).isoformat())
