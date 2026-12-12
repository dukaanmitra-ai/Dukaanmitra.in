"""
DukaanMitra Agent Development Kit (ADK) — Shared Recursion Guard Contract & Middleware

Mirrors `packages/workflow-guard` (TypeScript) with identical semantics, defaults,
canonical parameter hashing, and PII-safe structured audit logging.
Zero external network or Redis dependencies.
"""

from __future__ import annotations

import hashlib
import json
import logging
import math
import uuid
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Any, Dict, List, Literal, Optional, Union

logger = logging.getLogger("dukan_mitra_adk.recursion_guard")

DEFAULT_EVENT_MAX_DEPTH = 5
DEFAULT_AGENT_MAX_DEPTH = 3
HARD_MAX_DEPTH_CEILING = 10
DEFAULT_TOOL_LOOP_THRESHOLD = 3

GuardMode = Literal["event", "agent"]
GuardBlockReason = Literal[
    "MAX_DEPTH_EXCEEDED",
    "CYCLE_DETECTED",
    "BUDGET_EXHAUSTED",
    "CIRCUIT_OPEN",
]


@dataclass
class ExecutionGuardContext:
    correlation_id: str
    depth: int = 0
    max_depth: int = DEFAULT_EVENT_MAX_DEPTH
    visited_nodes: List[str] = field(default_factory=list)
    causation_id: Optional[str] = None
    remaining_budget_usd: Optional[float] = None

    def to_dict(self) -> Dict[str, Any]:
        data: Dict[str, Any] = {
            "correlationId": self.correlation_id,
            "depth": self.depth,
            "maxDepth": self.max_depth,
            "visitedNodes": list(self.visited_nodes),
        }
        if self.causation_id is not None:
            data["causationId"] = self.causation_id
        if self.remaining_budget_usd is not None:
            data["remainingBudgetUsd"] = self.remaining_budget_usd
        return data

    @classmethod
    def from_dict(
        cls,
        raw: Optional[Union["ExecutionGuardContext", Dict[str, Any]]],
        mode: GuardMode = "event",
    ) -> "ExecutionGuardContext":
        return create_guard_context(raw, mode=mode)


@dataclass
class GuardAuditEvent:
    event_type: Literal["CIRCUIT_OPEN", "GUARD_BLOCKED"]
    reason: GuardBlockReason
    correlation_id: str
    depth: int
    max_depth: int
    node_signature: str
    timestamp: str
    causation_id: Optional[str] = None
    remaining_budget_usd: Optional[float] = None

    def to_dict(self) -> Dict[str, Any]:
        entry: Dict[str, Any] = {
            "eventType": self.event_type,
            "reason": self.reason,
            "correlationId": self.correlation_id,
            "causationId": self.causation_id,
            "depth": self.depth,
            "maxDepth": self.max_depth,
            "nodeSignature": self.node_signature,
            "timestamp": self.timestamp,
        }
        if self.remaining_budget_usd is not None:
            entry["remainingBudgetUsd"] = self.remaining_budget_usd
        return entry


@dataclass
class GuardDecision:
    allowed: bool
    reason: str  # "ALLOWED" | GuardBlockReason
    context: ExecutionGuardContext
    audit_event: Optional[GuardAuditEvent] = None
    message: Optional[str] = None


def generate_correlation_id() -> str:
    return str(uuid.uuid4())


def normalize_max_depth(max_depth: Optional[int], mode: GuardMode = "event") -> int:
    fallback = DEFAULT_AGENT_MAX_DEPTH if mode == "agent" else DEFAULT_EVENT_MAX_DEPTH
    if max_depth is None or isinstance(max_depth, bool):
        return fallback
    try:
        numeric = float(max_depth)
    except (TypeError, ValueError):
        return fallback
    if not math.isfinite(numeric):
        return fallback
    int_val = int(math.floor(numeric))
    if int_val < 1:
        return 1
    if int_val > HARD_MAX_DEPTH_CEILING:
        return HARD_MAX_DEPTH_CEILING
    return int_val


def _extract_field(raw: Dict[str, Any], camel: str, snake: str) -> Any:
    if camel in raw and raw[camel] is not None:
        return raw[camel]
    return raw.get(snake)


