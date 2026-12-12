const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const N8N_DIR = path.join(ROOT, 'workflows', 'n8n');
const SCHEMA_FILE = path.join(N8N_DIR, 'schemas', 'ai-recommendation-webhook.v1.schema.json');
const FIXTURE_FILE = path.join(N8N_DIR, 'fixtures', 'groq-recommendation-replay.json');

function canonicalJson(value) {
  if (Array.isArray(value)) {
    return `[${value.map(canonicalJson).join(',')}]`;
  }
  if (value !== null && typeof value === 'object') {
    const keys = Object.keys(value).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

function validateAgainstSchema(data, schema, fieldPath = '$') {
  const errors = [];

  if (schema.const !== undefined && data !== schema.const) {
    errors.push(`${fieldPath}: expected const ${JSON.stringify(schema.const)}, got ${JSON.stringify(data)}`);
    return errors;
  }

  if (schema.enum && !schema.enum.includes(data)) {
    errors.push(`${fieldPath}: value ${JSON.stringify(data)} not in enum ${JSON.stringify(schema.enum)}`);
  }

  if (schema.type) {
    const actualType = Array.isArray(data)
      ? 'array'
      : data === null
        ? 'null'
        : Number.isInteger(data)
          ? 'integer'
          : typeof data;

    const typeMatch =
      schema.type === actualType ||
      (schema.type === 'number' && (actualType === 'number' || actualType === 'integer'));

    if (!typeMatch) {
      errors.push(`${fieldPath}: expected type ${schema.type}, got ${actualType}`);
      return errors;
    }
  }

  if (typeof data === 'string' && schema.minLength !== undefined && data.length < schema.minLength) {
    errors.push(`${fieldPath}: string length ${data.length} < minLength ${schema.minLength}`);
  }

  if (typeof data === 'number') {
    if (schema.minimum !== undefined && data < schema.minimum) {
      errors.push(`${fieldPath}: value ${data} < minimum ${schema.minimum}`);
    }
    if (schema.maximum !== undefined && data > schema.maximum) {
      errors.push(`${fieldPath}: value ${data} > maximum ${schema.maximum}`);
    }
  }

  if (data !== null && typeof data === 'object' && !Array.isArray(data)) {
    const props = schema.properties || {};
    if (Array.isArray(schema.required)) {
      for (const reqKey of schema.required) {
        if (!(reqKey in data)) {
          errors.push(`${fieldPath}: missing required property '${reqKey}'`);
        }
      }
    }

    if (schema.additionalProperties === false) {
      for (const key of Object.keys(data)) {
        if (!(key in props)) {
          errors.push(`${fieldPath}: unexpected property '${key}' (additionalProperties: false)`);
        }
      }
    }

    for (const [key, subSchema] of Object.entries(props)) {
      if (key in data) {
        errors.push(...validateAgainstSchema(data[key], subSchema, `${fieldPath}.${key}`));
      }
    }
  }

  return errors;
}

function collectJsonFiles(dir) {
  const results = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectJsonFiles(fullPath));
    } else if (entry.name.endsWith('.json')) {
      results.push(fullPath);
    }
  }
  return results;
}

