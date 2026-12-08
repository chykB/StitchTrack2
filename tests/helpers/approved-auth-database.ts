import { getApprovedTestDatabase } from "../../src/lib/database-config.ts";
import type { PrismaClient } from "../../src/generated/prisma/client.ts";

// Better Auth builds its limiter key as `${normalizedIp}|${normalizedPath}`.
// In development and test the installed implementation falls back to the
// localhost address when no trusted IP header is configured, and the default
// authentication base path is `/api/auth`, so every guarded browser signup
// shares this exact bucket. Verified against better-auth 1.7.28 and the local
// BETTER_AUTH_URL (http://localhost:3000).
export const SIGNUP_RATE_LIMIT_KEY = "127.0.0.1|/sign-up/email";

// Narrow cleanup predicate: one exact key, never a pattern or a table-wide delete.
export function signupRateLimitCleanup() {
  return { where: { key: SIGNUP_RATE_LIMIT_KEY } };
}

export function assertSignupRateLimitResetAllowed() {
  if (process.env.VERCEL || process.env.STAGING_DATABASE_HOST) {
    throw new Error("Signup rate-limit reset is refused outside the approved local test database.");
  }
}

export function approvedAuthTarget(args: string[]) {
  if (process.env.VERCEL || process.env.STAGING_DATABASE_HOST) throw new Error("Hosted authentication tests are refused.");
  return getApprovedTestDatabase(process.env, args);
}

declare const approvedDatabase: unique symbol;

// Runtime companion to the branded type: only clients that passed the identity
// and isolation checks in openApprovedAuthDatabase are registered here.
const approvedClients = new WeakSet<object>();

// Fixture writes accept only a client produced by openApprovedAuthDatabase, so
// they cannot run against a development, staging or production connection.
export type ApprovedAuthDatabase = PrismaClient & { readonly [approvedDatabase]: true };

export async function openApprovedAuthDatabase(target: ReturnType<typeof approvedAuthTarget>): Promise<ApprovedAuthDatabase> {
  const { PrismaClient } = await import("../../src/generated/prisma/client.ts");
  const { PrismaPg } = await import("@prisma/adapter-pg");
  const { getPostgresPoolConfig } = await import("../../src/lib/postgres-pool-config.ts");
  const db = new PrismaClient({ adapter: new PrismaPg(getPostgresPoolConfig({ connectionString: target.connectionString, max: 3, connectionTimeoutMillis: 5000 })) });
  try {
    const developmentName = decodeURIComponent(new URL(process.env.DATABASE_URL!).pathname.slice(1));
    const [identity] = await db.$queryRaw<Array<{ database: string; role: string; developmentAccess: boolean; privileged: boolean }>>`SELECT current_database()::text AS database, current_user::text AS role,
      has_database_privilege(current_user, ${developmentName}, 'CONNECT') AS "developmentAccess",
      (SELECT rolsuper OR rolcreatedb OR rolcreaterole FROM pg_roles WHERE rolname = current_user) AS privileged`;
    if (identity.database !== target.database || identity.role !== target.role || identity.developmentAccess || identity.privileged) throw new Error();
    approvedClients.add(db);
    return db as ApprovedAuthDatabase;
  } catch { await db.$disconnect(); throw new Error("Authentication test database identity or isolation could not be verified."); }
}

// Clears only the shared synthetic signup bucket through the guarded connection
// before a browser registration, so sequential tests do not exhaust the real
// IP limit. Production rate limits are unchanged.
export async function resetSignupRateLimit(db: ApprovedAuthDatabase) {
  assertSignupRateLimitResetAllowed();
  if (!approvedClients.has(db)) throw new Error("Signup rate-limit reset requires an approved test database client.");
  return db.rateLimit.deleteMany(signupRateLimitCleanup());
}
