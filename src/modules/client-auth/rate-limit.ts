import type { PrismaClient } from "../../generated/prisma/client.ts";
import { consumeEmailLimit } from "../auth/email-limits.ts";
import { prismaRateLimitStore } from "../auth/rate-limit-store.ts";
import {
  CLIENT_ISSUE_LIMIT_RULES,
  CLIENT_VERIFY_LIMIT_RULES,
  RELATIONSHIP_REVOKE_LIMIT,
  UNRESOLVED_CLIENT_IP,
  type ClientLimitRule,
} from "./policy.ts";

type RateLimitDatabase = Pick<PrismaClient, "rateLimit">;

export function normalizeClientIpSubject(ip: string | null | undefined): string {
  const normalized = typeof ip === "string" ? ip.trim().toLowerCase() : "";
  return normalized && normalized.length <= 128 ? normalized : UNRESOLVED_CLIENT_IP;
}

async function consumeRules(
  database: RateLimitDatabase,
  secret: string,
  email: string,
  ip: string | null | undefined,
  rules: readonly ClientLimitRule[],
  now: number,
): Promise<boolean> {
  const store = prismaRateLimitStore(database);
  const emailSubject = "email:" + email;
  const ipSubject = "ip:" + normalizeClientIpSubject(ip);
  let allowed = true;
  // Every applicable scope is evaluated even after one denies the request, so
  // IP accounting is never skipped when address resolution falls back.
  for (const rule of rules) {
    const subject = rule.subject === "email" ? emailSubject : ipSubject;
    const permitted = await consumeEmailLimit(
      store,
      secret,
      subject,
      rule.scope,
      rule.windowSeconds,
      rule.max,
      now,
    );
    if (!permitted) allowed = false;
  }
  return allowed;
}

export function consumeClientChallengeIssueLimits(
  database: RateLimitDatabase,
  secret: string,
  email: string,
  ip: string | null | undefined,
  now = Date.now(),
): Promise<boolean> {
  return consumeRules(database, secret, email, ip, CLIENT_ISSUE_LIMIT_RULES, now);
}

export function consumeClientChallengeVerificationLimits(
  database: RateLimitDatabase,
  secret: string,
  email: string,
  ip: string | null | undefined,
  now = Date.now(),
): Promise<boolean> {
  return consumeRules(database, secret, email, ip, CLIENT_VERIFY_LIMIT_RULES, now);
}

// Persistent per-tailor revocation limit using the same hashed RateLimit table
// mechanism as challenge and invitation limits. The tailor identifier is
// hashed with the server secret and never stored in the key.
export async function consumeRelationshipRevocationLimit(
  database: RateLimitDatabase,
  secret: string,
  userId: string,
  now = Date.now(),
): Promise<boolean> {
  return consumeEmailLimit(
    prismaRateLimitStore(database),
    secret,
    userId,
    "relationship-revoke",
    RELATIONSHIP_REVOKE_LIMIT.windowSeconds,
    RELATIONSHIP_REVOKE_LIMIT.max,
    now,
  );
}
