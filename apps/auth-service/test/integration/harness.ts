import { RedisClient, SQL } from "bun";
import { inArray } from "drizzle-orm";
import { drizzle } from "drizzle-orm/bun-sql";
import { createHmac, randomUUID } from "node:crypto";
import { join } from "node:path";
import { z } from "zod";
import { users } from "../../src/schema";
import { testEnv } from "./setup";

export const JWT_SECRET = "integration-test-secret-that-is-32-bytes-or-more";
export const JWT_TTL_SECS = 900;

const root = join(import.meta.dir, "..", "..");

export const db = drizzle({ client: new SQL(testEnv.TEST_DATABASE_URL) });
export const redis = new RedisClient(testEnv.TEST_REDIS_URL);

const created: string[] = [];

export function uniqueEmail(): string {
  const email = `it-${randomUUID()}@example.com`;
  created.push(email);
  return email;
}

export async function cleanup(): Promise<void> {
  if (created.length > 0) {
    await db.delete(users).where(inArray(users.email, created));
  }
}

async function freePort(): Promise<number> {
  const probe = Bun.serve({ port: 0, fetch: () => new Response() });
  const port = probe.port;
  await probe.stop(true);
  if (port === undefined) {
    throw new Error("could not allocate a port");
  }
  return port;
}

export interface Service {
  baseUrl: string;
  stop: () => Promise<void>;
}

export async function startService(): Promise<Service> {
  const port = await freePort();
  const proc = Bun.spawn(["bun", "run", "index.ts"], {
    cwd: root,
    env: {
      ...process.env,
      AUTH_SERVICE_PORT: String(port),
      AUTH_SERVICE_HOST: "127.0.0.1",
      DATABASE_URL: testEnv.TEST_DATABASE_URL,
      REDIS_URL: testEnv.TEST_REDIS_URL,
      JWT_SECRET,
      JWT_ISSUER: "auth.internal",
      JWT_TTL_SECS: String(JWT_TTL_SECS),
    },
    stdout: "ignore",
    stderr: "pipe",
  });

  const baseUrl = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    if (proc.exitCode !== null) {
      throw new Error(`auth-service exited early: ${await new Response(proc.stderr).text()}`);
    }
    try {
      const res = await fetch(`${baseUrl}/healthz`);
      if (res.ok) {
        return {
          baseUrl,
          stop: async () => {
            proc.kill();
            await proc.exited;
          },
        };
      }
    } catch {
      await Bun.sleep(100);
    }
  }
  proc.kill();
  throw new Error("auth-service did not become healthy in time");
}

export interface ApiResponse {
  status: number;
  body: unknown;
}

export function client(baseUrl: string) {
  return async function call(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<ApiResponse> {
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers: { "content-type": "application/json", ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, body: await res.json() };
  };
}

export function parse<S extends z.ZodTypeAny>(schema: S, res: ApiResponse, status: number): z.infer<S> {
  if (res.status !== status) {
    throw new Error(`expected status ${status} got ${res.status}: ${JSON.stringify(res.body)}`);
  }
  return schema.parse(res.body);
}

export const JwtHeaderSchema = z.object({ alg: z.literal("HS256"), typ: z.literal("JWT"), kid: z.string().regex(/^[0-9a-f]{32}$/) });

export const JwtClaimsSchema = z.object({
  iss: z.string(),
  sub: z.string().uuid(),
  iat: z.number().int(),
  nbf: z.number().int(),
  exp: z.number().int(),
  aud: z.string(),
  role: z.enum(["admin", "client", "partner", "bot"]),
  jti: z.string().uuid(),
});

export function decodeJwt(token: string) {
  const [header, payload, signature] = z.tuple([z.string(), z.string(), z.string()]).parse(token.split("."));
  return {
    header: JwtHeaderSchema.parse(JSON.parse(Buffer.from(header, "base64url").toString())),
    claims: JwtClaimsSchema.parse(JSON.parse(Buffer.from(payload, "base64url").toString())),
    signingInput: `${header}.${payload}`,
    signature,
  };
}

export function signatureValid(signingInput: string, signature: string, base64urlKey: string): boolean {
  const key = Buffer.from(base64urlKey, "base64url");
  return createHmac("sha256", key).update(signingInput).digest("base64url") === signature;
}