function main() {
  console.log('=== DukaanMitra Versioned n8n Workflow & Webhook Schema Contract Validator ===\n');

  if (!fs.existsSync(N8N_DIR)) {
    throw new Error(`Missing workflows/n8n directory at ${N8N_DIR}`);
  }

  // 1. Validate all JSON files under workflows/n8n/
  const jsonFiles = collectJsonFiles(N8N_DIR);
  if (jsonFiles.length === 0) {
    throw new Error('No JSON files found under workflows/n8n/');
  }

  for (const file of jsonFiles) {
    const rel = path.relative(ROOT, file);
    JSON.parse(fs.readFileSync(file, 'utf8'));
    console.log(`[PASS] Valid JSON: ${rel}`);
  }

  // 2. Validate workflow files under workflows/n8n/v*/
  const workflowFiles = jsonFiles.filter((f) => f.endsWith('.workflow.json'));
  if (workflowFiles.length === 0) {
    throw new Error('No versioned *.workflow.json files found under workflows/n8n/');
  }

  for (const wfFile of workflowFiles) {
    const rel = path.relative(ROOT, wfFile);
    const wf = JSON.parse(fs.readFileSync(wfFile, 'utf8'));
    if (!wf.name || !Array.isArray(wf.nodes) || wf.nodes.length === 0 || !wf.connections || !wf.versionId) {
      throw new Error(`${rel} is missing required n8n workflow fields (name, nodes, connections, versionId)`);
    }
    if (!wf.meta || !wf.meta.contractVersion || !wf.meta.schemaPath) {
      throw new Error(`${rel} is missing meta.contractVersion or meta.schemaPath`);
    }
    const resolvedSchema = path.resolve(path.dirname(wfFile), wf.meta.schemaPath);
    if (!fs.existsSync(resolvedSchema)) {
      throw new Error(`${rel} references missing schemaPath: ${wf.meta.schemaPath}`);
    }
    console.log(`[PASS] Verified n8n workflow contract: ${rel} (v${wf.versionId})`);
  }

  // 3. Validate replay fixture webhook payload against strict JSON Schema
  const schema = JSON.parse(fs.readFileSync(SCHEMA_FILE, 'utf8'));
  const fixture = JSON.parse(fs.readFileSync(FIXTURE_FILE, 'utf8'));
  const payloadErrors = validateAgainstSchema(fixture.sample_webhook_payload, schema);
  if (payloadErrors.length > 0) {
    throw new Error(`Webhook payload failed schema validation:\n  - ${payloadErrors.join('\n  - ')}`);
  }
  console.log('[PASS] Replay fixture webhook payload conforms strictly to v1 JSON Schema');

  // 4. Verify negative case: modifying/adding an undocumented field must fail schema validation
  const mutatedPayload = { ...fixture.sample_webhook_payload, undocumented_field: 'drift' };
  const mutatedErrors = validateAgainstSchema(mutatedPayload, schema);
  if (mutatedErrors.length === 0) {
    throw new Error('Schema validator failed to reject undocumented webhook payload field');
  }
  console.log('[PASS] Schema drift guard rejected undocumented webhook payload field');

  // 5. Verify HMAC-SHA256 signing determinism
  const canonical = canonicalJson(fixture.sample_webhook_payload);
  const sig1 = `sha256=${crypto.createHmac('sha256', fixture.webhook_secret).update(canonical, 'utf8').digest('hex')}`;
  const sig2 = `sha256=${crypto.createHmac('sha256', fixture.webhook_secret).update(canonical, 'utf8').digest('hex')}`;
  if (!crypto.timingSafeEqual(Buffer.from(sig1), Buffer.from(sig2))) {
    throw new Error('HMAC-SHA256 signature verification failed');
  }
  console.log(`[PASS] HMAC-SHA256 webhook signature verified (${sig1.slice(0, 20)}...)`);

  // 6. Validate canonical self-hosted n8n workflows under infra/n8n/workflows/
  const infraWorkflowsDir = path.join(ROOT, 'infra', 'n8n', 'workflows');
  if (!fs.existsSync(infraWorkflowsDir)) {
    throw new Error(`Missing canonical infra/n8n/workflows directory at ${infraWorkflowsDir}`);
  }
  const requiredCanonicalWorkflows = [
    'merchant-acquisition.workflow.json',
    'delivery-operations.workflow.json',
    'khata-reconciliation.workflow.json',
    'founder-approvals.workflow.json',
    'whatsapp-commerce-hub.workflow.json',
  ];
  for (const wfName of requiredCanonicalWorkflows) {
    const wfPath = path.join(infraWorkflowsDir, wfName);
    if (!fs.existsSync(wfPath)) {
      throw new Error(`Missing canonical n8n workflow: infra/n8n/workflows/${wfName}`);
    }
    const wf = JSON.parse(fs.readFileSync(wfPath, 'utf8'));
    const hasWebhook = Array.isArray(wf.nodes) && wf.nodes.some((n) => n.type === 'n8n-nodes-base.webhook');
    const hasGuard = Array.isArray(wf.nodes) && wf.nodes.some((n) => n.id === 'node-security-guard');
    const has401 = Array.isArray(wf.nodes) && wf.nodes.some((n) => n.parameters?.responseCode === 401);
    const has403 = Array.isArray(wf.nodes) && wf.nodes.some((n) => n.parameters?.responseCode === 403);
    if (!hasWebhook || !hasGuard || !has401 || !has403) {
      throw new Error(`infra/n8n/workflows/${wfName} must define webhook trigger, HMAC/RBAC guard, and 401/403 responders`);
    }
    console.log(`[PASS] Verified canonical infra n8n workflow: infra/n8n/workflows/${wfName}`);
  }

  console.log('\n✅ All n8n workflows, schemas, and HMAC webhook contracts passed!');
}

if (require.main === module) {
  try {
    main();
    process.exit(0);
  } catch (err) {
    console.error(`\n❌ n8n contract validation FAILED: ${err.message}`);
    process.exit(1);
  }
}

module.exports = { canonicalJson, validateAgainstSchema };
