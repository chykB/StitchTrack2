import type { Prisma, PrismaClient } from "../../generated/prisma/client.ts";
import { randomUUID } from "node:crypto";
import { RequestError } from "../../lib/request.ts";
import { lockCustomerRow } from "../customer/lock.ts";
import { hashInvitationToken } from "../invitation/token.ts";
import {
  lockActiveClientRelationshipsForUser,
  lockPendingClientChallengesForEmail,
  lockUserRow,
  lockUserRowByEmail,
} from "./lock.ts";
import {
  createClientChallengeHash,
  createClientChallengeId,
  createClientOtp,
  type ClientOtpNumberSource,
} from "./otp.ts";
import {
  CLIENT_CHALLENGE_LIFETIME_MS,
  type ClientChallengePurpose,
} from "./policy.ts";
import {
  consumeClientChallengeIssueLimits,
  consumeClientChallengeVerificationLimits,
} from "./rate-limit.ts";
import { createClientSession, type ClientSession } from "./session.ts";
import { CLIENT_TERMS_VERSION } from "./terms.ts";
import {
  parseClientInvitationAcceptance,
  parseInvitationChallengeIssue,
  parseReturningClientAuthentication,
  parseReturningLoginChallengeIssue,
} from "./validation.ts";
import { verifyClientChallenge } from "./verification.ts";

export type ClientAuthDatabase = Pick<
  PrismaClient,
  | "user"
  | "verifiedEmail"
  | "clientInvitation"
  | "clientChallenge"
  | "clientRelationship"
  | "clientTermsAcceptance"
  | "session"
  | "rateLimit"
  | "$transaction"
  | "$queryRaw"
>;

type Transaction = Pick<
  Prisma.TransactionClient,
  | "user"
  | "verifiedEmail"
  | "clientInvitation"
  | "clientChallenge"
  | "clientRelationship"
  | "clientTermsAcceptance"
  | "session"
  | "$queryRaw"
>;

export type ClientChallengeMetadata = {
  id: string;
  purpose: ClientChallengePurpose;
  email: string;
  createdAt: Date;
  expiresAt: Date;
  invitationId: string | null;
  userId: string | null;
  verifiedEmailId: string | null;
};

export type ClientChallengeIssuanceResult =
  | { issued: true; challenge: ClientChallengeMetadata; otp: string }
  | { issued: false; reason: "ineligible" | "conflict" };

export type ClientChallengeIssuanceOptions = {
  secret: string;
  ip?: string | null;
  now?: number;
  otpSource?: ClientOtpNumberSource;
};

const INELIGIBLE = { issued: false, reason: "ineligible" } as const;
const CONFLICT = { issued: false, reason: "conflict" } as const;

function hasCode(error: unknown, code: string) {
  return error !== null && typeof error === "object" && "code" in error && error.code === code;
}

function normalized(value: string | null | undefined): string | null {
  return typeof value === "string" ? value.trim().toLowerCase() : null;
}

function metadata(
  challenge: {
    id: string;
    purpose: ClientChallengePurpose;
    email: string;
    createdAt: Date;
    expiresAt: Date;
    invitationId: string | null;
    userId: string | null;
    verifiedEmailId: string | null;
  },
): ClientChallengeMetadata {
  return {
    id: challenge.id,
    purpose: challenge.purpose,
    email: challenge.email,
    createdAt: challenge.createdAt,
    expiresAt: challenge.expiresAt,
    invitationId: challenge.invitationId,
    userId: challenge.userId,
    verifiedEmailId: challenge.verifiedEmailId,
  };
}

async function supersedePendingChallengesForEmail(
  transaction: Transaction,
  email: string,
  now: number,
) {
  const pending = await lockPendingClientChallengesForEmail(transaction, email);
  if (!pending.length) return 0;
  const supersededAt = new Date(
    Math.max(now, ...pending.map((challenge) => challenge.createdAt.getTime())),
  );
  const updated = await transaction.clientChallenge.updateMany({
    where: { id: { in: pending.map((challenge) => challenge.id) }, state: "PENDING" },
    data: { state: "SUPERSEDED", supersededAt },
  });
  return updated.count;
}

