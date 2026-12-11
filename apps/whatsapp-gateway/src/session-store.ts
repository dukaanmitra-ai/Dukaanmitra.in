import fs from 'fs';
import path from 'path';
import type Redis from 'ioredis';

export interface SessionState {
  id: string;
  status: 'CONNECTED' | 'SCAN_QR_CODE' | 'STARTING' | 'STOPPED';
  qrCode?: string;
  phone?: string;
  storeId?: string;
  updatedAt?: string;
}

export interface SessionStoreOptions {
  redisUrl?: string;
  filePath?: string;
  redisKeyPrefix?: string;
}

/**
 * PersistentSessionStore preserves active WhatsApp merchant sessions across
 * gateway restarts using Redis (when REDIS_URL is configured and reachable)
 * mirrored atomically to a durable local JSON file.
 */
export class PersistentSessionStore {
  private readonly cache = new Map<string, SessionState>();
  private readonly filePath: string;
  private readonly redisKeyPrefix: string;
  private redis: Redis | null = null;
  private redisAvailable = false;

  constructor(options: SessionStoreOptions = {}) {
    this.filePath =
      options.filePath ||
      process.env.SESSION_STORE_PATH ||
      path.resolve(process.cwd(), '.data', 'sessions.json');
    this.redisKeyPrefix = options.redisKeyPrefix || 'dukaanmitra:wa:session:';

    const redisUrl = options.redisUrl ?? process.env.REDIS_URL;
    if (redisUrl && redisUrl !== 'memory' && redisUrl !== 'disabled') {
      try {
        // Lazy-load ioredis so disk-only / cross-package tests do not require whatsapp-gateway node_modules
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const ioredisMod = require('ioredis');
        const RedisCtor = ioredisMod.default || ioredisMod;
        this.redis = new RedisCtor(redisUrl, {
          lazyConnect: true,
          maxRetriesPerRequest: 1,
          enableOfflineQueue: false,
        });
        this.redis?.on('ready', () => {
          this.redisAvailable = true;
        });
        this.redis?.on('error', () => {
          this.redisAvailable = false;
        });
      } catch {
        this.redis = null;
      }
    }
  }

  async init(): Promise<void> {
    // 1. Load durable local snapshot first so sessions are available immediately
    this.loadFromDisk();

    // 2. Merge any sessions persisted in Redis
    if (this.redis) {
      try {
        await this.redis.connect();
        this.redisAvailable = true;
        const keys = await this.redis.keys(`${this.redisKeyPrefix}*`);
        for (const key of keys) {
          const raw = await this.redis.get(key);
          if (raw) {
            const parsed = JSON.parse(raw) as SessionState;
            if (parsed?.id) {
              this.cache.set(parsed.id, parsed);
            }
          }
        }
        this.flushToDisk();
      } catch {
        this.redisAvailable = false;
      }
    }
  }

  get(sessionId: string): SessionState | undefined {
    return this.cache.get(sessionId);
  }

  has(sessionId: string): boolean {
    return this.cache.has(sessionId);
  }

  keys(): string[] {
    return Array.from(this.cache.keys());
  }

  values(): SessionState[] {
    return Array.from(this.cache.values());
  }

  async set(sessionId: string, state: SessionState): Promise<SessionState> {
    const persisted: SessionState = {
      ...state,
      id: sessionId,
      updatedAt: new Date().toISOString(),
    };
    this.cache.set(sessionId, persisted);
    this.flushToDisk();

    if (this.redis && this.redisAvailable) {
      try {
        await this.redis.set(
          `${this.redisKeyPrefix}${sessionId}`,
          JSON.stringify(persisted)
        );
      } catch {
        this.redisAvailable = false;
      }
    }
    return persisted;
  }

  async close(): Promise<void> {
    this.flushToDisk();
    if (this.redis) {
      try {
        await this.redis.quit();
      } catch {
        this.redis.disconnect();
      }
    }
  }

  private loadFromDisk(): void {
    try {
      if (!fs.existsSync(this.filePath)) return;
      const raw = fs.readFileSync(this.filePath, 'utf8');
      if (!raw.trim()) return;
      const records = JSON.parse(raw) as Record<string, SessionState>;
      for (const [id, state] of Object.entries(records)) {
        if (state && typeof state === 'object') {
          this.cache.set(id, { ...state, id });
        }
      }
    } catch (err) {
      console.warn('[PersistentSessionStore] Failed to load local session snapshot:', err);
    }
  }

  private flushToDisk(): void {
    try {
      const dir = path.dirname(this.filePath);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
      const obj: Record<string, SessionState> = {};
      for (const [id, state] of this.cache.entries()) {
        obj[id] = state;
      }
      const tmpPath = `${this.filePath}.tmp`;
      fs.writeFileSync(tmpPath, JSON.stringify(obj, null, 2), 'utf8');
      fs.renameSync(tmpPath, this.filePath);
    } catch (err) {
      console.warn('[PersistentSessionStore] Failed to persist local session snapshot:', err);
    }
  }
}
