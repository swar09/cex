import { describe, expect, test } from "bun:test";
import { createHmac } from "node:crypto";
import { kid, issueToken, jwks } from "../../src/jwt";

const SECRET = "unit-test-secret-that-is-at-least-32-bytes";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function decode(token: string) {
  const [header, payload, signature] = token.split(".") as [string, string, string];
  return {
    header: JSON.parse(Buffer.from(header, "base64url").toString()),
    claims: JSON.parse(Buffer.from(payload, "base64url").toString()),
    signature,
    signingInput: `${header}.${payload}`,
  };
}

describe("kid", () => {
  test("is a 32 character lowercase hex thumbprint", () => {
    expect(kid).toMatch(/^[0-9a-f]{32}$/);
  });
});

describe("issueToken", () => {
  const userId = "3abe5153-5829-47ed-a2f6-b91c7fb52166";

  test("returns the AuthResponse shape", () => {
    const res = issueToken(userId, "client");
    expect(res.token_type).toBe("Bearer");
    expect(res.expires_in).toBe(3600);
    expect(res.user_id).toBe(userId);
    expect(res.access_token.split(".")).toHaveLength(3);
  });

  test("header carries HS256 and the kid", () => {
    const { header } = decode(issueToken(userId, "client").access_token);
    expect(header).toEqual({ alg: "HS256", typ: "JWT", kid });
  });

  test("claims match what the api gateway expects", () => {
    const now = Math.floor(Date.now() / 1000);
    const { claims } = decode(issueToken(userId, "admin").access_token);
    expect(claims.iss).toBe("auth.internal");
    expect(claims.sub).toBe(userId);
    expect(claims.role).toBe("admin");
    expect(claims.aud).toBe("order");
    expect(claims.jti).toMatch(UUID);
    expect(claims.exp - claims.iat).toBe(3600);
    expect(claims.nbf).toBeLessThanOrEqual(now + 1);
    expect(claims.iat).toBeGreaterThanOrEqual(now - 2);
  });

  test("signature verifies against the secret", () => {
    const { signingInput, signature } = decode(issueToken(userId, "client").access_token);
    const expected = createHmac("sha256", SECRET).update(signingInput).digest("base64url");
    expect(signature).toBe(expected);
  });

  test("signature fails against a different secret", () => {
    const { signingInput, signature } = decode(issueToken(userId, "client").access_token);
    const other = createHmac("sha256", "another-secret-that-is-also-32-bytes!!").update(signingInput).digest("base64url");
    expect(signature).not.toBe(other);
  });

  test("every token gets a unique jti", () => {
    const a = decode(issueToken(userId, "client").access_token).claims.jti;
    const b = decode(issueToken(userId, "client").access_token).claims.jti;
    expect(a).not.toBe(b);
  });
});

describe("jwks", () => {
  test("publishes the signing key under the token kid", () => {
    const { keys } = jwks();
    expect(keys).toHaveLength(1);
    const key = keys[0]!;
    expect(key.kty).toBe("oct");
    expect(key.alg).toBe("HS256");
    expect(key.kid).toBe(kid);
    expect(Buffer.from(key.k!, "base64url").toString()).toBe(SECRET);
  });
});