function requireSecret(secret: string) {
  if (!secret) throw new Error("Client challenge secret is required.");
}

export async function issueInvitationChallenge(
  database: ClientAuthDatabase,
  rawInput: unknown,
  options: ClientChallengeIssuanceOptions,
): Promise<ClientChallengeIssuanceResult> {
  requireSecret(options.secret);
  const input = parseInvitationChallengeIssue(rawInput);
  const now = options.now ?? Date.now();
  if (!await consumeClientChallengeIssueLimits(database, options.secret, input.email, options.ip, now)) {
    throw new RequestError(429, "Please wait before trying again.");
  }

  const tokenHash = hashInvitationToken(input.invitationToken);
  try {
    return await database.$transaction(async (transaction) => {
      const invitation = await transaction.clientInvitation.findUnique({
        where: { tokenHash },
        select: {
          id: true,
          businessId: true,
          customerId: true,
          email: true,
          state: true,
          expiresAt: true,
        },
      });
      if (!invitation) return INELIGIBLE;

      // Reuse the customer row lock shared by invitation lifecycle and email
      // correction. Both the customer and invitation are re-read under it.
      const customer = await lockCustomerRow(transaction, invitation.businessId, invitation.customerId);
      const current = await transaction.clientInvitation.findUnique({
        where: { id: invitation.id },
        select: {
          id: true,
          businessId: true,
          customerId: true,
          email: true,
          state: true,
          expiresAt: true,
        },
      });
      if (
        !current ||
        current.businessId !== invitation.businessId ||
        current.customerId !== invitation.customerId ||
        current.state !== "PENDING" ||
        current.email !== input.email ||
        normalized(customer.email) !== input.email ||
        current.expiresAt.getTime() <= now
      ) {
        return INELIGIBLE;
      }

      const active = await transaction.clientRelationship.findFirst({
        where: {
          businessId: current.businessId,
          customerId: current.customerId,
          state: "ACTIVE",
        },
        select: { id: true },
      });
      if (active) return INELIGIBLE;

      const otp = createClientOtp(options.otpSource);
      await supersedePendingChallengesForEmail(transaction, input.email, now);
      const challengeId = createClientChallengeId();
      const binding = {
        challengeId,
        purpose: "INVITATION" as const,
        email: input.email,
        invitationId: current.id,
        userId: null,
        verifiedEmailId: null,
      };
      const createdAt = new Date(now);
      const expiresAt = new Date(now + CLIENT_CHALLENGE_LIFETIME_MS);
      const challenge = await transaction.clientChallenge.create({
        data: {
          id: challengeId,
          purpose: binding.purpose,
          state: "PENDING",
          invitationId: binding.invitationId,
          userId: null,
          verifiedEmailId: null,
          email: binding.email,
          codeHash: createClientChallengeHash(binding, otp, options.secret),
          attempts: 0,
          createdAt,
          expiresAt,
        },
      });
      return { issued: true, challenge: metadata(challenge), otp };
    });
  } catch (error) {
    // The partial unique index is the final guard. Catch outside the
    // transaction so its rollback preserves any pre-existing pending challenge.
    if (hasCode(error, "P2002")) return CONFLICT;
    throw error;
  }
}

export type AcceptedClientSession = ClientSession;

export type AcceptedClientUser = {
  id: string;
  name: string;
  email: string;
  emailVerified: boolean;
  image: string | null;
  createdAt: Date;
  updatedAt: Date;
};

export type ClientInvitationAcceptanceResult =
  | {
      accepted: true;
      user: AcceptedClientUser;
      session: AcceptedClientSession;
    }
  | {
      accepted: false;
      reason: "invalid" | "rate_limited" | "unverified_identity" | "conflict";
    };

export type ClientInvitationAcceptanceOptions = {
  secret: string;
  ip?: string | null;
  userAgent?: string | null;
  now?: number;
};

type StoredAcceptedUser = {
  id: string;
  name: string;
  email: string;
  emailVerified: boolean;
  image: string | null;
  createdAt: Date;
  updatedAt: Date;
};

type AcceptanceAbortReason = "invalid" | "unverified_identity" | "conflict";