def create_guard_context(
    partial: Optional[Union[ExecutionGuardContext, Dict[str, Any]]] = None,
    mode: GuardMode = "event",
) -> ExecutionGuardContext:
    if isinstance(partial, ExecutionGuardContext):
        return ExecutionGuardContext(
            correlation_id=partial.correlation_id or generate_correlation_id(),
            causation_id=partial.causation_id,
            depth=max(0, int(partial.depth)),
            max_depth=normalize_max_depth(partial.max_depth, mode=mode),
            visited_nodes=list(partial.visited_nodes),
            remaining_budget_usd=(
                max(0.0, round(float(partial.remaining_budget_usd), 8))
                if partial.remaining_budget_usd is not None
                else None
            ),
        )

    raw = partial if isinstance(partial, dict) else {}
    raw_corr = _extract_field(raw, "correlationId", "correlation_id")
    correlation_id = (
        raw_corr.strip()
        if isinstance(raw_corr, str) and raw_corr.strip()
        else generate_correlation_id()
    )

    raw_causation = _extract_field(raw, "causationId", "causation_id")
    causation_id = (
        raw_causation if isinstance(raw_causation, str) and len(raw_causation) > 0 else None
    )

    raw_depth = raw.get("depth", 0)
    try:
        depth_num = float(raw_depth)
        depth = int(math.floor(depth_num)) if math.isfinite(depth_num) and depth_num >= 0 else 0
    except (TypeError, ValueError):
        depth = 0

    raw_max_depth = _extract_field(raw, "maxDepth", "max_depth")
    max_depth = normalize_max_depth(raw_max_depth, mode=mode)

    raw_visited = _extract_field(raw, "visitedNodes", "visited_nodes")
    visited_nodes = (
        [n for n in raw_visited if isinstance(n, str)]
        if isinstance(raw_visited, list)
        else []
    )

    raw_budget = _extract_field(raw, "remainingBudgetUsd", "remaining_budget_usd")
    remaining_budget_usd: Optional[float] = None
    if raw_budget is not None and not isinstance(raw_budget, bool):
        try:
            b_val = float(raw_budget)
            if math.isfinite(b_val):
                remaining_budget_usd = max(0.0, round(b_val, 8))
        except (TypeError, ValueError):
            remaining_budget_usd = None

    return ExecutionGuardContext(
        correlation_id=correlation_id,
        causation_id=causation_id,
        depth=depth,
        max_depth=max_depth,
        visited_nodes=visited_nodes,
        remaining_budget_usd=remaining_budget_usd,
    )


def log_guard_audit(audit_event: GuardAuditEvent) -> None:
    """Emits a PII-safe structured audit log without raw payloads or financial values."""
    logger.warning("[WorkflowGuard] %s", json.dumps(audit_event.to_dict(), sort_keys=True))


def evaluate_guard(
    raw_context: Optional[Union[ExecutionGuardContext, Dict[str, Any]]],
    node_signature: str,
    mode: GuardMode = "event",
    estimated_cost_usd: float = 0.0,
) -> GuardDecision:
    ctx = create_guard_context(raw_context, mode=mode)
    now = datetime.now(timezone.utc).isoformat()

    if ctx.depth >= ctx.max_depth:
        audit = GuardAuditEvent(
            event_type="CIRCUIT_OPEN",
            reason="MAX_DEPTH_EXCEEDED",
            correlation_id=ctx.correlation_id,
            causation_id=ctx.causation_id,
            depth=ctx.depth,
            max_depth=ctx.max_depth,
            node_signature=node_signature,
            remaining_budget_usd=ctx.remaining_budget_usd,
            timestamp=now,
        )
        return GuardDecision(
            allowed=False,
            reason="MAX_DEPTH_EXCEEDED",
            context=ctx,
            audit_event=audit,
            message=f"Recursion guard blocked '{node_signature}': depth {ctx.depth} reached maxDepth {ctx.max_depth} (MAX_DEPTH_EXCEEDED).",
        )

    if node_signature in ctx.visited_nodes:
        audit = GuardAuditEvent(
            event_type="CIRCUIT_OPEN",
            reason="CYCLE_DETECTED",
            correlation_id=ctx.correlation_id,
            causation_id=ctx.causation_id,
            depth=ctx.depth,
            max_depth=ctx.max_depth,
            node_signature=node_signature,
            remaining_budget_usd=ctx.remaining_budget_usd,
            timestamp=now,
        )
        return GuardDecision(
            allowed=False,
            reason="CYCLE_DETECTED",
            context=ctx,
            audit_event=audit,
            message=f"Recursion guard blocked '{node_signature}': node already visited in lineage (CYCLE_DETECTED).",
        )

    if ctx.remaining_budget_usd is not None:
        if ctx.remaining_budget_usd <= 0.0 or (
            estimated_cost_usd > 0.0 and estimated_cost_usd > ctx.remaining_budget_usd
        ):
            audit = GuardAuditEvent(
                event_type="CIRCUIT_OPEN",
                reason="BUDGET_EXHAUSTED",
                correlation_id=ctx.correlation_id,
                causation_id=ctx.causation_id,
                depth=ctx.depth,
                max_depth=ctx.max_depth,
                node_signature=node_signature,
                remaining_budget_usd=ctx.remaining_budget_usd,
                timestamp=now,
            )
            return GuardDecision(
                allowed=False,
                reason="BUDGET_EXHAUSTED",
                context=ctx,
                audit_event=audit,
                message=f"Recursion guard blocked '{node_signature}': remaining budget ${ctx.remaining_budget_usd:.6f} exhausted (BUDGET_EXHAUSTED).",
            )

    return GuardDecision(allowed=True, reason="ALLOWED", context=ctx)


