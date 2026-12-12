import { z } from 'zod';

const optionalTrimmed = <T extends z.ZodTypeAny>(schema: T) =>
  z.preprocess(
    (val) => (typeof val === 'string' && val.trim() === '' ? undefined : val),
    schema.optional(),
  );

export const analyticsEnvSchema = z.object({
  VITE_GA_MEASUREMENT_ID: optionalTrimmed(
    z
      .string()
      .regex(/^G-[A-Z0-9]+$/, 'VITE_GA_MEASUREMENT_ID must match GA4 format (e.g. G-XXXXXXXXXX)'),
  ),
  VITE_LINKEDIN_PARTNER_ID: optionalTrimmed(
    z
      .string()
      .regex(/^\d+$/, 'VITE_LINKEDIN_PARTNER_ID must be a numeric LinkedIn Partner ID'),
  ),
  VITE_LINKEDIN_CONVERSION_ID_LEAD: optionalTrimmed(
    z
      .string()
      .regex(/^\d+$/, 'VITE_LINKEDIN_CONVERSION_ID_LEAD must be a numeric conversion ID'),
  ),
  VITE_LINKEDIN_CONVERSION_ID_SIGNUP: optionalTrimmed(
    z
      .string()
      .regex(/^\d+$/, 'VITE_LINKEDIN_CONVERSION_ID_SIGNUP must be a numeric conversion ID'),
  ),
});

/**
 * Environment Variable Validation Schema
 *
 * This schema ensures that all required environment variables are present
 * and correctly typed at application startup. It fails fast if configurations
 * are missing or invalid.
 */
const envSchema = z
  .object({
    // Node Environment
    NODE_ENV: z.enum(['development', 'staging', 'production', 'test']).default('development'),

    // API Keys
    GEMINI_API_KEY: z.string().min(1, 'GEMINI_API_KEY is required for AI features'),

    // App Settings
    PORT: z.coerce.number().default(3000),
  })
  .merge(analyticsEnvSchema);

export type AnalyticsEnv = z.infer<typeof analyticsEnvSchema>;
export type Env = z.infer<typeof envSchema>;

export const validateAnalyticsEnv = (
  env: Record<string, string | undefined>,
  mode: string = env.NODE_ENV || 'development',
): AnalyticsEnv => {
  const parsed = analyticsEnvSchema.safeParse(env);

  if (!parsed.success) {
    console.error('❌ Invalid analytics environment variables:', parsed.error.format());
    throw new Error(
      'Invalid analytics environment variables. Check VITE_GA_MEASUREMENT_ID and VITE_LINKEDIN_* formats.',
    );
  }

  const missing: string[] = [];
  if (!parsed.data.VITE_GA_MEASUREMENT_ID) {
    missing.push('VITE_GA_MEASUREMENT_ID');
  }
  if (!parsed.data.VITE_LINKEDIN_PARTNER_ID) {
    missing.push('VITE_LINKEDIN_PARTNER_ID');
  }

  if (missing.length > 0 && mode !== 'test') {
    const message = `Missing analytics environment variables (${missing.join(', ')}). Analytics tracking will operate as a safe no-op.`;
    const isProductionCi = mode === 'production' && Boolean(env.CI || (typeof process !== 'undefined' && process.env.CI));
    if (isProductionCi && (env.REQUIRE_ANALYTICS_ENV === 'true' || (typeof process !== 'undefined' && process.env.REQUIRE_ANALYTICS_ENV === 'true'))) {
      throw new Error(`❌ ${message}`);
    }
    if (isProductionCi) {
      console.warn(`::warning::${message}`);
    } else {
      console.warn(`⚠️ ${message}`);
    }
  }

  return parsed.data;
};

// Parse and validate the environment variables
// Note: In Vite, client-side env vars are exposed via import.meta.env
// However, since we are validating process.env (or Vite's loadEnv in vite.config.ts),
// we need to handle this carefully.
// For client-side validation of VITE_ variables, use import.meta.env.
// For server-side or build-time validation, use process.env.

export const validateEnv = (env: Record<string, string | undefined>): Env => {
  const parsed = envSchema.safeParse(env);

  if (!parsed.success) {
    console.error('❌ Invalid environment variables:', parsed.error.format());
    throw new Error('Invalid environment variables. Check your .env file.');
  }

  return parsed.data;
};

// If running in a Node environment (e.g., server or build script), we can validate immediately
if (typeof process !== 'undefined' && process.env && process.env.NODE_ENV !== 'test') {
  try {
    // We only validate if GEMINI_API_KEY is present in process.env to avoid crashing client-side
    // if it's not injected properly yet.
    if (process.env.GEMINI_API_KEY) {
      envSchema.parse(process.env);
    }
  } catch (error) {
    if (error instanceof z.ZodError) {
      console.error('❌ Invalid environment variables:', error.format());
    }
  }
}
