"""
DukaanMitra Tenant-Isolated Feedback Store
Captures verified Hinglish khata corrections, MRR forecast variances,
and cleared approval outcomes, strictly scoped by tenant_id and RBAC tier.
"""

import json
import sqlite3
import uuid
from datetime import datetime, timezone
from typing import Dict, Any, List, Optional
from .security.rbac import allowed_feedback_categories, normalize_role

VALID_CATEGORIES = {
    "hinglish_khata",
    "mrr_variance",
    "approval_outcome",
    "sales_ops",
    "fulfillment_ops",
}


class TenantFeedbackStore:
    """Tenant- and RBAC-isolated feedback store backed by SQLite."""

    def __init__(self, db_path: str = ":memory:") -> None:
        self.db_path = db_path
        self._shared_conn: Optional[sqlite3.Connection] = None
        if db_path == ":memory:":
            self._shared_conn = sqlite3.connect(":memory:", check_same_thread=False)
            self._shared_conn.row_factory = sqlite3.Row
        self._init_schema()

    def _get_conn(self) -> sqlite3.Connection:
        if self._shared_conn is not None:
            return self._shared_conn
        conn = sqlite3.connect(self.db_path)
        conn.row_factory = sqlite3.Row
        return conn

    def _init_schema(self) -> None:
        conn = self._get_conn()
        with conn:
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS ai_feedback (
                    id TEXT PRIMARY KEY,
                    tenant_id TEXT NOT NULL,
                    category TEXT NOT NULL,
                    input_text TEXT NOT NULL,
                    correction_text TEXT NOT NULL,
                    metadata_json TEXT NOT NULL DEFAULT '{}',
                    created_by TEXT NOT NULL,
                    created_role TEXT NOT NULL,
                    created_at TEXT NOT NULL
                )
                """
            )
            conn.execute(
                "CREATE INDEX IF NOT EXISTS idx_ai_feedback_tenant_cat ON ai_feedback(tenant_id, category)"
            )
        if self._shared_conn is None:
            conn.close()

    def record_feedback(
        self,
        tenant_id: str,
        category: str,
        input_text: str,
        correction_text: str,
        created_by: str,
        created_role: str,
        metadata: Optional[Dict[str, Any]] = None,
    ) -> Dict[str, Any]:
        cat = category.strip().lower()
        if cat not in VALID_CATEGORIES:
            raise ValueError(f"Unsupported feedback category '{category}'. Valid: {sorted(VALID_CATEGORIES)}")

        role = normalize_role(created_role)
        allowed_cats = allowed_feedback_categories(role)
        if cat not in allowed_cats:
            raise PermissionError(
                f"Role '{role}' is not permitted to record feedback in category '{cat}'."
            )

        record_id = f"fb_{uuid.uuid4().hex[:12]}"
        ts = datetime.now(timezone.utc).isoformat()
        meta_json = json.dumps(metadata or {}, ensure_ascii=False)

        conn = self._get_conn()
        with conn:
            conn.execute(
                """
                INSERT INTO ai_feedback
                    (id, tenant_id, category, input_text, correction_text, metadata_json, created_by, created_role, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (record_id, tenant_id, cat, input_text, correction_text, meta_json, created_by, role, ts),
            )
        if self._shared_conn is None:
            conn.close()

        return {
            "id": record_id,
            "tenant_id": tenant_id,
            "category": cat,
            "input_text": input_text,
            "correction_text": correction_text,
            "metadata": metadata or {},
            "created_by": created_by,
            "created_role": role,
            "created_at": ts,
        }

    def query_feedback(
        self,
        tenant_id: str,
        role: str,
        categories: Optional[List[str]] = None,
        limit: int = 10,
    ) -> List[Dict[str, Any]]:
        """
        Strictly filters feedback by tenant_id AND the caller's RBAC tier.
        Non-financial roles (sales_rep, delivery_lead, client) never receive
        hinglish_khata, mrr_variance, or financial approval_outcome records.
        """
        allowed_cats = allowed_feedback_categories(role)
        if not allowed_cats:
            return []

        if categories:
            requested = {c.strip().lower() for c in categories}
            effective_cats = sorted(allowed_cats.intersection(requested))
        else:
            effective_cats = sorted(allowed_cats)

        if not effective_cats:
            return []

        placeholders = ",".join("?" for _ in effective_cats)
        sql = (
            f"SELECT * FROM ai_feedback "
            f"WHERE tenant_id = ? AND category IN ({placeholders}) "
            f"ORDER BY created_at DESC LIMIT ?"
        )
        params: List[Any] = [tenant_id, *effective_cats, limit]

        conn = self._get_conn()
        rows = conn.execute(sql, params).fetchall()
        if self._shared_conn is None:
            conn.close()

        results: List[Dict[str, Any]] = []
        for r in rows:
            results.append(
                {
                    "id": r["id"],
                    "tenant_id": r["tenant_id"],
                    "category": r["category"],
                    "input_text": r["input_text"],
                    "correction_text": r["correction_text"],
                    "metadata": json.loads(r["metadata_json"] or "{}"),
                    "created_by": r["created_by"],
                    "created_role": r["created_role"],
                    "created_at": r["created_at"],
                }
            )
        return results

    def clear(self) -> None:
        conn = self._get_conn()
        with conn:
            conn.execute("DELETE FROM ai_feedback")
        if self._shared_conn is None:
            conn.close()


feedback_store = TenantFeedbackStore()
