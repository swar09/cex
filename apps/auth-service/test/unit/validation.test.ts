import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { EnvSchema } from "../../src/config";
import { UserRowSchema } from "../../src/schema";
import {
  LoginSchema,
  SignupSchema,
  UpdatePasswordSchema,
  VerifyPasswordSchema,
  sessionHeaders,
  strongPassword,
  userIdHeader,
} from "../../src/validation";

const valid = "hunter2hunter2";

function rejects(schema: z.ZodTypeAny, input: unknown, path?: string) {
  const result = schema.safeParse(input);
  expect(result.success).toBe(false);
  if (!result.success && path !== undefined) {
    expect(result.error.issues.some((i) => i.path.join(".") === path)).toBe(true);
  }
}

describe("strongPassword", () => {
  test("accepts letters plus digits within 8..128 characters", () => {
    expect(strongPassword.safeParse(valid).success).toBe(true);
    expect(strongPassword.safeParse("abcdefg1").success).toBe(true);
    expect(strongPassword.safeParse("1abcdefg").success).toBe(true);
    expect(strongPassword.safeParse(`${"a".repeat(127)}1`).success).toBe(true);
  });

  test("rejects 7 characters and accepts exactly 8", () => {
    expect(strongPassword.safeParse("abcdef1").success).toBe(false);
    expect(strongPassword.safeParse("abcdefg1").success).toBe(true);
  });

  test("rejects 129 characters and accepts exactly 128", () => {
    expect(strongPassword.safeParse(`${"a".repeat(127)}1`).success).toBe(true);
    expect(strongPassword.safeParse(`${"a".repeat(128)}1`).success).toBe(false);
  });

  test("rejects letters only", () => {
    const result = strongPassword.safeParse("onlyletters");
    expect(result.success).toBe(false);
    expect(!result.success && result.error.issues[0]?.message).toBe("must contain a digit");
  });

  test("rejects digits only", () => {
    const result = strongPassword.safeParse("12345678");
    expect(result.success).toBe(false);
    expect(!result.success && result.error.issues[0]?.message).toBe("must contain a letter");
  });

  test("rejects an empty string and whitespace only", () => {
    expect(strongPassword.safeParse("").success).toBe(false);
    expect(strongPassword.safeParse("        ").success).toBe(false);
  });

  test.each([[123456789], [null], [undefined], [true], [["abc12345"]], [{}]])("rejects non string %p", (input) => {
    expect(strongPassword.safeParse(input).success).toBe(false);
  });
});

describe("SignupSchema", () => {
  test("accepts a minimal valid request", () => {
    expect(SignupSchema.parse({ email: "trader@example.com", password: valid })).toMatchObject({ email: "trader@example.com" });
  });

  test("accepts an optional referral code", () => {
    expect(SignupSchema.parse({ email: "a@example.com", password: valid, referral_code: "REF123" }).referral_code).toBe("REF123");
  });

  test.each([
    ["plain text", "not-an-email"],
    ["missing domain", "user@"],
    ["missing local part", "@example.com"],
    ["missing at sign", "user.example.com"],
    ["spaces", "us er@example.com"],
    ["empty", ""],
  ])("rejects email: %s", (_name, email) => {
    rejects(SignupSchema, { email, password: valid }, "email");
  });

  test.each([[42], [null], [undefined], [["a@example.com"]], [{}], [true]])("rejects non string email %p", (email) => {
    rejects(SignupSchema, { email, password: valid }, "email");
  });

  test("rejects missing email", () => {
    rejects(SignupSchema, { password: valid }, "email");
  });

  test("rejects missing password", () => {
    rejects(SignupSchema, { email: "a@example.com" }, "password");
  });

  test("rejects weak passwords at the password path", () => {
    rejects(SignupSchema, { email: "a@example.com", password: "short1" }, "password");
    rejects(SignupSchema, { email: "a@example.com", password: "nodigitshere" }, "password");
    rejects(SignupSchema, { email: "a@example.com", password: "12345678" }, "password");
  });

  test("rejects a non string referral code", () => {
    rejects(SignupSchema, { email: "a@example.com", password: valid, referral_code: 123 }, "referral_code");
  });

  test.each([[null], [undefined], ["string"], [42], [[]], [true]])("rejects non object body %p", (input) => {
    rejects(SignupSchema, input);
  });

  test("reports every invalid field at once", () => {
    const result = SignupSchema.safeParse({ email: "x", password: "y" });
    expect(result.success).toBe(false);
    const paths = !result.success ? result.error.issues.map((i) => i.path.join(".")) : [];
    expect(paths).toContain("email");
    expect(paths).toContain("password");
  });
});

describe("LoginSchema", () => {
  test("accepts any non empty password string and a valid email", () => {
    expect(LoginSchema.safeParse({ email: "a@example.com", password: "x" }).success).toBe(true);
  });

  test("rejects an invalid email", () => {
    rejects(LoginSchema, { email: "nope", password: "x" }, "email");
  });

  test("rejects missing fields", () => {
    rejects(LoginSchema, { email: "a@example.com" }, "password");
    rejects(LoginSchema, { password: "x" }, "email");
    rejects(LoginSchema, {});
  });

  test("rejects non string password", () => {
    rejects(LoginSchema, { email: "a@example.com", password: 12345678 }, "password");
    rejects(LoginSchema, { email: "a@example.com", password: null }, "password");
  });
});