class AcceptanceAbort extends Error {
  readonly reason: AcceptanceAbortReason;

  constructor(reason: AcceptanceAbortReason) {
    super("Client invitation acceptance aborted.");
    this.reason = reason;
  }
}

function isWriteConflict(error: unknown): boolean {
  if (hasCode(error, "P2002") || hasCode(error, "P2034")) return true;
  if (error !== null && typeof error === "object") {
    if ("code" in error && (error.code === "40P01" || error.code === "40001")) {
      return true;
    }
    if ("cause" in error && isWriteConflict(error.cause)) return true;
  }
  return false;
}

function acceptedUserFromStored(row: StoredAcceptedUser): AcceptedClientUser {
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    emailVerified: row.emailVerified === true,
    image: row.image ?? null,
    createdAt: new Date(row.createdAt),
    updatedAt: new Date(row.updatedAt),
  };
}

function normalizedCustomerEmail(value: string | null): string | null {
  return typeof value === "string" ? value.trim().toLowerCase() : null;
}

// Accepting an invitation is one controlled transaction: OTP consumption,
// identity creation/reuse, immutable VerifiedEmail evidence, conditional
// invitation acceptance, the separately authorized relationship, current
// client Terms evidence and the CLIENT session all commit together.
// Verification limits are consumed durably before the transaction and the
// verification primitive runs without re-consuming them. Normal verification
// failures (invalid/rate-limited) return with attempt and rate-limit accounting
// committed. A successful verification followed by any eligibility/identity/
// conflict failure aborts so no challenge consumption, relationship or session
// is partially persisted; the pre-consumed verification limits remain durable.
export async function acceptClientInvitation(
  database: ClientAuthDatabase,
  rawInput: unknown,
  options: ClientInvitationAcceptanceOptions,
): Promise<ClientInvitationAcceptanceResult> {
  requireSecret(options.secret);
  const input = parseClientInvitationAcceptance(rawInput);
  const now = options.now ?? Date.now();
  if (!await consumeClientChallengeVerificationLimits(
    database,
    options.secret,
    input.email,
    options.ip,
    now,
  )) {
    return { accepted: false, reason: "rate_limited" };
  }
  const tokenHash = hashInvitationToken(input.invitationToken);

  try {
    return await database.$transaction(
      async (transaction): Promise<ClientInvitationAcceptanceResult> => {
        // Resolve the token reference without trusting it; verification
        // revalidates invitation state, customer scope and email under locks.
        const tokenCandidate = await transaction.clientInvitation.findUnique({
          where: { tokenHash },
          select: { id: true },
        });

        // Lock an existing identity first when present. This matches the
        // returning-login lock order and serializes concurrent client
        // acceptances for the same verified email before customer/challenge locks.
        const existingUser = await lockUserRowByEmail(transaction, input.email);

        const verification = await verifyClientChallenge(
          transaction,
          {
            challengeId: input.challengeId,
            purpose: "INVITATION",
            email: input.email,
            otp: input.otp,
            // A missing token still consumes verification rate limits, but a
            // synthetic identifier guarantees no unrelated invitation challenge
            // can be touched or consumed.
            invitationId: tokenCandidate?.id ?? `missing-${randomUUID()}`,
          },
          {
            secret: options.secret,
            expectedPurpose: "INVITATION",
            ip: options.ip,
            now,
            consumeVerificationLimits: false,
          },
        );
        if (!verification.verified) {
          return { accepted: false, reason: verification.reason };
        }
        if (
          !tokenCandidate ||
          verification.challenge.invitationId !== tokenCandidate.id
        ) {
          throw new AcceptanceAbort("invalid");
        }

        const invitation = await transaction.clientInvitation.findUnique({
          where: { id: tokenCandidate.id },
          select: {
            id: true,
            businessId: true,
            customerId: true,
            email: true,
            state: true,
            expiresAt: true,
            createdAt: true,
            acceptedAt: true,
            acceptedByUserId: true,
            acceptedEmailId: true,
          },
        });
        if (
          !invitation ||
          invitation.state !== "PENDING" ||
          invitation.email !== input.email ||
          invitation.acceptedAt !== null ||
          invitation.acceptedByUserId !== null ||
          invitation.acceptedEmailId !== null
        ) {
          throw new AcceptanceAbort("invalid");
        }

        // Revalidate the customer ownership scope and current email under the
        // same customer lock used by issuance, cancellation, reissue and email
        // correction. Verification already checked these before consuming.
        let customer: { id: string; email: string | null };
        try {
          customer = await lockCustomerRow(
            transaction,
            invitation.businessId,
            invitation.customerId,
          );
        } catch (error) {
          if (error instanceof RequestError && error.status === 404) {
            throw new AcceptanceAbort("invalid");
          }
          throw error;
        }
        if (normalizedCustomerEmail(customer.email) !== input.email) {
          throw new AcceptanceAbort("invalid");
        }
        const activeRelationship = await transaction.clientRelationship.findFirst({
          where: {
            businessId: invitation.businessId,
            customerId: invitation.customerId,
            state: "ACTIVE",
          },
          select: { id: true },
        });
        if (activeRelationship) throw new AcceptanceAbort("invalid");

        const acceptedAt = new Date(
          Math.max(now, invitation.createdAt.getTime()),
        );
        if (
          acceptedAt.getTime() < invitation.createdAt.getTime() ||
          acceptedAt.getTime() >= invitation.expiresAt.getTime()
        ) {
          throw new AcceptanceAbort("invalid");
        }

        let userId: string;
        let user: AcceptedClientUser;

        if (existingUser) {
          if (existingUser.email !== input.email) {
            throw new AcceptanceAbort("invalid");
          }
          if (existingUser.emailVerified !== true) {
            throw new AcceptanceAbort("unverified_identity");
          }
          const stored = await transaction.user.findUnique({
            where: { id: existingUser.id },
            select: {
              id: true,
              name: true,
              email: true,
              emailVerified: true,
              image: true,
              createdAt: true,
              updatedAt: true,
            },
          });
          if (
            !stored ||
            stored.id !== existingUser.id ||
            stored.email !== input.email
          ) {
            throw new AcceptanceAbort("conflict");
          }
          if (stored.emailVerified !== true) {
            throw new AcceptanceAbort("unverified_identity");
          }
          userId = stored.id;
          user = acceptedUserFromStored(stored);
        } else {
          // Create a verified client identity only after successful OTP
          // verification. ON CONFLICT keeps a concurrent registration or
          // client-identity insert from aborting this transaction; the
          // conflicting row is then re-read under a lock and must be verified.
          const newUserId = randomUUID();
          const inserted = await transaction.$queryRaw<StoredAcceptedUser[]>`
            INSERT INTO "User" ("id", "name", "email", "emailVerified",
              "termsVersion", "termsAcceptedAt", "image", "createdAt", "updatedAt")
            VALUES (${newUserId}, ${input.email}, ${input.email}, true,
              NULL, NULL, NULL, ${acceptedAt}, ${acceptedAt})
            ON CONFLICT ("email") DO NOTHING
            RETURNING "id", "name", "email", "emailVerified", "image",
              "createdAt", "updatedAt"`;
          const insertedUser = inserted[0];
          if (insertedUser) {
            if (
              insertedUser.email !== input.email ||
              insertedUser.emailVerified !== true
            ) {
              throw new AcceptanceAbort("conflict");
            }
            userId = insertedUser.id;
            user = acceptedUserFromStored(insertedUser);
          } else {
            const conflicted = await lockUserRowByEmail(transaction, input.email);
            if (!conflicted || conflicted.email !== input.email) {
              throw new AcceptanceAbort("conflict");
            }
            if (conflicted.emailVerified !== true) {
              throw new AcceptanceAbort("unverified_identity");
            }
            const stored = await transaction.user.findUnique({
              where: { id: conflicted.id },
              select: {
                id: true,
                name: true,
                email: true,
                emailVerified: true,
                image: true,
                createdAt: true,
                updatedAt: true,
              },
            });
            if (
              !stored ||
              stored.id !== conflicted.id ||
              stored.email !== input.email
            ) {
              throw new AcceptanceAbort("conflict");
            }
            if (stored.emailVerified !== true) {
              throw new AcceptanceAbort("unverified_identity");
            }
            userId = stored.id;
            user = acceptedUserFromStored(stored);
          }
        }

        // Reuse immutable verified-email evidence or append the snapshot for
        // this proven identity/email pair. Historical rows are never updated.
        const existingVerified = await transaction.verifiedEmail.findFirst({
          where: { userId, email: input.email },
          select: { id: true, userId: true, email: true },
        });
        let verifiedEmailId: string;
        if (existingVerified) {
          if (
            existingVerified.userId !== userId ||
            existingVerified.email !== input.email
          ) {
            throw new AcceptanceAbort("conflict");
          }
          verifiedEmailId = existingVerified.id;
        } else {
          verifiedEmailId = randomUUID();
          await transaction.verifiedEmail.create({
            data: {
              id: verifiedEmailId,
              userId,
              email: input.email,
              verifiedAt: acceptedAt,
            },
          });
        }

        // Explicit current-version client Terms evidence is immutable history.
        // Reuse an existing acceptance for this version; never overwrite it.
        const existingTerms = await transaction.clientTermsAcceptance.findFirst({
          where: { userId, termsVersion: CLIENT_TERMS_VERSION },
          select: { id: true, userId: true, termsVersion: true },
        });
        if (existingTerms) {
          if (
            existingTerms.userId !== userId ||
            existingTerms.termsVersion !== CLIENT_TERMS_VERSION
          ) {
            throw new AcceptanceAbort("conflict");
          }
        } else {
          await transaction.clientTermsAcceptance.create({
            data: {
              id: randomUUID(),
              userId,
              termsVersion: CLIENT_TERMS_VERSION,
              acceptedAt,
            },
          });
        }

        // Conditional state transition is the final single-use guard even
        // though the customer and invitation locks are already held.
        const acceptedInvitation = await transaction.clientInvitation.updateMany({
          where: {
            id: invitation.id,
            businessId: invitation.businessId,
            customerId: invitation.customerId,
            email: input.email,
            state: "PENDING",
            expiresAt: { gt: acceptedAt },
          },
          data: {
            state: "ACCEPTED",
            acceptedAt,
            acceptedByUserId: userId,
            acceptedEmailId: verifiedEmailId,
            updatedAt: acceptedAt,
          },
        });
        if (acceptedInvitation.count !== 1) {
          throw new AcceptanceAbort("conflict");
        }

        await transaction.clientRelationship.create({
          data: {
            id: randomUUID(),
            businessId: invitation.businessId,
            customerId: invitation.customerId,
            userId,
            invitationId: invitation.id,
            verifiedEmailId,
            email: input.email,
            state: "ACTIVE",
            authorizedAt: acceptedAt,
            revokedAt: null,
            createdAt: acceptedAt,
            updatedAt: acceptedAt,
          },
        });

        // Direct session writes must preserve the same invariants as the
        // Better Auth session hook: verified identity, fixed seven-day absolute
        // lifetime without refresh, and server-owned CLIENT capability only
        // after the explicit client Terms acceptance above.
        const session = await createClientSession(transaction, {
          userId,
          now: acceptedAt,
          ip: options.ip,
          userAgent: options.userAgent,
        });

        return { accepted: true, user, session };
      },
    );
  } catch (error) {
    if (error instanceof AcceptanceAbort) {
      return { accepted: false, reason: error.reason };
    }
    if (isWriteConflict(error)) {
      return { accepted: false, reason: "conflict" };
    }
    throw error;
  }
}

