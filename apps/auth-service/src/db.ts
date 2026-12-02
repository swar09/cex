import { SQL } from "bun";
import { z } from "zod";
import { config } from "./config";

export const RoleSchema = z.enum(["admin", "client", "partner", "bot"]);
export type Role = z.infer<typeof RoleSchema>;

export interface UserRow {
  id: string;
  email: string;
  password_hash: string;
  role: Role;
  referral_code: string | null;
}

const sql = new SQL(config.DATABASE_URL);

export async function migrate(): Promise<void> {
  await sql`
    CREATE TABLE IF NOT EXISTS users (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      email text NOT NULL UNIQUE,
      password_hash text NOT NULL,
      role text NOT NULL DEFAULT 'client',
      referral_code text,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    )
  `;
}

export async function insertUser(email: string, passwordHash: string, referralCode: string | undefined): Promise<UserRow | null> {
  const rows = await sql`
    INSERT INTO users (email, password_hash, referral_code)
    VALUES (${email}, ${passwordHash}, ${referralCode ?? null})
    ON CONFLICT (email) DO NOTHING
    RETURNING id, email, password_hash, role, referral_code
  `;
  return (rows[0] as UserRow | undefined) ?? null;
}

export async function findUserByEmail(email: string): Promise<UserRow | null> {
  const rows = await sql`
    SELECT id, email, password_hash, role, referral_code FROM users WHERE email = ${email}
  `;
  return (rows[0] as UserRow | undefined) ?? null;
}

export async function findUserById(id: string): Promise<UserRow | null> {
  const rows = await sql`
    SELECT id, email, password_hash, role, referral_code FROM users WHERE id = ${id}
  `;
  return (rows[0] as UserRow | undefined) ?? null;
}

export async function updatePasswordHash(id: string, passwordHash: string): Promise<void> {
  await sql`UPDATE users SET password_hash = ${passwordHash}, updated_at = now() WHERE id = ${id}`;
}
