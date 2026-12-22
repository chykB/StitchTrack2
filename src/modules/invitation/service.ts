import type { ClientInvitation, Prisma, PrismaClient } from "../../generated/prisma/client.ts";
import { RequestError } from "../../lib/request.ts";
import { requireTailorCapability, type VerifiedSessionInput } from "../auth/identity.ts";
import { customerIdentifier, requireOwnedBusiness } from "../customer/authorization.ts";
import { lockCustomerRow } from "../customer/lock.ts";
import { cancelPendingInvitation } from "./lifecycle.ts";
import { INVITATION_HISTORY_LIMIT, INVITATION_LIFETIME_MS } from "./policy.ts";
import { createInvitationToken, hashInvitationToken } from "./token.ts";
import { invitationIdentifier, requireCustomerEmail } from "./validation.ts";

type Database = Pick<
  PrismaClient,
  "business" | "customer" | "clientInvitation" | "clientChallenge" | "clientRelationship" | "$transaction"
>;

// Internal lifecycle record. It may carry token hashes and acceptor evidence,
// so it must never be returned from a public API response or history listing.
export type InvitationRecord = ClientInvitation;

// Explicit allowlist of invitation metadata required by the tailor interface.
// Token hashes, plaintext tokens, SMTP evidence and acceptor identifiers are
// deliberately excluded, so a Prisma select can never leak them by default.
export const INVITATION_METADATA_SELECT = {
  id: true,
  email: true,
  state: true,
  deliveryState: true,
  expiresAt: true,
  createdAt: true,
  deliveryAttemptedAt: true,
  acceptedAt: true,
  cancelledAt: true,
} as const satisfies Prisma.ClientInvitationSelect;

export type InvitationMetadata = Pick<
  ClientInvitation,
  keyof typeof INVITATION_METADATA_SELECT
>;

// Only invitation metadata needed by the tailor interface. The token hash,
// plaintext token, acceptor identity and verified-email identifiers are never
// exposed.
export type InvitationSummary = {
  id: string;
  email: string;
  state: "PENDING" | "ACCEPTED" | "CANCELLED";
  deliveryState: "PENDING" | "SENT" | "FAILED" | "UNCERTAIN";
  expiresAt: string;
  createdAt: string;
  deliveryAttemptedAt: string | null;
  acceptedAt: string | null;
  cancelledAt: string | null;
};

export type IssuedInvitation = {
  invitation: InvitationRecord;
  token: string;
  businessName: string;
};

export function invitationSummary(invitation: InvitationMetadata): InvitationSummary {
  return {
    id: invitation.id,
    email: invitation.email,
    state: invitation.state,
    deliveryState: invitation.deliveryState,
    expiresAt: invitation.expiresAt.toISOString(),
    createdAt: invitation.createdAt.toISOString(),
    deliveryAttemptedAt: invitation.deliveryAttemptedAt?.toISOString() ?? null,
    acceptedAt: invitation.acceptedAt?.toISOString() ?? null,
    cancelledAt: invitation.cancelledAt?.toISOString() ?? null,
  };
}

function hasCode(error: unknown, code: string) {
  return error !== null && typeof error === "object" && "code" in error && error.code === code;
}

function pickInvitationMetadata(invitation: InvitationRecord): InvitationMetadata {
  return {
    id: invitation.id,
    email: invitation.email,
    state: invitation.state,
    deliveryState: invitation.deliveryState,
    expiresAt: invitation.expiresAt,
    createdAt: invitation.createdAt,
    deliveryAttemptedAt: invitation.deliveryAttemptedAt,
    acceptedAt: invitation.acceptedAt,
    cancelledAt: invitation.cancelledAt,
  };
}

// Ownership is deliberately revalidated inside the protected transaction. A
// business has one immutable owner in V1, but reading it here keeps the check
// within the same transaction boundary as the customer lock and lifecycle read.
async function ownedBusiness(
  transaction: Pick<Prisma.TransactionClient, "business">,
  ownerId: string,
) {
  const business = await transaction.business.findUnique({ where: { ownerId } });
  if (!business) throw new RequestError(409, "Set up your business before managing customers.");
  return business;
}

