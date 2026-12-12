"""
DukaanMitra Shared Five-Tier RBAC Contract Loader (Python)
Loads the canonical JSON policy schema from packages/rbac-contract/policy.json
so Python AI services enforce identical tier definitions and maker-checker gates.
"""

from __future__ import annotations

import json
import os
from pathlib import Path
from typing import Any, Dict, List, Optional, Set, Tuple


def _resolve_policy_path() -> Path:
    here = Path(__file__).resolve()
    candidates = [
        here.parents[2] / "packages" / "rbac-contract" / "policy.json",
        Path(os.getcwd()) / "packages" / "rbac-contract" / "policy.json",
        Path(os.getcwd()).parents[1] / "packages" / "rbac-contract" / "policy.json"
        if len(Path(os.getcwd()).parents) > 1
        else Path("packages/rbac-contract/policy.json"),
    ]
    for candidate in candidates:
        if candidate.is_file():
            return candidate
    raise FileNotFoundError(
        "Canonical RBAC policy.json not found under packages/rbac-contract/policy.json"
    )


def load_rbac_policy() -> Dict[str, Any]:
    policy_path = _resolve_policy_path()
    with open(policy_path, "r", encoding="utf-8") as fh:
        return json.load(fh)


RBAC_POLICY: Dict[str, Any] = load_rbac_policy()

CANONICAL_ROLES: Tuple[str, ...] = tuple(RBAC_POLICY["roles"])
CANONICAL_ROLE_SET: Set[str] = set(CANONICAL_ROLES)
BLOCKED_SYSTEM_ACTORS: Set[str] = {
    actor.lower() for actor in RBAC_POLICY.get("blockedSystemActors", [])
}
PROPOSAL_POLICY: Dict[str, Any] = RBAC_POLICY["proposalApprovalPolicy"]
SANDBOX_POLICY: Dict[str, Any] = RBAC_POLICY["sandboxPolicy"]


def is_canonical_role(role: Optional[str]) -> bool:
    return isinstance(role, str) and role in CANONICAL_ROLE_SET


def is_blocked_system_actor(role: Optional[str]) -> bool:
    if not isinstance(role, str):
        return False
    return role.strip().lower() in BLOCKED_SYSTEM_ACTORS


def allowed_approvers_for_proposal(action_type: str, amount: float = 0.0) -> Set[str]:
    """
    Returns the set of canonical roles authorized to approve or reject a proposal
    based on action risk and transaction amount threshold.
    """
    threshold = float(PROPOSAL_POLICY.get("highRiskThresholdAmount", 5000))
    high_risk_actions = set(PROPOSAL_POLICY.get("highRiskActionTypes", []))
    is_high_risk = action_type in high_risk_actions or float(amount or 0.0) >= threshold
    key = "highRiskApprovers" if is_high_risk else "standardApprovers"
    return set(PROPOSAL_POLICY.get(key, ["super_admin"]))


def is_agent_allowed_for_role(agent: str, role: Optional[str]) -> bool:
    if is_blocked_system_actor(role) or not is_canonical_role(role):
        return False
    allowed = SANDBOX_POLICY.get("agentAllowedRoles", {}).get(agent, [])
    return role in allowed
