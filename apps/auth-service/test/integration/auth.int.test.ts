import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { AuthSchemas } from "@cex/contracts";
import { eq } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { UserRowSchema, users } from "../../src/schema";
import { JWT_SECRET, JWT_TTL_SECS, cleanup, client, db, decodeJwt, parse, redis, signatureValid, startService, uniqueEmail } from "./harness";
import type { Service } from "./harness";

const PASSWORD = "hunter2hunter2";
const NEW_PASSWORD = "brandnew1234";

const VerifiedSchema = z.object({ verified: z.boolean() });

let service: Service;
let call: ReturnType<typeof client>;

beforeAll(async () => {
  service = await startService();
  call = client(service.baseUrl);
});

afterAll(async () => {
  await cleanup();
  await service.stop();
});

async function register(email = uniqueEmail(), password = PASSWORD, referral_code?: string) {
  const res = await call("POST", "/api/v1/auth/signup", { email, password, referral_code });
  return { email, auth: parse(AuthSchemas.AuthResponse, res, 201) };
}

async function userByEmail(email: string) {
  const rows = await db.select().from(users).where(eq(users.email, email.toLowerCase()));
  return UserRowSchema.parse(rows[0]);
}

describe("POST /api/v1/auth/signup", () => {
  test("creates a persisted account and returns a valid AuthResponse", async () => {
    const { email, auth } = await register();
    expect(auth.token_type).toBe("Bearer");
    expect(auth.expires_in).toBe(JWT_TTL_SECS);

    const row = await userByEmail(email);
    expect(row.id).toBe(auth.user_id);
    expect(row.role).toBe("client");
    expect(row.passwordHash.startsWith("$argon2")).toBe(true);
    expect(row.passwordHash).not.toContain(PASSWORD);
    expect(row.createdAt).toBeInstanceOf(Date);
  });

  test("normalises email case before storing", async () => {
    const email = uniqueEmail();
    const res = await call("POST", "/api/v1/auth/signup", { email: email.toUpperCase().replace("@EXAMPLE.COM", "@example.com"), password: PASSWORD });
    parse(AuthSchemas.AuthResponse, res, 201);
    expect((await userByEmail(email)).email).toBe(email);
  });

  test("stores the referral code", async () => {
    const { email } = await register(uniqueEmail(), PASSWORD, "REF123");
    expect((await userByEmail(email)).referralCode).toBe("REF123");
  });

  test("duplicate email is rejected with a valid ErrorResponse", async () => {
    const { email } = await register();
    const res = await call("POST", "/api/v1/auth/signup", { email, password: PASSWORD });
    expect(parse(AuthSchemas.ErrorResponse, res, 409).code).toBe("EMAIL_TAKEN");
  });

  test("concurrent signups with one email create exactly one account", async () => {
    const email = uniqueEmail();
    const results = await Promise.all(
      Array.from({ length: 6 }, () => call("POST", "/api/v1/auth/signup", { email, password: PASSWORD })),
    );
    const statuses = results.map((r) => r.status).sort();
    expect(statuses.filter((s) => s === 201)).toHaveLength(1);
    expect(statuses.filter((s) => s === 409)).toHaveLength(5);
    const rows = await db.select().from(users).where(eq(users.email, email));
    expect(rows).toHaveLength(1);
  });

  test.each([
    ["invalid email", { email: "nope", password: PASSWORD }],
    ["short password", { email: "a@example.com", password: "abc123" }],
    ["password without digit", { email: "a@example.com", password: "onlyletters" }],
    ["password without letter", { email: "a@example.com", password: "12345678" }],
    ["password too long", { email: "a@example.com", password: "a1".repeat(65) }],
    ["missing password", { email: "a@example.com" }],
    ["empty object", {}],
  ])("rejects %s with a validation ErrorResponse", async (_name, payload) => {
    const res = await call("POST", "/api/v1/auth/signup", payload);
    expect(parse(AuthSchemas.ErrorResponse, res, 400).code).toBe("VALIDATION_ERROR");
  });

  test("rejects malformed json", async () => {
    const res = await fetch(`${service.baseUrl}/api/v1/auth/signup`, { method: "POST", body: "{", headers: { "content-type": "application/json" } });
    expect(res.status).toBe(400);
    expect(AuthSchemas.ErrorResponse.parse(await res.json()).code).toBe("INVALID_JSON");
  });
});

