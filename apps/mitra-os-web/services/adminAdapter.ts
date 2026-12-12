import { db } from "../firebase";
import {
  collection,
  doc,
  limit,
  onSnapshot,
  orderBy,
  query,
  type FirestoreError,
  type Unsubscribe,
} from "firebase/firestore";

/**
 * Authoritative Shop and GlobalMetrics types aligned with
 * apps/dukaan-in-next/src/docs/backend-types.ts
 */
export type ShopPlan = "free" | "basic" | "pro" | "enterprise";

export type ShopStatus =
  | "active"
  | "trial"
  | "suspended"
  | "cancelled"
  | "locked"
  | "integrity_lock";

export interface DeliveryOpsSummary {
  status?: string;
  source?: "mowglai" | "ondc" | string;
  ondc_status?: string;
  website_brief_status?: string;
  order_id?: string;
  project_id?: string;
  updated_at?: unknown;
}

export interface Shop {
  id: string;
  owner_id: string;
  name: string;
  phone: string;
  whatsapp?: string;
  owner_name?: string;
  address?: string;
  city?: string;
  state?: string;
  pincode?: string;
  mrr?: number;
  lastActive?: unknown;
  plan?: ShopPlan;
  status?: ShopStatus;
  trial_ends_at?: unknown;
  paid_till?: unknown;
  created_at?: unknown;
  updated_at?: unknown;
  integrityStatus?: string;
  lastVerifiedAt?: unknown;
  ledgerRootHash?: string;
  delivery_ops?: DeliveryOpsSummary;
  deliveryOpsStatus?: string;
  settings?: {
    language?: "hi" | "en" | "hinglish";
    currency?: string;
    timezone?: string;
    allow_credit?: boolean;
    credit_limit_per_transaction?: number;
    working_hours?: {
      start?: string;
      end?: string;
    };
  };
}

export interface GlobalMetrics {
  id: string;
  version: number;
  mrr: number;
  activeSubscriptions: number;
  activeTrials: number;
  churnedShops: number;
  totalShops: number;
  trialToPaidConversionRate: number;
  updatedAt: unknown;
}

export type DeliveryOpsTone = "success" | "primary" | "warning" | "neutral";

export interface DeliveryOpsPill {
  label: string;
  tone: DeliveryOpsTone;
  category: "ondc" | "live" | "qa" | "pending" | "none";
}

export interface DeliveryHandoffBreakdown {
  ondcActive: number;
  websiteBriefsInQa: number;
  pendingApprovals: number;
}

export interface PlanMrrDatum {
  plan: "Basic" | "Pro" | "Enterprise";
  key: "basic" | "pro" | "enterprise";
  mrr: number;
  shopCount: number;
  heightPercent: number;
}

export const DEFAULT_SHOPS_LIMIT = 100;

export function isPermissionDeniedError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const maybeError = err as { code?: unknown; message?: unknown };
  const code = typeof maybeError.code === "string" ? maybeError.code.toLowerCase() : "";
  const message =
    typeof maybeError.message === "string" ? maybeError.message.toLowerCase() : "";
  return (
    code === "permission-denied" ||
    code.endsWith("/permission-denied") ||
    message.includes("permission-denied") ||
    message.includes("missing or insufficient permissions")
  );
}

export function normalizeAdminError(err: unknown): Error & { code?: string } {
  if (err instanceof Error) {
    return err as Error & { code?: string };
  }
  const wrapped = new Error(
    typeof err === "string"
      ? err
      : "Unable to synchronize live platform data from Firestore.",
  ) as Error & { code?: string };
  if (err && typeof err === "object" && "code" in err) {
    wrapped.code = String((err as { code?: unknown }).code);
  }
  return wrapped;
}

/**
 * Subscribe to the read-only `metrics/global` Firestore document.
 * Emits `null` when the document does not exist (no synthetic fallback).
 */