export async function issueReturningLoginChallenge(
  database: ClientAuthDatabase,
  rawInput: unknown,
  options: ClientChallengeIssuanceOptions,
): Promise<ClientChallengeIssuanceResult> {
  requireSecret(options.secret);
  const input = parseReturningLoginChallengeIssue(rawInput);
  const now = options.now ?? Date.now();
  if (!await consumeClientChallengeIssueLimits(database, options.secret, input.email, options.ip, now)) {
    throw new RequestError(429, "Please wait before trying again.");
  }

  try {
    return await database.$transaction(async (transaction) => {
      const found = await transaction.user.findUnique({
        where: { email: input.email },
        select: { id: true },
      });
      if (!found) return INELIGIBLE;

      // Lock the identity row before challenge rows, matching returning-login
      // verification. Historical VerifiedEmail rows never independently authorize.
      const user = await lockUserRow(transaction, found.id);
      if (!user || user.id !== found.id || user.email !== input.email || user.emailVerified !== true) {
        return INELIGIBLE;
      }

      const verified = await transaction.verifiedEmail.findFirst({
        where: { userId: user.id, email: input.email },
        select: { id: true, userId: true, email: true },
      });
      if (!verified || verified.userId !== user.id || verified.email !== input.email) {
        return INELIGIBLE;
      }

      const active = await transaction.clientRelationship.findFirst({
        where: {
          userId: user.id,
          email: input.email,
          verifiedEmailId: verified.id,
          state: "ACTIVE",
        },
        select: { id: true },
      });
      if (!active) return INELIGIBLE;

      const otp = createClientOtp(options.otpSource);
      await supersedePendingChallengesForEmail(transaction, input.email, now);
      const challengeId = createClientChallengeId();
      const binding = {
        challengeId,
        purpose: "RETURNING_LOGIN" as const,
        email: input.email,
        invitationId: null,
        userId: user.id,
        verifiedEmailId: verified.id,
      };
      const createdAt = new Date(now);
      const expiresAt = new Date(now + CLIENT_CHALLENGE_LIFETIME_MS);
      const challenge = await transaction.clientChallenge.create({
        data: {
          id: challengeId,
          purpose: binding.purpose,
          state: "PENDING",
          invitationId: null,
          userId: binding.userId,
          verifiedEmailId: binding.verifiedEmailId,
          email: binding.email,
          codeHash: createClientChallengeHash(binding, otp, options.secret),
          attempts: 0,
          createdAt,
          expiresAt,
        },
      });
      return { issued: true, challenge: metadata(challenge), otp };
    });
  } catch (error) {
    if (hasCode(error, "P2002")) return CONFLICT;
    throw error;
  }
}

