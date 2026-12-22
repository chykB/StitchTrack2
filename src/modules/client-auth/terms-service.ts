import { randomUUID } from "node:crypto";
import type { PrismaClient } from "../../generated/prisma/client.ts";
import { RequestError } from "../../lib/request.ts";
import type { VerifiedSessionInput } from "../auth/identity.ts";
import { requireClientCapability } from "../auth/identity.ts";
import {
  requireClientIdentity,
  requireEligibleClientIdentity,
} from "./authorization.ts";
import {
  lockActiveClientRelationshipsForUser,
  lockUserRow,
} from "./lock.ts";
import {
  CLIENT_TERMS_DOCUMENT,
  CLIENT_TERMS_VERSION,
  type ClientTermsSection,
} from "./terms.ts";
import { parseClientTermsAcceptance } from "./validation.ts";

export type ClientTermsDatabase = Pick<
  PrismaClient,
  | "session"
  | "user"
  | "verifiedEmail"
  | "clientRelationship"
  | "clientTermsAcceptance"
  | "$transaction"
  | "$queryRaw"
>;

export type ClientTermsReview = {
  version: string;
  title: string;
  notice: string;
  sections: readonly ClientTermsSection[];
  accepted: boolean;
  acceptedAt: Date | null;
};

export type ClientTermsAcceptanceResult = {
  termsVersion: string;
  acceptedAt: Date;
};

export type ClientTermsAcceptanceOptions = {
  now?: number;
};

function hasCode(error: unknown, code: string) {
  return error !== null && typeof error === "object" && "code" in error && error.code === code;
}

function timestamp(value: Date | string): Date {
  return value instanceof Date ? new Date(value.getTime()) : new Date(value);
}

// Limited pre-acceptance retrieval for an authenticated, verified, eligible
// CLIENT identity. It deliberately does not require current Terms acceptance
// and exposes only the current demonstration Terms document and this
// identity's own acceptance state. It grants no protected relationship access.
export async function getClientTerms(
  database: ClientTermsDatabase,
  session: VerifiedSessionInput,
): Promise<ClientTermsReview> {
  const context = await requireEligibleClientIdentity(database, session);
  const accepted = await database.clientTermsAcceptance.findFirst({
    where: { userId: context.userId, termsVersion: CLIENT_TERMS_VERSION },
    select: { userId: true, termsVersion: true, acceptedAt: true },
  });
  if (
    accepted &&
    (accepted.userId !== context.userId ||
      accepted.termsVersion !== CLIENT_TERMS_VERSION)
  ) {
    throw new RequestError(409, "Client terms are temporarily unavailable.");
  }

  return {
    version: CLIENT_TERMS_DOCUMENT.version,
    title: CLIENT_TERMS_DOCUMENT.title,
    notice: CLIENT_TERMS_DOCUMENT.notice,
    sections: CLIENT_TERMS_DOCUMENT.sections,
    accepted: accepted !== null,
    acceptedAt: accepted ? timestamp(accepted.acceptedAt) : null,
  };
}

// Records explicit acceptance of the exact current Terms version for an
// authenticated, verified, eligible CLIENT identity. It requires a persisted
// CLIENT session, current verified identity and an independently authorized
// ACTIVE relationship, but never requires prior current Terms acceptance.
// Acceptance writes only immutable ClientTermsAcceptance evidence and never
// modifies User Terms fields or creates users, credentials, relationships or
// sessions. Repeated and concurrent acceptance is idempotent and preserves the
// original server-generated timestamp.
export async function acceptClientTerms(
  database: ClientTermsDatabase,
  session: VerifiedSessionInput,
  rawInput: unknown,
  options: ClientTermsAcceptanceOptions = {},
): Promise<ClientTermsAcceptanceResult> {
  const sessionUserId = requireClientCapability(session);
  parseClientTermsAcceptance(rawInput);
  const now = new Date(options.now ?? Date.now());

  try {
    return await database.$transaction(async (transaction) => {
      // Validate the persisted session and current verified identity first so
      // only a validated identity row is locked. After taking the User lock the
      // same identity binding is revalidated before locking eligible
      // relationships, following User -> ClientRelationship order.
      const initial = await requireClientIdentity(transaction, session);
      const lockedUser = await lockUserRow(transaction, initial.userId);
      if (
        !lockedUser ||
        lockedUser.id !== initial.userId ||
        lockedUser.email !== initial.email ||
        lockedUser.emailVerified !== true
      ) {
        throw new RequestError(401, "Sign in to continue.");
      }
      const current = await requireClientIdentity(transaction, session);
      if (
        current.userId !== initial.userId ||
        current.email !== initial.email ||
        current.verifiedEmailId !== initial.verifiedEmailId
      ) {
        throw new RequestError(401, "Sign in to continue.");
      }

      const active = await lockActiveClientRelationshipsForUser(transaction, {
        userId: current.userId,
        email: current.email,
        verifiedEmailId: current.verifiedEmailId,
      });
      if (active.length === 0) {
        throw new RequestError(403, "Client access requires an active client relationship.");
      }

      const existing = await transaction.clientTermsAcceptance.findFirst({
        where: { userId: current.userId, termsVersion: CLIENT_TERMS_VERSION },
        select: { id: true, userId: true, termsVersion: true, acceptedAt: true },
      });
      if (existing) {
        if (
          existing.userId !== current.userId ||
          existing.termsVersion !== CLIENT_TERMS_VERSION
        ) {
          throw new RequestError(409, "Client terms acceptance could not be recorded.");
        }
        return {
          termsVersion: existing.termsVersion,
          acceptedAt: timestamp(existing.acceptedAt),
        };
      }

      const created = await transaction.clientTermsAcceptance.create({
        data: {
          id: randomUUID(),
          userId: current.userId,
          termsVersion: CLIENT_TERMS_VERSION,
          acceptedAt: now,
        },
        select: { termsVersion: true, acceptedAt: true },
      });
      return {
        termsVersion: created.termsVersion,
        acceptedAt: timestamp(created.acceptedAt),
      };
    });
  } catch (error) {
    // The unique (userId, termsVersion) constraint is the final idempotency
    // guard if an identical acceptance commits concurrently. The rolled-back
    // transaction leaves no partial writes and the committed original wins.
    if (hasCode(error, "P2002")) {
      const existing = await database.clientTermsAcceptance.findFirst({
        where: { userId: sessionUserId, termsVersion: CLIENT_TERMS_VERSION },
        select: { userId: true, termsVersion: true, acceptedAt: true },
      });
      if (
        existing &&
        existing.userId === sessionUserId &&
        existing.termsVersion === CLIENT_TERMS_VERSION
      ) {
        return {
          termsVersion: existing.termsVersion,
          acceptedAt: timestamp(existing.acceptedAt),
        };
      }
    }
    throw error;
  }
}
