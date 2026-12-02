import { beforeEach, describe, expect, mock, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { z } from "zod";

interface User {
  id: string;
  email: string;
  password_hash: string;
  role: "admin" | "client" | "partner" | "bot";
  referral_code: string | null;
}

const users = new Map<string, User>();
const revoked: string[] = [];

mock.module("../src/db", () => ({
  RoleSchema: z.enum(["admin", "client", "partner", "bot"]),
  migrate: async () => {},
  insertUser: async (email: string, password_hash: string, referral_code: string | undefined) => {
    if ([...users.values()].some((u) => u.email === email)) return null;
    const user: User = { id: randomUUID(), email, password_hash, role: "client", referral_code: referral_code ?? null };
    users.set(user.id, user);
    return user;
  },
  findUserByEmail: async (email: string) => [...users.values()].find((u) => u.email === email) ?? null,
  findUserById: async (id: string) => users.get(id) ?? null,
  updatePasswordHash: async (id: string, hash: string) => {
    const user = users.get(id);
    if (user) user.password_hash = hash;
  },
}));

mock.module("../src/blacklist", () => ({
  revokeToken: async (tokenId: string) => {
    revoked.push(tokenId);
  },
}));

const { handle } = await import("../src/app");

const call = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
  handle(
    new Request(`http://auth${path}`, {
      method,
      headers: { "content-type": "application/json", ...headers },
      body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
    }),
  );

const signup = (email = "trader@example.com", password = "hunter2hunter2") =>
  call("POST", "/api/v1/auth/signup", { email, password });

async function registered() {
  const res = await signup();
  return (await res.json()) as { access_token: string; user_id: string };
}

beforeEach(() => {
  users.clear();
  revoked.length = 0;
});

describe("signup", () => {
  test("creates an account and returns a bearer token", async () => {
    const res = await signup();
    expect(res.status).toBe(201);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.token_type).toBe("Bearer");
    expect(body.expires_in).toBe(3600);
    expect(typeof body.access_token).toBe("string");
    expect(users.get(body.user_id as string)?.email).toBe("trader@example.com");
  });

  test("stores an argon2 hash, never the password", async () => {
    await signup();
    const [user] = [...users.values()];
    expect(user!.password_hash).not.toContain("hunter2hunter2");
    expect(await Bun.password.verify("hunter2hunter2", user!.password_hash)).toBe(true);
  });

  test("normalises email case", async () => {
    await signup("Trader@Example.COM");
    expect([...users.values()][0]!.email).toBe("trader@example.com");
  });

  test("persists the referral code", async () => {
    await call("POST", "/api/v1/auth/signup", { email: "a@x.com", password: "hunter2hunter2", referral_code: "REF123" });
    expect([...users.values()][0]!.referral_code).toBe("REF123");
  });

  test("duplicate email is a 409 EMAIL_TAKEN", async () => {
    await signup();
    const res = await signup("TRADER@example.com");
    expect(res.status).toBe(409);
    expect((await res.json()) as unknown).toMatchObject({ code: "EMAIL_TAKEN" });
  });

  test("rejects an invalid email", async () => {
    const res = await signup("not-an-email");
    expect(res.status).toBe(400);
    expect((await res.json()) as unknown).toMatchObject({ code: "VALIDATION_ERROR" });
  });

  test("rejects passwords shorter than 8", async () => {
    expect((await signup("a@x.com", "abc123")).status).toBe(400);
  });

  test("rejects passwords longer than 128", async () => {
    expect((await signup("a@x.com", "a1".repeat(65))).status).toBe(400);
  });

  test("rejects passwords without a digit", async () => {
    const res = await signup("a@x.com", "onlyletters");
    expect(res.status).toBe(400);
    expect(((await res.json()) as { message: string }).message).toContain("digit");
  });

  test("rejects passwords without a letter", async () => {
    const res = await signup("a@x.com", "12345678");
    expect(res.status).toBe(400);
    expect(((await res.json()) as { message: string }).message).toContain("letter");
  });

  test("rejects a missing body", async () => {
    expect((await call("POST", "/api/v1/auth/signup", "{}")).status).toBe(400);
  });

  test("rejects malformed json", async () => {
    const res = await call("POST", "/api/v1/auth/signup", "{");
    expect(res.status).toBe(400);
    expect((await res.json()) as unknown).toMatchObject({ code: "INVALID_JSON" });
  });
});

describe("login", () => {
  test("returns a token for correct credentials", async () => {
    const created = await registered();
    const res = await call("POST", "/api/v1/auth/login", { email: "trader@example.com", password: "hunter2hunter2" });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { user_id: string; access_token: string };
    expect(body.user_id).toBe(created.user_id);
    expect(body.access_token.split(".")).toHaveLength(3);
  });

  test("email is case insensitive", async () => {
    await registered();
    const res = await call("POST", "/api/v1/auth/login", { email: "TRADER@example.com", password: "hunter2hunter2" });
    expect(res.status).toBe(200);
  });

  test("wrong password is a 401 INVALID_CREDENTIALS", async () => {
    await registered();
    const res = await call("POST", "/api/v1/auth/login", { email: "trader@example.com", password: "wrong-password1" });
    expect(res.status).toBe(401);
    expect((await res.json()) as unknown).toMatchObject({ code: "INVALID_CREDENTIALS" });
  });

  test("unknown email gets the same response as a wrong password", async () => {
    await registered();
    const wrong = await call("POST", "/api/v1/auth/login", { email: "trader@example.com", password: "wrong-password1" });
    const unknown = await call("POST", "/api/v1/auth/login", { email: "ghost@example.com", password: "wrong-password1" });
    expect(unknown.status).toBe(wrong.status);
    expect(await unknown.json()).toEqual(await wrong.json());
  });

  test("rejects an invalid email format", async () => {
    expect((await call("POST", "/api/v1/auth/login", { email: "nope", password: "x" })).status).toBe(400);
  });

  test("rejects a missing password", async () => {
    expect((await call("POST", "/api/v1/auth/login", { email: "a@x.com" })).status).toBe(400);
  });
});

