import { z } from "zod";

export const EnvSchema = z.object({
  AUTH_SERVICE_PORT: z.coerce.number().int().positive().default(8086),
  AUTH_SERVICE_HOST: z.string().default("0.0.0.0"),
  DATABASE_URL: z.string().url(),
  REDIS_URL: z.string().url(),
  JWT_SECRET: z.string().min(32),
  JWT_ISSUER: z.string().default("auth.internal"),
  JWT_TTL_SECS: z.coerce.number().int().positive().default(3600),
});

export const config = EnvSchema.parse(process.env);
