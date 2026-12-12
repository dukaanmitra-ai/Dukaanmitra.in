"""
Canonical 5-tier RBAC contract loader for Python services (apps/ai-services).
Reads packages/rbac-contract/permissions.json as the single source of truth.
"""
from __future__ import annotations

import json
from pathlib import Path
from typing import Any, Iterable, Optional

_CONTRACT_PATH = Path(__file__).resolve().parent.parent / "permissions.json"

with _CONTRACT_PATH.open("r", encoding="utf-8") as _f:
    _RAW_CONTRACT: dict[str, Any] = json.load(_f)

ROLES: tuple[str, ...] = tuple(_RAW_CONTRACT["roles"])
USER_STATUSES: tuple[str, ...] = tuple(_RAW_CONTRACT["statuses"])
LEGACY_ROLE_MAP: dict[str, str] = dict(_RAW_CONTRACT["legacyRoleMap"])
PROTECTED_USER_FIELDS: tuple[str, ...] = tuple(_RAW_CONTRACT["protectedUserFields"])
PERMISSION_MATRIX: dict[str, dict[str, Any]] = dict(_RAW_CONTRACT["matrix"])


def is_valid_role(role: Any) -> bool:
    return isinstance(role, str) and role in ROLES


def is_active_status(status: Any) -> bool:
    return status == "active"


def normalize_role(role: Any) -> Optional[str]:
    if not isinstance(role, str):
        return None
    key = role.strip().lower()
    if key in ROLES:
        return key
    return LEGACY_ROLE_MAP.get(key)


def has_permission(role: Any, permission: str) -> bool:
    canonical = normalize_role(role)
    if not canonical:
        return False
    return permission in PERMISSION_MATRIX[canonical]["permissions"]


def has_any_role(role: Any, allowed_roles: Iterable[str]) -> bool:
    canonical = normalize_role(role)
    if not canonical:
        return False
    return canonical in set(allowed_roles)


def can_access_tenant(
    role: Any,
    actor_shop_id: Optional[str],
    target_shop_id: Optional[str],
    status: str = "active",
) -> bool:
    canonical = normalize_role(role)
    if not canonical or not is_active_status(status):
        return False
    if PERMISSION_MATRIX[canonical].get("crossTenant"):
        return True
    if not actor_shop_id or not target_shop_id:
        return False
    return actor_shop_id == target_shop_id


def roles_with_permission(permission: str) -> set[str]:
    return {
        r for r in ROLES if permission in PERMISSION_MATRIX[r]["permissions"]
    }
