import type { Customer, LedgerEntry } from "@/docs/backend-types";

export interface DailyLedgerPoint {
  date: string;
  credit: number;
  payment: number;
}

export interface ShopAnalyticsSummary {
  stats: {
    todayCredit: number;
    todayPayments: number;
    todayRevenue: number;
    totalVisits: number;
  };
  chartData: DailyLedgerPoint[];
  vipCount: number;
  atRiskCount: number;
}

function toDate(value: any): Date | null {
  if (!value) return null;
  if (typeof value?.toDate === "function") return value.toDate();
  if (value instanceof Date) return value;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function formatShortDay(date: Date): string {
  return date.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

function isSameCalendarDay(a: Date, b: Date): boolean {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

/**
 * Computes daily credit issued and payments collected separately so repayments
 * never double-count against credit sales.
 */
export function computeShopAnalytics(
  ledgerEntries: LedgerEntry[] | null | undefined,
  customers: Customer[] | null | undefined,
  now: Date = new Date(),
): ShopAnalyticsSummary {
  if (!ledgerEntries || !customers) {
    return {
      stats: {
        todayCredit: 0,
        todayPayments: 0,
        todayRevenue: 0,
        totalVisits: 0,
      },
      chartData: [],
      vipCount: 0,
      atRiskCount: 0,
    };
  }

  let todayCredit = 0;
  let todayPayments = 0;

  const totalsByDay: Record<string, { credit: number; payment: number }> = {};

  for (const entry of ledgerEntries) {
    const entryDate = toDate(entry.createdAt);
    if (!entryDate) continue;

    const amount = Number(entry.amount) || 0;
    const isEntryToday = isSameCalendarDay(now, entryDate);

    if (entry.type === "credit") {
      if (isEntryToday) todayCredit += amount;
      const dateStr = formatShortDay(entryDate);
      if (!totalsByDay[dateStr]) {
        totalsByDay[dateStr] = { credit: 0, payment: 0 };
      }
      totalsByDay[dateStr].credit += amount;
    } else if (entry.type === "payment") {
      if (isEntryToday) todayPayments += amount;
      const dateStr = formatShortDay(entryDate);
      if (!totalsByDay[dateStr]) {
        totalsByDay[dateStr] = { credit: 0, payment: 0 };
      }
      totalsByDay[dateStr].payment += amount;
    }
  }

  const totalVisits = customers.reduce(
    (acc, cust) => acc + (cust.visit_count || 0),
    0,
  );
  const vipCount = customers.filter((c) => (c.visit_count || 0) >= 5).length;

  const thirtyDaysAgo = new Date(now);
  thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);
  const atRiskCount = customers.filter((c) => {
    const lastVisitDate = toDate(c.last_visit) || new Date(0);
    return lastVisitDate < thirtyDaysAgo;
  }).length;

  const chartData: DailyLedgerPoint[] = Object.entries(totalsByDay)
    .map(([date, totals]) => ({
      date,
      credit: totals.credit,
      payment: totals.payment,
    }))
    .slice(0, 7)
    .reverse();

  return {
    stats: {
      todayCredit,
      todayPayments,
      todayRevenue: todayCredit,
      totalVisits,
    },
    chartData,
    vipCount,
    atRiskCount,
  };
}
