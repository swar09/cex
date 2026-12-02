import { AuthSchemas } from "@cex/contracts";
import type { AuthResponse, SuccessResponse } from "@cex/contracts";
import { RedisClient } from "bun";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { config } from "./config";
import { findUserByEmail, findUserById, insertUser, RoleSchema, updatePasswordHash } from "./db";
import { fail, parseBody, parseHeaders, reply } from "./http";
import { issueToken, jwks } from "./jwt";

const redis = new RedisClient(config.REDIS_URL);

const dummyHash = await Bun.password.hash(randomUUID());

const strongPassword = z
  .string()
  .min(8)
  .max(128)
  .regex(/[A-Za-z]/, "must contain a letter")
  .regex(/\d/, "must contain a digit");

const SignupSchema = AuthSchemas.SignupRequest.extend({ password: strongPassword });
const UpdatePasswordSchema = AuthSchemas.UpdatePasswordRequest.extend({ new_password: strongPassword });

const userIdHeader = { "x-user-id": z.string().uuid() };
const sessionHeaders = { ...userIdHeader, "x-token-id": z.string().uuid() };

export async function signup(req: Request): Promise<Response> {
  const body = await parseBody(req, SignupSchema);
  const passwordHash = await Bun.password.hash(body.password);
  const user = await insertUser(body.email.toLowerCase(), passwordHash, body.referral_code);
  if (!user) {
    fail(409, "EMAIL_TAKEN", "An account with this email already exists.");
  }
  const response: AuthResponse = issueToken(user.id, RoleSchema.parse(user.role));
  return reply(201, response);
}

export async function login(req: Request): Promise<Response> {
  const body = await parseBody(req, AuthSchemas.LoginRequest);
  const user = await findUserByEmail(body.email.toLowerCase());
  if (!user) {
    await Bun.password.verify(body.password, dummyHash);
    fail(401, "INVALID_CREDENTIALS", "The email or password provided is incorrect.");
  }
  if (!(await Bun.password.verify(body.password, user.password_hash))) {
    fail(401, "INVALID_CREDENTIALS", "The email or password provided is incorrect.");
  }
  const response: AuthResponse = issueToken(user.id, RoleSchema.parse(user.role));
  return reply(200, response);
}

export async function logout(req: Request): Promise<Response> {
  const headers = parseHeaders(req, sessionHeaders);
  await redis.set(`blacklist:${headers["x-token-id"]}`, headers["x-token-id"], "EX", config.JWT_TTL_SECS);
  const response: SuccessResponse = { success: true };
  return reply(200, response);
}

export async function updatePassword(req: Request): Promise<Response> {
  const headers = parseHeaders(req, userIdHeader);
  const body = await parseBody(req, UpdatePasswordSchema);
  const user = await findUserById(headers["x-user-id"]);
  if (!user || !(await Bun.password.verify(body.current_password, user.password_hash))) {
    fail(401, "INVALID_CREDENTIALS", "The current password is incorrect.");
  }
  await updatePasswordHash(user.id, await Bun.password.hash(body.new_password));
  const response: SuccessResponse = { success: true };
  return reply(200, response);
}

export async function verifyPassword(req: Request): Promise<Response> {
  const headers = parseHeaders(req, userIdHeader);
  const body = await parseBody(req, AuthSchemas.VerifyPasswordRequest);
  const user = await findUserById(headers["x-user-id"]);
  if (!user || !(await Bun.password.verify(body.password, user.password_hash))) {
    fail(401, "INVALID_CREDENTIALS", "Password verification failed.");
  }
  return reply(200, { verified: true });
}

export function getJwks(): Response {
  return reply(200, jwks());
}

export function health(): Response {
  return reply(200, "ok");
}
