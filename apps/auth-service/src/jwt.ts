import type { AuthResponse, JwksResponse } from "@cex/contracts";
import { createHash, createHmac, randomUUID } from "node:crypto";
import { config } from "./config";
import type { Role } from "./schema";

const secret = Buffer.from(config.JWT_SECRET);

export const kid = createHash("sha256").update(secret).digest("hex").slice(0, 32);

function encode(value: Buffer | string): string {
  return Buffer.from(value).toString("base64url");
}

export function issueToken(userId: string, role: Role): AuthResponse {
  const now = Math.floor(Date.now() / 1000);
  const header = { alg: "HS256", typ: "JWT", kid };
  const claims = {
    iss: config.JWT_ISSUER,
    sub: userId,
    iat: now,
    nbf: now,
    exp: now + config.JWT_TTL_SECS,
    aud: "order",
    role,
    jti: randomUUID(),
  };
  const signingInput = `${encode(JSON.stringify(header))}.${encode(JSON.stringify(claims))}`;
  const signature = encode(createHmac("sha256", secret).update(signingInput).digest());
  return {
    access_token: `${signingInput}.${signature}`,
    token_type: "Bearer",
    expires_in: config.JWT_TTL_SECS,
    user_id: userId,
  };
}

export function jwks(): JwksResponse {
  return { keys: [{ kty: "oct", kid, alg: "HS256", k: encode(secret) }] };
}
