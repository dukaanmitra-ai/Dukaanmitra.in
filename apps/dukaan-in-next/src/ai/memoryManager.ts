// src/ai/memoryManager.ts

/**
 * Server-safe layered memory manager used by autonomous agents.
 * Backed by tenant-scoped Firestore collections (`shops/{shopId}/ai_memory` and
 * `users/{userId}/ai_history`) with an in-memory bounded cache fallback for
 * Node/test environments. Never relies on browser `window.sessionStorage`.
 */

export interface EpisodicEntry {
  id: string;
  snippet: string;
  shopId?: string;
  userId?: string;
  createdAtMs: number;
  metadata?: Record<string, unknown>;
}

export interface MemoryStorageAdapter {
  append(entry: EpisodicEntry): Promise<void> | void;
  list(scope: { shopId?: string; userId?: string; limit: number }): Promise<EpisodicEntry[]> | EpisodicEntry[];
  clear(scope: { shopId?: string; userId?: string }): Promise<void> | void;
}

export interface MemoryManagerOptions {
  shopId?: string;
  userId?: string;
  maxEpisodicItems?: number;
  maxEpisodicChars?: number;
  adapter?: MemoryStorageAdapter;
  firestoreDb?: any;
}

const DEFAULT_MAX_EPISODIC_ITEMS = 10;
const DEFAULT_MAX_EPISODIC_CHARS = 4000;

/**
 * Tenant-scoped Firestore adapter storing episodic memory under:
 * - `shops/{shopId}/ai_memory/{entryId}` when `shopId` is provided
 * - `users/{userId}/ai_history/{entryId}` when `userId` is provided
 */
export class FirestoreMemoryStorageAdapter implements MemoryStorageAdapter {
  private dbPromise: Promise<any> | null = null;

  constructor(private readonly explicitDb?: any) {}

  private async getDb(): Promise<any | null> {
    if (this.explicitDb) return this.explicitDb;
    if (typeof window !== "undefined") return null;
    if (!this.dbPromise) {
      this.dbPromise = import("@/lib/firebase-admin")
        .then((m) => m.adminDb)
        .catch(() => null);
    }
    return this.dbPromise;
  }

  async append(entry: EpisodicEntry): Promise<void> {
    const db = await this.getDb();
    if (!db) return;

    const payload = {
      id: entry.id,
      snippet: entry.snippet,
      shop_id: entry.shopId ?? null,
      user_id: entry.userId ?? null,
      createdAtMs: entry.createdAtMs,
      metadata: entry.metadata ?? {},
    };

    if (entry.shopId) {
      await db
        .collection("shops")
        .doc(entry.shopId)
        .collection("ai_memory")
        .doc(entry.id)
        .set(payload, { merge: true });
    }

    if (entry.userId) {
      await db
        .collection("users")
        .doc(entry.userId)
        .collection("ai_history")
        .doc(entry.id)
        .set(payload, { merge: true });
    }
  }

  async list(scope: { shopId?: string; userId?: string; limit: number }): Promise<EpisodicEntry[]> {
    const db = await this.getDb();
    if (!db) return [];

    let ref: any = null;
    if (scope.shopId) {
      ref = db.collection("shops").doc(scope.shopId).collection("ai_memory");
    } else if (scope.userId) {
      ref = db.collection("users").doc(scope.userId).collection("ai_history");
    }
    if (!ref) return [];

    if (typeof ref.orderBy === "function") {
      ref = ref.orderBy("createdAtMs", "desc");
    }
    if (typeof ref.limit === "function") {
      ref = ref.limit(scope.limit);
    }

    const snap = await ref.get();
    const docs = snap?.docs ?? [];
    const entries: EpisodicEntry[] = [];
    for (const d of docs) {
      const data = d.data?.() ?? {};
      // Strict tenant isolation guard
      if (scope.shopId && data.shop_id && data.shop_id !== scope.shopId) continue;
      if (scope.userId && !scope.shopId && data.user_id && data.user_id !== scope.userId) continue;
      const snippet =
        typeof data.snippet === "string"
          ? data.snippet
          : typeof data.summary === "string"
            ? data.summary
            : typeof data.original_message === "string"
              ? data.original_message
              : "";
      if (!snippet) continue;
      entries.push({
        id: data.id || d.id,
        snippet,
        shopId: data.shop_id ?? scope.shopId,
        userId: data.user_id ?? scope.userId,
        createdAtMs: typeof data.createdAtMs === "number" ? data.createdAtMs : 0,
        metadata: data.metadata,
      });
    }

    return entries
      .sort((a, b) => a.createdAtMs - b.createdAtMs)
      .slice(-scope.limit);
  }

