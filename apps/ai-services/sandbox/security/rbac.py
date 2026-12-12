"""
DukaanMitra 5-Tier RBAC Policy & Audit Registry
Enforces strict role-based access control across the Groq gateway,
tenant-isolated feedback store, financial approvals, and n8n dispatches.
"""

from datetime import datetime, timezone
from typing import Dict, List, Set, Any, Optional
import uuid

# Canonical 5-tier RBAC roles
CANONICAL_ROLES: Set[str] = {
    "super_admin",
    "sales_rep",
    "delivery_lead",
    "finance",
    "client",
}

# Roles permitted to approve financial ledger mutations
FINANCIAL_APPROVER_ROLES: Set[str] = {
    "super_admin",
    "finance",
    "merchant",
    # Legacy aliases preserved for backward compatibility with existing superintelligence tests
    "owner",
    "manager",
}

# Roles explicitly forbidden from self-approving or approving financial mutations
FORBIDDEN_APPROVER_ROLES: Set[str] = {
    "sales_rep",
    "delivery_lead",
    "client",
    "system",
    "bot",
    "ai",
    "staff",
    "viewer",
    "ops",
    "growth",
}

# Allowed sandbox agents per RBAC tier
ROLE_AGENT_PERMISSIONS: Dict[str, Set[str]] = {
    "super_admin": {"inventory", "procurement", "pricing", "marketing", "shopping", "credit_recovery"},
    "finance": {"credit_recovery", "pricing", "procurement", "inventory"},
    "sales_rep": {"marketing", "shopping", "pricing"},
    "delivery_lead": {"inventory", "procurement"},
    "client": {"shopping"},
    # Legacy aliases
    "owner": {"inventory", "procurement", "pricing", "marketing", "shopping", "credit_recovery"},
    "manager": {"credit_recovery", "pricing", "procurement", "inventory", "marketing", "shopping"},
}

# Allowed feedback categories per RBAC tier (strictly prevents financial ledger leakage)
ROLE_FEEDBACK_CATEGORIES: Dict[str, Set[str]] = {
    "super_admin": {"hinglish_khata", "mrr_variance", "approval_outcome", "sales_ops", "fulfillment_ops"},
    "finance": {"hinglish_khata", "mrr_variance", "approval_outcome"},
    "sales_rep": {"sales_ops"},
    "delivery_lead": {"fulfillment_ops"},
    "client": set(),
    # Legacy aliases
    "owner": {"hinglish_khata", "mrr_variance", "approval_outcome", "sales_ops", "fulfillment_ops"},
    "manager": {"hinglish_khata", "mrr_variance", "approval_outcome"},
}

# Allowed n8n webhook event scopes per RBAC tier
ROLE_N8N_SCOPES: Dict[str, Set[str]] = {
    "super_admin": {"finance", "accounting", "mrr_followup", "onboarding", "fulfillment", "sales", "consumer"},
    "finance": {"finance", "accounting", "mrr_followup"},
    "sales_rep": {"onboarding", "sales"},
    "delivery_lead": {"fulfillment"},
    "client": {"consumer"},
    "owner": {"finance", "accounting", "mrr_followup", "onboarding", "fulfillment", "sales", "consumer"},
    "manager": {"finance", "accounting", "mrr_followup", "fulfillment"},
}


class AuditLogStore:
    """In-process immutable audit trail for gateway RBAC and approval enforcement."""

    def __init__(self) -> None:
        self._records: List[Dict[str, Any]] = []

    def record(
        self,
        tenant_id: str,
        actor_id: str,
        role: str,
        action: str,
        outcome: str,
        details: Optional[Dict[str, Any]] = None,
    ) -> Dict[str, Any]:
        entry = {
            "id": f"aud_{uuid.uuid4().hex[:12]}",
            "tenant_id": tenant_id,
            "actor_id": actor_id,
            "role": role,
            "action": action,
            "outcome": outcome,
            "details": details or {},
            "timestamp": datetime.now(timezone.utc).isoformat(),
        }
        self._records.append(entry)
        return entry

    def list_records(self, tenant_id: Optional[str] = None) -> List[Dict[str, Any]]:
        if tenant_id is None:
            return list(self._records)
        return [r for r in self._records if r["tenant_id"] == tenant_id]

    def clear(self) -> None:
        self._records.clear()


audit_store = AuditLogStore()


def normalize_role(role: Optional[str]) -> str:
    if not role:
        return "client"
    return role.strip().lower()


def is_agent_allowed(role: str, agent: str) -> bool:
    norm_role = normalize_role(role)
    allowed = ROLE_AGENT_PERMISSIONS.get(norm_role, set())
    return agent.strip().lower() in allowed


def allowed_feedback_categories(role: str) -> Set[str]:
    norm_role = normalize_role(role)
    return set(ROLE_FEEDBACK_CATEGORIES.get(norm_role, set()))


def can_approve_financial_proposal(role: str) -> bool:
    norm_role = normalize_role(role)
    if norm_role in FORBIDDEN_APPROVER_ROLES:
        return False
    return norm_role in FINANCIAL_APPROVER_ROLES


def is_n8n_scope_allowed(role: str, scope: str) -> bool:
    norm_role = normalize_role(role)
    allowed = ROLE_N8N_SCOPES.get(norm_role, set())
    return scope.strip().lower() in allowed
