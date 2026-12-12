"""
Parity & Integration Test Suite for Python Recursion Guard Middleware:
- Verifies shared JSON test vectors parity with packages/workflow-guard (TS)
- Verifies DukanMitraAgentMeshOrchestrator.dispatch_omnichannel_command
- Verifies SandboxGovernor.inspect_action (recursion guard + financial/SQL gates)
- Verifies ai-services sandbox evaluate_request & /v1/agents/run API
"""

import asyncio
import json
import os
import sys
import unittest

PROJECT_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", ".."))
sys.path.insert(0, os.path.join(PROJECT_ROOT, "sdks", "agent-development-kit"))
sys.path.insert(0, os.path.join(PROJECT_ROOT, "packages", "agent-mesh"))
sys.path.insert(0, os.path.join(PROJECT_ROOT, "apps", "ai-services"))

from dukan_mitra_adk.recursion_guard import (
    ToolLoopCircuitBreaker,
    advance_guard_context,
    canonical_json_hash,
    create_guard_context,
    evaluate_guard,
)
from dukan_mitra_adk import SandboxGovernor, GovernorAlert
from orchestrator import DukanMitraAgentMeshOrchestrator
from sandbox.security.policy import evaluate_request
from sandbox.schemas import AgentRunRequest
from sandbox.api import run_agent

VECTORS_PATH = os.path.join(
    PROJECT_ROOT, "packages", "workflow-guard", "test-vectors", "guard-vectors.json"
)