describe("POST /api/v1/auth/login", () => {
  test("returns a valid AuthResponse for the right credentials", async () => {
    const { email, auth } = await register();
    const res = await call("POST", "/api/v1/auth/login", { email, password: PASSWORD });
    const login = parse(AuthSchemas.AuthResponse, res, 200);
    expect(login.user_id).toBe(auth.user_id);
    expect(login.access_token).not.toBe(auth.access_token);
  });

  test("email is case insensitive", async () => {
    const { email } = await register();
    const res = await call("POST", "/api/v1/auth/login", { email: email.replace("it-", "IT-"), password: PASSWORD });
    parse(AuthSchemas.AuthResponse, res, 200);
  });

  test("wrong password and unknown email are indistinguishable", async () => {
    const { email } = await register();
    const wrong = await call("POST", "/api/v1/auth/login", { email, password: "wrong-password1" });
    const unknown = await call("POST", "/api/v1/auth/login", { email: uniqueEmail(), password: "wrong-password1" });
    expect(parse(AuthSchemas.ErrorResponse, wrong, 401).code).toBe("INVALID_CREDENTIALS");
    expect(unknown.status).toBe(401);
    expect(unknown.body).toEqual(wrong.body);
  });

  test("rejects invalid payloads", async () => {
    const res = await call("POST", "/api/v1/auth/login", { email: "nope" });
    expect(parse(AuthSchemas.ErrorResponse, res, 400).code).toBe("VALIDATION_ERROR");
  });
});

describe("issued tokens", () => {
  test("verify against the key published at the JWKS endpoint", async () => {
    const { auth } = await register();
    const jwks = parse(AuthSchemas.JwksResponse, await call("GET", "/.well_known/jwks.json"), 200);
    const token = decodeJwt(auth.access_token);

    const key = jwks.keys.find((k) => k.kid === token.header.kid);
    expect(key).toBeDefined();
    expect(key!.alg).toBe("HS256");
    expect(Buffer.from(key!.k!, "base64url").toString()).toBe(JWT_SECRET);
    expect(signatureValid(token.signingInput, token.signature, key!.k!)).toBe(true);
  });

  test("carry the claims the api gateway requires", async () => {
    const { auth } = await register();
    const { claims } = decodeJwt(auth.access_token);
    expect(claims.sub).toBe(auth.user_id);
    expect(claims.iss).toBe("auth.internal");
    expect(claims.role).toBe("client");
    expect(claims.exp - claims.iat).toBe(JWT_TTL_SECS);
    expect(claims.nbf).toBeLessThanOrEqual(Math.floor(Date.now() / 1000));
  });

  test("a tampered payload no longer verifies", async () => {
    const { auth } = await register();
    const token = decodeJwt(auth.access_token);
    const jwks = parse(AuthSchemas.JwksResponse, await call("GET", "/.well_known/jwks.json"), 200);
    const forged = Buffer.from(JSON.stringify({ ...token.claims, role: "admin" })).toString("base64url");
    const [header] = auth.access_token.split(".");
    expect(signatureValid(`${header}.${forged}`, token.signature, jwks.keys[0]!.k!)).toBe(false);
  });
});

describe("POST /api/v1/auth/logout", () => {
  test("blacklists the token id in redis with the token lifetime as ttl", async () => {
    const { auth } = await register();
    const { claims } = decodeJwt(auth.access_token);
    const key = `blacklist:${claims.jti}`;
    expect(await redis.exists(key)).toBe(false);

    const res = await call("POST", "/api/v1/auth/logout", undefined, { "x-user-id": claims.sub, "x-token-id": claims.jti });
    expect(parse(AuthSchemas.SuccessResponse, res, 200).success).toBe(true);

    expect(await redis.exists(key)).toBe(true);
    expect(await redis.get(key)).toBe(claims.jti);
    const ttl = await redis.ttl(key);
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(JWT_TTL_SECS);
  });

  test("does not blacklist other tokens", async () => {
    const { auth } = await register();
    const { claims } = decodeJwt(auth.access_token);
    await call("POST", "/api/v1/auth/logout", undefined, { "x-user-id": claims.sub, "x-token-id": randomUUID() });
    expect(await redis.exists(`blacklist:${claims.jti}`)).toBe(false);
  });

  test.each([
    ["no headers", {}],
    ["missing token id", { "x-user-id": randomUUID() }],
    ["missing user id", { "x-token-id": randomUUID() }],
    ["non uuid headers", { "x-user-id": "1", "x-token-id": "2" }],
  ])("rejects %s with 401", async (_name, headers) => {
    const res = await call("POST", "/api/v1/auth/logout", undefined, headers);
    expect(parse(AuthSchemas.ErrorResponse, res, 401).code).toBe("UNAUTHORIZED");
  });
});

