import type { DBAdapter } from "better-auth/types";
import type { PrismaClient } from "../../generated/prisma/client.ts";
import { consumeEmailLimit } from "../auth/email-limits.ts";
import { prismaRateLimitStore } from "../auth/rate-limit-store.ts";

type LimitStore = Pick<DBAdapter, "findOne" | "create" | "incrementOne">;

// Adapts the application's existing Better Auth RateLimit table to the shared
// conditional-increment helper. Conditional updates make each decision atomic
// across server instances and persistent across restarts.
export function invitationLimitStore(database: Pick<PrismaClient, "rateLimit">): LimitStore {
  return prismaRateLimitStore(database);
}

// Reuses the approved persistent rate-limit mechanism. The subject is hashed
// with the server secret, so no tailor identifier is stored in the table key.
export async function consumeInvitationLimit(
  database: Pick<PrismaClient, "rateLimit">,
  secret: string,
  userId: string,
  scope: string,
  windowSeconds: number,
  max: number,
  now = Date.now(),
): Promise<boolean> {
  return consumeEmailLimit(invitationLimitStore(database), secret, userId, scope, windowSeconds, max, now);
}
