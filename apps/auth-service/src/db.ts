import { SQL } from "bun";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/bun-sql";
import { migrate as runMigrations } from "drizzle-orm/bun-sql/migrator";
import { join } from "node:path";
import { config } from "./config";
import { UserRowSchema, users } from "./schema";
import type { UserRow } from "./schema";

export const db = drizzle({ client: new SQL(config.DATABASE_URL) });

export async function migrate(): Promise<void> {
  await runMigrations(db, { migrationsFolder: join(import.meta.dir, "..", "drizzle") });
}

function toUser(row: unknown): UserRow | null {
  return row === undefined ? null : UserRowSchema.parse(row);
}

export async function insertUser(email: string, passwordHash: string, referralCode: string | undefined): Promise<UserRow | null> {
  const rows = await db
    .insert(users)
    .values({ email, passwordHash, referralCode: referralCode ?? null })
    .onConflictDoNothing({ target: users.email })
    .returning();
  return toUser(rows[0]);
}

export async function findUserByEmail(email: string): Promise<UserRow | null> {
  const rows = await db.select().from(users).where(eq(users.email, email)).limit(1);
  return toUser(rows[0]);
}

export async function findUserById(id: string): Promise<UserRow | null> {
  const rows = await db.select().from(users).where(eq(users.id, id)).limit(1);
  return toUser(rows[0]);
}

export async function updatePasswordHash(id: string, passwordHash: string): Promise<void> {
  await db.update(users).set({ passwordHash, updatedAt: new Date() }).where(eq(users.id, id));
}
