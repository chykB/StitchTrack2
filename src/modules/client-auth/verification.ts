import type { Prisma } from "../../generated/prisma/client.ts";
import { RequestError } from "../../lib/request.ts";
import { lockCustomerRow } from "../customer/lock.ts";
import { lockClientChallengeRow, lockUserRow } from "./lock.ts";
import { matchesClientChallengeHash } from "./otp.ts";
import {
  CLIENT_CHALLENGE_MAX_ATTEMPTS,
  type ClientChallengePurpose,
} from "./policy.ts";
import { consumeClientChallengeVerificationLimits } from "./rate-limit.ts";
import { clientChallengeVerificationSchema } from "./validation.ts";

export type ClientChallengeVerificationDatabase = Pick<
  Prisma.TransactionClient,
  | "clientInvitation"
  | "clientChallenge"
  | "verifiedEmail"
  | "clientRelationship"
  | "rateLimit"
  | "$queryRaw"
>;

export type VerifiedClientChallenge = {
  id: string;
  purpose: ClientChallengePurpose;
  email: string;
  invitationId: string | null;
  userId: string | null;
  verifiedEmailId: string | null;
  consumedAt: Date;
};

export type ClientChallengeVerificationResult =
  | { verified: true; challenge: VerifiedClientChallenge }
  | { verified: false; reason: "invalid" | "rate_limited" };

export type ClientChallengeVerificationOptions = {
  secret: string;
  expectedPurpose: ClientChallengePurpose;
  ip?: string | null;
  now?: number;
  // Services that consume verification limits before their authorization
  // transaction disable this inner consumption so a request is counted once.
  // Direct callers keep the default transaction-bound behavior.
  consumeVerificationLimits?: boolean;
};

const INVALID = { verified: false, reason: "invalid" } as const;
const RATE_LIMITED = { verified: false, reason: "rate_limited" } as const;

function requireSecret(secret: string) {
  if (!secret) throw new Error("Client challenge secret is required.");
}

function normalized(value: string | null | undefined): string | null {
  return typeof value === "string" ? value.trim().toLowerCase() : null;
}

function bindingOf(row: {
  id: string;
  purpose: ClientChallengePurpose;
  email: string;
  invitationId: string | null;
  userId: string | null;
  verifiedEmailId: string | null;
}) {
  return {
    challengeId: row.id,
    purpose: row.purpose,
    email: row.email,
    invitationId: row.invitationId,
    userId: row.userId,
    verifiedEmailId: row.verifiedEmailId,
  };
}

function challengeUsable(
  row: {
    id: string;
    purpose: ClientChallengePurpose;
    state: "PENDING" | "CONSUMED" | "SUPERSEDED";
    invitationId: string | null;
    userId: string | null;
    verifiedEmailId: string | null;
    email: string;
    attempts: number;
    expiresAt: Date;
  },
  input: {
    challengeId: string;
    purpose: ClientChallengePurpose;
    email: string;
  },
  now: number,
) {
  return (
    row.id === input.challengeId &&
    row.purpose === input.purpose &&
    row.state === "PENDING" &&
    row.email === input.email &&
    Number.isInteger(row.attempts) &&
    row.attempts >= 0 &&
    row.attempts < CLIENT_CHALLENGE_MAX_ATTEMPTS &&
    row.expiresAt.getTime() > now
  );
}

async function failOrConsume(
  transaction: ClientChallengeVerificationDatabase,
  row: {
    id: string;
    purpose: ClientChallengePurpose;
    email: string;
    invitationId: string | null;
    userId: string | null;
    verifiedEmailId: string | null;
    codeHash: string;
    attempts: number;
    createdAt: Date;
  },
  otp: string,
  secret: string,
  now: number,
): Promise<ClientChallengeVerificationResult> {
  const matches = matchesClientChallengeHash(
    bindingOf(row),
    otp,
    secret,
    row.codeHash,
  );
  if (!matches) {
    // Only an incorrect, still-eligible OTP consumes an attempt. Callers must
    // commit this normal result so failed-attempt accounting is durable.
    await transaction.clientChallenge.updateMany({
      where: {
        id: row.id,
        state: "PENDING",
        attempts: { lt: CLIENT_CHALLENGE_MAX_ATTEMPTS },
      },
      data: { attempts: { increment: 1 } },
    });
    return INVALID;
  }

  // Consumption has no attempt increment and stays inside the caller's
  // transaction so future finalization (relationship/session issuance) can
  // commit or roll back atomically with the challenge state.
  const consumedAt = new Date(Math.max(now, row.createdAt.getTime()));
  const consumed = await transaction.clientChallenge.updateMany({
    where: {
      id: row.id,
      state: "PENDING",
      attempts: { lt: CLIENT_CHALLENGE_MAX_ATTEMPTS },
    },
    data: { state: "CONSUMED", consumedAt },
  });
  if (consumed.count !== 1) return INVALID;
  return {
    verified: true,
    challenge: {
      id: row.id,
      purpose: row.purpose,
      email: row.email,
      invitationId: row.invitationId,
      userId: row.userId,
      verifiedEmailId: row.verifiedEmailId,
      consumedAt,
    },
  };
}

