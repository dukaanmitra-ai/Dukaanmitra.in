"""
DukaanMitra AI Engineering Sandbox - Pydantic Data Contracts & Schemas
Enforces strict typing, schema validation, and audit readiness for all agent interactions.
"""

from datetime import UTC, datetime
from typing import Any

from pydantic import BaseModel, Field


class AgentRunRequest(BaseModel):
    agent: str = Field(
        ...,
        description=(
            "Target agent identifier: inventory, procurement, pricing, marketing,"
            " shopping, credit_recovery"
        ),
    )
    question: str = Field(..., description="User query or business problem to solve")
    tenant_id: str | None = Field(
        "tenant_sandbox_default", description="Multi-tenant shop identifier"
    )
    user_id: str | None = Field(
        "user_sandbox_operator", description="Authenticated user initiating request"
    )
    context: dict[str, Any] | None = Field(
        default_factory=dict, description="Optional tenant or runtime context"
    )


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
    audit_logged: bool = True
    timestamp: str = Field(default_factory=lambda: datetime.now(UTC).isoformat())


class HealthStatus(BaseModel):
    status: str
    execution_mode: str
    provider: str
    registered_agents: list[str]
    timestamp: str = Field(default_factory=lambda: datetime.now(UTC).isoformat())