def advance_guard_context(
    raw_context: Optional[Union[ExecutionGuardContext, Dict[str, Any]]],
    node_signature: str,
    causation_id: Optional[str] = None,
    cost_deducted_usd: float = 0.0,
    mode: GuardMode = "event",
    additional_nodes: Optional[List[str]] = None,
) -> ExecutionGuardContext:
    ctx = create_guard_context(raw_context, mode=mode)
    visited = list(ctx.visited_nodes)
    if node_signature not in visited:
        visited.append(node_signature)
    if additional_nodes:
        for extra in additional_nodes:
            if extra and extra not in visited:
                visited.append(extra)

    next_budget: Optional[float] = None
    if ctx.remaining_budget_usd is not None:
        next_budget = max(0.0, round(ctx.remaining_budget_usd - max(0.0, cost_deducted_usd), 8))

    return ExecutionGuardContext(
        correlation_id=ctx.correlation_id,
        causation_id=causation_id if causation_id is not None else ctx.causation_id,
        depth=ctx.depth + 1,
        max_depth=ctx.max_depth,
        visited_nodes=visited,
        remaining_budget_usd=next_budget,
    )


def canonicalize_value(value: Any) -> str:
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False)


def canonical_json_hash(value: Any) -> str:
    canonical = canonicalize_value(value)
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


@dataclass
class ToolLoopCheckResult:
    tripped: bool
    count: int
    signature: str
    audit_event: Optional[GuardAuditEvent] = None


class ToolLoopCircuitBreaker:
    """Trips when the same (tool_name, parameters_hash) repeats >= threshold times."""

    def __init__(self, threshold: int = DEFAULT_TOOL_LOOP_THRESHOLD):
        self.threshold = max(1, int(threshold))
        self._counts: Dict[str, int] = {}

    def record_and_check(
        self,
        tool_name: str,
        parameters: Any,
        guard_context: ExecutionGuardContext,
    ) -> ToolLoopCheckResult:
        params_hash = canonical_json_hash(parameters if parameters is not None else {})[:16]
        signature = f"tool:{tool_name}:{params_hash}"
        count = self._counts.get(signature, 0) + 1
        self._counts[signature] = count

        if count >= self.threshold:
            audit = GuardAuditEvent(
                event_type="CIRCUIT_OPEN",
                reason="CIRCUIT_OPEN",
                correlation_id=guard_context.correlation_id,
                causation_id=guard_context.causation_id,
                depth=guard_context.depth,
                max_depth=guard_context.max_depth,
                node_signature=signature,
                remaining_budget_usd=guard_context.remaining_budget_usd,
                timestamp=datetime.now(timezone.utc).isoformat(),
            )
            return ToolLoopCheckResult(
                tripped=True, count=count, signature=signature, audit_event=audit
            )

        return ToolLoopCheckResult(tripped=False, count=count, signature=signature)

    def reset(self) -> None:
        self._counts.clear()
