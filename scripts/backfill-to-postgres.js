#!/usr/bin/env node
/**
 * One-time Historical Backfill Script with Checksum Verification
 *
 * Consolidates historical records from:
 *  1. Firestore `stores` JSON export (Mitra-OS Web)
 *  2. Firestore `shops` JSON export (Dukaan.in Next)
 *  3. SQLite `dukaanmitra.db` (AI Services)
 *
 * into `apps/core-engine` PostgreSQL via idempotent REST APIs, and verifies
 * pre-migration vs. post-migration SHA-256 checksums and financial totals.
 *
 * Usage:
 *   node scripts/backfill-to-postgres.js \
 *     --firestore-stores ./exports/firestore-stores.json \
 *     --firestore-shops ./exports/firestore-shops.json \
 *     --sqlite-db ./data/dukaanmitra.db \
 *     --api-url http://localhost:3000 \
 *     --dry-run
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');

function parseArgs(argv) {
  const args = {
    firestoreStores: null,
    firestoreShops: null,
    sqliteDb: null,
    sqliteJson: null,
    apiUrl: process.env.CORE_ENGINE_URL || 'http://localhost:3000',
    token: process.env.INTEGRATION_SERVICE_TOKEN || '',
    hmacSecret: process.env.INTEGRATION_HMAC_SECRET || '',
    dryRun: false,
    report: null,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    if (flag === '--firestore-stores') args.firestoreStores = argv[++i];
    else if (flag === '--firestore-shops') args.firestoreShops = argv[++i];
    else if (flag === '--sqlite-db') args.sqliteDb = argv[++i];
    else if (flag === '--sqlite-json') args.sqliteJson = argv[++i];
    else if (flag === '--api-url') args.apiUrl = argv[++i];
    else if (flag === '--token') args.token = argv[++i];
    else if (flag === '--hmac-secret') args.hmacSecret = argv[++i];
    else if (flag === '--report') args.report = argv[++i];
    else if (flag === '--dry-run') args.dryRun = true;
  }

  return args;
}

function readJsonFile(filePath) {
  if (!filePath) return null;
  const resolved = path.resolve(filePath);
  if (!fs.existsSync(resolved)) {
    throw new Error(`Input file not found: ${resolved}`);
  }
  return JSON.parse(fs.readFileSync(resolved, 'utf8'));
}

function extractSqliteDatabase(sqlitePath) {
  if (!sqlitePath) return null;
  const resolved = path.resolve(sqlitePath);
  if (!fs.existsSync(resolved)) {
    throw new Error(`SQLite database not found: ${resolved}`);
  }

  const pyScript = `
import json, sqlite3, sys
conn = sqlite3.connect(sys.argv[1])
conn.row_factory = sqlite3.Row
cur = conn.cursor()
tables = {r[0] for r in cur.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall()}
out = {"businesses": [], "customers": [], "khata_ledger": [], "ledger_proposals": []}
for t in out.keys():
    if t in tables:
        out[t] = [dict(row) for row in cur.execute(f"SELECT * FROM {t}").fetchall()]
conn.close()
print(json.dumps(out))
`;
  const raw = execFileSync('python3', ['-c', pyScript, resolved], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  return JSON.parse(raw);
}

function normalizePhone(value, fallback) {
  const digits = String(value || '').replace(/\D+/g, '');
  if (digits.length >= 10) return digits;
  return fallback;
}

function roundMoney(value) {
  const num = Number(value || 0);
  if (!Number.isFinite(num)) return 0;
  return Math.round(num * 100) / 100;
}

function normalizeLedgerType(rawType) {
  const upper = String(rawType || 'CREDIT').toUpperCase();
  if (['SALE', 'CASH_SALE', 'REVENUE'].includes(upper)) return 'SALE';
  if (['PAYMENT', 'SETTLEMENT', 'RECEIPT', 'DEBIT'].includes(upper)) return 'PAYMENT';
  if (['ADJUSTMENT'].includes(upper)) return 'ADJUSTMENT';
  return 'CREDIT';
}

function normalizeAllSources({ firestoreStoresData, firestoreShopsData, sqliteData }) {
  const storeMap = new Map();
  const ledgerMap = new Map();
  const proposals = [];

  const sourceBreakdown = {
    firestoreStores: 0,
    firestoreShops: 0,
    sqliteBusinesses: 0,
    sqliteLedger: 0,
    firestoreLedger: 0,
    sqliteProposals: 0,
  };

  // 1. Firestore `stores` (Mitra-OS Web)
  const fsStores = Array.isArray(firestoreStoresData)
    ? firestoreStoresData
    : Array.isArray(firestoreStoresData?.stores)
      ? firestoreStoresData.stores
      : [];

  for (const row of fsStores) {
    sourceBreakdown.firestoreStores += 1;
    const id = String(row.id || row.storeId || `fs-store-${sourceBreakdown.firestoreStores}`);
    const phone = normalizePhone(row.phone || row.ownerPhone, `910000${String(sourceBreakdown.firestoreStores).padStart(4, '0')}`);
    storeMap.set(id, {
      id,
      name: String(row.name || row.storeName || 'Unnamed Store'),
      ownerName: String(row.ownerName || row.owner || 'Store Owner'),
      phone,
      city: String(row.city || row.location || 'India'),
      status: String(row.status || 'active'),
      mrr: roundMoney(row.mrr ?? row.monthlyFee ?? 0),
      source: 'firestore_stores',
    });
  }

  // 2. Firestore `shops` (Dukaan.in Next)
  const fsShops = Array.isArray(firestoreShopsData)
    ? firestoreShopsData
    : Array.isArray(firestoreShopsData?.shops)
      ? firestoreShopsData.shops
      : [];

  for (const row of fsShops) {
    sourceBreakdown.firestoreShops += 1;
    const id = String(row.id || row.shopId || `fs-shop-${sourceBreakdown.firestoreShops}`);
    const phone = normalizePhone(row.phone || row.whatsappPhone, `920000${String(sourceBreakdown.firestoreShops).padStart(4, '0')}`);
    if (!storeMap.has(id)) {
      storeMap.set(id, {
        id,
        name: String(row.name || row.shopName || 'Unnamed Shop'),
        ownerName: String(row.ownerName || row.owner || 'Shop Owner'),
        phone,
        city: String(row.city || 'India'),
        status: String(row.status || 'active'),
        mrr: roundMoney(row.mrr ?? 0),
        source: 'firestore_shops',
      });
    }

    const entries = Array.isArray(row.ledger) ? row.ledger : Array.isArray(row.entries) ? row.entries : [];
    for (let idx = 0; idx < entries.length; idx += 1) {
      const entry = entries[idx];
      sourceBreakdown.firestoreLedger += 1;
      const entryId = String(entry.id || `${id}-entry-${idx + 1}`);
      const idempotencyKey = `backfill:firestore_shops:${entryId}`;
      ledgerMap.set(idempotencyKey, {
        idempotencyKey,
        storeId: id,
        customerName: String(entry.customerName || entry.customer || 'Walk-in Customer'),
        customerPhone: normalizePhone(entry.customerPhone || entry.phone, `930000${String(sourceBreakdown.firestoreLedger).padStart(4, '0')}`),
        type: normalizeLedgerType(entry.type),
        amount: roundMoney(entry.amount),
        paymentMode: String(entry.paymentMode || 'cash'),
        description: String(entry.description || entry.note || 'Backfilled from Firestore shops'),
        source: 'firestore_shops',
      });
    }
  }

  // 3. SQLite `dukaanmitra.db` (AI Services)
  if (sqliteData) {
    const businesses = Array.isArray(sqliteData.businesses) ? sqliteData.businesses : [];
    for (const row of businesses) {
      sourceBreakdown.sqliteBusinesses += 1;
      const id = String(row.id || `sqlite-biz-${sourceBreakdown.sqliteBusinesses}`);
      const phone = normalizePhone(row.owner_phone || row.phone, `940000${String(sourceBreakdown.sqliteBusinesses).padStart(4, '0')}`);
      if (!storeMap.has(id)) {
        storeMap.set(id, {
          id,
          name: String(row.name || 'SQLite Business'),
          ownerName: String(row.owner_name || 'Owner'),
          phone,
          city: String(row.city || 'India'),
          status: 'active',
          mrr: roundMoney(row.mrr ?? 0),
          source: 'sqlite_dukaanmitra',
        });
      }
    }

    const khataRows = Array.isArray(sqliteData.khata_ledger) ? sqliteData.khata_ledger : [];
    for (let idx = 0; idx < khataRows.length; idx += 1) {
      const row = khataRows[idx];
      sourceBreakdown.sqliteLedger += 1;
      const rowId = String(row.id || `sqlite-khata-${idx + 1}`);
      const idempotencyKey = `backfill:sqlite_khata:${rowId}`;
      const storeId = String(row.business_id || row.store_id || 'default-store');
      ledgerMap.set(idempotencyKey, {
        idempotencyKey,
        storeId,
        customerName: String(row.customer_name || 'Walk-in Customer'),
        customerPhone: normalizePhone(row.customer_phone, `950000${String(sourceBreakdown.sqliteLedger).padStart(4, '0')}`),
        type: normalizeLedgerType(row.entry_type || row.type),
        amount: roundMoney(row.amount),
        paymentMode: String(row.payment_mode || 'khata'),
        description: String(row.description || 'Backfilled from SQLite dukaanmitra.db'),
        source: 'sqlite_dukaanmitra',
      });
    }

    const proposalRows = Array.isArray(sqliteData.ledger_proposals) ? sqliteData.ledger_proposals : [];
    for (let idx = 0; idx < proposalRows.length; idx += 1) {
      const row = proposalRows[idx];
      sourceBreakdown.sqliteProposals += 1;
      proposals.push({
        id: String(row.id || `sqlite-prop-${idx + 1}`),
        storeId: String(row.business_id || row.store_id || 'default-store'),
        title: String(row.title || 'Backfilled Proposal'),
        type: normalizeLedgerType(row.entry_type || row.type),
        amount: roundMoney(row.amount),
        status: String(row.status || 'PENDING').toUpperCase(),
        customerName: String(row.customer_name || 'Walk-in Customer'),
        customerPhone: normalizePhone(row.customer_phone, `960000${String(sourceBreakdown.sqliteProposals).padStart(4, '0')}`),
      });
    }
  }

  const stores = Array.from(storeMap.values()).sort((a, b) => a.id.localeCompare(b.id));
  const ledgerEntries = Array.from(ledgerMap.values()).sort((a, b) =>
    a.idempotencyKey.localeCompare(b.idempotencyKey)
  );
  proposals.sort((a, b) => a.id.localeCompare(b.id));

  return { stores, ledgerEntries, proposals, sourceBreakdown };
}

function computeDatasetChecksum({ stores, ledgerEntries, proposals }) {
  const canonicalStores = stores
    .map((s) => ({
      id: s.id,
      name: s.name,
      phone: s.phone,
      mrr: roundMoney(s.mrr),
    }))
    .sort((a, b) => a.id.localeCompare(b.id));

  const canonicalLedger = ledgerEntries
    .map((l) => ({
      idempotencyKey: l.idempotencyKey,
      storeId: l.storeId,
      type: l.type,
      amount: roundMoney(l.amount),
    }))
    .sort((a, b) => a.idempotencyKey.localeCompare(b.idempotencyKey));

  const canonicalProposals = (proposals || [])
    .map((p) => ({
      id: p.id,
      storeId: p.storeId,
      amount: roundMoney(p.amount),
      status: p.status,
    }))
    .sort((a, b) => a.id.localeCompare(b.id));

  const sha256 = (payload) =>
    crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex');

  const totalSales = roundMoney(
    canonicalLedger.filter((l) => l.type === 'SALE').reduce((acc, l) => acc + l.amount, 0)
  );
  const totalUdhaar = roundMoney(
    canonicalLedger.reduce((acc, l) => {
      if (l.type === 'CREDIT') return acc + l.amount;
      if (l.type === 'PAYMENT') return acc - l.amount;
      return acc;
    }, 0)
  );
  const totalMrr = roundMoney(canonicalStores.reduce((acc, s) => acc + s.mrr, 0));

  const storesSha256 = sha256(canonicalStores);
  const ledgerSha256 = sha256(canonicalLedger);
  const proposalsSha256 = sha256(canonicalProposals);
  const combinedSha256 = sha256({ storesSha256, ledgerSha256, proposalsSha256 });

  return {
    storeCount: canonicalStores.length,
    ledgerCount: canonicalLedger.length,
    proposalCount: canonicalProposals.length,
    totalSales,
    totalUdhaar,
    totalMrr,
    storesSha256,
    ledgerSha256,
    proposalsSha256,
    combinedSha256,
  };
}

function buildAuthHeaders(body, token, hmacSecret) {
  const headers = {
    'Content-Type': 'application/json',
    'x-role': 'super_admin',
    'x-user-id': 'backfill-migration',
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  if (hmacSecret) {
    const timestamp = String(Date.now());
    const sig = crypto
      .createHmac('sha256', hmacSecret)
      .update(`${timestamp}.${body}`)
      .digest('hex');
    headers['x-dukaanmitra-timestamp'] = timestamp;
    headers['x-dukaanmitra-signature'] = sig;
  }
  return headers;
}

async function apiRequest(apiUrl, endpoint, method, payload, token, hmacSecret) {
  const body = payload ? JSON.stringify(payload) : '';
  const url = `${apiUrl.replace(/\/$/, '')}${endpoint}`;
  const res = await fetch(url, {
    method,
    headers: buildAuthHeaders(body, token, hmacSecret),
    ...(payload ? { body } : {}),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} on ${method} ${endpoint}: ${JSON.stringify(data)}`);
  }
  return data;
}

async function runBackfill(options) {
  const firestoreStoresData = readJsonFile(options.firestoreStores);
  const firestoreShopsData = readJsonFile(options.firestoreShops);
  const sqliteData = options.sqliteDb
    ? extractSqliteDatabase(options.sqliteDb)
    : readJsonFile(options.sqliteJson);

  const normalized = normalizeAllSources({
    firestoreStoresData,
    firestoreShopsData,
    sqliteData,
  });

  const sourceChecksum = computeDatasetChecksum(normalized);

  const report = {
    mode: options.dryRun ? 'dry-run' : 'live',
    apiUrl: options.apiUrl,
    sourceBreakdown: normalized.sourceBreakdown,
    sourceChecksum,
    migrated: {
      stores: 0,
      ledgerEntries: 0,
      ledgerIdempotentHits: 0,
      proposals: 0,
    },
    verification: {
      verified: options.dryRun,
      destinationChecksum: null,
      mismatches: [],
    },
  };

  if (options.dryRun) {
    return report;
  }

  // 1. Upsert stores
  for (const store of normalized.stores) {
    await apiRequest(options.apiUrl, '/api/v1/stores', 'POST', store, options.token, options.hmacSecret);
    report.migrated.stores += 1;
  }

  // 2. Write idempotent ledger entries
  for (const entry of normalized.ledgerEntries) {
    const res = await apiRequest(
      options.apiUrl,
      `/api/v1/stores/${encodeURIComponent(entry.storeId)}/ledger`,
      'POST',
      {
        idempotencyKey: entry.idempotencyKey,
        customerName: entry.customerName,
        customerPhone: entry.customerPhone,
        type: entry.type,
        amount: entry.amount,
        paymentMode: entry.paymentMode,
        description: entry.description,
      },
      options.token,
      options.hmacSecret
    );
    report.migrated.ledgerEntries += 1;
    if (res.idempotent) {
      report.migrated.ledgerIdempotentHits += 1;
    }
  }

  // 3. Write pending proposals
  for (const prop of normalized.proposals) {
    if (prop.status === 'PENDING') {
      await apiRequest(
        options.apiUrl,
        `/api/v1/stores/${encodeURIComponent(prop.storeId)}/proposals`,
        'POST',
        {
          title: prop.title,
          type: prop.type,
          amount: prop.amount,
          customerName: prop.customerName,
          customerPhone: prop.customerPhone,
        },
        options.token,
        options.hmacSecret
      );
      report.migrated.proposals += 1;
    }
  }

  // 4. Post-migration verification against core-engine PostgreSQL
  const storesRes = await apiRequest(options.apiUrl, '/api/v1/stores', 'GET', null, options.token, options.hmacSecret);
  const remoteStores = Array.isArray(storesRes.stores) ? storesRes.stores : [];
  const sourceStoreIds = new Set(normalized.stores.map((s) => s.id));
  const matchedStores = remoteStores.filter((s) => sourceStoreIds.has(s.id));

  const remoteLedger = [];
  for (const store of normalized.stores) {
    const ledgerRes = await apiRequest(
      options.apiUrl,
      `/api/v1/stores/${encodeURIComponent(store.id)}/ledger`,
      'GET',
      null,
      options.token,
      options.hmacSecret
    );
    const entries = Array.isArray(ledgerRes.entries) ? ledgerRes.entries : [];
    for (const e of entries) {
      if (String(e.idempotencyKey || '').startsWith('backfill:')) {
        remoteLedger.push(e);
      }
    }
  }

  const destinationChecksum = computeDatasetChecksum({
    stores: matchedStores,
    ledgerEntries: remoteLedger,
    proposals: normalized.proposals,
  });

  report.verification.destinationChecksum = destinationChecksum;

  const mismatches = [];
  if (destinationChecksum.storesSha256 !== sourceChecksum.storesSha256) {
    mismatches.push(`storesSha256 mismatch: expected ${sourceChecksum.storesSha256}, got ${destinationChecksum.storesSha256}`);
  }
  if (destinationChecksum.ledgerSha256 !== sourceChecksum.ledgerSha256) {
    mismatches.push(`ledgerSha256 mismatch: expected ${sourceChecksum.ledgerSha256}, got ${destinationChecksum.ledgerSha256}`);
  }
  if (destinationChecksum.totalSales !== sourceChecksum.totalSales) {
    mismatches.push(`totalSales mismatch: expected ${sourceChecksum.totalSales}, got ${destinationChecksum.totalSales}`);
  }
  if (destinationChecksum.totalUdhaar !== sourceChecksum.totalUdhaar) {
    mismatches.push(`totalUdhaar mismatch: expected ${sourceChecksum.totalUdhaar}, got ${destinationChecksum.totalUdhaar}`);
  }

  report.verification.mismatches = mismatches;
  report.verification.verified = mismatches.length === 0;

  return report;
}

if (require.main === module) {
  const args = parseArgs(process.argv.slice(2));
  runBackfill(args)
    .then((report) => {
      const output = JSON.stringify(report, null, 2);
      if (args.report) {
        fs.writeFileSync(path.resolve(args.report), output, 'utf8');
      }
      console.log(output);
      if (!report.verification.verified) {
        console.error('Backfill checksum verification FAILED:', report.verification.mismatches);
        process.exit(1);
      }
    })
    .catch((err) => {
      console.error('Backfill failed:', err.message);
      process.exit(1);
    });
}

module.exports = {
  parseArgs,
  extractSqliteDatabase,
  normalizeAllSources,
  computeDatasetChecksum,
  runBackfill,
};
