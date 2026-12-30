import type { Prisma } from "../../generated/prisma/client.ts";
import type { ClientChallengePurpose } from "./policy.ts";

export type LockedUser = {
  id: string;
  email: string;
  emailVerified: boolean;
};

export type LockedClientChallenge = {
  id: string;
  purpose: ClientChallengePurpose;
  state: "PENDING" | "CONSUMED" | "SUPERSEDED";
  invitationId: string | null;
  userId: string | null;
  verifiedEmailId: string | null;
  email: string;
  codeHash: string;
  attempts: number;
  expiresAt: Date;
  consumedAt: Date | null;
  supersededAt: Date | null;
  createdAt: Date;
};

export type PendingClientChallengeLock = {
  id: string;
  createdAt: Date;
};

export async function lockUserRow(
  transaction: Pick<Prisma.TransactionClient, "$queryRaw">,
  userId: string,
): Promise<LockedUser | null> {
  const rows = await transaction.$queryRaw<LockedUser[]>`
    SELECT "id", "email", "emailVerified"
    FROM "User"
    WHERE "id" = ${userId}
    FOR UPDATE`;
  return rows[0] ?? null;
}

// Client-access locking contract. Transactions acquire shared
// rows in this order and never invert it:
//   User -> Customer -> ClientRelationship (id ASC) -> ClientChallenge (id ASC)
// Agreement decisions take User -> Customer -> ClientRelationship before the
// ClothingItem row lock and never acquire ClientChallenge; they therefore
// preserve this order and serialize with relationship revocation.
// Invitation acceptance takes User, then Customer, then its bound challenge.
// Returning authentication takes User, the matching ACTIVE relationships, then
// its bound challenge. Relationship revocation locks the affected client User
// row first, then locks the Customer via lockCustomerRow and the relationship
// via lockClientRelationshipRow, updating state to REVOKED without deleting
// rows or sessions; existing CLIENT sessions stay usable for other
// relationships and are denied this one through fresh authorization
// revalidation. When no other eligible ACTIVE relationship remains for the
// revoked relationship's identity binding, revocation locks and supersedes
// only that identity's pending RETURNING_LOGIN challenges; unrelated
// invitation challenges are never touched.
export type LockedClientRelationship = {
  id: string;
  businessId: string;
  customerId: string;
  userId: string;
  invitationId: string;
  verifiedEmailId: string;
  email: string;
  state: "ACTIVE" | "REVOKED";
  authorizedAt: Date;
  revokedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
};

export async function lockActiveClientRelationshipsForUser(
  transaction: Pick<Prisma.TransactionClient, "$queryRaw">,
  subject: { userId: string; email: string; verifiedEmailId: string },
): Promise<LockedClientRelationship[]> {
  return transaction.$queryRaw<LockedClientRelationship[]>`
    SELECT "id", "businessId", "customerId", "userId", "invitationId",
           "verifiedEmailId", "email", "state", "authorizedAt", "revokedAt",
           "createdAt", "updatedAt"
    FROM "ClientRelationship"
    WHERE "userId" = ${subject.userId}
      AND "email" = ${subject.email}
      AND "verifiedEmailId" = ${subject.verifiedEmailId}
      AND "state" = 'ACTIVE'
    ORDER BY "id" ASC
    FOR UPDATE`;
}

export async function lockClientRelationshipRow(
  transaction: Pick<Prisma.TransactionClient, "$queryRaw">,
  relationshipId: string,
): Promise<LockedClientRelationship | null> {
  const rows = await transaction.$queryRaw<LockedClientRelationship[]>`
    SELECT "id", "businessId", "customerId", "userId", "invitationId",
           "verifiedEmailId", "email", "state", "authorizedAt", "revokedAt",
           "createdAt", "updatedAt"
    FROM "ClientRelationship"
    WHERE "id" = ${relationshipId}
    FOR UPDATE`;
  return rows[0] ?? null;
}

export async function lockUserRowByEmail(
  transaction: Pick<Prisma.TransactionClient, "$queryRaw">,
  email: string,
): Promise<LockedUser | null> {
  const rows = await transaction.$queryRaw<LockedUser[]>`
    SELECT "id", "email", "emailVerified"
    FROM "User"
    WHERE "email" = ${email}
    FOR UPDATE`;
  return rows[0] ?? null;
}

export async function lockClientChallengeRow(
  transaction: Pick<Prisma.TransactionClient, "$queryRaw">,
  challengeId: string,
): Promise<LockedClientChallenge | null> {
  const rows = await transaction.$queryRaw<LockedClientChallenge[]>`
    SELECT "id", "purpose", "state", "invitationId", "userId",
           "verifiedEmailId", "email", "codeHash", "attempts", "expiresAt",
           "consumedAt", "supersededAt", "createdAt"
    FROM "ClientChallenge"
    WHERE "id" = ${challengeId}
    FOR UPDATE`;
  return rows[0] ?? null;
}

export async function lockPendingClientChallengesForEmail(
  transaction: Pick<Prisma.TransactionClient, "$queryRaw">,
  email: string,
): Promise<PendingClientChallengeLock[]> {
  return transaction.$queryRaw<PendingClientChallengeLock[]>`
    SELECT "id", "createdAt"
    FROM "ClientChallenge"
    WHERE "email" = ${email} AND "state" = 'PENDING'
    ORDER BY "id" ASC
    FOR UPDATE`;
}

// Locks only the pending returning-login challenges bound to one proven
// identity/verified-email subject. Callers hold the User lock first and use
// this after a relationship revocation removes the last eligible ACTIVE
// relationship; invitation challenges are deliberately excluded.
export async function lockPendingReturningChallengesForSubject(
  transaction: Pick<Prisma.TransactionClient, "$queryRaw">,
  subject: { userId: string; email: string; verifiedEmailId: string },
): Promise<PendingClientChallengeLock[]> {
  return transaction.$queryRaw<PendingClientChallengeLock[]>`
    SELECT "id", "createdAt"
    FROM "ClientChallenge"
    WHERE "purpose" = 'RETURNING_LOGIN'
      AND "state" = 'PENDING'
      AND "userId" = ${subject.userId}
      AND "email" = ${subject.email}
      AND "verifiedEmailId" = ${subject.verifiedEmailId}
    ORDER BY "id" ASC
    FOR UPDATE`;
}
