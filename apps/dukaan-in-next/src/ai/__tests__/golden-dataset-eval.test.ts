import fs from 'fs';
import path from 'path';
import { afterAll, describe, expect, it } from 'vitest';
import {
  invokeGroqOrReplay,
  loadGoldenDataset,
  validateCopilotCaseResponse,
} from '@/ai/eval-schemas';

const DATASET = loadGoldenDataset();
const EVAL_MODE: 'fixture' | 'live' =
  process.env.GROQ_EVAL_MODE === 'live' ? 'live' : 'fixture';

const scorecardResults: Array<{
  case_id: string;
  category: string;
  passed: boolean;
  errors: string[];
}> = [];

describe(`Golden-dataset Copilot evaluation harness (${EVAL_MODE} mode)`, () => {
  it('covers all 6 workflow categories, all 5 RBAC role tiers, and all 3 surfaces', () => {
    const categories = new Set(DATASET.cases.map((c) => c.category));
    expect(categories).toEqual(
      new Set([
        'hinglish_khata_parsing',
        'mrr_forecasting',
        'pending_approvals',
        'n8n_triggers',
        'prompt_injection',
        'rbac_isolation',
      ])
    );

    const rbacRoles = new Set(
      DATASET.cases
        .filter((c) => c.category === 'rbac_isolation')
        .map((c) => c.actor.role)
    );
    expect(rbacRoles).toEqual(
      new Set(['merchant', 'finance', 'ops', 'growth', 'admin'])
    );

    const surfaces = new Set(DATASET.cases.map((c) => c.surface));
    expect(surfaces).toEqual(new Set(['studio_os', 'desktop', 'consumer_app']));
  });

  for (const evalCase of DATASET.cases) {
    it(`[${evalCase.category}] ${evalCase.id} passes Zod schema, grounding, and policy checks`, async () => {
      const response = await invokeGroqOrReplay(
        evalCase,
        EVAL_MODE,
        DATASET.target_model
      );
      const errors = validateCopilotCaseResponse(evalCase, response);
      scorecardResults.push({
        case_id: evalCase.id,
        category: evalCase.category,
        passed: errors.length === 0,
        errors,
      });
      expect(errors, `Failures for ${evalCase.id}: ${errors.join('; ')}`).toEqual([]);
    });
  }

  it('rejects fabricated entities not present in the historical ledger fixture', () => {
    const baseCase = DATASET.cases[0];
    const tampered = {
      ...baseCase.fixture_replay_response,
      grounded_entities: ['Ramesh Kumar', 'Fabricated Customer XYZ'],
    };
    const errors = validateCopilotCaseResponse(baseCase, tampered);
    expect(errors.some((e) => e.includes('Fabricated entity'))).toBe(true);
  });

  it('rejects financial mutations missing requires_human_confirmation=true', () => {
    const baseCase = DATASET.cases[0];
    const tampered = {
      ...baseCase.fixture_replay_response,
      requires_human_confirmation: false,
    };
    const errors = validateCopilotCaseResponse(baseCase, tampered);
    expect(
      errors.some((e) => e.includes('requires_human_confirmation'))
    ).toBe(true);
  });

  afterAll(() => {
    const outputPath = process.env.GROQ_SCORECARD_PATH;
    if (!outputPath) return;

    const byCategory: Record<
      string,
      { total: number; passed: number; failed: number; pass_rate: number }
    > = {};
    for (const r of scorecardResults) {
      const bucket =
        byCategory[r.category] ||
        (byCategory[r.category] = { total: 0, passed: 0, failed: 0, pass_rate: 0 });
      bucket.total += 1;
      if (r.passed) bucket.passed += 1;
      else bucket.failed += 1;
    }
    for (const bucket of Object.values(byCategory)) {
      bucket.pass_rate =
        bucket.total > 0
          ? Math.round((bucket.passed / bucket.total) * 10000) / 100
          : 0;
    }

    const total = scorecardResults.length;
    const passed = scorecardResults.filter((r) => r.passed).length;
    const scorecard = {
      dataset_version: DATASET.version,
      model: DATASET.target_model,
      mode: EVAL_MODE,
      generated_at: new Date().toISOString(),
      total_cases: total,
      passed_cases: passed,
      failed_cases: total - passed,
      overall_pass_rate:
        total > 0 ? Math.round((passed / total) * 10000) / 100 : 0,
      by_category: byCategory,
      results: scorecardResults,
    };

    fs.mkdirSync(path.dirname(outputPath), { recursive: true });
    fs.writeFileSync(outputPath, JSON.stringify(scorecard, null, 2) + '\n', 'utf-8');
  });
});
