import { AuthSchemas } from "@cex/contracts";
import { z } from "zod";

export const strongPassword = z
  .string()
  .min(8)
  .max(128)
  .regex(/[A-Za-z]/, "must contain a letter")
  .regex(/\d/, "must contain a digit");

export const SignupSchema = AuthSchemas.SignupRequest.extend({ password: strongPassword });
export const LoginSchema = AuthSchemas.LoginRequest;
export const UpdatePasswordSchema = AuthSchemas.UpdatePasswordRequest.extend({ new_password: strongPassword });
export const VerifyPasswordSchema = AuthSchemas.VerifyPasswordRequest;

export const userIdHeader = { "x-user-id": z.string().uuid() };
export const sessionHeaders = { ...userIdHeader, "x-token-id": z.string().uuid() };