  async clear(scope: { shopId?: string; userId?: string }): Promise<void> {
    const db = await this.getDb();
    if (!db) return;

    const collections: any[] = [];
    if (scope.shopId) {
      collections.push(db.collection("shops").doc(scope.shopId).collection("ai_memory"));
    }
    if (scope.userId) {
      collections.push(db.collection("users").doc(scope.userId).collection("ai_history"));
    }

    for (const col of collections) {
      const snap = await col.get();
      for (const d of snap?.docs ?? []) {
        if (d.ref && typeof d.ref.delete === "function") {
          await d.ref.delete();
        }
      }
    }
  }
}

export class MemoryManager {
  /** Working memory – lives only for the duration of a single request */
  private workingMemory: Record<string, any> = {};

  /** Bounded server-safe episodic cache for sync + async access */
  private episodicEntries: EpisodicEntry[] = [];

  private readonly shopId?: string;
  private readonly userId?: string;
  private readonly maxEpisodicItems: number;
  private readonly maxEpisodicChars: number;
  private readonly adapter: MemoryStorageAdapter;

  constructor(options: MemoryManagerOptions = {}) {
    this.shopId = options.shopId?.trim() || undefined;
    this.userId = options.userId?.trim() || undefined;
    this.maxEpisodicItems = options.maxEpisodicItems ?? DEFAULT_MAX_EPISODIC_ITEMS;
    this.maxEpisodicChars = options.maxEpisodicChars ?? DEFAULT_MAX_EPISODIC_CHARS;
    this.adapter =
      options.adapter ?? new FirestoreMemoryStorageAdapter(options.firestoreDb);
  }

  /** Retrieve a value from working memory */
  getWorking(key: string): any {
    return this.workingMemory[key];
  }

  /** Store a value in working memory */
  setWorking(key: string, value: any): void {
    this.workingMemory[key] = value;
  }

  private trimEpisodicBuffer(): void {
    if (this.episodicEntries.length > this.maxEpisodicItems) {
      this.episodicEntries = this.episodicEntries.slice(-this.maxEpisodicItems);
    }
    let totalChars = this.episodicEntries.reduce((sum, e) => sum + e.snippet.length, 0);
    while (totalChars > this.maxEpisodicChars && this.episodicEntries.length > 1) {
      const removed = this.episodicEntries.shift();
      totalChars -= removed ? removed.snippet.length : 0;
    }
  }

  /** Append a snippet to bounded tenant-scoped episodic memory (server-safe) */
  appendEpisodic(snippet: string, metadata?: Record<string, unknown>): Promise<void> {
    const clean = snippet.trim();
    if (!clean) return Promise.resolve();

    const entry: EpisodicEntry = {
      id: `ep_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      snippet: clean.slice(0, this.maxEpisodicChars),
      shopId: this.shopId,
      userId: this.userId,
      createdAtMs: Date.now(),
      metadata,
    };

    this.episodicEntries.push(entry);
    this.trimEpisodicBuffer();

    return Promise.resolve(this.adapter.append(entry)).catch((err) => {
      console.warn("[MemoryManager] Failed to persist episodic entry:", err);
    });
  }

  /** Hydrate episodic memory from the backing store and return bounded concatenated string */
  async loadEpisodic(limitCount = this.maxEpisodicItems): Promise<string> {
    const bounded = Math.min(Math.max(limitCount, 1), this.maxEpisodicItems);
    try {
      const persisted = await this.adapter.list({
        shopId: this.shopId,
        userId: this.userId,
        limit: bounded,
      });
      if (persisted.length > 0) {
        const byId = new Map<string, EpisodicEntry>();
        for (const item of persisted) byId.set(item.id, item);
        for (const local of this.episodicEntries) byId.set(local.id, local);
        this.episodicEntries = Array.from(byId.values()).sort(
          (a, b) => a.createdAtMs - b.createdAtMs
        );
        this.trimEpisodicBuffer();
      }
    } catch (err) {
      console.warn("[MemoryManager] Failed to load episodic memory:", err);
    }
    return this.getEpisodic();
  }

  /** Retrieve episodic memory synchronously from the server-safe buffer */
  getEpisodic(): string {
    return this.episodicEntries.map((e) => e.snippet).join("\n");
  }

  /** Clear episodic memory – called when a session ends */
  clearEpisodic(): Promise<void> {
    this.episodicEntries = [];
    return Promise.resolve(
      this.adapter.clear({ shopId: this.shopId, userId: this.userId })
    ).catch((err) => {
      console.warn("[MemoryManager] Failed to clear episodic memory:", err);
    });
  }
}
