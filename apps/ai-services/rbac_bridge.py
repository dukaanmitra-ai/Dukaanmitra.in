"""
Bridge module for importing the shared canonical 5-tier RBAC package (`packages/rbac/python`)
and emitting structured RBAC denial audit records across Python AI services.
"""

from __future__ import annotations

import json
import logging
import os
import sqlite3
import sys
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional

_REPO_ROOT = Path(__file__).resolve().parents[2]
_RBAC_PYTHON_DIR = str(_REPO_ROOT / "packages" / "rbac" / "python")
if _RBAC_PYTHON_DIR not in sys.path:
    sys.path.insert(0, _RBAC_PYTHON_DIR)

from dukaanmitra_rbac import (  # noqa: E402
    CANONICAL_ROLES,
    LEGACY_ROLE_MAP,
    NON_HUMAN_ACTORS,
    RBAC_CONTRACT_VERSION,
    ROLE_MATRIX,
    SURFACES,
    VALID_CANONICAL_ROLES,
    build_denial_audit_record,
    can_approve_proposals,
    can_execute_copilot_intent,
    can_run_sandbox_agent,
    get_role_permissions,
    get_role_policy,
    has_all_permissions,
    has_permission,
    has_surface_access,
    is_canonical_role,
    is_non_human_actor_role,
    map_legacy_role,
)

logger = logging.getLogger("dukaanmitra.rbac.audit")


def emit_rbac_denial(
    *,
    service: str,
    surface: str,
    action: str,
    resource: str,
    reason: str,
    actor_id: Optional[str] = None,
    role: Optional[str] = None,
    tenant_id: Optional[str] = None,
    required_permissions: Optional[List[str]] = None,
    status_code: int = 403,
    conn: Optional[sqlite3.Connection] = None,
) -> Dict[str, Any]:
    """
    Creates and records a structured `rbac.denied` audit record.
    Writes to SQLite `audit_log` when a connection is supplied (best-effort)
    and logs structured JSON for SIEM / observability pipelines.
    """
    record = build_denial_audit_record(
        service=service,
        surface=surface,
        action=action,
        resource=resource,
        reason=reason,
        actor_id=actor_id,
        role=role,
        tenant_id=tenant_id,
        required_permissions=required_permissions,
        status_code=status_code,
    )
    logger.warning(json.dumps(record, ensure_ascii=False))

    if conn is not None:
        try:
            conn.execute(
                "INSERT INTO audit_log VALUES(?,?,?,?,?,?,?,?)",
                (
                    str(uuid.uuid4()),
                    tenant_id or "__system__",
                    actor_id,
                    "rbac.denied",
                    resource,
                    action,
                    json.dumps(record, ensure_ascii=False),
                    datetime.now(timezone.utc).isoformat(),
                ),
            )
            conn.commit()
        except sqlite3.Error:
            # Do not mask the authorization failure if audit_log table is absent
            pass

    return record
