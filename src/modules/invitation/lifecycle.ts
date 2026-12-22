import type { Prisma } from "../../generated/prisma/client.ts";

type Transaction = Pick<Prisma.TransactionClient, "clientInvitation" | "clientChallenge" | "$queryRaw">;

type PendingInvitation = { id: string; createdAt: Date };
type PendingChallenge = { id: string; createdAt: Date };

function timestamp(now: Date, createdAt: Date) {
  return now.getTime() < createdAt.getTime() ? createdAt : now;
}

export async function supersedePendingChallenges(
  transaction: Pick<Transaction, "clientChallenge" | "$queryRaw">,
  invitationId: string,
  now: Date,
) {
  // Callers hold the customer row lock first. Lock matching pending challenges
  // in a deterministic id order before updating them, so reissue/cancel/email
  // correction and challenge verification cannot deadlock or miss a row.
  const pending = await transaction.$queryRaw<PendingChallenge[]>`
    SELECT "id", "createdAt"
    FROM "ClientChallenge"
    WHERE "invitationId" = ${invitationId} AND "state" = 'PENDING'
    ORDER BY "id" ASC
    FOR UPDATE`;
  if (!pending.length) return { count: 0 };
  const supersededAt = new Date(
    Math.max(now.getTime(), ...pending.map((challenge) => challenge.createdAt.getTime())),
  );
  return transaction.clientChallenge.updateMany({
    where: { id: { in: pending.map((challenge) => challenge.id) }, state: "PENDING" },
    data: { state: "SUPERSEDED", supersededAt },
  });
}

// Cancels one pending invitation and invalidates its pending invitation
// challenges in the same caller-owned transaction. Historical rows remain.
export async function cancelPendingInvitation(
  transaction: Transaction,
  invitation: PendingInvitation,
  now: Date,
) {
  const cancelledAt = timestamp(now, invitation.createdAt);
  await supersedePendingChallenges(transaction, invitation.id, cancelledAt);
  return transaction.clientInvitation.update({
    where: { id: invitation.id },
    data: { state: "CANCELLED", cancelledAt },
  });
}

// Cancels at most one current pending invitation for the customer (the partial
// unique index permits one) and supersedes its pending challenges atomically.
export async function cancelPendingInvitationsForCustomer(
  transaction: Transaction,
  customerId: string,
  now: Date,
) {
  const pending = await transaction.clientInvitation.findMany({
    where: { customerId, state: "PENDING" },
    select: { id: true, createdAt: true },
  });
  for (const invitation of pending) {
    await cancelPendingInvitation(transaction, invitation, now);
  }
  return pending.length;
}
