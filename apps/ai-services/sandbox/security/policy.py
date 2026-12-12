"""
DukaanMitra AI Engineering Sandbox - Security Policy & Human Approval Gate
Enforces Deny-by-Default five-tier RBAC authorization, sensitive keyword guards,
and maker-checker gates from the shared canonical RBAC contract.
"""

from typing import FrozenSet, Optional
from ..schemas import PolicyEvaluationResult
from rbac_contract import (
    PROPOSAL_POLICY,
    SANDBOX_POLICY,
    is_agent_allowed_for_role,
    is_blocked_system_actor,
    is_canonical_role,
)

SENSITIVE_KEYWORDS = list(SANDBOX_POLICY["sensitiveKeywords"])
APPROVAL_MANDATED_AGENTS = list(SANDBOX_POLICY["approvalMandatedAgents"])
APPROVER_ROLES: FrozenSet[str] = frozenset(
    PROPOSAL_POLICY.get("standardApprovers", ["super_admin", "finance"])
)


def evaluate_request(
    agent: str,
    question: str,
    role: Optional[str] = None,
) -> PolicyEvaluationResult:
    """
    Evaluates whether an incoming agent request is authorized for the caller's
    canonical five-tier role and whether it requires human maker-checker approval.
    Follows zero-trust & deny-by-default principles.
    """
    normalized_agent = (agent or "").strip().lower()

    # 0. Deny-by-default: reject missing, blocked system/AI, or unrecognized roles
    if is_blocked_system_actor(role):
        return PolicyEvaluationResult(
            allowed=False,
            approval_required=False,
            requires_maker_checker=False,
            flagged_terms=[],
            reason=f"Access denied: system or AI actor role '{role}' is blocked from executing sandbox agent requests.",
        )

    if not is_canonical_role(role):
        return PolicyEvaluationResult(
            allowed=False,
            approval_required=False,
            requires_maker_checker=False,
            flagged_terms=[],
            reason=f"Access denied: role '{role}' is not a recognized canonical five-tier role.",
        )

    q_lower = question.lower()
    flagged = [term for term in SENSITIVE_KEYWORDS if term in q_lower]

    # 1. Immediate trigger: Destructive or direct financial/ledger operations are BLOCKED from autonomous execution
    if flagged:
        return PolicyEvaluationResult(
            allowed=False,
            approval_required=True,
            requires_maker_checker=True,
            flagged_terms=flagged,
            reason=(
                f"Request by role '{role}' contains sensitive action keywords: {', '.join(flagged)}. "
                "Autonomous execution is blocked. Explicit super_admin/finance approval ticket required."
            ),
        )

    # 2. Enforce five-tier RBAC boundary for the target agent
    if not is_agent_allowed_for_role(normalized_agent, role):
        return PolicyEvaluationResult(
            allowed=False,
            approval_required=False,
            requires_maker_checker=False,
            flagged_terms=[],
            reason=f"Access denied: role '{role}' is not authorized to invoke agent '{agent}'.",
        )

    # 3. Agent-specific mandatory approval gate (with maker-checker enforcement)
    if normalized_agent in APPROVAL_MANDATED_AGENTS:
        return PolicyEvaluationResult(
            allowed=True,
            approval_required=True,
            requires_maker_checker=True,
            flagged_terms=[],
            reason=(
                f"Agent '{agent}' operates on sensitive business domains (procurement/pricing/receivables). "
                f"Action permitted in simulation mode for role '{role}'; write actions require maker-checker signoff."
            ),
        )

    # 4. Read-only or benign recommendation permitted for authorized tier
    return PolicyEvaluationResult(
        allowed=True,
        approval_required=False,
        requires_maker_checker=False,
        flagged_terms=[],
        reason=f"Action permitted for role '{role}' within safe sandbox operational boundaries.",
    )
