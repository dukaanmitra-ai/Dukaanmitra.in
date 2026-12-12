# Versioned n8n Workflows & Payload Contracts

This directory stores version-controlled n8n automation workflows (`v1/`), strict JSON Schema webhook payload contracts (`schemas/`), and deterministic HTTP replay fixtures (`fixtures/`) used by GitHub Actions CI.

## Security & Guardrails

- Every outbound webhook from `apps/ai-services/sandbox/api.py` includes:
  - `X-DukaanMitra-Signature: sha256=<hmac-sha256-hex>` computed over canonical sorted-key JSON bytes using `N8N_WEBHOOK_SECRET`.
  - `X-DukaanMitra-Tenant-Id: <tenant_id>` for tenant isolation.
- Webhooks are only emitted for approved (`status == "COMPLETED"`, `approval_required == false`) recommendations obeying `MAX_UNAPPROVED_SPENDING = 0`.
- Any webhook payload field change must update `schemas/ai-recommendation-webhook.v1.schema.json` or CI contract checks will fail.
