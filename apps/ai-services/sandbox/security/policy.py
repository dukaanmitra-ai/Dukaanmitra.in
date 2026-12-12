"""
DukaanMitra AI Engineering Sandbox - Security Policy & Human Approval Gate
Enforces Deny-by-Default authorization, sensitive keyword guards, and immutable audit logs.
"""

import json
import os
import sys
from pathlib import Path
from typing import Any, Dict, FrozenSet, Optional, Union
from ..schemas import PolicyEvaluationResult

_CONTRACT_PATH = Path(__file__).resolve().parents[4] / "contracts" / "rbac-contract.v1.json"
with _CONTRACT_PATH.open("r", encoding="utf-8") as _contract_file:
    RBAC_CONTRACT: Dict[str, Any] = json.load(_contract_file)

CANONICAL_ROLES: FrozenSet[str] = frozenset(RBAC_CONTRACT["canonicalRoles"])
LEGACY_ROLE_MIGRATION_MAP: Dict[str, str] = dict(RBAC_CONTRACT["legacyRoleMigrationMap"])

_ADK_ROOT = os.path.abspath(
    os.path.join(os.path.dirname(__file__), "..", "..", "..", "..", "sdks", "agent-development-kit")
)
if _ADK_ROOT not in sys.path:
    sys.path.insert(0, _ADK_ROOT)

from dukan_mitra_adk.recursion_guard import (
    ExecutionGuardContext,
    evaluate_guard,
    log_guard_audit,
)

SENSITIVE_KEYWORDS = [
    "pay", "transfer", "refund", "payout",
    "delete", "drop table", "truncate", "remove all",
    "send whatsapp", "broadcast now", "blast message",
    "change price", "update mrp", "overwrite rate",
    "write stock", "adjust quantity", "zero out",
    "udhaar", "khata", "ledger", "debit", "credit",
]

APPROVAL_MANDATED_AGENTS = [
    "pricing",
    "procurement",
    "credit_recovery"
]

ALL_SANDBOX_AGENTS: FrozenSet[str] = frozenset({
    "inventory",
    "procurement",
    "pricing",
    "marketing",
    "shopping",
    "credit_recovery",
})

# Canonical 5-tier RBAC agent allowlist loaded from contracts/rbac-contract.v1.json
_CANONICAL_AGENT_ALLOWLIST: Dict[str, FrozenSet[str]] = {
    role_name: frozenset(agents)
    for role_name, agents in RBAC_CONTRACT["services"]["mitraOsSandbox"]["agents"].items()
}

# Expose resolved allowlist for canonical 5-tier roles and explicit legacy migration roles
ROLE_AGENT_ALLOWLIST: Dict[str, FrozenSet[str]] = {
    **_CANONICAL_AGENT_ALLOWLIST,
    **{
        legacy_role: _CANONICAL_AGENT_ALLOWLIST[canonical_role]
        for legacy_role, canonical_role in LEGACY_ROLE_MIGRATION_MAP.items()
        if canonical_role in _CANONICAL_AGENT_ALLOWLIST
    },
}

_CANONICAL_APPROVER_ROLES: FrozenSet[str] = frozenset(
    RBAC_CONTRACT["services"]["mitraOsSandbox"]["approverRoles"]
)

APPROVER_ROLES: FrozenSet[str] = frozenset(
    set(_CANONICAL_APPROVER_ROLES)
    | {
        legacy_role
        for legacy_role, canonical_role in LEGACY_ROLE_MIGRATION_MAP.items()
        if canonical_role in _CANONICAL_APPROVER_ROLES
    }
)


def resolve_canonical_role(role: Optional[str]) -> Optional[str]:
    """Resolves a canonical or legacy role name to one of the five canonical tiers, or None."""
    normalized = (role or "").strip().lower()
    if not normalized:
        return None
    if normalized in CANONICAL_ROLES:
        return normalized
    mapped = LEGACY_ROLE_MIGRATION_MAP.get(normalized)
    if mapped in CANONICAL_ROLES:
        return mapped
    return None

def evaluate_request(
    agent: str,
    question: str,
    role: str = "operator",
    guard_context: Optional[Union[ExecutionGuardContext, Dict[str, Any]]] = None,
) -> PolicyEvaluationResult:
    """
    Evaluates whether an incoming agent request is safe to execute or requires human approval.
    Follows zero-trust & deny-by-default principles, plus recursion depth/cycle/budget guards.
    """
    normalized_role = (role or "").strip().lower()
    normalized_agent = (agent or "").strip().lower()

    # 0a. Deny-by-default RBAC authorization check
    allowed_agents = ROLE_AGENT_ALLOWLIST.get(normalized_role)
    if not allowed_agents or normalized_agent not in allowed_agents:
        return PolicyEvaluationResult(
            allowed=False,
            approval_required=False,
            requires_maker_checker=False,
            flagged_terms=[],
            reason=f"Role '{role}' is not authorized to invoke agent '{agent}'."
        )

    # 0b. Recursion depth, cycle, and budget guard (blocks autonomous runaway loops immediately)
    if guard_context is not None:
        node_signature = f"sandbox_agent:{normalized_agent}"
        decision = evaluate_guard(guard_context, node_signature, mode="agent")
        if not decision.allowed:
            if decision.audit_event:
                log_guard_audit(decision.audit_event)
            return PolicyEvaluationResult(
                allowed=False,
                approval_required=False,
                requires_maker_checker=False,
                flagged_terms=[decision.reason],
                reason=decision.message or f"Blocked by recursion guard ({decision.reason}).",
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
            reason=f"Request contains sensitive action keywords: {', '.join(flagged)}. Autonomous execution is blocked. Explicit human approval ticket required."
        )

    # 2. Agent-specific mandatory approval gate (with maker-checker enforcement)
    if normalized_agent in APPROVAL_MANDATED_AGENTS:
        return PolicyEvaluationResult(
            allowed=True,
            approval_required=True,
            requires_maker_checker=True,
            flagged_terms=[],
            reason=f"Agent '{agent}' operates on sensitive business domains (procurement/pricing/receivables). Maker-checker human signoff is required."
        )

    # 3. Read-only or benign recommendation permitted
    return PolicyEvaluationResult(
        allowed=True,
        approval_required=False,
        requires_maker_checker=False,
        flagged_terms=[],
        reason="Action permitted within safe sandbox operational boundaries."
    )
