import type { PrismaClient } from "../../generated/prisma/client.ts";
import { RequestError } from "../../lib/request.ts";
import { requireTailorCapability, type VerifiedSessionInput } from "../auth/identity.ts";
import { customerIdentifier, requireOwnedBusiness } from "../customer/authorization.ts";
import { lockCustomerRow } from "../customer/lock.ts";
import {
  lockClientRelationshipRow,
  lockPendingReturningChallengesForSubject,
  lockUserRow,
} from "./lock.ts";
import { relationshipIdentifier } from "./validation.ts";

export type ClientRelationshipRevocationDatabase = Pick<
  PrismaClient,
  "business" | "clientRelationship" | "clientChallenge" | "$transaction" | "$queryRaw"
>;

// Explicit allowlist of relationship metadata approved for the tailor API.
// Client identity identifiers, emails, invitation references and verification
// evidence are deliberately excluded.
export type RevokedRelationshipMetadata = {
  id: string;
  businessId: string;
  customerId: string;
  state: "ACTIVE" | "REVOKED";
  authorizedAt: Date;
  revokedAt: Date | null;
};

export type RelationshipRevocationOptions = {
  now?: number;
};

function immutableTimestamp(value: Date | string): Date {
  return value instanceof Date ? new Date(value.getTime()) : new Date(value);
}

// Owner-authorized revocation of one exact client relationship. Ownership of
// the exact business and customer record is revalidated inside the transaction
// and the affected client User, owned Customer and exact ClientRelationship
// rows are locked in the documented User -> Customer -> ClientRelationship ->
// ClientChallenge order. Only ACTIVE relationships transition to REVOKED with
// a server-generated timestamp. Historical evidence is never deleted and
// repeated revocation returns the original revocation timestamp with no writes.
export async function revokeClientRelationship(
  database: ClientRelationshipRevocationDatabase,
  session: VerifiedSessionInput,
  customerId: string,
  relationshipId: string,
  options: RelationshipRevocationOptions = {},
): Promise<RevokedRelationshipMetadata> {
  requireTailorCapability(session);
  customerIdentifier(customerId);
  relationshipIdentifier(relationshipId);
  const now = new Date(options.now ?? Date.now());

  return database.$transaction(async (transaction) => {
    // Revalidate current business ownership inside the protected transaction.
    const business = await requireOwnedBusiness(transaction, session);

    // Locate the immutable identity and scope binding before taking locks so
    // the User row can be locked first, matching the documented lock order.
    const candidate = await transaction.clientRelationship.findFirst({
      where: { id: relationshipId },
      select: {
        id: true,
        businessId: true,
        customerId: true,
        userId: true,
      },
    });
    if (
      !candidate ||
      candidate.id !== relationshipId ||
      candidate.businessId !== business.id ||
      candidate.customerId !== customerId
    ) {
      throw new RequestError(404, "Relationship not found.");
    }

    const lockedUser = await lockUserRow(transaction, candidate.userId);
    if (!lockedUser || lockedUser.id !== candidate.userId) {
      throw new RequestError(404, "Relationship not found.");
    }

    await lockCustomerRow(transaction, business.id, customerId);
    const relationship = await lockClientRelationshipRow(transaction, relationshipId);
    if (
      !relationship ||
      relationship.id !== relationshipId ||
      relationship.businessId !== business.id ||
      relationship.customerId !== customerId ||
      relationship.userId !== candidate.userId
    ) {
      throw new RequestError(404, "Relationship not found.");
    }

    // Repeated revocation is idempotent: preserve the original timestamp and
    // perform no writes or challenge side effects.
    if (relationship.state === "REVOKED") {
      return {
        id: relationship.id,
        businessId: relationship.businessId,
        customerId: relationship.customerId,
        state: relationship.state,
        authorizedAt: immutableTimestamp(relationship.authorizedAt),
        revokedAt: relationship.revokedAt
          ? immutableTimestamp(relationship.revokedAt)
          : null,
      };
    }

    const authorizedAt = immutableTimestamp(relationship.authorizedAt);
    // The database requires revokedAt >= authorizedAt. Clamp a lagging server
    // clock to the authorization timestamp without accepting client time.
    const revokedAt = new Date(Math.max(now.getTime(), authorizedAt.getTime()));
    const updated = await transaction.clientRelationship.updateMany({
      where: {
        id: relationshipId,
        businessId: business.id,
        customerId,
        state: "ACTIVE",
      },
      data: { state: "REVOKED", revokedAt, updatedAt: revokedAt },
    });
    if (updated.count !== 1) {
      throw new RequestError(409, "Relationship could not be revoked.");
    }

    // Returning-login eligibility is identity-scoped, not relationship-scoped.
    // Only when no other eligible ACTIVE relationship remains do we supersede
    // that identity's pending returning-login challenges. Unrelated invitation
    // challenges are never touched.
    const remaining = await transaction.clientRelationship.findFirst({
      where: {
        userId: relationship.userId,
        email: relationship.email,
        verifiedEmailId: relationship.verifiedEmailId,
        state: "ACTIVE",
      },
      select: { id: true },
    });
    if (!remaining) {
      const pending = await lockPendingReturningChallengesForSubject(transaction, {
        userId: relationship.userId,
        email: relationship.email,
        verifiedEmailId: relationship.verifiedEmailId,
      });
      if (pending.length) {
        const supersededAt = new Date(
          Math.max(now.getTime(), ...pending.map((row) => row.createdAt.getTime())),
        );
        await transaction.clientChallenge.updateMany({
          where: {
            id: { in: pending.map((row) => row.id) },
            purpose: "RETURNING_LOGIN",
            state: "PENDING",
          },
          data: { state: "SUPERSEDED", supersededAt },
        });
      }
    }

    return {
      id: relationship.id,
      businessId: relationship.businessId,
      customerId: relationship.customerId,
      state: "REVOKED" as const,
      authorizedAt,
      revokedAt,
    };
  });
}
