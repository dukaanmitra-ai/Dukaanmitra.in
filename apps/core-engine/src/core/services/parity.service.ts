import { LedgerService } from './ledger.service';

export type LegacySourceName =
  | 'amit-ahi-firestore'
  | 'mvp1-aafa3-firestore'
  | 'consumer-app-drizzle';

export interface LegacyBalanceRecord {
  source: LegacySourceName;
  storeId: string;
  customerPhone: string;
  balance: number;
}

export interface ParityDiscrepancy {
  source: LegacySourceName;
  storeId: string;
  customerPhone: string;
  legacyBalance: number;
  canonicalBalance: number;
  delta: number;
}

export interface ParityCheckReport {
  checkedAt: string;
  totalChecked: number;
  matchedCount: number;
  discrepancies: ParityDiscrepancy[];
  isParityAchieved: boolean;
}

/**
 * Automated parity checker comparing migrated balances from legacy
 * `amit-ahi` Firestore, `mvp1-aafa3` Firestore, and Consumer App Drizzle
 * against canonical balances in `core-engine` PostgreSQL.
 */
export class ParityService {
  constructor(private readonly ledgerService: LedgerService) {}

  async checkBalanceParity(
    legacyRecords: LegacyBalanceRecord[],
    tolerance: number = 0.01
  ): Promise<ParityCheckReport> {
    const storeIds = Array.from(new Set(legacyRecords.map((r) => r.storeId)));
    const canonicalByStore = new Map<string, Map<string, number>>();

    for (const storeId of storeIds) {
      const snapshot = await this.ledgerService.getStoreSnapshot(storeId);
      const custMap = new Map<string, number>();
      for (const customer of snapshot.customers) {
        custMap.set(customer.phone, customer.balance);
      }
      canonicalByStore.set(storeId, custMap);
    }

    const discrepancies: ParityDiscrepancy[] = [];
    let matchedCount = 0;

    for (const record of legacyRecords) {
      const canonicalBalance =
        canonicalByStore.get(record.storeId)?.get(record.customerPhone) ?? 0;
      const delta = Number((canonicalBalance - record.balance).toFixed(4));
      if (Math.abs(delta) <= tolerance) {
        matchedCount += 1;
      } else {
        discrepancies.push({
          source: record.source,
          storeId: record.storeId,
          customerPhone: record.customerPhone,
          legacyBalance: record.balance,
          canonicalBalance,
          delta,
        });
      }
    }

    return {
      checkedAt: new Date().toISOString(),
      totalChecked: legacyRecords.length,
      matchedCount,
      discrepancies,
      isParityAchieved: discrepancies.length === 0,
    };
  }
}
