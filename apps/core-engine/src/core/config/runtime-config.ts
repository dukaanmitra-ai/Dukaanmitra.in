export interface RuntimeConfig {
  nodeEnv: string;
  isProduction: boolean;
  databaseUrl?: string;
  redisUrl?: string;
  allowInMemoryDev: boolean;
  useMemoryStore: boolean;
  useMemoryQueue: boolean;
}

export class ConfigurationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigurationError";
  }
}

export function isValidPostgresUrl(url?: string): boolean {
  if (!url) return false;
  const trimmed = url.trim();
  return /^postgres(ql)?:\/\/.+/i.test(trimmed);
}

export function isExplicitMemoryStoreEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const isProd = env.NODE_ENV === "production";
  if (isProd) return false;
  return env.ALLOW_IN_MEMORY_DEV === "true" || env.DB_MODE === "memory";
}

export function isExplicitMemoryQueueEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const isProd = env.NODE_ENV === "production";
  if (isProd) return false;
  return env.ALLOW_IN_MEMORY_DEV === "true" || env.QUEUE_MODE === "memory";
}

/**
 * Validates runtime persistence & queue configuration.
 * In production, PostgreSQL (DATABASE_URL) is strictly required and in-memory
 * fallbacks are prohibited.
 */
export function validateRuntimeConfig(env: NodeJS.ProcessEnv = process.env): RuntimeConfig {
  const nodeEnv = env.NODE_ENV || "development";
  const isProduction = nodeEnv === "production";
  const databaseUrl = env.DATABASE_URL?.trim() || undefined;
  const redisUrl =
    env.REDIS_URL?.trim() && env.REDIS_URL.trim() !== "memory" ? env.REDIS_URL.trim() : undefined;
  const allowInMemoryDev = !isProduction && env.ALLOW_IN_MEMORY_DEV === "true";

  if (isProduction) {
    if (
      env.DB_MODE === "memory" ||
      env.QUEUE_MODE === "memory" ||
      env.ALLOW_IN_MEMORY_DEV === "true"
    ) {
      throw new ConfigurationError(
        "In-memory store/queue modes (DB_MODE=memory, QUEUE_MODE=memory, ALLOW_IN_MEMORY_DEV=true) are forbidden when NODE_ENV=production. Configure PostgreSQL via DATABASE_URL."
      );
    }
    if (!isValidPostgresUrl(databaseUrl)) {
      throw new ConfigurationError(
        "Missing or invalid DATABASE_URL in production. DukaanMitra core-engine requires a valid PostgreSQL connection string (postgresql://...) and will not fall back to in-memory storage or InMemoryQueue."
      );
    }
  }

  const useMemoryStore = isExplicitMemoryStoreEnabled(env);
  const useMemoryQueue = isExplicitMemoryQueueEnabled(env);

  if (!isProduction && !useMemoryStore && !isValidPostgresUrl(databaseUrl)) {
    throw new ConfigurationError(
      "Missing or invalid DATABASE_URL. Provide a PostgreSQL DATABASE_URL or explicitly enable non-production memory mode with ALLOW_IN_MEMORY_DEV=true."
    );
  }

  return {
    nodeEnv,
    isProduction,
    databaseUrl,
    redisUrl,
    allowInMemoryDev,
    useMemoryStore,
    useMemoryQueue,
  };
}