export function subscribeGlobalMetrics(
  onData: (metrics: GlobalMetrics | null) => void,
  onError: (error: Error & { code?: string }) => void,
): Unsubscribe {
  const metricsRef = doc(db, "metrics", "global");
  return onSnapshot(
    metricsRef,
    (snapshot) => {
      if (!snapshot.exists()) {
        onData(null);
        return;
      }
      const raw = snapshot.data() as Partial<GlobalMetrics>;
      onData({
        id: snapshot.id,
        version: Number(raw.version ?? 1),
        mrr: Number(raw.mrr ?? 0),
        activeSubscriptions: Number(raw.activeSubscriptions ?? 0),
        activeTrials: Number(raw.activeTrials ?? 0),
        churnedShops: Number(raw.churnedShops ?? 0),
        totalShops: Number(raw.totalShops ?? 0),
        trialToPaidConversionRate: Number(raw.trialToPaidConversionRate ?? 0),
        updatedAt: raw.updatedAt ?? null,
      });
    },
    (err: FirestoreError) => {
      onError(normalizeAdminError(err));
    },
  );
}

/**
 * Subscribe to the live `shops` Firestore collection ordered by `created_at` desc.
 * Returns an empty array when no shops exist (zero dummy fallback).
 */
export function subscribePlatformShops(
  onData: (shops: Shop[]) => void,
  onError: (error: Error & { code?: string }) => void,
  maxShops: number = DEFAULT_SHOPS_LIMIT,
): Unsubscribe {
  const shopsRef = collection(db, "shops");
  const shopsQuery = query(
    shopsRef,
    orderBy("created_at", "desc"),
    limit(maxShops),
  );

  return onSnapshot(
    shopsQuery,
    (snapshot) => {
      const shops: Shop[] = snapshot.docs.map((docSnap) => {
        const data = docSnap.data() as Partial<Shop>;
        return {
          ...data,
          id: docSnap.id,
          owner_id: String(data.owner_id ?? ""),
          name: String(data.name ?? "Unnamed Shop"),
          phone: String(data.phone ?? ""),
          mrr: typeof data.mrr === "number" ? data.mrr : Number(data.mrr ?? 0),
          plan: data.plan ?? "free",
          status: data.status ?? "trial",
        };
      });
      onData(shops);
    },
    (err: FirestoreError) => {
      onError(normalizeAdminError(err));
    },
  );
}

export function formatInr(amount: number): string {
  const safe = Number.isFinite(amount) ? amount : 0;
  return `₹${Math.round(safe).toLocaleString("en-IN")}`;
}

export function formatCompactInr(amount: number): string {
  const safe = Number.isFinite(amount) ? amount : 0;
  if (safe >= 100000) {
    return `₹${(safe / 100000).toFixed(2)}L`;
  }
  if (safe >= 1000) {
    return `₹${(safe / 1000).toFixed(1)}k`;
  }
  return `₹${Math.round(safe)}`;
}

export function normalizeConversionPercent(rate: number): number {
  const safe = Number.isFinite(rate) ? rate : 0;
  const pct = safe > 0 && safe <= 1 ? safe * 100 : safe;
  return Math.max(0, Math.min(100, Number(pct.toFixed(1))));
}

export function formatPlanLabel(plan?: string): string {
  const normalized = (plan || "free").toLowerCase();
  switch (normalized) {
    case "pro":
      return "Pro";
    case "basic":
      return "Basic";
    case "enterprise":
      return "Enterprise";
    default:
      return "Free";
  }
}

export function formatShopStatusLabel(status?: string): string {
  const normalized = (status || "trial").toLowerCase();
  switch (normalized) {
    case "active":
      return "Active";
    case "trial":
      return "Trial";
    case "suspended":
      return "Suspended";
    case "cancelled":
      return "Cancelled";
    case "locked":
      return "Locked";
    case "integrity_lock":
      return "Integrity Lock";
    default:
      return normalized.charAt(0).toUpperCase() + normalized.slice(1);
  }
}

export function formatPaidTill(paidTill: unknown): string {
  if (!paidTill) return "—";

  let date: Date | null = null;
  if (paidTill instanceof Date) {
    date = paidTill;
  } else if (typeof paidTill === "string" || typeof paidTill === "number") {
    date = new Date(paidTill);
  } else if (typeof paidTill === "object") {
    const ts = paidTill as {
      toDate?: () => Date;
      toMillis?: () => number;
      seconds?: number;
    };
    if (typeof ts.toDate === "function") {
      date = ts.toDate();
    } else if (typeof ts.toMillis === "function") {
      date = new Date(ts.toMillis());
    } else if (typeof ts.seconds === "number") {
      date = new Date(ts.seconds * 1000);
    }
  }

  if (!date || Number.isNaN(date.getTime())) {
    return "—";
  }

  return date.toLocaleDateString("en-GB", {
    day: "2-digit",
    month: "short",
    year: "numeric",
  });
}