// Reusable, transaction-bound verification primitive for future acceptance and
// returning-login finalization tasks. It never creates users, relationships,
// credentials or sessions. The caller owns the transaction and must commit a
// normal invalid/rate-limited result, while a successful consumption stays
// inside the caller's finalization transaction. Callers that consume
// verification limits before their transaction pass consumeVerificationLimits:
// false so each request is counted once durably.
export async function verifyClientChallenge(
  transaction: ClientChallengeVerificationDatabase,
  rawInput: unknown,
  options: ClientChallengeVerificationOptions,
): Promise<ClientChallengeVerificationResult> {
  requireSecret(options.secret);
  const parsed = clientChallengeVerificationSchema.safeParse(rawInput);
  if (!parsed.success) return INVALID;
  const input = parsed.data;
  if (input.purpose !== options.expectedPurpose) return INVALID;

  const now = options.now ?? Date.now();
  if (options.consumeVerificationLimits !== false) {
    if (!await consumeClientChallengeVerificationLimits(
      transaction,
      options.secret,
      input.email,
      options.ip,
      now,
    )) {
      return RATE_LIMITED;
    }
  }

  if (input.purpose === "INVITATION") {
    const target = await transaction.clientInvitation.findUnique({
      where: { id: input.invitationId },
      select: { businessId: true, customerId: true },
    });
    if (!target) return INVALID;

    let customer: { id: string; email: string | null };
    try {
      customer = await lockCustomerRow(transaction, target.businessId, target.customerId);
    } catch (error) {
      if (error instanceof RequestError && error.status === 404) return INVALID;
      throw error;
    }

    const row = await lockClientChallengeRow(transaction, input.challengeId);
    if (!row) return INVALID;
    if (
      !challengeUsable(row, input, now) ||
      row.purpose !== "INVITATION" ||
      row.invitationId !== input.invitationId ||
      row.userId !== null ||
      row.verifiedEmailId !== null
    ) {
      return INVALID;
    }

    const invitation = await transaction.clientInvitation.findUnique({
      where: { id: row.invitationId },
      select: {
        id: true,
        businessId: true,
        customerId: true,
        email: true,
        state: true,
        expiresAt: true,
      },
    });
    const active = await transaction.clientRelationship.findFirst({
      where: {
        businessId: target.businessId,
        customerId: target.customerId,
        state: "ACTIVE",
      },
      select: { id: true },
    });
    if (
      !invitation ||
      invitation.state !== "PENDING" ||
      invitation.email !== input.email ||
      invitation.businessId !== target.businessId ||
      invitation.customerId !== target.customerId ||
      invitation.expiresAt.getTime() <= now ||
      normalized(customer.email) !== input.email ||
      active
    ) {
      return INVALID;
    }

    return failOrConsume(transaction, row, input.otp, options.secret, now);
  }

  const user = await lockUserRow(transaction, input.userId);
  if (!user) return INVALID;
  const row = await lockClientChallengeRow(transaction, input.challengeId);
  if (!row) return INVALID;
  if (
    !challengeUsable(row, input, now) ||
    row.purpose !== "RETURNING_LOGIN" ||
    row.invitationId !== null ||
    row.userId !== input.userId ||
    row.verifiedEmailId !== input.verifiedEmailId ||
    user.id !== input.userId ||
    user.email !== input.email ||
    user.emailVerified !== true
  ) {
    return INVALID;
  }

  const verified = await transaction.verifiedEmail.findFirst({
    where: { id: input.verifiedEmailId },
    select: { id: true, userId: true, email: true },
  });
  const active = await transaction.clientRelationship.findFirst({
    where: {
      userId: user.id,
      email: input.email,
      verifiedEmailId: input.verifiedEmailId,
      state: "ACTIVE",
    },
    select: { id: true },
  });
  if (
    !verified ||
    verified.id !== input.verifiedEmailId ||
    verified.userId !== user.id ||
    verified.email !== input.email ||
    !active
  ) {
    return INVALID;
  }

  return failOrConsume(transaction, row, input.otp, options.secret, now);
}