export type ReturningClientAuthenticationResult =
  | {
      authenticated: true;
      user: AcceptedClientUser;
      session: AcceptedClientSession;
    }
  | {
      authenticated: false;
      reason: "invalid" | "rate_limited" | "conflict";
    };

export type ReturningClientAuthenticationOptions = {
  secret: string;
  ip?: string | null;
  userAgent?: string | null;
  now?: number;
};

type ReturningAuthenticationAbortReason = "invalid" | "conflict";

class ReturningAuthenticationAbort extends Error {
  readonly reason: ReturningAuthenticationAbortReason;

  constructor(reason: ReturningAuthenticationAbortReason) {
    super("Returning client authentication aborted.");
    this.reason = reason;
  }
}

// Returning-client authentication is one controlled transaction: OTP
// verification/consumption, current identity and active relationship
// revalidation, and CLIENT session creation commit together. It creates no
// users, credentials, enrollments, relationships or Terms evidence.
// Verification limits are consumed durably before this transaction, so
// post-verification authorization/session failures roll back challenge
// consumption while rate-limit accounting stays committed.
export async function authenticateReturningClient(
  database: ClientAuthDatabase,
  rawInput: unknown,
  options: ReturningClientAuthenticationOptions,
): Promise<ReturningClientAuthenticationResult> {
  requireSecret(options.secret);
  const input = parseReturningClientAuthentication(rawInput);
  const now = options.now ?? Date.now();
  if (!await consumeClientChallengeVerificationLimits(
    database,
    options.secret,
    input.email,
    options.ip,
    now,
  )) {
    return { authenticated: false, reason: "rate_limited" };
  }

  try {
    return await database.$transaction(
      async (transaction): Promise<ReturningClientAuthenticationResult> => {
        // Lock the current identity first, then matching active relationships
        // in id order, before locking the bound challenge. This follows the
        // client-access lock order without taking a Customer lock.
        const lockedUser = await lockUserRowByEmail(transaction, input.email);
        if (!lockedUser || lockedUser.email !== input.email) {
          throw new ReturningAuthenticationAbort("invalid");
        }

        // Non-locking candidate read locates the immutable challenge binding so
        // only that identity's relationships are locked before verification.
        const candidate = await transaction.clientChallenge.findUnique({
          where: { id: input.challengeId },
          select: {
            id: true,
            purpose: true,
            email: true,
            invitationId: true,
            userId: true,
            verifiedEmailId: true,
          },
        });
        if (
          !candidate ||
          candidate.id !== input.challengeId ||
          candidate.purpose !== "RETURNING_LOGIN" ||
          candidate.email !== input.email ||
          candidate.invitationId !== null ||
          candidate.userId !== lockedUser.id ||
          !candidate.verifiedEmailId
        ) {
          throw new ReturningAuthenticationAbort("invalid");
        }

        await lockActiveClientRelationshipsForUser(transaction, {
          userId: lockedUser.id,
          email: input.email,
          verifiedEmailId: candidate.verifiedEmailId,
        });

        const verification = await verifyClientChallenge(
          transaction,
          {
            challengeId: input.challengeId,
            purpose: "RETURNING_LOGIN",
            email: input.email,
            otp: input.otp,
            userId: lockedUser.id,
            verifiedEmailId: candidate.verifiedEmailId,
          },
          {
            secret: options.secret,
            expectedPurpose: "RETURNING_LOGIN",
            ip: options.ip,
            now,
            consumeVerificationLimits: false,
          },
        );
        if (!verification.verified) {
          // Incorrect OTP attempts and other normal invalid outcomes commit.
          return { authenticated: false, reason: verification.reason };
        }
        if (
          verification.challenge.id !== input.challengeId ||
          verification.challenge.purpose !== "RETURNING_LOGIN" ||
          verification.challenge.email !== input.email ||
          verification.challenge.invitationId !== null ||
          verification.challenge.userId !== lockedUser.id ||
          verification.challenge.verifiedEmailId !== candidate.verifiedEmailId
        ) {
          throw new ReturningAuthenticationAbort("invalid");
        }

        // Revalidate current persisted identity, matching VerifiedEmail and an
        // eligible ACTIVE relationship before creating the session. Any
        // failure here aborts to roll back the successful consumption.
        const storedUser = await transaction.user.findUnique({
          where: { id: lockedUser.id },
          select: {
            id: true,
            name: true,
            email: true,
            emailVerified: true,
            image: true,
            createdAt: true,
            updatedAt: true,
          },
        });
        if (
          !storedUser ||
          storedUser.id !== lockedUser.id ||
          storedUser.email !== input.email ||
          storedUser.emailVerified !== true
        ) {
          throw new ReturningAuthenticationAbort("invalid");
        }

        const verifiedEmail = await transaction.verifiedEmail.findFirst({
          where: {
            id: candidate.verifiedEmailId,
            userId: storedUser.id,
            email: input.email,
          },
          select: { id: true, userId: true, email: true },
        });
        if (
          !verifiedEmail ||
          verifiedEmail.id !== candidate.verifiedEmailId ||
          verifiedEmail.userId !== storedUser.id ||
          verifiedEmail.email !== input.email
        ) {
          throw new ReturningAuthenticationAbort("invalid");
        }

        const activeRelationship = await transaction.clientRelationship.findFirst({
          where: {
            userId: storedUser.id,
            email: input.email,
            verifiedEmailId: candidate.verifiedEmailId,
            state: "ACTIVE",
          },
          select: { id: true },
        });
        if (!activeRelationship) {
          throw new ReturningAuthenticationAbort("invalid");
        }

        // Session creation reuses the consumed challenge timestamp and never
        // changes the identity, relationships, existing sessions or Terms.
        const session = await createClientSession(transaction, {
          userId: storedUser.id,
          now: verification.challenge.consumedAt,
          ip: options.ip,
          userAgent: options.userAgent,
        });

        return {
          authenticated: true,
          user: acceptedUserFromStored(storedUser),
          session,
        };
      },
    );
  } catch (error) {
    if (error instanceof ReturningAuthenticationAbort) {
      return { authenticated: false, reason: error.reason };
    }
    if (isWriteConflict(error)) {
      return { authenticated: false, reason: "conflict" };
    }
    throw error;
  }
}