export function deriveDeliveryOpsStatus(shop: Shop): DeliveryOpsPill {
  const rawStatus = (
    shop.delivery_ops?.status ||
    shop.deliveryOpsStatus ||
    shop.delivery_ops?.ondc_status ||
    shop.delivery_ops?.website_brief_status ||
    ""
  )
    .toString()
    .trim()
    .toLowerCase();

  if (
    rawStatus.includes("ondc") ||
    rawStatus === "order_confirmed" ||
    rawStatus === "accepted" ||
    rawStatus === "in-transit" ||
    rawStatus === "in_transit" ||
    rawStatus === "out-for-delivery" ||
    rawStatus === "order_status_updated"
  ) {
    return { label: "ONDC Synced", tone: "success", category: "ondc" };
  }

  if (
    rawStatus === "live" ||
    rawStatus === "approved_for_launch" ||
    rawStatus === "published"
  ) {
    return { label: "Live", tone: "primary", category: "live" };
  }

  if (
    rawStatus.includes("qa") ||
    rawStatus === "build_success" ||
    rawStatus === "qa_review" ||
    rawStatus === "qa_failed"
  ) {
    return { label: "QA Review", tone: "warning", category: "qa" };
  }

  if (
    rawStatus.includes("approval") ||
    rawStatus === "qa_passed" ||
    rawStatus === "pending_approval"
  ) {
    return { label: "Pending Approval", tone: "warning", category: "pending" };
  }

  if (
    rawStatus.includes("brief") ||
    rawStatus === "plan_ready" ||
    rawStatus === "brief_accepted"
  ) {
    return { label: "Brief Pending", tone: "warning", category: "pending" };
  }

  return { label: "Not Started", tone: "neutral", category: "none" };
}

export function computeDeliveryHandoffCounts(
  shops: Shop[],
): DeliveryHandoffBreakdown {
  let ondcActive = 0;
  let websiteBriefsInQa = 0;
  let pendingApprovals = 0;

  for (const shop of shops) {
    const pill = deriveDeliveryOpsStatus(shop);
    if (pill.category === "ondc") {
      ondcActive += 1;
    } else if (pill.category === "qa") {
      websiteBriefsInQa += 1;
    } else if (pill.category === "pending") {
      pendingApprovals += 1;
    }
  }

  return { ondcActive, websiteBriefsInQa, pendingApprovals };
}

export function computeMrrByPlan(shops: Shop[]): PlanMrrDatum[] {
  const buckets: Record<"basic" | "pro" | "enterprise", { mrr: number; count: number }> = {
    basic: { mrr: 0, count: 0 },
    pro: { mrr: 0, count: 0 },
    enterprise: { mrr: 0, count: 0 },
  };

  for (const shop of shops) {
    const plan = (shop.plan || "free").toLowerCase();
    const mrr = Number(shop.mrr ?? 0);
    if (plan === "basic" || plan === "pro" || plan === "enterprise") {
      buckets[plan].mrr += Number.isFinite(mrr) ? mrr : 0;
      buckets[plan].count += 1;
    }
  }

  const maxMrr = Math.max(
    buckets.basic.mrr,
    buckets.pro.mrr,
    buckets.enterprise.mrr,
    1,
  );

  const items: Array<{ plan: "Basic" | "Pro" | "Enterprise"; key: "basic" | "pro" | "enterprise" }> = [
    { plan: "Basic", key: "basic" },
    { plan: "Pro", key: "pro" },
    { plan: "Enterprise", key: "enterprise" },
  ];

  return items.map(({ plan, key }) => {
    const mrr = buckets[key].mrr;
    const heightPercent = mrr > 0 ? Math.max(12, Math.round((mrr / maxMrr) * 100)) : 4;
    return {
      plan,
      key,
      mrr,
      shopCount: buckets[key].count,
      heightPercent,
    };
  });
}
