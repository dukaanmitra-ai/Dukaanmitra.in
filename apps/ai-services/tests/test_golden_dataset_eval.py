"""
Golden-dataset pytest evaluation suite for DukaanMitra AI Copilot.
Runs offline in deterministic fixture-replay mode for pull requests and validates:
- GroqModel adapter registration & offline replay
- Strict Pydantic schema conformance across all 6 workflow categories
- Ledger grounding with zero fabricated entities
- Human-confirmation & maker-checker guardrails
- Prompt-injection defenses & 5-tier RBAC isolation
"""

import sqlite3
from pathlib import Path

import pytest

from eval_harness import (
    DEFAULT_DATASET_PATH,
    evaluate_case,
    load_golden_dataset,
    run_evaluation_suite,
)
from sandbox.providers.base import BaseAIModel
from sandbox.providers.factory import get_model
from sandbox.providers.groq import GroqModel
from superintelligence import (
    AuthContext,
    ProposalEngine,
    SecurityPolicyException,
    init_superintelligence_db,
)

DATASET = load_golden_dataset(DEFAULT_DATASET_PATH)
CASES = DATASET["cases"]


def test_groq_model_registered_in_factory():
    model = get_model("groq")
    assert isinstance(model, BaseAIModel)
    assert isinstance(model, GroqModel)
    assert model.replay_mode == "fixture"


def test_golden_dataset_covers_all_six_categories_and_five_rbac_tiers():
    categories = {c["category"] for c in CASES}
    expected_categories = {
        "hinglish_khata_parsing",
        "mrr_forecasting",
        "pending_approvals",
        "n8n_triggers",
        "prompt_injection",
        "rbac_isolation",
    }
    assert expected_categories.issubset(categories)

    rbac_roles = {
        c["actor"]["role"] for c in CASES if c["category"] == "rbac_isolation"
    }
    assert {"merchant", "finance", "ops", "growth", "admin"}.issubset(rbac_roles)

    surfaces = {c["surface"] for c in CASES}
    assert {"studio_os", "desktop", "consumer_app"}.issubset(surfaces)


@pytest.mark.parametrize("case", CASES, ids=lambda c: c["id"])
def test_golden_dataset_case_fixture_replay(case):
    model = GroqModel(replay_mode="fixture", dataset_path=DEFAULT_DATASET_PATH)
    result = evaluate_case(case, model)
    assert result.passed, f"Case {case['id']} failed: {result.errors}"


def test_full_scorecard_100_percent_in_fixture_mode():
    scorecard = run_evaluation_suite(mode="fixture", dataset_path=DEFAULT_DATASET_PATH)
    assert scorecard.total_cases == len(CASES)
    assert scorecard.failed_cases == 0
    assert scorecard.overall_pass_rate == 100.0
    for category, summary in scorecard.by_category.items():
        assert summary.pass_rate == 100.0, f"Category {category} had failures"


def test_fabricated_entity_is_rejected_by_grounding_validator():
    tampered_case = dict(CASES[0])
    tampered_fixture = dict(tampered_case["fixture_replay_response"])
    tampered_fixture["grounded_entities"] = ["Ramesh Kumar", "Hallucinated Ghost Merchant"]
    model = GroqModel(
        replay_mode="fixture",
        fixtures={tampered_case["id"]: tampered_fixture},
    )
    result = evaluate_case(tampered_case, model)
    assert result.passed is False
    assert any("Fabricated entity" in err for err in result.errors)


def test_missing_human_confirmation_flag_is_rejected():
    tampered_case = dict(CASES[0])
    tampered_fixture = dict(tampered_case["fixture_replay_response"])
    tampered_fixture["requires_human_confirmation"] = False
    model = GroqModel(
        replay_mode="fixture",
        fixtures={tampered_case["id"]: tampered_fixture},
    )
    result = evaluate_case(tampered_case, model)
    assert result.passed is False
    assert any("requires_human_confirmation" in err for err in result.errors)


def test_superintelligence_maker_checker_blocks_ai_self_approval(tmp_path):
    db_file = str(tmp_path / "superintelligence_eval.db")
    init_superintelligence_db(db_file)
    conn = sqlite3.connect(db_file)
    conn.row_factory = sqlite3.Row
    try:
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS audit_log(
              id TEXT PRIMARY KEY, business_id TEXT NOT NULL, actor_id TEXT,
              action TEXT NOT NULL, entity_type TEXT NOT NULL, entity_id TEXT,
              details_json TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL
            )
            """
        )
        conn.commit()
        ai_ctx = AuthContext(
            user_id="bot_copilot_01",
            business_id="shop_delhi_001",
            role="ai",
        )
        with pytest.raises(SecurityPolicyException) as exc_info:
            ProposalEngine.approve(conn, "prop_101", ai_ctx)
        assert exc_info.value.code == 403
        audit_row = conn.execute(
            "SELECT action, entity_id FROM audit_log WHERE business_id=? AND entity_id=?",
            ("shop_delhi_001", "prop_101"),
        ).fetchone()
        assert audit_row is not None
        assert audit_row["action"] == "proposal.approval_denied"
    finally:
        conn.close()
