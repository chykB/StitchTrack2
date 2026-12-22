import { createHmac } from "node:crypto";
import { getApprovedTestDatabase } from "../../src/lib/database-config.ts";
import type { PrismaClient } from "../../src/generated/prisma/client.ts";
import {
  CLIENT_ISSUE_LIMIT_RULES,
  CLIENT_VERIFY_LIMIT_RULES,
} from "../../src/modules/client-auth/policy.ts";

// Better Auth builds its limiter key as `${normalizedIp}|${normalizedPath}`.
// In development and test the installed implementation falls back to the
// localhost address when no trusted IP header is configured, and the default
// authentication base path is `/api/auth`, so every guarded browser signup
// shares this exact bucket. Verified against better-auth 1.7.28 and the local
// BETTER_AUTH_URL (http://localhost:3000).
export const SIGNUP_RATE_LIMIT_KEY = "127.0.0.1|/sign-up/email";

// The built-in sign-in rule is 10 requests per 60 seconds for the same IP and
// path. Every browser fixture signs in from the shared localhost address, so
// fixture logins exhaust this bucket even though each uses a unique email. The
// per-email `/sign-in/email` rule is not shared and is left untouched.
export const SIGN_IN_RATE_LIMIT_KEY = "127.0.0.1|/sign-in/email";

// Narrow cleanup predicate: one exact key, never a pattern or a table-wide delete.
export function signupRateLimitCleanup() {
  return { where: { key: SIGNUP_RATE_LIMIT_KEY } };
}

export function signInRateLimitCleanup() {
  return { where: { key: SIGN_IN_RATE_LIMIT_KEY } };
}

export function assertSignupRateLimitResetAllowed() {
  if (process.env.VERCEL || process.env.STAGING_DATABASE_HOST) {
    throw new Error("Signup rate-limit reset is refused outside the approved local test database.");
  }
}

export function assertSignInRateLimitResetAllowed() {
  if (process.env.VERCEL || process.env.STAGING_DATABASE_HOST) {
    throw new Error("Sign-in rate-limit reset is refused outside the approved local test database.");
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

// Clears only the shared synthetic sign-in bucket before a fixture login. The
// per-email login counters, signup counters and production rules are untouched.
export async function resetSignInRateLimit(db: ApprovedAuthDatabase) {
  assertSignInRateLimitResetAllowed();
  if (!approvedClients.has(db)) throw new Error("Sign-in rate-limit reset requires an approved test database client.");
  return db.rateLimit.deleteMany(signInRateLimitCleanup());
}

export const VERIFY_EMAIL_RATE_LIMIT_KEY =
  "127.0.0.1|/email-otp/verify-email";

export function verifyEmailRateLimitCleanup() {
  return { where: { key: VERIFY_EMAIL_RATE_LIMIT_KEY } };
}

export function assertVerifyEmailRateLimitResetAllowed() {
  if (process.env.VERCEL || process.env.STAGING_DATABASE_HOST) {
    throw new Error(
      "Email verification rate-limit reset is refused outside the approved local test database.",
    );
  }
}

export async function resetVerifyEmailRateLimit(
  db: ApprovedAuthDatabase,
) {
  assertVerifyEmailRateLimitResetAllowed();

  if (!approvedClients.has(db)) {
    throw new Error(
      "Email verification rate-limit reset requires an approved test database client.",
    );
  }

  return db.rateLimit.deleteMany(verifyEmailRateLimitCleanup());
}

// Better Auth's built-in sign-out rule is 10 requests per 60 seconds for the
// same IP and path. Guarded browser fixtures share this localhost bucket.
export const SIGN_OUT_RATE_LIMIT_KEY = "127.0.0.1|/sign-out";

export function signOutRateLimitCleanup() {
  return { where: { key: SIGN_OUT_RATE_LIMIT_KEY } };
}

export function assertSignOutRateLimitResetAllowed() {
  if (process.env.VERCEL || process.env.STAGING_DATABASE_HOST) {
    throw new Error(
      "Sign-out rate-limit reset is refused outside the approved local test database.",
    );
  }
}

export async function resetSignOutRateLimit(db: ApprovedAuthDatabase) {
  assertSignOutRateLimitResetAllowed();

  if (!approvedClients.has(db)) {
    throw new Error(
      "Sign-out rate-limit reset requires an approved test database client.",
    );
  }

  return db.rateLimit.deleteMany(signOutRateLimitCleanup());
}

// Client challenge limits hash the email and IP subjects with the application
// secret. In development and test the browser's IP falls back to localhost, so
// every client challenge journey shares the exact "ip:127.0.0.1" subjects.
export const CLIENT_CHALLENGE_LOCAL_IP = "127.0.0.1";

function clientChallengeLimitKey(
  secret: string,
  scope: string,
  subject: string,
) {
  return (
    "email:" +
    createHmac("sha256", secret)
      .update(scope + ":" + subject.toLowerCase())
      .digest("hex")
  );
}

// Derives only the exact keys for one synthetic email and the fallback
// localhost IP across the approved issue and verification rules.
export function clientChallengeRateLimitKeys(secret: string, email: string) {
  if (!secret) {
    throw new Error(
      "Client challenge rate-limit reset requires BETTER_AUTH_SECRET.",
    );
  }
  const normalizedEmail = email.trim().toLowerCase();
  if (!normalizedEmail) {
    throw new Error(
      "Client challenge rate-limit reset requires one email address.",
    );
  }
  const keys = new Set<string>();
  for (const rule of [
    ...CLIENT_ISSUE_LIMIT_RULES,
    ...CLIENT_VERIFY_LIMIT_RULES,
  ]) {
    const subject =
      rule.subject === "email"
        ? "email:" + normalizedEmail
        : "ip:" + CLIENT_CHALLENGE_LOCAL_IP;
    keys.add(clientChallengeLimitKey(secret, rule.scope, subject));
  }
  return [...keys];
}

// One exact-key predicate per derived bucket; never a pattern or table delete.
export function clientChallengeRateLimitCleanups(
  secret: string,
  email: string,
) {
  return clientChallengeRateLimitKeys(secret, email).map((key) => ({
    where: { key },
  }));
}

export function assertClientChallengeRateLimitResetAllowed() {
  if (process.env.VERCEL || process.env.STAGING_DATABASE_HOST) {
    throw new Error(
      "Client challenge rate-limit reset is refused outside the approved local test database.",
    );
  }
}

export async function resetClientChallengeRateLimits(
  db: ApprovedAuthDatabase,
  email: string,
) {
  assertClientChallengeRateLimitResetAllowed();

  if (!approvedClients.has(db)) {
    throw new Error(
      "Client challenge rate-limit reset requires an approved test database client.",
    );
  }

  const secret = process.env.BETTER_AUTH_SECRET;
  if (!secret) {
    throw new Error(
      "Client challenge rate-limit reset requires BETTER_AUTH_SECRET.",
    );
  }

  let count = 0;
  for (const cleanup of clientChallengeRateLimitCleanups(secret, email)) {
    const deleted = await db.rateLimit.deleteMany(cleanup);
    count += deleted.count;
  }
  return { count };
}