async function prepareInvitation(
  transaction: Prisma.TransactionClient,
  ownerId: string,
  customerId: string,
  replacePending: boolean,
): Promise<IssuedInvitation> {
  const business = await ownedBusiness(transaction, ownerId);
  // The customer row lock serializes every invitation lifecycle operation and
  // customer email correction for this customer. Ownership, current email and
  // active relationship state are re-read after the lock is held.
  const customer = await lockCustomerRow(transaction, business.id, customerId);
  const email = requireCustomerEmail(customer.email);

  const active = await transaction.clientRelationship.findFirst({
    where: { businessId: business.id, customerId, state: "ACTIVE" },
    select: { id: true },
  });
  if (active) {
    throw new RequestError(409, "This customer already has an active client relationship.");
  }

  const now = new Date();
  const pending = await transaction.clientInvitation.findFirst({
    where: { businessId: business.id, customerId, state: "PENDING" },
  });
  if (pending) {
    // An unexpired pending invitation blocks plain issuance. Reissue explicitly
    // replaces it; an expired pending invitation is never reusable, so both
    // paths cancel it before a replacement is created.
    if (!replacePending && pending.expiresAt.getTime() > now.getTime()) {
      throw new RequestError(409, "An invitation is already pending for this customer. Reissue or cancel it first.");
    }
    await cancelPendingInvitation(transaction, pending, now);
  }

  const token = createInvitationToken();
  const createdAt = new Date();
  const expiresAt = new Date(createdAt.getTime() + INVITATION_LIFETIME_MS);
  let invitation: InvitationRecord;
  try {
    invitation = await transaction.clientInvitation.create({
      data: {
        businessId: business.id,
        customerId,
        email,
        tokenHash: hashInvitationToken(token),
        state: "PENDING",
        deliveryState: "PENDING",
        createdAt,
        expiresAt,
      },
    });
  } catch (error) {
    // The partial unique index is the final guard even if the row lock is lost.
    if (hasCode(error, "P2002")) {
      throw new RequestError(409, "An invitation is already pending for this customer. Reissue or cancel it first.");
    }
    throw error;
  }

  return { invitation, token, businessName: business.name };
}

async function issue(
  database: Database,
  session: VerifiedSessionInput,
  customerId: string,
  replacePending: boolean,
): Promise<IssuedInvitation> {
  const ownerId = requireTailorCapability(session);
  customerIdentifier(customerId);
  return database.$transaction((transaction) =>
    prepareInvitation(transaction, ownerId, customerId, replacePending),
  );
}

export function issueInvitation(database: Database, session: VerifiedSessionInput, customerId: string) {
  return issue(database, session, customerId, false);
}

export function reissueInvitation(database: Database, session: VerifiedSessionInput, customerId: string) {
  return issue(database, session, customerId, true);
}

export async function cancelInvitation(
  database: Database,
  session: VerifiedSessionInput,
  customerId: string,
  invitationId: string,
): Promise<InvitationMetadata> {
  const ownerId = requireTailorCapability(session);
  customerIdentifier(customerId);
  invitationIdentifier(invitationId);

  return database.$transaction(async (transaction) => {
    // Use the same customer-row lock as issuance, reissue and email correction
    // before reading the invitation again.
    const business = await ownedBusiness(transaction, ownerId);
    await lockCustomerRow(transaction, business.id, customerId);

    const invitation = await transaction.clientInvitation.findFirst({
      where: { id: invitationId, customerId, businessId: business.id },
    });
    if (!invitation) throw new RequestError(404, "Invitation not found.");
    if (invitation.state !== "PENDING") {
      throw new RequestError(409, "Only pending invitations can be cancelled.");
    }
    const cancelled = await cancelPendingInvitation(transaction, invitation, new Date());
    return pickInvitationMetadata(cancelled);
  });
}

export async function listInvitations(
  database: Database,
  session: VerifiedSessionInput,
  customerId: string,
): Promise<InvitationMetadata[]> {
  const business = await requireOwnedBusiness(database, session);
  customerIdentifier(customerId);
  const customer = await database.customer.findFirst({
    where: { id: customerId, businessId: business.id },
    select: { id: true },
  });
  if (!customer) throw new RequestError(404, "Customer not found.");

  return database.clientInvitation.findMany({
    where: { businessId: business.id, customerId },
    select: INVITATION_METADATA_SELECT,
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: INVITATION_HISTORY_LIMIT,
  });
}
