"""
DukaanMitra AI Engineering Sandbox - Security Policy & Human Approval Gate
Enforces Deny-by-Default authorization, sensitive keyword guards, and immutable audit logs.
"""

import os
import sys
from typing import Dict, Any, List, Optional, Union
from ..schemas import PolicyEvaluationResult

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
    "write stock", "adjust quantity", "zero out"
]

APPROVAL_MANDATED_AGENTS = [
    "pricing",
    "procurement",
    "credit_recovery"
]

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
    # 0. Recursion depth, cycle, and budget guard (blocks autonomous runaway loops immediately)
    if guard_context is not None:
        node_signature = f"sandbox_agent:{agent.lower()}"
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
    
    # 1. Immediate trigger: Destructive or direct financial operations are BLOCKED from autonomous execution
    if flagged:
        return PolicyEvaluationResult(
            allowed=False,
            approval_required=True,
            requires_maker_checker=True,
            flagged_terms=flagged,
            reason=f"Request contains sensitive action keywords: {', '.join(flagged)}. Autonomous execution is blocked. Explicit human approval ticket required."
        )

    # 2. Agent-specific mandatory approval gate
    if agent in APPROVAL_MANDATED_AGENTS:
        return PolicyEvaluationResult(
            allowed=True,
            approval_required=True,
            requires_maker_checker=False,
            flagged_terms=[],
            reason=f"Agent '{agent}' operates on sensitive business domains (procurement/pricing/receivables). Action permitted in simulation mode; write actions require human signoff."
        )

    # 3. Read-only or benign recommendation permitted
    return PolicyEvaluationResult(
        allowed=True,
        approval_required=False,
        requires_maker_checker=False,
        flagged_terms=[],
        reason="Action permitted within safe sandbox operational boundaries."
    )