describe("UpdatePasswordSchema", () => {
  test("accepts a strong new password", () => {
    expect(UpdatePasswordSchema.safeParse({ current_password: "old", new_password: valid }).success).toBe(true);
  });

  test.each([["short1"], ["nodigitshere"], ["12345678"], [`${"a".repeat(128)}1`]])("rejects weak new password %p", (new_password) => {
    rejects(UpdatePasswordSchema, { current_password: "old", new_password }, "new_password");
  });

  test("rejects missing fields", () => {
    rejects(UpdatePasswordSchema, { new_password: valid }, "current_password");
    rejects(UpdatePasswordSchema, { current_password: "old" }, "new_password");
  });

  test("rejects non string fields", () => {
    rejects(UpdatePasswordSchema, { current_password: 1, new_password: valid }, "current_password");
    rejects(UpdatePasswordSchema, { current_password: "old", new_password: 12345678 }, "new_password");
  });
});

describe("VerifyPasswordSchema", () => {
  test("accepts a password string", () => {
    expect(VerifyPasswordSchema.safeParse({ password: "anything" }).success).toBe(true);
  });

  test("rejects missing or non string password", () => {
    rejects(VerifyPasswordSchema, {}, "password");
    rejects(VerifyPasswordSchema, { password: 1 }, "password");
    rejects(VerifyPasswordSchema, { password: null }, "password");
  });
});

describe("identity header schemas", () => {
  const id = randomUUID();

  test("userIdHeader accepts a uuid", () => {
    expect(z.object(userIdHeader).safeParse({ "x-user-id": id }).success).toBe(true);
  });

  test.each([[null], ["42"], [""], ["not-a-uuid"], [`${randomUUID()}x`], [undefined]])("userIdHeader rejects %p", (value) => {
    rejects(z.object(userIdHeader), { "x-user-id": value }, "x-user-id");
  });

  test("sessionHeaders requires both ids", () => {
    const schema = z.object(sessionHeaders);
    expect(schema.safeParse({ "x-user-id": id, "x-token-id": randomUUID() }).success).toBe(true);
    rejects(schema, { "x-user-id": id, "x-token-id": null }, "x-token-id");
    rejects(schema, { "x-user-id": null, "x-token-id": id }, "x-user-id");
    rejects(schema, { "x-user-id": id, "x-token-id": "abc" }, "x-token-id");
  });
});

describe("UserRowSchema", () => {
  const row = {
    id: randomUUID(),
    email: "a@example.com",
    passwordHash: "$argon2id$hash",
    role: "client",
    referralCode: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  test("accepts a well formed row", () => {
    expect(UserRowSchema.safeParse(row).success).toBe(true);
  });

  test("accepts every known role", () => {
    for (const role of ["admin", "client", "partner", "bot"]) {
      expect(UserRowSchema.safeParse({ ...row, role }).success).toBe(true);
    }
  });

  test("rejects an unknown role", () => {
    rejects(UserRowSchema, { ...row, role: "superuser" }, "role");
  });

  test("rejects a malformed id", () => {
    rejects(UserRowSchema, { ...row, id: "42" }, "id");
  });

  test("rejects an empty password hash", () => {
    rejects(UserRowSchema, { ...row, passwordHash: "" }, "passwordHash");
  });

  test("rejects timestamps that are not dates", () => {
    rejects(UserRowSchema, { ...row, createdAt: "2026-01-01" }, "createdAt");
    rejects(UserRowSchema, { ...row, updatedAt: null }, "updatedAt");
  });

  test("rejects missing columns", () => {
    const { email: _email, ...withoutEmail } = row;
    rejects(UserRowSchema, withoutEmail, "email");
  });
});

describe("EnvSchema", () => {
  const env = {
    DATABASE_URL: "postgres://u:p@localhost:5432/db",
    REDIS_URL: "redis://localhost:6379",
    JWT_SECRET: "x".repeat(32),
  };

  test("applies defaults and coerces numbers", () => {
    const parsed = EnvSchema.parse({ ...env, AUTH_SERVICE_PORT: "9000", JWT_TTL_SECS: "120" });
    expect(parsed.AUTH_SERVICE_PORT).toBe(9000);
    expect(parsed.JWT_TTL_SECS).toBe(120);
    expect(parsed.JWT_ISSUER).toBe("auth.internal");
    expect(EnvSchema.parse(env).AUTH_SERVICE_PORT).toBe(8086);
  });

  test("rejects a jwt secret shorter than 32 characters", () => {
    rejects(EnvSchema, { ...env, JWT_SECRET: "x".repeat(31) }, "JWT_SECRET");
  });

  test.each([["not-a-url"], [""], [undefined]])("rejects database url %p", (DATABASE_URL) => {
    rejects(EnvSchema, { ...env, DATABASE_URL }, "DATABASE_URL");
  });

  test("rejects a missing redis url", () => {
    const { REDIS_URL: _redis, ...rest } = env;
    rejects(EnvSchema, rest, "REDIS_URL");
  });

  test.each([["abc"], ["0"], ["-5"], ["1.5"]])("rejects invalid port %p", (AUTH_SERVICE_PORT) => {
    rejects(EnvSchema, { ...env, AUTH_SERVICE_PORT }, "AUTH_SERVICE_PORT");
  });

  test.each([["0"], ["-1"], ["abc"]])("rejects invalid ttl %p", (JWT_TTL_SECS) => {
    rejects(EnvSchema, { ...env, JWT_TTL_SECS }, "JWT_TTL_SECS");
  });
});