describe("logout", () => {
  const userId = randomUUID();
  const tokenId = randomUUID();

  test("blacklists the token id", async () => {
    const res = await call("POST", "/api/v1/auth/logout", undefined, { "x-user-id": userId, "x-token-id": tokenId });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ success: true });
    expect(revoked).toEqual([tokenId]);
  });

  test("requires both identity headers", async () => {
    expect((await call("POST", "/api/v1/auth/logout")).status).toBe(401);
    expect((await call("POST", "/api/v1/auth/logout", undefined, { "x-user-id": userId })).status).toBe(401);
    expect(revoked).toEqual([]);
  });

  test("rejects non-uuid headers", async () => {
    const res = await call("POST", "/api/v1/auth/logout", undefined, { "x-user-id": "1", "x-token-id": "2" });
    expect(res.status).toBe(401);
  });
});

describe("password update", () => {
  test("changes the password", async () => {
    const { user_id } = await registered();
    const res = await call(
      "POST",
      "/api/v1/auth/password/update",
      { current_password: "hunter2hunter2", new_password: "brandnew1234" },
      { "x-user-id": user_id },
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ success: true });

    const oldLogin = await call("POST", "/api/v1/auth/login", { email: "trader@example.com", password: "hunter2hunter2" });
    const newLogin = await call("POST", "/api/v1/auth/login", { email: "trader@example.com", password: "brandnew1234" });
    expect(oldLogin.status).toBe(401);
    expect(newLogin.status).toBe(200);
  });

  test("wrong current password is a 401 and leaves the password unchanged", async () => {
    const { user_id } = await registered();
    const res = await call(
      "POST",
      "/api/v1/auth/password/update",
      { current_password: "not-the-password1", new_password: "brandnew1234" },
      { "x-user-id": user_id },
    );
    expect(res.status).toBe(401);
    const login = await call("POST", "/api/v1/auth/login", { email: "trader@example.com", password: "hunter2hunter2" });
    expect(login.status).toBe(200);
  });

  test("weak new password is a 400", async () => {
    const { user_id } = await registered();
    const res = await call(
      "POST",
      "/api/v1/auth/password/update",
      { current_password: "hunter2hunter2", new_password: "short1" },
      { "x-user-id": user_id },
    );
    expect(res.status).toBe(400);
  });

  test("requires the identity header", async () => {
    const res = await call("POST", "/api/v1/auth/password/update", { current_password: "a", new_password: "brandnew1234" });
    expect(res.status).toBe(401);
  });

  test("unknown user is a 401", async () => {
    const res = await call(
      "POST",
      "/api/v1/auth/password/update",
      { current_password: "hunter2hunter2", new_password: "brandnew1234" },
      { "x-user-id": randomUUID() },
    );
    expect(res.status).toBe(401);
  });
});

describe("password verify", () => {
  test("confirms the correct password", async () => {
    const { user_id } = await registered();
    const res = await call("POST", "/api/v1/auth/password/verify", { password: "hunter2hunter2" }, { "x-user-id": user_id });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ verified: true });
  });

  test("wrong password is a 401", async () => {
    const { user_id } = await registered();
    const res = await call("POST", "/api/v1/auth/password/verify", { password: "wrong" }, { "x-user-id": user_id });
    expect(res.status).toBe(401);
  });

  test("requires the identity header", async () => {
    expect((await call("POST", "/api/v1/auth/password/verify", { password: "x" })).status).toBe(401);
  });

  test("unknown user is a 401", async () => {
    const res = await call("POST", "/api/v1/auth/password/verify", { password: "x" }, { "x-user-id": randomUUID() });
    expect(res.status).toBe(401);
  });
});

describe("jwks and health", () => {
  test("serves the jwks document", async () => {
    const res = await call("GET", "/.well_known/jwks.json");
    expect(res.status).toBe(200);
    const body = (await res.json()) as { keys: { kid: string }[] };
    expect(body.keys[0]!.kid).toMatch(/^[0-9a-f]{32}$/);
  });

  test("jwks kid matches the kid on issued tokens", async () => {
    const { access_token } = await registered();
    const header = JSON.parse(Buffer.from(access_token.split(".")[0]!, "base64url").toString());
    const body = (await (await call("GET", "/.well_known/jwks.json")).json()) as { keys: { kid: string }[] };
    expect(body.keys[0]!.kid).toBe(header.kid);
  });

  test("healthz responds ok", async () => {
    const res = await call("GET", "/healthz");
    expect(res.status).toBe(200);
  });
});

describe("routing", () => {
  test("unknown path is a 404 ErrorResponse", async () => {
    const res = await call("GET", "/nope");
    expect(res.status).toBe(404);
    expect((await res.json()) as unknown).toMatchObject({ code: "NOT_FOUND" });
  });

  test("wrong method on a known path is a 404", async () => {
    expect((await call("GET", "/api/v1/auth/login")).status).toBe(404);
  });
});
