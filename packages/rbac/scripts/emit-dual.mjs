import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const distDir = path.resolve(__dirname, '../dist');
const esmSource = fs.readFileSync(path.join(distDir, 'index.js'), 'utf8');

// Write ESM entry
fs.writeFileSync(path.join(distDir, 'index.mjs'), esmSource, 'utf8');

// Write CJS entry (pure JS with no external imports)
const cjsSource = esmSource
  .replace(/^export const /gm, 'const ')
  .replace(/^export function /gm, 'function ')
  + `\nmodule.exports = {\n`
  + `  CANONICAL_ROLES,\n`
  + `  ACCOUNT_STATUSES,\n`
  + `  INTERNAL_ROLES,\n`
  + `  MAX_CUSTOM_CLAIMS_BYTES,\n`
  + `  ROLE_PERMISSIONS,\n`
  + `  LEGACY_ROLE_MAP,\n`
  + `  isCanonicalRole,\n`
  + `  isAccountStatus,\n`
  + `  normalizeRole,\n`
  + `  isInternalRole,\n`
  + `  hasPermission,\n`
  + `  hasAnyRole,\n`
  + `  toPrismaUserRole,\n`
  + `  fromPrismaUserRole,\n`
  + `  buildCustomClaims,\n`
  + `};\n`;

fs.writeFileSync(path.join(distDir, 'index.cjs'), cjsSource, 'utf8');