class TestRecursionGuardParityAndRuntimes(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        with open(VECTORS_PATH, "r", encoding="utf-8") as f:
            cls.vectors = json.load(f)

    def test_01_shared_json_evaluate_vectors(self):
        for tc in self.vectors["evaluateCases"]:
            decision = evaluate_guard(
                tc["context"],
                tc["nodeSignature"],
                mode=tc["mode"],
                estimated_cost_usd=tc.get("estimatedCostUsd", 0.0),
            )
            self.assertEqual(decision.allowed, tc["expected"]["allowed"], tc["name"])
            self.assertEqual(decision.reason, tc["expected"]["reason"], tc["name"])
            self.assertEqual(decision.context.depth, tc["expected"]["depth"], tc["name"])
            self.assertEqual(decision.context.max_depth, tc["expected"]["maxDepth"], tc["name"])
            self.assertTrue(len(decision.context.correlation_id) > 0, tc["name"])
            if not tc["expected"]["allowed"]:
                self.assertIsNotNone(decision.audit_event, tc["name"])
                self.assertEqual(decision.audit_event.node_signature, tc["nodeSignature"])

    def test_02_shared_json_hash_parity(self):
        for tc in self.vectors["hashParityCases"]:
            h_a = canonical_json_hash(tc["a"])
            h_b = canonical_json_hash(tc["b"])
            self.assertEqual(len(h_a), 64, tc["name"])
            self.assertEqual(h_a == h_b, tc["expectedEqual"], tc["name"])

    def test_03_shared_json_tool_loop_vectors(self):
        for tc in self.vectors["toolLoopCases"]:
            breaker = ToolLoopCircuitBreaker(threshold=tc["threshold"])
            ctx = create_guard_context({"correlationId": "corr-py-tool"}, mode="agent")
            for call in tc["calls"]:
                res = breaker.record_and_check(call["toolName"], call["parameters"], ctx)
                self.assertEqual(res.tripped, call["expectedTripped"], tc["name"])
                self.assertEqual(res.count, call["expectedCount"], tc["name"])
                if call["expectedTripped"]:
                    self.assertIsNotNone(res.audit_event)
                    self.assertEqual(res.audit_event.event_type, "CIRCUIT_OPEN")

    def test_04_agent_mesh_orchestrator_depth_and_cycle(self):
        async def run_async():
            orchestrator = DukanMitraAgentMeshOrchestrator(tenant_id="store_jaipur_01")

            # Normal first hop succeeds and returns guard_context
            res1 = await orchestrator.dispatch_omnichannel_command(
                "Mishra ji ne 500 rupaye udhaar liye"
            )
            self.assertEqual(res1["status"], "SUCCESS")
            self.assertIn("guard_context", res1)
            self.assertEqual(res1["guard_context"]["depth"], 1)

            # Re-dispatching same domain/channel with returned guard_context trips CYCLE_DETECTED
            res_cycle = await orchestrator.dispatch_omnichannel_command(
                "Mishra ji ne 500 rupaye udhaar liye",
                guard_context=res1["guard_context"],
            )
            self.assertEqual(res_cycle["status"], "BLOCKED")
            self.assertEqual(res_cycle["reason"], "CYCLE_DETECTED")
            self.assertTrue(res_cycle["circuit_open"])

            # Exceeding maxDepth trips MAX_DEPTH_EXCEEDED
            res_depth = await orchestrator.dispatch_omnichannel_command(
                "Stock khatam hone wala check karo",
                guard_context={
                    "correlationId": "corr-mesh-depth",
                    "depth": 3,
                    "maxDepth": 3,
                    "visitedNodes": ["mesh:accounting:WHATSAPP"],
                },
            )
            self.assertEqual(res_depth["status"], "BLOCKED")
            self.assertEqual(res_depth["reason"], "MAX_DEPTH_EXCEEDED")

        asyncio.run(run_async())

    def test_05_sandbox_governor_recursion_and_financial_gates(self):
        # Cycle blocked
        approved, reason = SandboxGovernor.inspect_action(
            "store_001",
            "record_udhaar",
            {"amount": 100.0},
            guard_context={
                "correlationId": "corr-gov-1",
                "depth": 1,
                "maxDepth": 3,
                "visitedNodes": ["governor:record_udhaar"],
            },
        )
        self.assertFalse(approved)
        self.assertIn("CYCLE_DETECTED", reason)

        # Depth blocked
        approved2, reason2 = SandboxGovernor.inspect_action(
            "store_001",
            "record_udhaar",
            {"amount": 100.0},
            guard_context={"correlationId": "corr-gov-2", "depth": 3, "maxDepth": 3},
        )
        self.assertFalse(approved2)
        self.assertIn("MAX_DEPTH_EXCEEDED", reason2)

        # Existing financial & SQL gates still enforced when guard passes
        approved3, reason3 = SandboxGovernor.inspect_action(
            "store_001",
            "record_udhaar",
            {"amount": 5500.0},
            max_auto_spend=1000.0,
            guard_context={"correlationId": "corr-gov-3", "depth": 0, "maxDepth": 3},
        )
        self.assertFalse(approved3)
        self.assertIn("exceeds automated safety threshold", reason3)

        with self.assertRaises(GovernorAlert):
            SandboxGovernor.inspect_action(
                "store_001",
                "custom_tool",
                {"query": "DROP TABLE ledger"},
                guard_context={"correlationId": "corr-gov-4", "depth": 0, "maxDepth": 3},
            )

    def test_06_sandbox_policy_and_api_guard_enforcement(self):
        # Policy rejects cycle
        pol_cycle = evaluate_request(
            "inventory",
            "How should I identify slow moving stock?",
            role="super_admin",
            guard_context={
                "correlationId": "corr-pol-1",
                "depth": 1,
                "maxDepth": 3,
                "visitedNodes": ["sandbox_agent:inventory"],
            },
        )
        self.assertFalse(pol_cycle.allowed)
        self.assertIn("CYCLE_DETECTED", pol_cycle.flagged_terms)

        # Policy preserves financial approval gate on allowed hop
        pol_fin = evaluate_request(
            "procurement",
            "Transfer ₹10,000 and pay vendor immediately",
            role="super_admin",
            guard_context={"correlationId": "corr-pol-2", "depth": 0, "maxDepth": 3},
        )
        self.assertFalse(pol_fin.allowed)
        self.assertTrue(pol_fin.approval_required)
        self.assertTrue(pol_fin.requires_maker_checker)

        # FastAPI run_agent handler requires authenticated AuthContext & tenant membership
        import uuid
        import app as app_module
        from sandbox import store as sandbox_store
        from superintelligence import AuthContext, init_superintelligence_db, utc_now

        app_module.init_db()
        init_superintelligence_db(sandbox_store.get_db_path())
        conn = sandbox_store.get_connection()
        sandbox_store.init_sandbox_db(conn)
        biz_id = f"shop_rg_{uuid.uuid4().hex[:8]}"
        user_id = f"usr_rg_{uuid.uuid4().hex[:8]}"
        now_ts = utc_now()
        conn.execute("INSERT INTO businesses VALUES(?,?,?,?,?)", (biz_id, "Guard Test Shop", "retail", "INR", now_ts))
        conn.execute("INSERT INTO users VALUES(?,?,?,?,?)", (user_id, biz_id, "Owner Guard", "super_admin", now_ts))
        conn.commit()
        conn.close()

        auth_ctx = AuthContext(user_id=user_id, business_id=biz_id, role="super_admin")

        try:
            # FastAPI run_agent handler rejects MAX_DEPTH_EXCEEDED
            req_depth = AgentRunRequest.model_validate(
                {
                    "agent": "inventory",
                    "question": "Check slow moving stock",
                    "tenant_id": biz_id,
                    "guardContext": {
                        "correlationId": "corr-api-1",
                        "depth": 3,
                        "maxDepth": 3,
                        "visitedNodes": ["sandbox_agent:pricing"],
                    },
                }
            )
            resp_depth = run_agent(req_depth, auth_ctx=auth_ctx)
            self.assertEqual(resp_depth.status, "REJECTED")
            self.assertFalse(resp_depth.policy.allowed)
            self.assertIn("MAX_DEPTH_EXCEEDED", resp_depth.policy.flagged_terms)

            # FastAPI run_agent handler succeeds at depth 0 and returns advanced guard_context
            req_ok = AgentRunRequest.model_validate(
                {
                    "agent": "inventory",
                    "question": "Check slow moving stock",
                    "tenant_id": biz_id,
                }
            )
            resp_ok = run_agent(req_ok, auth_ctx=auth_ctx)
            self.assertEqual(resp_ok.status, "COMPLETED")
            self.assertIsNotNone(resp_ok.guard_context)
            self.assertEqual(resp_ok.guard_context["depth"], 1)
            self.assertIn("sandbox_agent:inventory", resp_ok.guard_context["visitedNodes"])
        finally:
            cleanup_conn = sandbox_store.get_connection()
            cleanup_conn.execute("DELETE FROM sandbox_audit_events WHERE tenant_id = ?", (biz_id,))
            cleanup_conn.execute("DELETE FROM sandbox_approvals WHERE tenant_id = ?", (biz_id,))
            cleanup_conn.execute("DELETE FROM users WHERE business_id = ?", (biz_id,))
            cleanup_conn.execute("DELETE FROM businesses WHERE id = ?", (biz_id,))
            cleanup_conn.commit()
            cleanup_conn.close()


if __name__ == "__main__":
    unittest.main()
