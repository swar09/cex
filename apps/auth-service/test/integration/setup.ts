import { z } from "zod";

const EnvSchema = z.object({
  TEST_DATABASE_URL: z.string().url().default("postgres://postgres:postgres@127.0.0.1:5432/cex"),
  TEST_REDIS_URL: z.string().url().default("redis://127.0.0.1:6379"),
});

export const testEnv = EnvSchema.parse(process.env);