describe("POST /api/v1/auth/password/update", () => {
  test("changes the password and invalidates the old one", async () => {
    const { email, auth } = await register();
    const before = await userByEmail(email);

    const res = await call(
      "POST",
      "/api/v1/auth/password/update",
      { current_password: PASSWORD, new_password: NEW_PASSWORD },
      { "x-user-id": auth.user_id },
    );
    expect(parse(AuthSchemas.SuccessResponse, res, 200).success).toBe(true);

    const after = await userByEmail(email);
    expect(after.passwordHash).not.toBe(before.passwordHash);
    expect(after.updatedAt.getTime()).toBeGreaterThanOrEqual(before.updatedAt.getTime());

    const oldLogin = await call("POST", "/api/v1/auth/login", { email, password: PASSWORD });
    const newLogin = await call("POST", "/api/v1/auth/login", { email, password: NEW_PASSWORD });
    expect(oldLogin.status).toBe(401);
    parse(AuthSchemas.AuthResponse, newLogin, 200);
  });

  test("rejects a wrong current password and keeps the old one", async () => {
    const { email, auth } = await register();
    const res = await call(
      "POST",
      "/api/v1/auth/password/update",
      { current_password: "not-the-password1", new_password: NEW_PASSWORD },
      { "x-user-id": auth.user_id },
    );
    expect(parse(AuthSchemas.ErrorResponse, res, 401).code).toBe("INVALID_CREDENTIALS");
    parse(AuthSchemas.AuthResponse, await call("POST", "/api/v1/auth/login", { email, password: PASSWORD }), 200);
  });

  test("rejects a weak new password", async () => {
    const { auth } = await register();
    const res = await call(
      "POST",
      "/api/v1/auth/password/update",
      { current_password: PASSWORD, new_password: "short1" },
      { "x-user-id": auth.user_id },
    );
    expect(parse(AuthSchemas.ErrorResponse, res, 400).code).toBe("VALIDATION_ERROR");
  });

  test("requires the identity header", async () => {
    const res = await call("POST", "/api/v1/auth/password/update", { current_password: PASSWORD, new_password: NEW_PASSWORD });
    expect(parse(AuthSchemas.ErrorResponse, res, 401).code).toBe("UNAUTHORIZED");
  });

  test("rejects an unknown user", async () => {
    const res = await call(
      "POST",
      "/api/v1/auth/password/update",
      { current_password: PASSWORD, new_password: NEW_PASSWORD },
      { "x-user-id": randomUUID() },
    );
    expect(res.status).toBe(401);
  });
});

describe("POST /api/v1/auth/password/verify", () => {
  test("confirms the right password", async () => {
    const { auth } = await register();
    const res = await call("POST", "/api/v1/auth/password/verify", { password: PASSWORD }, { "x-user-id": auth.user_id });
    expect(parse(VerifiedSchema, res, 200).verified).toBe(true);
  });

  test("rejects the wrong password", async () => {
    const { auth } = await register();
    const res = await call("POST", "/api/v1/auth/password/verify", { password: "wrong-password1" }, { "x-user-id": auth.user_id });
    expect(parse(AuthSchemas.ErrorResponse, res, 401).code).toBe("INVALID_CREDENTIALS");
  });

  test("requires the identity header", async () => {
    const res = await call("POST", "/api/v1/auth/password/verify", { password: PASSWORD });
    expect(parse(AuthSchemas.ErrorResponse, res, 401).code).toBe("UNAUTHORIZED");
  });
});

describe("service", () => {
  test("healthz responds ok", async () => {
    expect((await call("GET", "/healthz")).status).toBe(200);
  });

  test("unknown routes return a valid ErrorResponse", async () => {
    const res = await call("GET", "/api/v1/auth/unknown");
    expect(parse(AuthSchemas.ErrorResponse, res, 404).code).toBe("NOT_FOUND");
  });

  test("migrations are idempotent across restarts", async () => {
    const second = await startService();
    try {
      expect((await client(second.baseUrl)("GET", "/healthz")).status).toBe(200);
    } finally {
      await second.stop();
    }
  });
});
