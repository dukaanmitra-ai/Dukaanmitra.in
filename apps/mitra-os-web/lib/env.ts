import { z } from 'zod';

/**
 * Environment Variable Validation Schema
 * 
 * This schema ensures that all required environment variables are present
 * and correctly typed at application startup. It fails fast if configurations
 * are missing or invalid.
 */
const envSchema = z.object({
  // Node Environment
  NODE_ENV: z.enum(['development', 'staging', 'production', 'test']).default('development'),

  // Unified Python Groq Copilot Backend URL (public non-secret endpoint)
  VITE_AI_SERVICE_URL: z.string().optional().default(''),

  // Optional feature flag for server-side media studio (poster / video)
  VITE_ENABLE_MEDIA_STUDIO: z.string().optional().default('false'),

  // App Settings
  PORT: z.coerce.number().default(3000),
});

export const validateEnv = (env: Record<string, any>) => {
  const parsed = envSchema.safeParse(env);

  if (!parsed.success) {
    console.error('❌ Invalid environment variables:', parsed.error.format());
    throw new Error('Invalid environment variables. Check your .env file.');
  }

  return parsed.data;
};

if (typeof process !== 'undefined' && process.env && process.env.NODE_ENV !== 'test') {
  try {
    envSchema.parse(process.env);
  } catch (error) {
    if (error instanceof z.ZodError) {
      console.error('❌ Invalid environment variables:', error.format());
    }
  }
}

export type Env = z.infer<typeof envSchema>;
