import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { RequestError } from "../../src/lib/request.ts";
import {
  authFixture,
  cookies,
  TEST_ORIGIN,
  TEST_PASSWORD,
} from "../helpers/auth-fixture.ts";
import type { AuthEmail } from "../../src/modules/auth/email.ts";
import type { VerifiedSessionInput } from "../../src/modules/auth/identity.ts";
import { updateCustomer } from "../../src/modules/customer/service.ts";
import {
  issueInvitation,
  cancelInvitation,
  reissueInvitation,
} from "../../src/modules/invitation/service.ts";
import { hashInvitationToken } from "../../src/modules/invitation/token.ts";
import {
  CLIENT_CHALLENGE_DELIVERY_DEADLINE_MS,
  CLIENT_CHALLENGE_LIFETIME_MS,
  CLIENT_CHALLENGE_MAX_ATTEMPTS,
  CLIENT_CHALLENGE_RESEND_SECONDS,
  RELATIONSHIP_REVOKE_LIMIT,
  UNRESOLVED_CLIENT_IP,
  type ClientChallengePurpose,
} from "../../src/modules/client-auth/policy.ts";
import {
  clientOtpNumber,
  createClientChallengeHash,
  createClientOtp,
  matchesClientChallengeHash,
} from "../../src/modules/client-auth/otp.ts";
import {
  deliverClientChallengeOtp,
} from "../../src/modules/client-auth/delivery.ts";
import {
  CLIENT_CHALLENGE_OPERATION_IDS,
  isClientChallengeOperationId,
  type ClientChallengesPluginOptions,
} from "../../src/modules/client-auth/plugin.ts";
import {
  consumeClientChallengeIssueLimits,
  consumeClientChallengeVerificationLimits,
  consumeRelationshipRevocationLimit,
  normalizeClientIpSubject,
} from "../../src/modules/client-auth/rate-limit.ts";
import {
  issueInvitationChallenge,
  issueReturningLoginChallenge,
  acceptClientInvitation,
  authenticateReturningClient,
  type ClientAuthDatabase,
} from "../../src/modules/client-auth/service.ts";
import {
  listClientRelationships,
} from "../../src/modules/client-auth/relationships.ts";
import {
  requireClientContext,
  requireClientIdentity,
  requireClientRelationship,
  requireEligibleClientIdentity,
} from "../../src/modules/client-auth/authorization.ts";
import { revokeClientRelationship } from "../../src/modules/client-auth/revocation.ts";
import { handleRelationshipRevokeRequest } from "../../src/modules/client-auth/revocation-handler.ts";
import {
  handleClientRelationshipsRequest,
  handleClientSessionRequest,
  handleClientTermsRequest,
  handleInvitationAcceptanceRequest,
  handleInvitationChallengeRequest,
  handleReturningAuthenticationRequest,
  handleReturningLoginChallengeRequest,
  type ClientAuthHttpDependencies,
} from "../../src/modules/client-auth/handler.ts";
import {
  createClientAuthOperations,
  type ClientAuthOperations,
} from "../../src/modules/client-auth/operations.ts";
import {
  acceptClientTerms,
  getClientTerms,
} from "../../src/modules/client-auth/terms-service.ts";
import {
  lockActiveClientRelationshipsForUser,
  lockClientRelationshipRow,
} from "../../src/modules/client-auth/lock.ts";
import {
  CLIENT_TERMS_DOCUMENT,
  CLIENT_TERMS_VERSION,
} from "../../src/modules/client-auth/terms.ts";
import {
  verifyClientChallenge,
  type ClientChallengeVerificationDatabase,
} from "../../src/modules/client-auth/verification.ts";
import {
  parseClientChallengeVerification,
  parseClientInvitationAcceptance,
  parseClientTermsAcceptance,
  parseInvitationChallengeIssue,
  parseReturningClientAuthentication,
  parseReturningLoginChallengeIssue,
} from "../../src/modules/client-auth/validation.ts";
import { clientChallengeEmail } from "../../src/modules/auth/email.ts";
import { SESSION_SECONDS } from "../../src/modules/auth/policy.ts";
import { requireClientCapability, requireTailorCapability } from "../../src/modules/auth/identity.ts";

const SECRET = "synthetic-client-auth-test-secret-0000000000";
const AUTH_SECRET = "synthetic-test-secret-at-least-32-characters";
const IP = "198.51.100.10";
const OTHER_IP = "198.51.100.11";
const baseNow = Date.now();
const LIFETIME = CLIENT_CHALLENGE_LIFETIME_MS;
const HOUR_MS = 60 * 60 * 1000;

type UserRow = {
  id: string;
  name: string;
  email: string;
  emailVerified: boolean;
  termsVersion: string | null;
  termsAcceptedAt: Date | null;
  image: string | null;
  createdAt: Date;
  updatedAt: Date;
};

type SessionRow = {
  id: string;
  token: string;
  userId: string;
  expiresAt: Date;
  createdAt: Date;
  updatedAt: Date;
  ipAddress: string | null;
  userAgent: string | null;
  capability: "NONE" | "TAILOR" | "CLIENT";
};

type TermsAcceptanceRow = {
  id: string;
  userId: string;
  termsVersion: string;
  acceptedAt: Date;
};

type AccountRow = {
  id: string;
  userId: string;
  accountId: string;
  providerId: string;
  password: string;
};

type TailorEnrollmentRow = {
  id: string;
  userId: string;
  enrolledAt: Date;
};

type VerifiedEmailRow = {
  id: string;
  userId: string;
  email: string;
  verifiedAt: Date;
};

type BusinessRow = {
  id: string;
  name: string;
  contactEmail: string;
  phone: string | null;
  timezone: string;
  logoUrl: string | null;
  ownerId: string;
  createdAt: Date;
  updatedAt: Date;
};

type CustomerRow = {
  id: string;
  businessId: string;
  fullName: string;
  email: string | null;
  phone: string | null;
  notes: string | null;
  createdAt: Date;
  updatedAt: Date;
};

type InvitationRow = {
  id: string;
  businessId: string;
  customerId: string;
  email: string;
  tokenHash: string;
  state: "PENDING" | "ACCEPTED" | "CANCELLED";
  deliveryState: "PENDING" | "SENT" | "FAILED" | "UNCERTAIN";
  expiresAt: Date;
  deliveryAttemptedAt: Date | null;
  smtpAcceptedAt: Date | null;
  acceptedAt: Date | null;
  acceptedByUserId: string | null;
  acceptedEmailId: string | null;
  cancelledAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
};

type ChallengeRow = {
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

type RelationshipRow = {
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

type RateLimitRow = {
  id: string;
  key: string;
  count: number;
  lastRequest: bigint;
};

type FakeState = {
  users: UserRow[];
  sessions: SessionRow[];
  accounts: AccountRow[];
  tailorEnrollments: TailorEnrollmentRow[];
  verifiedEmails: VerifiedEmailRow[];
  businesses: BusinessRow[];
  customers: CustomerRow[];
  invitations: InvitationRow[];
  challenges: ChallengeRow[];
  relationships: RelationshipRow[];
  termsAcceptances: TermsAcceptanceRow[];
  rateLimits: RateLimitRow[];
};

function matchesCondition(value: unknown, condition: unknown): boolean {
  if (
    condition !== null &&
    typeof condition === "object" &&
    !(condition instanceof Date)
  ) {
    const shape = condition as Record<string, unknown>;
    if ("in" in shape) return Array.isArray(shape.in) && shape.in.includes(value);
    if ("lt" in shape) return Number(value) < Number(shape.lt);
    if ("gt" in shape) return Number(value) > Number(shape.gt);
  }
  if (value instanceof Date && condition instanceof Date) {
    return value.getTime() === condition.getTime();
  }
  return value === condition;
}

function matchesWhere(row: Record<string, unknown>, where: Record<string, unknown>): boolean {
  return Object.entries(where).every(([field, condition]) =>
    matchesCondition(row[field], condition),
  );
}

function applyData(row: Record<string, unknown>, data: Record<string, unknown>) {
  for (const [field, value] of Object.entries(data)) {
    if (
      value !== null &&
      typeof value === "object" &&
      "increment" in value
    ) {
      row[field] = Number(row[field]) + Number((value as { increment: number }).increment);
    } else {
      row[field] = value;
    }
  }
}

function fixture() {
  const now = new Date(baseNow);
  const state: FakeState = {
    users: [],
    sessions: [],
    accounts: [],
    tailorEnrollments: [],
    verifiedEmails: [],
    businesses: [],
    customers: [],
    invitations: [],
    challenges: [],
    relationships: [],
    termsAcceptances: [],
    rateLimits: [],
  };
  let transactionTail: Promise<unknown> = Promise.resolve();
  let failNextChallengeCreate = false;
  let beforeUserInsert: (() => void) | null = null;
  // Rows committed by the simulated concurrent operation run from
  // onBeforeUserInsert live outside the acceptance transaction. They survive
  // its rollback just as a separate committed database transaction would.
  const externallyCommittedUsers: UserRow[] = [];
  const nextWriteFailures = new Map<
    "session" | "clientRelationship" | "verifiedEmail" | "clientTermsAcceptance",
    unknown
  >();

  const snapshot = () => structuredClone(state);
  const restoreArray = <T,>(target: T[], saved: T[]) => {
    target.splice(0, target.length, ...saved);
  };
  const restore = (saved: FakeState) => {
    // Preserve array identity for rows shared with Better Auth's memory adapter.
    restoreArray(state.users, saved.users);
    restoreArray(state.sessions, saved.sessions);
    restoreArray(state.accounts, saved.accounts);
    restoreArray(state.tailorEnrollments, saved.tailorEnrollments);
    restoreArray(state.verifiedEmails, saved.verifiedEmails);
    restoreArray(state.businesses, saved.businesses);
    restoreArray(state.customers, saved.customers);
    restoreArray(state.invitations, saved.invitations);
    restoreArray(state.challenges, saved.challenges);
    restoreArray(state.relationships, saved.relationships);
    restoreArray(state.termsAcceptances, saved.termsAcceptances);
    restoreArray(state.rateLimits, saved.rateLimits);
    for (const row of externallyCommittedUsers) {
      if (!state.users.some((item) => item.id === row.id || item.email === row.email)) {
        state.users.push(structuredClone(row));
      }
    }
  };

  const takeWriteFailure = (
    model: "session" | "clientRelationship" | "verifiedEmail" | "clientTermsAcceptance",
    fallbackCode = "P2002",
  ) => {
    if (!nextWriteFailures.has(model)) return;
    const failure = nextWriteFailures.get(model)!;
    nextWriteFailures.delete(model);
    throw failure ?? { code: fallbackCode };
  };

  const database = {
    $queryRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const sql = strings.join("");
      if (sql.includes('INSERT INTO "User"')) {
        // The SQL statement embeds true/NULL literals and binds only id, email,
        // name, createdAt and updatedAt as parameters.
        const [newUserId, email, name, createdAt, updatedAt] = values;
        if (beforeUserInsert) {
          const run = beforeUserInsert;
          beforeUserInsert = null;
          const beforeIds = new Set(state.users.map((row) => row.id));
          run();
          for (const row of state.users) {
            if (!beforeIds.has(row.id)) externallyCommittedUsers.push(structuredClone(row));
          }
        }
        if (state.users.some((row) => row.email === email)) return [];
        const row: UserRow = {
          id: String(newUserId),
          name: String(name),
          email: String(email),
          emailVerified: true,
          termsVersion: null,
          termsAcceptedAt: null,
          image: null,
          createdAt: createdAt as Date,
          updatedAt: updatedAt as Date,
        };
        state.users.push(row);
        return [structuredClone(row)];
      }
      if (sql.includes('FROM "ClientChallenge"')) {
        if (sql.includes('WHERE "invitationId" =')) {
          const [invitationId] = values;
          return state.challenges
            .filter((row) => row.invitationId === invitationId && row.state === "PENDING")
            .sort((a, b) => a.id.localeCompare(b.id))
            .map((row) => ({ id: row.id, createdAt: row.createdAt }));
        }
        if (
          sql.includes('"purpose" = \'RETURNING_LOGIN\'') &&
          sql.includes('"verifiedEmailId" =')
        ) {
          const [userId, email, verifiedEmailId] = values;
          return state.challenges
            .filter(
              (row) =>
                row.purpose === "RETURNING_LOGIN" &&
                row.state === "PENDING" &&
                row.userId === userId &&
                row.email === email &&
                row.verifiedEmailId === verifiedEmailId,
            )
            .sort((a, b) => a.id.localeCompare(b.id))
            .map((row) => ({ id: row.id, createdAt: row.createdAt }));
        }
        if (sql.includes('WHERE "email" =')) {
          const [email] = values;
          return state.challenges
            .filter((row) => row.email === email && row.state === "PENDING")
            .sort((a, b) => a.id.localeCompare(b.id))
            .map((row) => ({ id: row.id, createdAt: row.createdAt }));
        }
        const [challengeId] = values;
        const row = state.challenges.find((item) => item.id === challengeId);
        return row ? [structuredClone(row)] : [];
      }
      if (sql.includes('FROM "User"')) {
        if (sql.includes('WHERE "email" =')) {
          const [email] = values;
          const row = state.users.find((item) => item.email === email);
          return row ? [{ id: row.id, email: row.email, emailVerified: row.emailVerified }] : [];
        }
        const [userId] = values;
        const row = state.users.find((item) => item.id === userId);
        return row ? [{ id: row.id, email: row.email, emailVerified: row.emailVerified }] : [];
      }
      if (sql.includes('FROM "Customer"')) {
        const [customerId, businessId] = values;
        const row = state.customers.find(
          (item) => item.id === customerId && item.businessId === businessId,
        );
        return row ? [{ id: row.id, email: row.email }] : [];
      }
      if (sql.includes('FROM "ClientRelationship"')) {
        if (sql.includes('WHERE "userId" =')) {
          const [userId, email, verifiedEmailId] = values;
          return state.relationships
            .filter(
              (row) =>
                row.userId === userId &&
                row.email === email &&
                row.verifiedEmailId === verifiedEmailId &&
                row.state === "ACTIVE",
            )
            .sort((a, b) => a.id.localeCompare(b.id))
            .map((row) => structuredClone(row));
        }
        const [relationshipId] = values;
        const row = state.relationships.find((item) => item.id === relationshipId);
        return row ? [structuredClone(row)] : [];
      }
      throw new Error("Unexpected raw query in client-auth test.");
    },
    $transaction: async <T>(run: (client: ClientAuthDatabase) => Promise<T>): Promise<T> => {
      const result = transactionTail.then(async () => {
        const saved = snapshot();
        try {
          return await run(database as unknown as ClientAuthDatabase);
        } catch (error) {
          restore(saved);
          throw error;
        }
      });
      transactionTail = result.then(() => undefined, () => undefined);
      return result;
    },
    user: {
      findUnique: async ({ where }: { where: { id?: string; email?: string } }) => {
        const row = state.users.find((item) =>
          (where.id === undefined || item.id === where.id) &&
          (where.email === undefined || item.email === where.email),
        );
        return row ? structuredClone(row) : null;
      },
    },
    verifiedEmail: {
      findFirst: async ({
        where,
      }: {
        where: { id?: string; userId?: string; email?: string };
      }) => {
        const row = state.verifiedEmails.find((item) =>
          (where.id === undefined || item.id === where.id) &&
          (where.userId === undefined || item.userId === where.userId) &&
          (where.email === undefined || item.email === where.email),
        );
        return row ? structuredClone(row) : null;
      },
      create: async ({ data }: { data: Record<string, unknown> }) => {
        takeWriteFailure("verifiedEmail");
        const row: VerifiedEmailRow = {
          id: String(data.id),
          userId: String(data.userId),
          email: String(data.email),
          verifiedAt: (data.verifiedAt as Date | undefined) ?? now,
        };
        if (
          state.verifiedEmails.some(
            (item) => item.userId === row.userId && item.email === row.email,
          )
        ) {
          throw { code: "P2002" };
        }
        state.verifiedEmails.push(row);
        return structuredClone(row);
      },
    },
    clientRelationship: {
      findFirst: async ({ where }: { where: Record<string, unknown> }) => {
        const row = state.relationships.find((item) =>
          matchesWhere(item as unknown as Record<string, unknown>, where),
        );
        return row ? structuredClone(row) : null;
      },
      findMany: async ({
        where,
      }: {
        where: Record<string, unknown>;
        orderBy?: unknown;
      }) => {
        return state.relationships
          .filter((item) =>
            matchesWhere(item as unknown as Record<string, unknown>, where),
          )
          .sort((a, b) => a.id.localeCompare(b.id))
          .map((item) => {
            const customer = state.customers.find(
              (row) => row.id === item.customerId,
            );
            const business = state.businesses.find(
              (row) => row.id === item.businessId,
            );
            return {
              ...structuredClone(item),
              customer: {
                fullName: customer?.fullName ?? "",
                business: { name: business?.name ?? "" },
              },
            };
          });
      },
      create: async ({ data }: { data: Record<string, unknown> }) => {
        takeWriteFailure("clientRelationship");
        const row: RelationshipRow = {
          id: String(data.id),
          businessId: String(data.businessId),
          customerId: String(data.customerId),
          userId: String(data.userId),
          invitationId: String(data.invitationId),
          verifiedEmailId: String(data.verifiedEmailId),
          email: String(data.email),
          state: (data.state as RelationshipRow["state"] | undefined) ?? "ACTIVE",
          authorizedAt: (data.authorizedAt as Date | undefined) ?? now,
          revokedAt: (data.revokedAt as Date | null | undefined) ?? null,
          createdAt: (data.createdAt as Date | undefined) ?? now,
          updatedAt: (data.updatedAt as Date | undefined) ?? now,
        };
        if (state.relationships.some((item) => item.invitationId === row.invitationId)) {
          throw { code: "P2002" };
        }
        if (
          row.state === "ACTIVE" &&
          state.relationships.some(
            (item) =>
              item.businessId === row.businessId &&
              item.customerId === row.customerId &&
              item.state === "ACTIVE",
          )
        ) {
          throw { code: "P2002" };
        }
        state.relationships.push(row);
        return structuredClone(row);
      },
      updateMany: async ({
        where,
        data,
      }: {
        where: Record<string, unknown>;
        data: Record<string, unknown>;
      }) => {
        takeWriteFailure("clientRelationship");
        let count = 0;
        for (const row of state.relationships) {
          if (matchesWhere(row as unknown as Record<string, unknown>, where)) {
            applyData(row as unknown as Record<string, unknown>, data);
            count += 1;
          }
        }
        return { count };
      },
    },
    session: {
      findUnique: async ({
        where,
      }: {
        where: { id?: string; token?: string };
      }) => {
        const row = state.sessions.find(
          (item) =>
            (where.id === undefined || item.id === where.id) &&
            (where.token === undefined || item.token === where.token),
        );
        return row ? structuredClone(row) : null;
      },
      create: async ({ data }: { data: Record<string, unknown> }) => {
        takeWriteFailure("session");
        const row: SessionRow = {
          id: String(data.id),
          token: String(data.token),
          userId: String(data.userId),
          expiresAt: data.expiresAt as Date,
          createdAt: data.createdAt as Date,
          updatedAt: data.updatedAt as Date,
          ipAddress: (data.ipAddress as string | null | undefined) ?? null,
          userAgent: (data.userAgent as string | null | undefined) ?? null,
          capability: (data.capability as SessionRow["capability"] | undefined) ?? "NONE",
        };
        if (
          state.sessions.some(
            (item) => item.id === row.id || item.token === row.token,
          )
        ) {
          throw { code: "P2002" };
        }
        state.sessions.push(row);
        return structuredClone(row);
      },
    },
    clientTermsAcceptance: {
      findFirst: async ({ where }: { where: Record<string, unknown> }) => {
        const row = state.termsAcceptances.find((item) =>
          matchesWhere(item as unknown as Record<string, unknown>, where),
        );
        return row ? structuredClone(row) : null;
      },
      create: async ({ data }: { data: Record<string, unknown> }) => {
        takeWriteFailure("clientTermsAcceptance");
        const row: TermsAcceptanceRow = {
          id: String(data.id),
          userId: String(data.userId),
          termsVersion: String(data.termsVersion),
          acceptedAt: (data.acceptedAt as Date | undefined) ?? now,
        };
        if (
          state.termsAcceptances.some(
            (item) =>
              item.userId === row.userId && item.termsVersion === row.termsVersion,
          )
        ) {
          throw { code: "P2002" };
        }
        state.termsAcceptances.push(row);
        return structuredClone(row);
      },
    },
    clientInvitation: {
      findUnique: async ({
        where,
      }: {
        where: { id?: string; tokenHash?: string };
      }) => {
        const row = state.invitations.find((item) =>
          (where.id === undefined || item.id === where.id) &&
          (where.tokenHash === undefined || item.tokenHash === where.tokenHash),
        );
        return row ? structuredClone(row) : null;
      },
      findFirst: async ({ where }: { where: Record<string, unknown> }) => {
        const row = state.invitations.find((item) =>
          matchesWhere(item as unknown as Record<string, unknown>, where),
        );
        return row ? structuredClone(row) : null;
      },
      findMany: async ({ where }: { where: Record<string, unknown> }) =>
        state.invitations
          .filter((item) =>
            matchesWhere(item as unknown as Record<string, unknown>, where),
          )
          .map((item) => structuredClone(item)),
      create: async ({ data }: { data: Record<string, unknown> }) => {
        if (
          typeof data.tokenHash === "string" &&
          state.invitations.some((item) => item.tokenHash === data.tokenHash)
        ) {
          throw { code: "P2002" };
        }
        if (
          data.state !== "CANCELLED" &&
          data.state !== "ACCEPTED" &&
          state.invitations.some(
            (item) =>
              item.customerId === data.customerId &&
              item.businessId === data.businessId &&
              item.state === "PENDING",
          )
        ) {
          throw { code: "P2002" };
        }
        const createdAt = (data.createdAt as Date | undefined) ?? new Date();
        const row: InvitationRow = {
          id: (data.id as string | undefined) ?? randomUUID(),
          businessId: String(data.businessId),
          customerId: String(data.customerId),
          email: String(data.email),
          tokenHash: String(data.tokenHash),
          state: (data.state as InvitationRow["state"] | undefined) ?? "PENDING",
          deliveryState:
            (data.deliveryState as InvitationRow["deliveryState"] | undefined) ?? "PENDING",
          expiresAt: data.expiresAt as Date,
          deliveryAttemptedAt: (data.deliveryAttemptedAt as Date | null | undefined) ?? null,
          smtpAcceptedAt: (data.smtpAcceptedAt as Date | null | undefined) ?? null,
          acceptedAt: (data.acceptedAt as Date | null | undefined) ?? null,
          acceptedByUserId: (data.acceptedByUserId as string | null | undefined) ?? null,
          acceptedEmailId: (data.acceptedEmailId as string | null | undefined) ?? null,
          cancelledAt: (data.cancelledAt as Date | null | undefined) ?? null,
          createdAt,
          updatedAt: createdAt,
        };
        state.invitations.push(row);
        return structuredClone(row);
      },
      update: async ({
        where,
        data,
      }: {
        where: { id: string };
        data: Record<string, unknown>;
      }) => {
        const row = state.invitations.find((item) => item.id === where.id);
        if (!row) throw { code: "P2025" };
        Object.assign(row, data, { updatedAt: new Date() });
        return structuredClone(row);
      },
      updateMany: async ({
        where,
        data,
      }: {
        where: Record<string, unknown>;
        data: Record<string, unknown>;
      }) => {
        let count = 0;
        for (const row of state.invitations) {
          if (
            matchesWhere(row as unknown as Record<string, unknown>, where)
          ) {
            applyData(row as unknown as Record<string, unknown>, data);
            count += 1;
          }
        }
        return { count };
      },
    },
    clientChallenge: {
      findUnique: async ({
        where,
      }: {
        where: { id?: string };
      }) => {
        const row = state.challenges.find(
          (item) => where.id === undefined || item.id === where.id,
        );
        return row ? structuredClone(row) : null;
      },
      create: async ({ data }: { data: Record<string, unknown> }) => {
        if (failNextChallengeCreate) {
          failNextChallengeCreate = false;
          throw { code: "P2002" };
        }
        if (
          data.state === "PENDING" &&
          state.challenges.some(
            (item) => item.state === "PENDING" && item.email === data.email,
          )
        ) {
          throw { code: "P2002" };
        }
        const row: ChallengeRow = {
          id: String(data.id),
          purpose: data.purpose as ClientChallengePurpose,
          state: (data.state as ChallengeRow["state"] | undefined) ?? "PENDING",
          invitationId: (data.invitationId as string | null | undefined) ?? null,
          userId: (data.userId as string | null | undefined) ?? null,
          verifiedEmailId:
            (data.verifiedEmailId as string | null | undefined) ?? null,
          email: String(data.email),
          codeHash: String(data.codeHash),
          attempts: Number(data.attempts ?? 0),
          expiresAt: data.expiresAt as Date,
          consumedAt: (data.consumedAt as Date | null | undefined) ?? null,
          supersededAt: (data.supersededAt as Date | null | undefined) ?? null,
          createdAt: (data.createdAt as Date | undefined) ?? new Date(),
        };
        state.challenges.push(row);
        return structuredClone(row);
      },
      updateMany: async ({
        where,
        data,
      }: {
        where: Record<string, unknown>;
        data: Record<string, unknown>;
      }) => {
        let count = 0;
        for (const row of state.challenges) {
          if (
            matchesWhere(
              row as unknown as Record<string, unknown>,
              where,
            )
          ) {
            applyData(row as unknown as Record<string, unknown>, data);
            count += 1;
          }
        }
        return { count };
      },
    },
    business: {
      findUnique: async ({ where }: { where: { ownerId?: string; id?: string } }) => {
        const row = state.businesses.find((item) =>
          (where.ownerId === undefined || item.ownerId === where.ownerId) &&
          (where.id === undefined || item.id === where.id),
        );
        return row ? structuredClone(row) : null;
      },
    },
    customer: {
      findFirst: async ({ where }: { where: Record<string, unknown> }) => {
        const row = state.customers.find((item) =>
          matchesWhere(item as unknown as Record<string, unknown>, where),
        );
        return row ? structuredClone(row) : null;
      },
      update: async ({
        where,
        data,
      }: {
        where: Record<string, unknown>;
        data: Record<string, unknown>;
      }) => {
        const row = state.customers.find((item) =>
          matchesWhere(item as unknown as Record<string, unknown>, where),
        );
        if (!row) throw { code: "P2025" };
        Object.assign(row, data, { updatedAt: new Date() });
        return structuredClone(row);
      },
    },
    rateLimit: {
      findUnique: async ({ where }: { where: { key: string } }) => {
        const row = state.rateLimits.find((item) => item.key === where.key);
        return row ? structuredClone(row) : null;
      },
      createMany: async ({
        data,
        skipDuplicates,
      }: {
        data: Array<Record<string, unknown>>;
        skipDuplicates?: boolean;
      }) => {
        let count = 0;
        for (const item of data) {
          if (state.rateLimits.some((row) => row.key === item.key)) {
            if (skipDuplicates) continue;
            throw { code: "P2002" };
          }
          state.rateLimits.push({
            id: String(item.id ?? randomUUID()),
            key: String(item.key),
            count: Number(item.count),
            lastRequest: BigInt(item.lastRequest as number | bigint),
          });
          count += 1;
        }
        return { count };
      },
      updateMany: async ({
        where,
        data,
      }: {
        where: Record<string, unknown>;
        data: Record<string, unknown>;
      }) => {
        let count = 0;
        for (const row of state.rateLimits) {
          if (matchesWhere(row as unknown as Record<string, unknown>, where)) {
            applyData(row as unknown as Record<string, unknown>, data);
            count += 1;
          }
        }
        return { count };
      },
    },
  };

  const databaseCast = database as unknown as ClientAuthDatabase;

  const addUser = (
    email: string,
    overrides: Partial<UserRow> = {},
  ): UserRow => {
    const row: UserRow = {
      id: overrides.id ?? randomUUID(),
      name: overrides.name ?? "Synthetic client identity",
      email,
      emailVerified: overrides.emailVerified ?? true,
      termsVersion: overrides.termsVersion ?? null,
      termsAcceptedAt: overrides.termsAcceptedAt ?? null,
      image: overrides.image ?? null,
      createdAt: overrides.createdAt ?? new Date(now),
      updatedAt: overrides.updatedAt ?? new Date(now),
    };
    state.users.push(row);
    return row;
  };
  const addSession = (args: {
    userId: string;
    capability?: SessionRow["capability"];
    token?: string;
    id?: string;
    expiresAt?: Date;
  }): SessionRow => {
    const createdAt = new Date(now);
    const row: SessionRow = {
      id: args.id ?? randomUUID(),
      token: args.token ?? randomBytes(32).toString("hex"),
      userId: args.userId,
      expiresAt: args.expiresAt ?? new Date(createdAt.getTime() + 7 * 24 * HOUR_MS),
      createdAt,
      updatedAt: createdAt,
      ipAddress: null,
      userAgent: null,
      capability: args.capability ?? "TAILOR",
    };
    state.sessions.push(row);
    return row;
  };
  const addAccount = (userId: string, password = "argon2id-synthetic-hash"): AccountRow => {
    const row: AccountRow = {
      id: randomUUID(),
      userId,
      accountId: userId,
      providerId: "credential",
      password,
    };
    state.accounts.push(row);
    return row;
  };
  const addTailorEnrollment = (userId: string): TailorEnrollmentRow => {
    const row: TailorEnrollmentRow = {
      id: randomUUID(),
      userId,
      enrolledAt: new Date(now),
    };
    state.tailorEnrollments.push(row);
    return row;
  };
  const addTermsAcceptance = (
    userId: string,
    termsVersion: string,
    acceptedAt: Date = new Date(now),
  ): TermsAcceptanceRow => {
    const row: TermsAcceptanceRow = {
      id: randomUUID(),
      userId,
      termsVersion,
      acceptedAt,
    };
    state.termsAcceptances.push(row);
    return row;
  };
  const addVerifiedEmail = (
    userId: string,
    email: string,
    id: string = randomUUID(),
  ): VerifiedEmailRow => {
    const row: VerifiedEmailRow = {
      id,
      userId,
      email,
      verifiedAt: new Date(),
    };
    state.verifiedEmails.push(row);
    return row;
  };
  const addBusiness = (ownerId: string, id: string = randomUUID()): BusinessRow => {
    const row: BusinessRow = {
      id,
      name: "Synthetic Studio",
      contactEmail: "studio@example.invalid",
      phone: null,
      timezone: "Africa/Lagos",
      logoUrl: null,
      ownerId,
      createdAt: now,
      updatedAt: now,
    };
    state.businesses.push(row);
    return row;
  };
  const addCustomer = (
    businessId: string,
    email: string | null,
    id: string = randomUUID(),
  ): CustomerRow => {
    const row: CustomerRow = {
      id,
      businessId,
      fullName: "Synthetic Customer",
      email,
      phone: null,
      notes: null,
      createdAt: now,
      updatedAt: now,
    };
    state.customers.push(row);
    return row;
  };
  const addInvitation = (args: {
    businessId: string;
    customerId: string;
    email: string;
    id?: string;
    token?: string;
    state?: InvitationRow["state"];
    expiresAt?: Date;
    createdAt?: Date;
  }): { invitation: InvitationRow; token: string } => {
    const token = args.token ?? randomBytes(32).toString("base64url");
    const createdAt = args.createdAt ?? now;
    const row: InvitationRow = {
      id: args.id ?? randomUUID(),
      businessId: args.businessId,
      customerId: args.customerId,
      email: args.email,
      tokenHash: hashInvitationToken(token),
      state: args.state ?? "PENDING",
      deliveryState: "PENDING",
      expiresAt: args.expiresAt ?? new Date(createdAt.getTime() + 72 * HOUR_MS),
      deliveryAttemptedAt: null,
      smtpAcceptedAt: null,
      acceptedAt: null,
      acceptedByUserId: null,
      acceptedEmailId: null,
      cancelledAt: null,
      createdAt,
      updatedAt: createdAt,
    };
    state.invitations.push(row);
    return { invitation: row, token };
  };
  const addRelationship = (args: {
    businessId: string;
    customerId: string;
    userId: string;
    invitationId: string;
    verifiedEmailId: string;
    email: string;
    state?: RelationshipRow["state"];
    id?: string;
  }): RelationshipRow => {
    const row: RelationshipRow = {
      id: args.id ?? randomUUID(),
      businessId: args.businessId,
      customerId: args.customerId,
      userId: args.userId,
      invitationId: args.invitationId,
      verifiedEmailId: args.verifiedEmailId,
      email: args.email,
      state: args.state ?? "ACTIVE",
      authorizedAt: now,
      revokedAt: null,
      createdAt: now,
      updatedAt: now,
    };
    state.relationships.push(row);
    return row;
  };
  const failNextCreate = () => {
    failNextChallengeCreate = true;
  };
  const failNextWrite = (
    model: "session" | "clientRelationship" | "verifiedEmail" | "clientTermsAcceptance",
    failure: unknown = null,
  ) => {
    nextWriteFailures.set(model, failure);
  };
  const onBeforeUserInsert = (run: () => void) => {
    beforeUserInsert = run;
  };
  const transaction = <T>(
    run: (tx: ClientChallengeVerificationDatabase) => Promise<T>,
  ) => databaseCast.$transaction((tx) => run(tx as unknown as ClientChallengeVerificationDatabase));

  const seededReturningIdentity = (email = "returning@example.invalid") => {
    const owner = addUser("owner@example.invalid");
    const business = addBusiness(owner.id);
    const customer = addCustomer(business.id, email);
    const invitation = addInvitation({
      businessId: business.id,
      customerId: customer.id,
      email,
      state: "ACCEPTED",
    }).invitation;
    const user = addUser(email);
    const verified = addVerifiedEmail(user.id, email);
    const relationship = addRelationship({
      businessId: business.id,
      customerId: customer.id,
      userId: user.id,
      invitationId: invitation.id,
      verifiedEmailId: verified.id,
      email,
    });
    return { owner, business, customer, invitation, user, verified, relationship };
  };

  return {
    state,
    database: databaseCast,
    transaction,
    addUser,
    addSession,
    addAccount,
    addTailorEnrollment,
    addTermsAcceptance,
    addVerifiedEmail,
    addBusiness,
    addCustomer,
    addInvitation,
    addRelationship,
    failNextCreate,
    failNextWrite,
    onBeforeUserInsert,
    seededReturningIdentity,
  };
}

const identity = (userId = "owner"): VerifiedSessionInput => ({
  user: { id: userId, emailVerified: true },
  session: { expiresAt: new Date(Date.now() + 60_000), capability: "TAILOR" },
});

const expectedLimitKey = (
  scope: string,
  subject: string,
  secret = SECRET,
) =>
  "email:" +
  createHmac("sha256", secret)
    .update(scope + ":" + subject.toLowerCase())
    .digest("hex");

function invitationVerifyInput(
  challengeId: string,
  email: string,
  invitationId: string,
  otp: string,
) {
  return {
    challengeId,
    purpose: "INVITATION" as const,
    email,
    otp,
    invitationId,
  };
}

function returningVerifyInput(
  challengeId: string,
  email: string,
  userId: string,
  verifiedEmailId: string,
  otp: string,
) {
  return {
    challengeId,
    purpose: "RETURNING_LOGIN" as const,
    email,
    otp,
    userId,
    verifiedEmailId,
  };
}

function clientAcceptanceBody(args: {
  token: string;
  email: string;
  challengeId: string;
  otp: string;
  termsVersion?: string;
  termsAccepted?: boolean;
}) {
  return {
    invitationToken: args.token,
    email: args.email,
    challengeId: args.challengeId,
    otp: args.otp,
    termsVersion: args.termsVersion ?? CLIENT_TERMS_VERSION,
    termsAccepted: args.termsAccepted ?? true,
  };
}

async function acceptanceCase(options: {
  email?: string;
  secret?: string;
  now?: number;
  ip?: string;
  otpNumber?: number;
  ownerEmail?: string;
} = {}) {
  const f = fixture();
  const owner = f.addUser(options.ownerEmail ?? "owner@example.invalid");
  const business = f.addBusiness(owner.id);
  const email = options.email ?? "acceptance@example.invalid";
  const customer = f.addCustomer(business.id, email);
  const entry = f.addInvitation({
    businessId: business.id,
    customerId: customer.id,
    email,
  });
  const secret = options.secret ?? SECRET;
  const issued = await issueInvitationChallenge(
    f.database,
    { email, invitationToken: entry.token },
    {
      secret,
      ip: options.ip ?? IP,
      now: options.now ?? baseNow,
      otpSource: () => options.otpNumber ?? 1234,
    },
  );
  assert.equal(issued.issued, true);
  if (!issued.issued) throw new Error("Acceptance challenge was not issued.");
  return {
    f,
    owner,
    business,
    customer,
    email,
    invitation: entry.invitation,
    token: entry.token,
    challenge: issued.challenge,
    otp: issued.otp,
    secret,
    body: clientAcceptanceBody({
      token: entry.token,
      email,
      challengeId: issued.challenge.id,
      otp: issued.otp,
    }),
  };
}

function expectAccepted(
  result: Awaited<ReturnType<typeof acceptClientInvitation>>,
) {
  if (!result.accepted) {
    assert.fail(`Expected acceptance, received ${result.reason}.`);
  }
  return result;
}

async function returningLoginCase(options: {
  email?: string;
  secret?: string;
  now?: number;
  ip?: string;
  otpNumber?: number;
} = {}) {
  const f = fixture();
  const email = (options.email ?? "returning-client@example.invalid").toLowerCase();
  const seeded = f.seededReturningIdentity(email);
  const secret = options.secret ?? SECRET;
  const now = options.now ?? baseNow;
  const issued = await issueReturningLoginChallenge(
    f.database,
    { email },
    {
      secret,
      ip: options.ip ?? IP,
      now,
      otpSource: () => options.otpNumber ?? 2468,
    },
  );
  assert.equal(issued.issued, true);
  if (!issued.issued) throw new Error("Returning-login challenge was not issued.");
  return {
    f,
    seeded,
    email,
    secret,
    now,
    issued,
    challenge: issued.challenge,
    otp: issued.otp,
    body: {
      email,
      challengeId: issued.challenge.id,
      otp: issued.otp,
    },
  };
}

function verifiedClientSession(args: {
  userId: string;
  sessionId: string;
  expiresAt?: Date;
  capability?: string;
  emailVerified?: boolean;
}) {
  return {
    user: { id: args.userId, emailVerified: args.emailVerified ?? true },
    session: {
      id: args.sessionId,
      expiresAt: args.expiresAt ?? new Date(Date.now() + 60_000),
      capability: args.capability ?? "CLIENT",
    },
  } as unknown as VerifiedSessionInput;
}

function clientAuthorizationDatabase(f: ReturnType<typeof fixture>) {
  return f.database as unknown as Parameters<typeof requireClientContext>[0];
}

async function expectRequestFailure(
  run: () => Promise<unknown>,
  statusCode: number,
  message?: RegExp,
) {
  let caught: unknown;
  try {
    await run();
  } catch (error) {
    caught = error;
  }
  assert.ok(caught instanceof RequestError, "Expected a RequestError.");
  assert.equal(caught.status, statusCode);
  if (message) assert.match(caught.message, message);
  return caught;
}

test("client OTPs preserve leading zeroes and HMAC bindings are unambiguous", () => {
  assert.equal(createClientOtp(() => 1234), "001234");
  assert.equal(createClientOtp(() => 0), "000000");
  assert.equal(createClientOtp(() => 999_999), "999999");
  assert.throws(() => createClientOtp(() => -1));
  assert.throws(() => createClientOtp(() => 1_000_000));
  assert.throws(() => createClientOtp(() => 1.5));
  for (let i = 0; i < 20; i++) {
    const value = clientOtpNumber();
    assert.ok(Number.isInteger(value) && value >= 0 && value < 1_000_000);
  }

  const baseBinding = {
    challengeId: "challenge-1",
    purpose: "INVITATION" as const,
    email: "client@example.invalid",
    invitationId: "invitation-1",
    userId: null,
    verifiedEmailId: null,
  };
  const hash = createClientChallengeHash(baseBinding, "001234", SECRET);
  assert.match(hash, /^[0-9a-f]{64}$/);
  assert.equal(hash, createClientChallengeHash(baseBinding, "001234", SECRET));
  assert.notEqual(hash, createClientChallengeHash({ ...baseBinding, email: "other@example.invalid" }, "001234", SECRET));
  assert.notEqual(hash, createClientChallengeHash({ ...baseBinding, challengeId: "challenge-2" }, "001234", SECRET));
  assert.notEqual(hash, createClientChallengeHash({ ...baseBinding, invitationId: "invitation-2" }, "001234", SECRET));
  assert.throws(
    () => createClientChallengeHash({ ...baseBinding, userId: "user-1" }, "001234", SECRET),
    /Invalid client challenge binding/,
  );
  assert.throws(
    () => createClientChallengeHash({ ...baseBinding, verifiedEmailId: "verified-1" }, "001234", SECRET),
    /Invalid client challenge binding/,
  );
  assert.notEqual(hash, createClientChallengeHash(baseBinding, "001235", SECRET));
  assert.notEqual(hash, createClientChallengeHash(baseBinding, "001234", SECRET + "-other"));
  const returningBinding = {
    challengeId: "challenge-1",
    purpose: "RETURNING_LOGIN" as const,
    email: "client@example.invalid",
    invitationId: null,
    userId: "user-1",
    verifiedEmailId: "verified-1",
  };
  const returningHash = createClientChallengeHash(returningBinding, "001234", SECRET);
  assert.notEqual(hash, returningHash);
  assert.equal(matchesClientChallengeHash(baseBinding, "001234", SECRET, hash), true);
  assert.equal(matchesClientChallengeHash(baseBinding, "001235", SECRET, hash), false);
  assert.equal(matchesClientChallengeHash(returningBinding, "001234", SECRET, hash), false);
  assert.equal(matchesClientChallengeHash(baseBinding, "001234", SECRET, "A".repeat(64)), false);

  // Length-prefix encoding keeps field boundaries distinct even when values
  // themselves contain delimiters.
  const delimiterA = createClientChallengeHash(
    { ...baseBinding, email: "a|s:1:b", invitationId: "c" },
    "001234",
    SECRET,
  );
  const delimiterB = createClientChallengeHash(
    { ...baseBinding, email: "a", invitationId: "b|s:1:c" },
    "001234",
    SECRET,
  );
  assert.notEqual(delimiterA, delimiterB);
});

test("client challenge validation, email template and operation ids stay strict", () => {
  assert.deepEqual(
    parseInvitationChallengeIssue({
      email: "  Client@Example.INVALID ",
      invitationToken: "A".repeat(43),
    }),
    { email: "client@example.invalid", invitationToken: "A".repeat(43) },
  );
  assert.throws(
    () => parseInvitationChallengeIssue({ email: "x@example.invalid", invitationToken: "short" }),
    (error: unknown) => error instanceof RequestError && error.status === 400,
  );
  assert.throws(
    () =>
      parseInvitationChallengeIssue({
        email: "x@example.invalid",
        invitationToken: "A".repeat(43),
        extra: true,
      }),
    (error: unknown) => error instanceof RequestError && error.status === 400,
  );
  assert.deepEqual(parseReturningLoginChallengeIssue({ email: "X@Example.invalid" }), {
    email: "x@example.invalid",
  });
  assert.deepEqual(
    parseReturningClientAuthentication({
      email: "  Returning.Client@Example.INVALID ",
      challengeId: "challenge_123-abc",
      otp: "001234",
    }),
    {
      email: "returning.client@example.invalid",
      challengeId: "challenge_123-abc",
      otp: "001234",
    },
  );
  for (const invalid of [
    { email: "x@example.invalid", challengeId: "c", otp: "12345" },
    { email: "x@example.invalid", challengeId: "c", otp: "1234567" },
    { email: "x@example.invalid", challengeId: "bad challenge", otp: "123456" },
    { email: "x@example.invalid", challengeId: "", otp: "123456" },
    { email: "not-an-email", challengeId: "c", otp: "123456" },
    { email: "x@example.invalid", challengeId: "c", otp: "123456", extra: true },
    { email: "x@example.invalid", challengeId: "c" },
  ]) {
    assert.throws(
      () => parseReturningClientAuthentication(invalid),
      (error: unknown) => error instanceof RequestError && error.status === 400,
    );
  }
  assert.throws(
    () => parseClientChallengeVerification({ challengeId: "c", purpose: "INVITATION", email: "x@example.invalid", otp: "123" }),
    (error: unknown) => error instanceof RequestError && error.status === 400,
  );

  const message = clientChallengeEmail("client@example.invalid", "001234");
  assert.equal(message.to, "client@example.invalid");
  assert.match(message.text, /001234/);
  assert.match(message.text, /five minutes/);
  assert.match(message.html, /001234/);
  assert.doesNotMatch(message.text + message.html, /invitation|business/i);
  assert.throws(() => clientChallengeEmail("client@example.invalid", "12345"));

  assert.deepEqual([...CLIENT_CHALLENGE_OPERATION_IDS], [
    "issueInvitationChallenge",
    "issueReturningLoginChallenge",
    "acceptClientInvitation",
    "authenticateReturningClient",
  ]);
  assert.equal(isClientChallengeOperationId("issueInvitationChallenge"), true);
  assert.equal(isClientChallengeOperationId("issueReturningLoginChallenge"), true);
  assert.equal(isClientChallengeOperationId("acceptClientInvitation"), true);
  assert.equal(isClientChallengeOperationId("authenticateReturningClient"), true);
  assert.equal(isClientChallengeOperationId("verifyClientChallenge"), false);
  assert.equal(isClientChallengeOperationId("setPassword"), false);
  assert.equal(CLIENT_CHALLENGE_MAX_ATTEMPTS, 3);
  assert.equal(CLIENT_CHALLENGE_RESEND_SECONDS, 60);
  assert.equal(CLIENT_CHALLENGE_DELIVERY_DEADLINE_MS > 0, true);
});

test("client invitation acceptance validation and Terms content stay strict and provisional", () => {
  const token = "A".repeat(43);
  const parsed = parseClientInvitationAcceptance({
    invitationToken: token,
    email: "  Client.Accept@Example.INVALID ",
    challengeId: "challenge_123-abc",
    otp: "001234",
    termsVersion: CLIENT_TERMS_VERSION,
    termsAccepted: true,
  });
  assert.deepEqual(parsed, {
    invitationToken: token,
    email: "client.accept@example.invalid",
    challengeId: "challenge_123-abc",
    otp: "001234",
    termsVersion: CLIENT_TERMS_VERSION,
    termsAccepted: true,
  });
  const valid = {
    invitationToken: token,
    email: "client.accept@example.invalid",
    challengeId: "challenge",
    otp: "123456",
    termsVersion: CLIENT_TERMS_VERSION,
    termsAccepted: true,
  };
  for (const invalid of [
    { ...valid, termsVersion: "client-demo-2026-12-15" },
    { ...valid, termsVersion: "demo-2026-11-27" },
    { ...valid, termsAccepted: false },
    { ...valid, termsAccepted: "true" },
    { ...valid, otp: "12345" },
    { ...valid, otp: "1234567" },
    { ...valid, otp: "１２３４５６" },
    { ...valid, invitationToken: "short" },
    { ...valid, invitationToken: token + "A" },
    { ...valid, challengeId: "bad challenge" },
    { ...valid, email: "not-an-email" },
    { ...valid, extra: true },
    { ...valid, termsVersion: undefined },
  ]) {
    assert.throws(
      () => parseClientInvitationAcceptance(invalid),
      (error: unknown) => error instanceof RequestError && error.status === 400,
    );
  }

  const termsText = [
    CLIENT_TERMS_DOCUMENT.title,
    CLIENT_TERMS_DOCUMENT.notice,
    ...CLIENT_TERMS_DOCUMENT.sections.flatMap((section) => [
      section.heading,
      ...section.paragraphs,
    ]),
  ].join(" ");
  assert.equal(CLIENT_TERMS_DOCUMENT.version, CLIENT_TERMS_VERSION);
  assert.ok(CLIENT_TERMS_DOCUMENT.sections.length >= 6);
  assert.match(termsText, /not final legally approved production Terms/i);
  assert.match(termsText, /synthetic data only/i);
  assert.match(termsText, /separately authorizes access only to the specific/i);
  assert.match(termsText, /matching names, email addresses, phone numbers/i);
  assert.match(termsText, /passwordless email-code authentication/i);
  assert.match(termsText, /revoke access/i);
  assert.match(termsText, /seven fixed days without automatic renewal/i);
  assert.match(termsText, /responsible use/i);
  assert.match(termsText, /limited functionality/i);
});

test("accepting an invitation creates one verified client identity, evidence, relationship and session atomically", async () => {
  const c = await acceptanceCase({ email: "new-client@example.invalid" });
  const acceptedAt = baseNow + 10_000;
  const result = expectAccepted(
    await acceptClientInvitation(
      c.f.database,
      { ...c.body, email: "  NEW-CLIENT@example.invalid " },
      {
        secret: c.secret,
        ip: " 198.51.100.20 ",
        userAgent: "  Synthetic Browser  ",
        now: acceptedAt,
      },
    ),
  );
  assert.equal(result.user.email, c.email);
  assert.equal(result.user.name, c.email);
  assert.equal(result.user.emailVerified, true);
  assert.equal(result.user.image, null);
  assert.equal(result.user.createdAt.getTime(), acceptedAt);
  assert.equal(result.user.updatedAt.getTime(), acceptedAt);
  assert.equal(result.session.userId, result.user.id);
  assert.equal(result.session.capability, "CLIENT");
  assert.match(result.session.token, /^[0-9a-f]{64}$/);
  assert.notEqual(result.session.token, c.otp);
  assert.equal(result.session.createdAt.getTime(), acceptedAt);
  assert.equal(result.session.updatedAt.getTime(), acceptedAt);
  assert.equal(
    result.session.expiresAt.getTime(),
    acceptedAt + SESSION_SECONDS * 1000,
  );
  assert.equal(result.session.ipAddress, "198.51.100.20");
  assert.equal(result.session.userAgent, "Synthetic Browser");

  const clientUsers = c.f.state.users.filter((row) => row.email === c.email);
  assert.equal(clientUsers.length, 1);
  assert.deepEqual(clientUsers[0], {
    id: result.user.id,
    name: c.email,
    email: c.email,
    emailVerified: true,
    termsVersion: null,
    termsAcceptedAt: null,
    image: null,
    createdAt: new Date(acceptedAt),
    updatedAt: new Date(acceptedAt),
  });
  assert.equal(c.f.state.accounts.length, 0);
  assert.equal(c.f.state.tailorEnrollments.length, 0);
  assert.equal(c.f.state.sessions.length, 1);
  assert.deepEqual(c.f.state.sessions[0], {
    ...result.session,
  });

  const verified = c.f.state.verifiedEmails[0];
  assert.equal(c.f.state.verifiedEmails.length, 1);
  assert.equal(verified.userId, result.user.id);
  assert.equal(verified.email, c.email);
  assert.equal(verified.verifiedAt.getTime(), acceptedAt);
  const terms = c.f.state.termsAcceptances[0];
  assert.equal(c.f.state.termsAcceptances.length, 1);
  assert.equal(terms.userId, result.user.id);
  assert.equal(terms.termsVersion, CLIENT_TERMS_VERSION);
  assert.equal(terms.acceptedAt.getTime(), acceptedAt);

  assert.equal(c.invitation.state, "ACCEPTED");
  assert.equal(c.invitation.acceptedAt!.getTime(), acceptedAt);
  assert.equal(c.invitation.acceptedByUserId, result.user.id);
  assert.equal(c.invitation.acceptedEmailId, verified.id);
  assert.equal(c.invitation.updatedAt.getTime(), acceptedAt);
  assert.equal(c.f.state.challenges.length, 1);
  assert.equal(c.f.state.challenges[0].state, "CONSUMED");
  assert.equal(c.f.state.challenges[0].attempts, 0);
  assert.equal(c.f.state.challenges[0].consumedAt!.getTime(), acceptedAt);

  const relationship = c.f.state.relationships[0];
  assert.equal(c.f.state.relationships.length, 1);
  assert.equal(relationship.businessId, c.business.id);
  assert.equal(relationship.customerId, c.customer.id);
  assert.equal(relationship.userId, result.user.id);
  assert.equal(relationship.invitationId, c.invitation.id);
  assert.equal(relationship.verifiedEmailId, verified.id);
  assert.equal(relationship.email, c.email);
  assert.equal(relationship.state, "ACTIVE");
  assert.equal(relationship.authorizedAt.getTime(), acceptedAt);
  assert.equal(relationship.revokedAt, null);
  assert.equal(relationship.createdAt.getTime(), acceptedAt);
  assert.equal(relationship.updatedAt.getTime(), acceptedAt);

  const countsBefore = {
    users: c.f.state.users.length,
    sessions: c.f.state.sessions.length,
    verifiedEmails: c.f.state.verifiedEmails.length,
    terms: c.f.state.termsAcceptances.length,
    relationships: c.f.state.relationships.length,
    acceptedAt: c.invitation.acceptedAt!.getTime(),
  };
  const reused = await acceptClientInvitation(c.f.database, c.body, {
    secret: c.secret,
    ip: IP,
    now: acceptedAt + 1_000,
  });
  assert.deepEqual(reused, { accepted: false, reason: "invalid" });
  assert.equal(c.f.state.users.length, countsBefore.users);
  assert.equal(c.f.state.sessions.length, countsBefore.sessions);
  assert.equal(c.f.state.verifiedEmails.length, countsBefore.verifiedEmails);
  assert.equal(c.f.state.termsAcceptances.length, countsBefore.terms);
  assert.equal(c.f.state.relationships.length, countsBefore.relationships);
  assert.equal(c.invitation.acceptedAt!.getTime(), countsBefore.acceptedAt);
  assert.equal(c.invitation.state, "ACCEPTED");
  assert.equal(c.f.state.challenges[0].attempts, 0);
  assert.equal(c.f.state.challenges[0].state, "CONSUMED");
});

test("existing verified identity is reused without changing credentials, enrollment, relationships or sessions", async () => {
  const f = fixture();
  const owner = f.addUser("owner@example.invalid");
  const businessOne = f.addBusiness(owner.id, "business-one");
  const businessTwo = f.addBusiness(owner.id, "business-two");
  const email = "existing-client@example.invalid";
  const oldTermsAt = new Date(baseNow - 200_000);
  const existingUser = f.addUser(email, {
    name: "Existing Tailor Client",
    emailVerified: true,
    termsVersion: "demo-2026-11-27",
    termsAcceptedAt: new Date(baseNow - 300_000),
    image: "synthetic-image",
    createdAt: new Date(baseNow - 400_000),
    updatedAt: new Date(baseNow - 300_000),
  });
  const account = f.addAccount(existingUser.id, "argon2id-existing-secret-hash");
  const enrollment = f.addTailorEnrollment(existingUser.id);
  const existingSession = f.addSession({
    userId: existingUser.id,
    capability: "TAILOR",
    id: "existing-tailor-session",
    token: "a".repeat(64),
  });
  const existingVerified = f.addVerifiedEmail(existingUser.id, email, "existing-verified");
  const historicalTerms = f.addTermsAcceptance(existingUser.id, "client-demo-old", oldTermsAt);
  const currentTerms = f.addTermsAcceptance(
    existingUser.id,
    CLIENT_TERMS_VERSION,
    new Date(baseNow - 100_000),
  );
  const existingCustomer = f.addCustomer(businessOne.id, email, "existing-customer");
  const existingInvitation = f.addInvitation({
    businessId: businessOne.id,
    customerId: existingCustomer.id,
    email,
    state: "ACCEPTED",
  }).invitation;
  const existingRelationship = f.addRelationship({
    businessId: businessOne.id,
    customerId: existingCustomer.id,
    userId: existingUser.id,
    invitationId: existingInvitation.id,
    verifiedEmailId: existingVerified.id,
    email,
  });

  const before = {
    user: structuredClone(existingUser),
    account: structuredClone(account),
    enrollment: structuredClone(enrollment),
    session: structuredClone(existingSession),
    verified: structuredClone(existingVerified),
    historicalTerms: structuredClone(historicalTerms),
    currentTerms: structuredClone(currentTerms),
    relationship: structuredClone(existingRelationship),
  };

  const newCustomerOne = f.addCustomer(businessOne.id, email, "new-same-business-customer");
  const sameBusinessEntry = f.addInvitation({
    businessId: businessOne.id,
    customerId: newCustomerOne.id,
    email,
  });
  const newCustomerTwo = f.addCustomer(businessTwo.id, email, "new-other-business-customer");
  const otherBusinessEntry = f.addInvitation({
    businessId: businessTwo.id,
    customerId: newCustomerTwo.id,
    email,
  });

  const firstIssued = await issueInvitationChallenge(
    f.database,
    { email, invitationToken: sameBusinessEntry.token },
    { secret: SECRET, ip: IP, now: baseNow, otpSource: () => 1111 },
  );
  assert.equal(firstIssued.issued, true);
  if (!firstIssued.issued) return;
  const firstAccepted = expectAccepted(
    await acceptClientInvitation(
      f.database,
      clientAcceptanceBody({
        token: sameBusinessEntry.token,
        email,
        challengeId: firstIssued.challenge.id,
        otp: firstIssued.otp,
      }),
      { secret: SECRET, ip: IP, now: baseNow + 1_000 },
    ),
  );
  assert.equal(firstAccepted.user.id, existingUser.id);

  const secondIssued = await issueInvitationChallenge(
    f.database,
    { email, invitationToken: otherBusinessEntry.token },
    { secret: SECRET, ip: IP, now: baseNow + 61_000, otpSource: () => 2222 },
  );
  assert.equal(secondIssued.issued, true);
  if (!secondIssued.issued) return;
  const secondAccepted = expectAccepted(
    await acceptClientInvitation(
      f.database,
      clientAcceptanceBody({
        token: otherBusinessEntry.token,
        email,
        challengeId: secondIssued.challenge.id,
        otp: secondIssued.otp,
      }),
      { secret: SECRET, ip: IP, now: baseNow + 62_000 },
    ),
  );
  assert.equal(secondAccepted.user.id, existingUser.id);

  assert.equal(f.state.users.filter((row) => row.email === email).length, 1);
  assert.deepEqual(f.state.users.find((row) => row.id === existingUser.id), before.user);
  assert.deepEqual(f.state.accounts, [before.account]);
  assert.deepEqual(f.state.tailorEnrollments, [before.enrollment]);
  assert.deepEqual(
    f.state.sessions.find((row) => row.id === existingSession.id),
    before.session,
  );
  assert.deepEqual(f.state.verifiedEmails, [before.verified]);
  assert.deepEqual(f.state.termsAcceptances, [
    before.historicalTerms,
    before.currentTerms,
  ]);
  assert.deepEqual(
    f.state.relationships.find((row) => row.id === existingRelationship.id),
    before.relationship,
  );

  const relationships = f.state.relationships.filter(
    (row) => row.id !== existingRelationship.id,
  );
  assert.equal(f.state.relationships.length, 3);
  assert.equal(relationships.length, 2);
  for (const relationship of relationships) {
    assert.equal(relationship.userId, existingUser.id);
    assert.equal(relationship.verifiedEmailId, existingVerified.id);
    assert.equal(relationship.email, email);
    assert.equal(relationship.state, "ACTIVE");
  }
  assert.deepEqual(
    new Set(relationships.map((row) => row.businessId)),
    new Set([businessOne.id, businessTwo.id]),
  );
  assert.equal(
    f.state.relationships.filter(
      (row) => row.businessId === businessOne.id && row.state === "ACTIVE",
    ).length,
    2,
  );

  const clientSessions = f.state.sessions.filter((row) => row.id !== existingSession.id);
  assert.equal(clientSessions.length, 2);
  assert.equal(f.state.sessions.length, 3);
  for (const session of clientSessions) {
    assert.equal(session.userId, existingUser.id);
    assert.equal(session.capability, "CLIENT");
    assert.match(session.token, /^[0-9a-f]{64}$/);
  }
  assert.notEqual(clientSessions[0].token, clientSessions[1].token);

  const firstAcceptanceAt = baseNow + 1_000;
  const secondAcceptanceAt = baseNow + 62_000;
  assert.equal(
    f.state.relationships.find((row) => row.invitationId === sameBusinessEntry.invitation.id)
      ?.authorizedAt.getTime(),
    firstAcceptanceAt,
  );
  assert.equal(
    f.state.relationships.find((row) => row.invitationId === otherBusinessEntry.invitation.id)
      ?.authorizedAt.getTime(),
    secondAcceptanceAt,
  );
  assert.equal(
    clientSessions.find((row) => row.createdAt.getTime() === firstAcceptanceAt)
      ?.expiresAt.getTime(),
    firstAcceptanceAt + SESSION_SECONDS * 1000,
  );
  assert.equal(
    clientSessions.find((row) => row.createdAt.getTime() === secondAcceptanceAt)
      ?.expiresAt.getTime(),
    secondAcceptanceAt + SESSION_SECONDS * 1000,
  );
});

test("existing unverified identity rejects acceptance without promotion, merge or partial writes", async () => {
  const c = await acceptanceCase({ email: "unverified-client@example.invalid" });
  const unverified = c.f.addUser(c.email, {
    name: "Existing Unverified",
    emailVerified: false,
    createdAt: new Date(baseNow - 100_000),
    updatedAt: new Date(baseNow - 50_000),
  });
  const account = c.f.addAccount(unverified.id);
  const beforeUser = structuredClone(unverified);
  const beforeAccount = structuredClone(account);

  const result = await acceptClientInvitation(c.f.database, c.body, {
    secret: c.secret,
    ip: IP,
    now: baseNow + 1_000,
  });
  assert.deepEqual(result, { accepted: false, reason: "unverified_identity" });
  assert.equal(c.f.state.users.filter((row) => row.email === c.email).length, 1);
  assert.deepEqual(c.f.state.users.find((row) => row.id === unverified.id), beforeUser);
  assert.equal(c.f.state.users.find((row) => row.id === unverified.id)!.emailVerified, false);
  assert.deepEqual(c.f.state.accounts, [beforeAccount]);
  assert.equal(c.f.state.tailorEnrollments.length, 0);
  assert.equal(c.f.state.verifiedEmails.length, 0);
  assert.equal(c.f.state.termsAcceptances.length, 0);
  assert.equal(c.f.state.relationships.length, 0);
  assert.equal(c.f.state.sessions.length, 0);
  assert.equal(c.invitation.state, "PENDING");
  assert.equal(c.invitation.acceptedAt, null);
  assert.equal(c.invitation.acceptedByUserId, null);
  assert.equal(c.invitation.acceptedEmailId, null);
  assert.equal(c.f.state.challenges.length, 1);
  assert.equal(c.f.state.challenges[0].state, "PENDING");
  assert.equal(c.f.state.challenges[0].attempts, 0);
  assert.equal(c.f.state.challenges[0].consumedAt, null);
});

test("concurrent identity creation reuses verified rows and never continues with an unverified row", async () => {
  const verifiedCase = await acceptanceCase({ email: "concurrent-verified@example.invalid" });
  const verifiedHook: { user?: UserRow } = {};
  verifiedCase.f.onBeforeUserInsert(() => {
    verifiedHook.user = verifiedCase.f.addUser(verifiedCase.email, {
      name: "Concurrent Verified",
      emailVerified: true,
    });
  });
  const verifiedResult = expectAccepted(
    await acceptClientInvitation(verifiedCase.f.database, verifiedCase.body, {
      secret: verifiedCase.secret,
      ip: IP,
      now: baseNow + 1_000,
    }),
  );
  assert.ok(verifiedHook.user);
  assert.equal(verifiedResult.user.id, verifiedHook.user.id);
  assert.equal(verifiedResult.user.name, "Concurrent Verified");
  assert.equal(
    verifiedCase.f.state.users.filter((row) => row.email === verifiedCase.email).length,
    1,
  );
  assert.equal(verifiedCase.f.state.relationships[0].userId, verifiedHook.user.id);
  assert.equal(verifiedCase.f.state.sessions[0].userId, verifiedHook.user.id);
  assert.equal(verifiedCase.f.state.verifiedEmails[0].userId, verifiedHook.user.id);

  const unverifiedCase = await acceptanceCase({
    email: "concurrent-unverified@example.invalid",
  });
  const unverifiedHook: { user?: UserRow } = {};
  unverifiedCase.f.onBeforeUserInsert(() => {
    unverifiedHook.user = unverifiedCase.f.addUser(unverifiedCase.email, {
      name: "Concurrent Unverified",
      emailVerified: false,
    });
  });
  const unverifiedResult = await acceptClientInvitation(
    unverifiedCase.f.database,
    unverifiedCase.body,
    { secret: unverifiedCase.secret, ip: IP, now: baseNow + 1_000 },
  );
  assert.deepEqual(unverifiedResult, {
    accepted: false,
    reason: "unverified_identity",
  });
  assert.ok(unverifiedHook.user);
  const preserved = unverifiedCase.f.state.users.find(
    (row) => row.id === unverifiedHook.user!.id,
  );
  assert.ok(preserved);
  assert.equal(preserved.email, unverifiedCase.email);
  assert.equal(preserved.emailVerified, false);
  assert.equal(preserved.name, "Concurrent Unverified");
  assert.equal(
    unverifiedCase.f.state.users.filter((row) => row.email === unverifiedCase.email)
      .length,
    1,
  );
  assert.equal(unverifiedCase.f.state.verifiedEmails.length, 0);
  assert.equal(unverifiedCase.f.state.termsAcceptances.length, 0);
  assert.equal(unverifiedCase.f.state.relationships.length, 0);
  assert.equal(unverifiedCase.f.state.sessions.length, 0);
  assert.equal(
    unverifiedCase.f.state.challenges.find(
      (row) => row.id === unverifiedCase.challenge.id,
    )!.state,
    "PENDING",
  );
  assert.equal(unverifiedCase.f.state.challenges[0].attempts, 0);
  assert.equal(unverifiedCase.invitation.state, "PENDING");
});

test("failed post-verification writes roll back every write and allow a clean retry", async () => {
  for (const model of [
    "verifiedEmail",
    "clientTermsAcceptance",
    "clientRelationship",
    "session",
  ] as const) {
    const c = await acceptanceCase({ email: `${model.toLowerCase()}@example.invalid` });
    c.f.failNextWrite(model);
    const failed = await acceptClientInvitation(c.f.database, c.body, {
      secret: c.secret,
      ip: IP,
      now: baseNow + 1_000,
    });
    assert.deepEqual(failed, { accepted: false, reason: "conflict" }, model);
    assert.equal(c.f.state.challenges.length, 1, model);
    assert.equal(c.f.state.challenges[0].state, "PENDING", model);
    assert.equal(c.f.state.challenges[0].attempts, 0, model);
    assert.equal(c.f.state.challenges[0].consumedAt, null, model);
    assert.equal(
      c.f.state.invitations.find((row) => row.id === c.invitation.id)!.state,
      "PENDING",
      model,
    );
    assert.equal(
      c.f.state.invitations.find((row) => row.id === c.invitation.id)!.acceptedAt,
      null,
      model,
    );
    assert.equal(c.f.state.verifiedEmails.length, 0, model);
    assert.equal(c.f.state.termsAcceptances.length, 0, model);
    assert.equal(c.f.state.relationships.length, 0, model);
    assert.equal(c.f.state.sessions.length, 0, model);
    assert.equal(
      c.f.state.rateLimits.find(
        (row) =>
          row.key === expectedLimitKey("client-challenge-verify-email", `email:${c.email}`),
      )?.count,
      1,
      model,
    );
    assert.equal(
      c.f.state.users.some((row) => row.email === c.email),
      false,
      model,
    );

    let retryNow = baseNow + 2_000;
    if (model === "verifiedEmail") {
      // Retry outside the original email's issuance window is unnecessary for
      // verification limits, and the same challenge remains valid.
      retryNow = baseNow + 1_500;
    }
    const retried = expectAccepted(
      await acceptClientInvitation(c.f.database, c.body, {
        secret: c.secret,
        ip: IP,
        now: retryNow,
      }),
    );
    assert.equal(retried.user.email, c.email, model);
    assert.equal(c.f.state.relationships.length, 1, model);
    assert.equal(c.f.state.sessions.length, 1, model);
    assert.equal(c.f.state.verifiedEmails.length, 1, model);
    assert.equal(c.f.state.termsAcceptances.length, 1, model);
    assert.equal(c.f.state.challenges[0].state, "CONSUMED", model);
    assert.equal(
      c.f.state.rateLimits.find(
        (row) =>
          row.key === expectedLimitKey("client-challenge-verify-email", `email:${c.email}`),
      )?.count,
      2,
      model,
    );
  }
});

test("conflict error codes map safely across nested causes and unexpected failures propagate without writes", async () => {
  const codes = [
    { code: "P2002" },
    { code: "P2034" },
    { code: "40P01" },
    { cause: { cause: { code: "40001" } } },
  ];
  for (const [index, failure] of codes.entries()) {
    const c = await acceptanceCase({
      email: `conflict-code-${index}@example.invalid`,
    });
    c.f.failNextWrite("session", failure);
    const result = await acceptClientInvitation(c.f.database, c.body, {
      secret: c.secret,
      ip: IP,
      now: baseNow + 1_000,
    });
    assert.deepEqual(result, { accepted: false, reason: "conflict" }, `code ${index}`);
    assert.equal(c.f.state.challenges[0].state, "PENDING");
    assert.equal(c.f.state.relationships.length, 0);
    assert.equal(c.f.state.sessions.length, 0);
    assert.equal(c.f.state.verifiedEmails.length, 0);
    assert.equal(c.f.state.termsAcceptances.length, 0);
    assert.equal(
      c.f.state.invitations.find((row) => row.id === c.invitation.id)!.state,
      "PENDING",
    );
    assert.equal(c.f.state.users.some((row) => row.email === c.email), false);
  }

  const unexpected = await acceptanceCase({ email: "unexpected-write@example.invalid" });
  unexpected.f.failNextWrite("session", new Error("private connection detail"));
  await assert.rejects(
    () =>
      acceptClientInvitation(unexpected.f.database, unexpected.body, {
        secret: unexpected.secret,
        ip: IP,
        now: baseNow + 1_000,
      }),
    /private connection detail/,
  );
  assert.equal(unexpected.f.state.challenges[0].state, "PENDING");
  assert.equal(unexpected.f.state.relationships.length, 0);
  assert.equal(unexpected.f.state.sessions.length, 0);
  assert.equal(unexpected.f.state.verifiedEmails.length, 0);
  assert.equal(unexpected.f.state.termsAcceptances.length, 0);
  assert.equal(
    unexpected.f.state.invitations.find((row) => row.id === unexpected.invitation.id)!.state,
    "PENDING",
  );
  assert.equal(
    unexpected.f.state.users.some((row) => row.email === unexpected.email),
    false,
  );
});

test("acceptance verification failures commit attempts and limits without creating entities", async () => {
  const c = await acceptanceCase({
    email: "acceptance-attempts@example.invalid",
    otpNumber: 1234,
  });
  for (let attempt = 1; attempt <= 3; attempt++) {
    const result = await acceptClientInvitation(
      c.f.database,
      { ...c.body, otp: "999999" },
      { secret: c.secret, ip: IP, now: baseNow + attempt },
    );
    assert.deepEqual(result, { accepted: false, reason: "invalid" });
    assert.equal(c.f.state.challenges[0].attempts, attempt);
    assert.equal(c.f.state.challenges[0].state, "PENDING");
    assert.equal(c.f.state.relationships.length, 0);
    assert.equal(c.f.state.sessions.length, 0);
    assert.equal(c.f.state.users.some((row) => row.email === c.email), false);
  }
  assert.ok(c.f.state.rateLimits.length >= 1);
  assert.equal(
    c.f.state.rateLimits.some((row) => row.key.includes(c.email)),
    false,
  );
  const blocked = await acceptClientInvitation(c.f.database, c.body, {
    secret: c.secret,
    ip: IP,
    now: baseNow + 4,
  });
  assert.deepEqual(blocked, { accepted: false, reason: "invalid" });
  assert.equal(c.f.state.challenges[0].attempts, 3);
  assert.equal(c.f.state.challenges[0].state, "PENDING");
  assert.equal(c.f.state.relationships.length, 0);
  assert.equal(c.f.state.sessions.length, 0);

  const limited = await acceptanceCase({ email: "acceptance-limited@example.invalid" });
  for (let index = 0; index < 10; index++) {
    const result = await acceptClientInvitation(
      limited.f.database,
      { ...limited.body, challengeId: randomUUID() },
      { secret: limited.secret, ip: IP, now: baseNow + index },
    );
    assert.deepEqual(result, { accepted: false, reason: "invalid" });
  }
  const rateLimited = await acceptClientInvitation(
    limited.f.database,
    limited.body,
    { secret: limited.secret, ip: IP, now: baseNow + 20 },
  );
  assert.deepEqual(rateLimited, { accepted: false, reason: "rate_limited" });
  assert.equal(limited.f.state.challenges[0].state, "PENDING");
  assert.equal(limited.f.state.challenges[0].attempts, 0);
  assert.equal(limited.invitation.state, "PENDING");
  assert.equal(limited.f.state.relationships.length, 0);
  assert.equal(limited.f.state.sessions.length, 0);
  assert.ok(limited.f.state.rateLimits.length >= 1);
  assert.equal(
    limited.f.state.rateLimits.some((row) => row.key.includes(limited.email)),
    false,
  );

  await assert.rejects(
    () =>
      acceptClientInvitation(
        c.f.database,
        { ...c.body, extra: true },
        { secret: c.secret, ip: IP, now: baseNow + 5 },
      ),
    (error: unknown) => error instanceof RequestError && error.status === 400,
  );
  assert.equal(c.f.state.challenges[0].attempts, 3);
  assert.equal(c.f.state.users.some((row) => row.email === c.email), false);
});

test("missing, mismatched, expired and active-relationship invitations reject without consuming a challenge", async () => {
  const c = await acceptanceCase({ email: "invalid-token-case@example.invalid" });
  const missingResult = await acceptClientInvitation(
    c.f.database,
    { ...c.body, invitationToken: randomBytes(32).toString("base64url") },
    { secret: c.secret, ip: IP, now: baseNow + 1_000 },
  );
  assert.deepEqual(missingResult, { accepted: false, reason: "invalid" });

  const otherEmail = "other-token-case@example.invalid";
  const otherCustomer = c.f.addCustomer(c.business.id, otherEmail, "other-token-customer");
  const otherEntry = c.f.addInvitation({
    businessId: c.business.id,
    customerId: otherCustomer.id,
    email: otherEmail,
  });
  const mismatchedResult = await acceptClientInvitation(
    c.f.database,
    { ...c.body, invitationToken: otherEntry.token },
    { secret: c.secret, ip: IP, now: baseNow + 2_000 },
  );
  assert.deepEqual(mismatchedResult, { accepted: false, reason: "invalid" });

  const originalExpiry = c.invitation.expiresAt;
  c.invitation.expiresAt = new Date(baseNow + 5_000);
  const expiredResult = await acceptClientInvitation(c.f.database, c.body, {
    secret: c.secret,
    ip: IP,
    now: baseNow + 10_000,
  });
  assert.deepEqual(expiredResult, { accepted: false, reason: "invalid" });
  c.invitation.expiresAt = originalExpiry;

  const activeUser = c.f.addUser(c.email, { emailVerified: true });
  const activeVerified = c.f.addVerifiedEmail(activeUser.id, c.email);
  c.f.addRelationship({
    businessId: c.business.id,
    customerId: c.customer.id,
    userId: activeUser.id,
    invitationId: otherEntry.invitation.id,
    verifiedEmailId: activeVerified.id,
    email: c.email,
  });
  const activeResult = await acceptClientInvitation(c.f.database, c.body, {
    secret: c.secret,
    ip: IP,
    now: baseNow + 20_000,
  });
  assert.deepEqual(activeResult, { accepted: false, reason: "invalid" });

  assert.equal(c.f.state.challenges.length, 1);
  assert.equal(c.f.state.challenges[0].state, "PENDING");
  assert.equal(c.f.state.challenges[0].attempts, 0);
  assert.equal(c.f.state.challenges[0].consumedAt, null);
  assert.equal(c.invitation.state, "PENDING");
  assert.equal(c.invitation.acceptedAt, null);
  assert.equal(c.f.state.relationships.length, 1);
  assert.equal(c.f.state.sessions.length, 0);
  assert.equal(c.f.state.termsAcceptances.length, 0);
  assert.equal(
    c.f.state.users.filter((row) => row.email === c.email).length,
    1,
  );
  assert.equal(
    c.f.state.verifiedEmails.filter((row) => row.email === c.email).length,
    1,
  );
});

test("cancelled invitation rejects the superseded challenge and reissue recovers with fresh authorization", async () => {
  const c = await acceptanceCase({ email: "cancel-recover@example.invalid" });
  await cancelInvitation(
    c.f.database as unknown as Parameters<typeof cancelInvitation>[0],
    identity(c.owner.id),
    c.customer.id,
    c.invitation.id,
  );
  const cancelledResult = await acceptClientInvitation(c.f.database, c.body, {
    secret: c.secret,
    ip: IP,
    now: baseNow + 1_000,
  });
  assert.deepEqual(cancelledResult, { accepted: false, reason: "invalid" });
  const oldInvitation = c.f.state.invitations.find((row) => row.id === c.invitation.id)!;
  assert.equal(oldInvitation.state, "CANCELLED");
  assert.equal(c.f.state.challenges[0].state, "SUPERSEDED");
  assert.equal(c.f.state.challenges[0].attempts, 0);
  assert.equal(c.f.state.relationships.length, 0);
  assert.equal(c.f.state.sessions.length, 0);
  assert.equal(c.f.state.users.some((row) => row.email === c.email), false);

  const reissued = await reissueInvitation(
    c.f.database as unknown as Parameters<typeof reissueInvitation>[0],
    identity(c.owner.id),
    c.customer.id,
  );
  assert.equal(reissued.invitation.state, "PENDING");
  assert.equal(reissued.invitation.email, c.email);
  const reissuedIssue = await issueInvitationChallenge(
    c.f.database,
    { email: c.email, invitationToken: reissued.token },
    { secret: c.secret, ip: IP, now: baseNow + 61_000, otpSource: () => 4321 },
  );
  assert.equal(reissuedIssue.issued, true);
  if (!reissuedIssue.issued) return;
  const recovered = expectAccepted(
    await acceptClientInvitation(
      c.f.database,
      clientAcceptanceBody({
        token: reissued.token,
        email: c.email,
        challengeId: reissuedIssue.challenge.id,
        otp: reissuedIssue.otp,
      }),
      { secret: c.secret, ip: IP, now: baseNow + 62_000 },
    ),
  );
  assert.equal(recovered.user.email, c.email);
  assert.equal(
    c.f.state.invitations.find((row) => row.id === c.invitation.id)!.state,
    "CANCELLED",
  );
  assert.equal(
    c.f.state.invitations.find((row) => row.id === reissued.invitation.id)!.state,
    "ACCEPTED",
  );
  assert.equal(c.f.state.relationships.length, 1);
  assert.equal(
    c.f.state.relationships[0].invitationId,
    reissued.invitation.id,
  );
  assert.equal(c.f.state.sessions.length, 1);
  assert.equal(c.f.state.challenges[0].state, "SUPERSEDED");
  assert.equal(
    c.f.state.challenges.find((row) => row.id === reissuedIssue.challenge.id)!.state,
    "CONSUMED",
  );
});

test("customer email correction rejects the old invitation and recovery requires a fresh addressed invitation", async () => {
  const c = await acceptanceCase({ email: "correct-old@example.invalid" });
  const newEmail = "correct-new@example.invalid";
  await updateCustomer(
    c.f.database as unknown as Parameters<typeof updateCustomer>[0],
    identity(c.owner.id),
    c.customer.id,
    { email: newEmail },
  );
  assert.equal(c.customer.email, newEmail);
  assert.equal(
    c.f.state.invitations.find((row) => row.id === c.invitation.id)!.state,
    "CANCELLED",
  );
  assert.equal(c.f.state.challenges[0].state, "SUPERSEDED");

  const oldResult = await acceptClientInvitation(c.f.database, c.body, {
    secret: c.secret,
    ip: IP,
    now: baseNow + 1_000,
  });
  assert.deepEqual(oldResult, { accepted: false, reason: "invalid" });
  assert.equal(c.f.state.challenges[0].attempts, 0);
  assert.equal(c.f.state.users.some((row) => row.email === c.email), false);
  assert.equal(c.f.state.relationships.length, 0);

  const reissued = await reissueInvitation(
    c.f.database as unknown as Parameters<typeof reissueInvitation>[0],
    identity(c.owner.id),
    c.customer.id,
  );
  assert.equal(reissued.invitation.email, newEmail);
  assert.equal(reissued.invitation.state, "PENDING");
  const newIssue = await issueInvitationChallenge(
    c.f.database,
    { email: newEmail, invitationToken: reissued.token },
    { secret: c.secret, ip: IP, now: baseNow + 61_000, otpSource: () => 5555 },
  );
  assert.equal(newIssue.issued, true);
  if (!newIssue.issued) return;
  const recovered = expectAccepted(
    await acceptClientInvitation(
      c.f.database,
      clientAcceptanceBody({
        token: reissued.token,
        email: newEmail,
        challengeId: newIssue.challenge.id,
        otp: newIssue.otp,
      }),
      { secret: c.secret, ip: IP, now: baseNow + 62_000 },
    ),
  );
  assert.equal(recovered.user.email, newEmail);
  assert.equal(
    c.f.state.invitations.find((row) => row.id === c.invitation.id)!.state,
    "CANCELLED",
  );
  assert.equal(
    c.f.state.invitations.find((row) => row.id === reissued.invitation.id)!.state,
    "ACCEPTED",
  );
  assert.equal(c.f.state.relationships.length, 1);
  assert.equal(c.f.state.relationships[0].email, newEmail);
  assert.equal(c.f.state.sessions.length, 1);
});

test("invitation issuance enforces token, email, pending, expiry and relationship eligibility", async () => {
  const f = fixture();
  const owner = f.addUser("owner@example.invalid");
  const business = f.addBusiness(owner.id);
  const email = "client@example.invalid";
  const customer = f.addCustomer(business.id, email);
  const { invitation, token } = f.addInvitation({
    businessId: business.id,
    customerId: customer.id,
    email,
  });
  const issued = await issueInvitationChallenge(
    f.database,
    { email, invitationToken: token },
    { secret: SECRET, ip: "198.51.100.1", now: baseNow, otpSource: () => 1234 },
  );
  assert.equal(issued.issued, true);
  if (!issued.issued) return;
  assert.equal(issued.otp, "001234");
  assert.equal(issued.challenge.purpose, "INVITATION");
  assert.equal(issued.challenge.email, email);
  assert.equal(issued.challenge.invitationId, invitation.id);
  assert.equal(issued.challenge.userId, null);
  assert.equal(issued.challenge.verifiedEmailId, null);
  assert.equal(issued.challenge.createdAt.getTime(), baseNow);
  assert.equal(issued.challenge.expiresAt.getTime(), baseNow + LIFETIME);
  const stored = f.state.challenges[0];
  assert.equal(stored.state, "PENDING");
  assert.equal(stored.attempts, 0);
  assert.match(stored.codeHash, /^[0-9a-f]{64}$/);
  assert.equal(
    stored.codeHash,
    createClientChallengeHash(
      {
        challengeId: stored.id,
        purpose: "INVITATION",
        email,
        invitationId: invitation.id,
        userId: null,
        verifiedEmailId: null,
      },
      "001234",
      SECRET,
    ),
  );
  assert.doesNotMatch(JSON.stringify(f.state.challenges), /001234/);
  assert.doesNotMatch(JSON.stringify(issued.challenge), /001234|codeHash/);
  assert.equal(f.state.users.length, 1);
  assert.equal(f.state.relationships.length, 0);

  const attempts: Array<{ email: string; token: string; setup?: () => void }> = [
    { email, token: randomBytes(32).toString("base64url") },
    { email: "other@example.invalid", token },
  ];
  for (const [index, attempt] of attempts.entries()) {
    const result = await issueInvitationChallenge(
      f.database,
      { email: attempt.email, invitationToken: attempt.token },
      { secret: SECRET, ip: `198.51.100.${index + 2}`, now: baseNow + 61_000, otpSource: () => 1234 },
    );
    assert.deepEqual(result, { issued: false, reason: "ineligible" });
  }

  const expiredCustomer = f.addCustomer(business.id, "expired@example.invalid");
  const expired = f.addInvitation({
    businessId: business.id,
    customerId: expiredCustomer.id,
    email: "expired@example.invalid",
    expiresAt: new Date(baseNow - 1),
  });
  assert.deepEqual(
    await issueInvitationChallenge(
      f.database,
      { email: expired.invitation.email, invitationToken: expired.token },
      { secret: SECRET, ip: "198.51.100.4", now: baseNow, otpSource: () => 1234 },
    ),
    { issued: false, reason: "ineligible" },
  );

  for (const [index, state] of (["CANCELLED", "ACCEPTED"] as const).entries()) {
    const stateEmail = `${state.toLowerCase()}@example.invalid`;
    const stateCustomer = f.addCustomer(business.id, stateEmail);
    const entry = f.addInvitation({
      businessId: business.id,
      customerId: stateCustomer.id,
      email: stateEmail,
      state,
    });
    assert.deepEqual(
      await issueInvitationChallenge(
        f.database,
        { email: stateEmail, invitationToken: entry.token },
        { secret: SECRET, ip: `198.51.100.${index + 5}`, now: baseNow, otpSource: () => 1234 },
      ),
      { issued: false, reason: "ineligible" },
    );
  }

  const activeEmail = "active@example.invalid";
  const activeCustomer = f.addCustomer(business.id, activeEmail);
  const activeInvitation = f.addInvitation({
    businessId: business.id,
    customerId: activeCustomer.id,
    email: activeEmail,
  });
  const acceptedUser = f.addUser(activeEmail);
  const acceptedVerified = f.addVerifiedEmail(acceptedUser.id, activeEmail);
  f.addRelationship({
    businessId: business.id,
    customerId: activeCustomer.id,
    userId: acceptedUser.id,
    invitationId: activeInvitation.invitation.id,
    verifiedEmailId: acceptedVerified.id,
    email: activeEmail,
  });
  assert.deepEqual(
    await issueInvitationChallenge(
      f.database,
      { email: activeEmail, invitationToken: activeInvitation.token },
      { secret: SECRET, ip: "198.51.100.7", now: baseNow, otpSource: () => 1234 },
    ),
    { issued: false, reason: "ineligible" },
  );

  const changedEmailCustomer = f.addCustomer(business.id, "changed@example.invalid");
  const changed = f.addInvitation({
    businessId: business.id,
    customerId: changedEmailCustomer.id,
    email: "changed@example.invalid",
  });
  changedEmailCustomer.email = "new-address@example.invalid";
  assert.deepEqual(
    await issueInvitationChallenge(
      f.database,
      { email: "changed@example.invalid", invitationToken: changed.token },
      { secret: SECRET, ip: "198.51.100.8", now: baseNow, otpSource: () => 1234 },
    ),
    { issued: false, reason: "ineligible" },
  );
});

test("returning-login issuance requires current verified email, verified user and active relationship", async () => {
  const f = fixture();
  let ipCounter = 0;
  const nextIp = () => `198.51.101.${++ipCounter}`;
  const seeded = f.seededReturningIdentity("returning@example.invalid");
  const issued = await issueReturningLoginChallenge(
    f.database,
    { email: seeded.user.email },
    { secret: SECRET, ip: nextIp(), now: baseNow, otpSource: () => 42 },
  );
  assert.equal(issued.issued, true);
  if (!issued.issued) return;
  assert.equal(issued.otp, "000042");
  assert.equal(issued.challenge.purpose, "RETURNING_LOGIN");
  assert.equal(issued.challenge.invitationId, null);
  assert.equal(issued.challenge.userId, seeded.user.id);
  assert.equal(issued.challenge.verifiedEmailId, seeded.verified.id);
  assert.equal(issued.challenge.expiresAt.getTime(), baseNow + LIFETIME);
  const stored = f.state.challenges[0];
  assert.equal(
    stored.codeHash,
    createClientChallengeHash(
      {
        challengeId: stored.id,
        purpose: "RETURNING_LOGIN",
        email: seeded.user.email,
        invitationId: null,
        userId: seeded.user.id,
        verifiedEmailId: seeded.verified.id,
      },
      "000042",
      SECRET,
    ),
  );
  assert.doesNotMatch(JSON.stringify(f.state.challenges), /000042/);

  const unknownEmail = "unknown@example.invalid";
  assert.deepEqual(
    await issueReturningLoginChallenge(
      f.database,
      { email: unknownEmail },
      { secret: SECRET, ip: nextIp(), now: baseNow, otpSource: () => 42 },
    ),
    { issued: false, reason: "ineligible" },
  );

  const unverified = f.seededReturningIdentity("unverified@example.invalid");
  unverified.user.emailVerified = false;
  assert.deepEqual(
    await issueReturningLoginChallenge(
      f.database,
      { email: unverified.user.email },
      { secret: SECRET, ip: nextIp(), now: baseNow, otpSource: () => 42 },
    ),
    { issued: false, reason: "ineligible" },
  );

  const missingVerified = f.seededReturningIdentity("missing-verified@example.invalid");
  f.state.verifiedEmails = f.state.verifiedEmails.filter(
    (row) => row.id !== missingVerified.verified.id,
  );
  assert.deepEqual(
    await issueReturningLoginChallenge(
      f.database,
      { email: missingVerified.user.email },
      { secret: SECRET, ip: nextIp(), now: baseNow, otpSource: () => 42 },
    ),
    { issued: false, reason: "ineligible" },
  );

  const noRelationship = f.seededReturningIdentity("no-relationship@example.invalid");
  f.state.relationships = f.state.relationships.filter(
    (row) => row.id !== noRelationship.relationship.id,
  );
  assert.deepEqual(
    await issueReturningLoginChallenge(
      f.database,
      { email: noRelationship.user.email },
      { secret: SECRET, ip: nextIp(), now: baseNow, otpSource: () => 42 },
    ),
    { issued: false, reason: "ineligible" },
  );

  const revoked = f.seededReturningIdentity("revoked@example.invalid");
  revoked.relationship.state = "REVOKED";
  assert.deepEqual(
    await issueReturningLoginChallenge(
      f.database,
      { email: revoked.user.email },
      { secret: SECRET, ip: nextIp(), now: baseNow, otpSource: () => 42 },
    ),
    { issued: false, reason: "ineligible" },
  );

  const mismatchEmail = "historical-email@example.invalid";
  const historicalOwner = f.addUser("historical-owner@example.invalid");
  const historicalBusiness = f.addBusiness(historicalOwner.id);
  const historicalCustomer = f.addCustomer(historicalBusiness.id, mismatchEmail);
  const historicalInvitation = f.addInvitation({
    businessId: historicalBusiness.id,
    customerId: historicalCustomer.id,
    email: mismatchEmail,
    state: "ACCEPTED",
  }).invitation;
  const changedUser = f.addUser("current-email@example.invalid");
  const historicalVerified = f.addVerifiedEmail(changedUser.id, mismatchEmail);
  f.addRelationship({
    businessId: historicalBusiness.id,
    customerId: historicalCustomer.id,
    userId: changedUser.id,
    invitationId: historicalInvitation.id,
    verifiedEmailId: historicalVerified.id,
    email: mismatchEmail,
  });
  // The historical VerifiedEmail row and relationship do not authorize either
  // the old email (no current user) or the new unverified email.
  assert.deepEqual(
    await issueReturningLoginChallenge(
      f.database,
      { email: mismatchEmail },
      { secret: SECRET, ip: nextIp(), now: baseNow, otpSource: () => 42 },
    ),
    { issued: false, reason: "ineligible" },
  );
  assert.deepEqual(
    await issueReturningLoginChallenge(
      f.database,
      { email: changedUser.email },
      { secret: SECRET, ip: nextIp(), now: baseNow, otpSource: () => 42 },
    ),
    { issued: false, reason: "ineligible" },
  );

  const wrongRelationship = f.seededReturningIdentity("wrong-relationship@example.invalid");
  wrongRelationship.relationship.verifiedEmailId = "different-verified-email";
  assert.deepEqual(
    await issueReturningLoginChallenge(
      f.database,
      { email: wrongRelationship.user.email },
      { secret: SECRET, ip: nextIp(), now: baseNow, otpSource: () => 42 },
    ),
    { issued: false, reason: "ineligible" },
  );
});

test("supersession leaves one pending challenge per email and rollback preserves the old row on conflict", async () => {
  const f = fixture();
  const owner = f.addUser("owner@example.invalid");
  const business = f.addBusiness(owner.id);
  const email = "supersede@example.invalid";
  const customer = f.addCustomer(business.id, email);
  const { invitation, token } = f.addInvitation({
    businessId: business.id,
    customerId: customer.id,
    email,
  });
  const first = await issueInvitationChallenge(
    f.database,
    { email, invitationToken: token },
    { secret: SECRET, ip: IP, now: baseNow, otpSource: () => 111_111 },
  );
  assert.equal(first.issued, true);
  const second = await issueInvitationChallenge(
    f.database,
    { email, invitationToken: token },
    { secret: SECRET, ip: IP, now: baseNow + 61_000, otpSource: () => 222_222 },
  );
  assert.equal(second.issued, true);
  assert.equal(f.state.challenges.length, 2);
  assert.equal(f.state.challenges[0].state, "SUPERSEDED");
  assert.ok(f.state.challenges[0].supersededAt);
  assert.ok(f.state.challenges[0].supersededAt!.getTime() >= f.state.challenges[0].createdAt.getTime());
  assert.equal(f.state.challenges[1].state, "PENDING");
  assert.equal(
    f.state.challenges.filter((row) => row.state === "PENDING" && row.email === email).length,
    1,
  );

  // A conflict after supersession is caught outside the transaction, so the
  // rollback restores the prior pending challenge instead of losing it.
  const before = structuredClone(f.state.challenges[1]);
  f.failNextCreate();
  const conflicted = await issueInvitationChallenge(
    f.database,
    { email, invitationToken: token },
    { secret: SECRET, ip: IP, now: baseNow + 122_000, otpSource: () => 333_333 },
  );
  assert.deepEqual(conflicted, { issued: false, reason: "conflict" });
  const restored = f.state.challenges.find((row) => row.id === before.id);
  assert.ok(restored);
  assert.equal(restored!.state, "PENDING");
  assert.equal(restored!.supersededAt, null);
  assert.equal(restored!.codeHash, before.codeHash);
  assert.equal(f.state.challenges.filter((row) => row.email === email && row.state === "PENDING").length, 1);

  // A returning-login challenge shares the one-pending-per-normalized-email slot.
  const returning = f.seededReturningIdentity(email);
  const third = await issueReturningLoginChallenge(
    f.database,
    { email },
    { secret: SECRET, ip: IP, now: baseNow + 183_000, otpSource: () => 444_444 },
  );
  assert.equal(third.issued, true);
  assert.equal(returning.user.email, email);
  assert.equal(f.state.challenges.filter((row) => row.state === "PENDING" && row.email === email).length, 1);
  assert.equal(f.state.challenges.filter((row) => row.email === email && row.state === "SUPERSEDED").length, 2);
  assert.equal(invitation.email, email);
});

test("invitation challenge verification consumes once and enforces exact binding and expiry", async () => {
  const f = fixture();
  const owner = f.addUser("owner@example.invalid");
  const business = f.addBusiness(owner.id);
  const email = "verify@example.invalid";
  const customer = f.addCustomer(business.id, email);
  const { invitation, token } = f.addInvitation({
    businessId: business.id,
    customerId: customer.id,
    email,
  });
  const issued = await issueInvitationChallenge(
    f.database,
    { email, invitationToken: token },
    { secret: SECRET, ip: IP, now: baseNow, otpSource: () => 1234 },
  );
  assert.equal(issued.issued, true);
  const input = invitationVerifyInput(issued.challenge.id, email, invitation.id, "001234");

  const wrongChallenge = await f.transaction((tx) =>
    verifyClientChallenge(tx, { ...input, challengeId: randomUUID() }, {
      secret: SECRET,
      expectedPurpose: "INVITATION",
      ip: IP,
      now: baseNow + 1,
    }),
  );
  assert.deepEqual(wrongChallenge, { verified: false, reason: "invalid" });
  const wrongEmail = await f.transaction((tx) =>
    verifyClientChallenge(tx, { ...input, email: "wrong@example.invalid" }, {
      secret: SECRET,
      expectedPurpose: "INVITATION",
      ip: IP,
      now: baseNow + 2,
    }),
  );
  assert.deepEqual(wrongEmail, { verified: false, reason: "invalid" });
  const wrongInvitation = f.addCustomer(business.id, "second@example.invalid");
  const secondInvitation = f.addInvitation({
    businessId: business.id,
    customerId: wrongInvitation.id,
    email: "second@example.invalid",
  });
  const wrongBinding = await f.transaction((tx) =>
    verifyClientChallenge(tx, { ...input, invitationId: secondInvitation.invitation.id }, {
      secret: SECRET,
      expectedPurpose: "INVITATION",
      ip: IP,
      now: baseNow + 3,
    }),
  );
  assert.deepEqual(wrongBinding, { verified: false, reason: "invalid" });
  const wrongPurpose = await f.transaction((tx) =>
    verifyClientChallenge(tx, input, {
      secret: SECRET,
      expectedPurpose: "RETURNING_LOGIN",
      ip: IP,
      now: baseNow + 4,
    }),
  );
  assert.deepEqual(wrongPurpose, { verified: false, reason: "invalid" });
  assert.equal(f.state.challenges[0].attempts, 0);
  assert.equal(f.state.challenges[0].state, "PENDING");

  const verified = await f.transaction((tx) =>
    verifyClientChallenge(tx, input, {
      secret: SECRET,
      expectedPurpose: "INVITATION",
      ip: IP,
      now: baseNow + 5,
    }),
  );
  assert.equal(verified.verified, true);
  if (!verified.verified) return;
  assert.equal(verified.challenge.id, issued.challenge.id);
  assert.equal(verified.challenge.invitationId, invitation.id);
  assert.equal(verified.challenge.consumedAt.getTime(), baseNow + 5);
  assert.equal(f.state.challenges[0].state, "CONSUMED");
  assert.equal(f.state.challenges[0].attempts, 0);
  assert.equal(f.state.challenges[0].consumedAt!.getTime(), baseNow + 5);

  const reused = await f.transaction((tx) =>
    verifyClientChallenge(tx, input, {
      secret: SECRET,
      expectedPurpose: "INVITATION",
      ip: IP,
      now: baseNow + 6,
    }),
  );
  assert.deepEqual(reused, { verified: false, reason: "invalid" });
  assert.equal(f.state.challenges[0].attempts, 0);
  assert.equal(f.state.challenges[0].state, "CONSUMED");

  const expiredCustomer = f.addCustomer(business.id, "expiry@example.invalid");
  const expiredInvitation = f.addInvitation({
    businessId: business.id,
    customerId: expiredCustomer.id,
    email: expiredCustomer.email!,
  });
  const expiring = await issueInvitationChallenge(
    f.database,
    { email: expiredCustomer.email!, invitationToken: expiredInvitation.token },
    { secret: SECRET, ip: IP, now: baseNow + 10_000, otpSource: () => 2222 },
  );
  assert.equal(expiring.issued, true);
  const expiringRow = f.state.challenges.find((row) => row.id === expiring.challenge.id)!;
  const exactExpiry = await f.transaction((tx) =>
    verifyClientChallenge(
      tx,
      invitationVerifyInput(
        expiring.challenge.id,
        expiredCustomer.email!,
        expiredInvitation.invitation.id,
        "002222",
      ),
      {
        secret: SECRET,
        expectedPurpose: "INVITATION",
        ip: IP,
        now: expiringRow.expiresAt.getTime(),
      },
    ),
  );
  assert.deepEqual(exactExpiry, { verified: false, reason: "invalid" });
  assert.equal(expiringRow.attempts, 0);
  assert.equal(expiringRow.state, "PENDING");
  const justBefore = await f.transaction((tx) =>
    verifyClientChallenge(
      tx,
      invitationVerifyInput(
        expiring.challenge.id,
        expiredCustomer.email!,
        expiredInvitation.invitation.id,
        "000000",
      ),
      {
        secret: SECRET,
        expectedPurpose: "INVITATION",
        ip: IP,
        now: expiringRow.expiresAt.getTime() - 1,
      },
    ),
  );
  assert.deepEqual(justBefore, { verified: false, reason: "invalid" });
  assert.equal(expiringRow.attempts, 1);
});

test("invitation verification revalidates invitation state, customer email and active relationships", async () => {
  const f = fixture();
  const owner = f.addUser("owner@example.invalid");
  const business = f.addBusiness(owner.id);
  const email = "revalidate@example.invalid";
  const customer = f.addCustomer(business.id, email);
  const { invitation, token } = f.addInvitation({
    businessId: business.id,
    customerId: customer.id,
    email,
    expiresAt: new Date(baseNow + 10_000),
  });
  const issued = await issueInvitationChallenge(
    f.database,
    { email, invitationToken: token },
    { secret: SECRET, ip: IP, now: baseNow, otpSource: () => 1234 },
  );
  assert.equal(issued.issued, true);
  const input = invitationVerifyInput(issued.challenge.id, email, invitation.id, "001234");

  invitation.expiresAt = new Date(baseNow + 10_000);
  const expiredInvitation = await f.transaction((tx) =>
    verifyClientChallenge(tx, input, {
      secret: SECRET,
      expectedPurpose: "INVITATION",
      ip: IP,
      now: baseNow + 10_000,
    }),
  );
  assert.deepEqual(expiredInvitation, { verified: false, reason: "invalid" });
  assert.equal(f.state.challenges[0].attempts, 0);

  invitation.expiresAt = new Date(baseNow + 72 * HOUR_MS);
  const otherUser = f.addUser("other@example.invalid");
  const otherVerified = f.addVerifiedEmail(otherUser.id, email);
  f.addRelationship({
    businessId: business.id,
    customerId: customer.id,
    userId: otherUser.id,
    invitationId: invitation.id,
    verifiedEmailId: otherVerified.id,
    email,
  });
  const activeBlocked = await f.transaction((tx) =>
    verifyClientChallenge(tx, input, {
      secret: SECRET,
      expectedPurpose: "INVITATION",
      ip: IP,
      now: baseNow + 20_000,
    }),
  );
  assert.deepEqual(activeBlocked, { verified: false, reason: "invalid" });
  assert.equal(f.state.challenges[0].attempts, 0);

  f.state.relationships = [];
  invitation.state = "CANCELLED";
  const cancelled = await f.transaction((tx) =>
    verifyClientChallenge(tx, input, {
      secret: SECRET,
      expectedPurpose: "INVITATION",
      ip: IP,
      now: baseNow + 30_000,
    }),
  );
  assert.deepEqual(cancelled, { verified: false, reason: "invalid" });
  assert.equal(f.state.challenges[0].attempts, 0);

  invitation.state = "PENDING";
  customer.email = "changed@example.invalid";
  const changedEmail = await f.transaction((tx) =>
    verifyClientChallenge(tx, input, {
      secret: SECRET,
      expectedPurpose: "INVITATION",
      ip: IP,
      now: baseNow + 40_000,
    }),
  );
  assert.deepEqual(changedEmail, { verified: false, reason: "invalid" });
  assert.equal(f.state.challenges[0].attempts, 0);
});

test("three incorrect attempts persist and block the correct code; correct attempts do not increment", async () => {
  const f = fixture();
  const owner = f.addUser("owner@example.invalid");
  const business = f.addBusiness(owner.id);
  const email = "attempts@example.invalid";
  const customer = f.addCustomer(business.id, email);
  const { invitation, token } = f.addInvitation({
    businessId: business.id,
    customerId: customer.id,
    email,
  });
  const issued = await issueInvitationChallenge(
    f.database,
    { email, invitationToken: token },
    { secret: SECRET, ip: IP, now: baseNow, otpSource: () => 1234 },
  );
  assert.equal(issued.issued, true);
  const wrong = invitationVerifyInput(issued.challenge.id, email, invitation.id, "999999");
  const correct = invitationVerifyInput(issued.challenge.id, email, invitation.id, "001234");
  for (let attempt = 1; attempt <= 3; attempt++) {
    const result = await f.transaction((tx) =>
      verifyClientChallenge(tx, wrong, {
        secret: SECRET,
        expectedPurpose: "INVITATION",
        ip: IP,
        now: baseNow + attempt,
      }),
    );
    assert.deepEqual(result, { verified: false, reason: "invalid" });
    assert.equal(f.state.challenges[0].attempts, attempt);
    assert.equal(f.state.challenges[0].state, "PENDING");
  }
  const exhausted = await f.transaction((tx) =>
    verifyClientChallenge(tx, correct, {
      secret: SECRET,
      expectedPurpose: "INVITATION",
      ip: IP,
      now: baseNow + 4,
    }),
  );
  assert.deepEqual(exhausted, { verified: false, reason: "invalid" });
  assert.equal(f.state.challenges[0].attempts, 3);
  assert.equal(f.state.challenges[0].state, "PENDING");

  const secondEmail = "correct-after-two@example.invalid";
  const secondCustomer = f.addCustomer(business.id, secondEmail);
  const second = f.addInvitation({
    businessId: business.id,
    customerId: secondCustomer.id,
    email: secondEmail,
  });
  const secondIssued = await issueInvitationChallenge(
    f.database,
    { email: secondEmail, invitationToken: second.token },
    { secret: SECRET, ip: OTHER_IP, now: baseNow, otpSource: () => 4321 },
  );
  assert.equal(secondIssued.issued, true);
  const secondRow = f.state.challenges.find((row) => row.id === secondIssued.challenge.id)!;
  for (let attempt = 1; attempt <= 2; attempt++) {
    await f.transaction((tx) =>
      verifyClientChallenge(
        tx,
        invitationVerifyInput(secondIssued.challenge.id, secondEmail, second.invitation.id, "000000"),
        {
          secret: SECRET,
          expectedPurpose: "INVITATION",
          ip: OTHER_IP,
          now: baseNow + attempt,
        },
      ),
    );
  }
  assert.equal(secondRow.attempts, 2);
  const success = await f.transaction((tx) =>
    verifyClientChallenge(
      tx,
      invitationVerifyInput(secondIssued.challenge.id, secondEmail, second.invitation.id, "004321"),
      {
        secret: SECRET,
        expectedPurpose: "INVITATION",
        ip: OTHER_IP,
        now: baseNow + 3,
      },
    ),
  );
  assert.equal(success.verified, true);
  assert.equal(secondRow.state, "CONSUMED");
  assert.equal(secondRow.attempts, 2);
  assert.equal(secondRow.consumedAt!.getTime(), baseNow + 3);
});

test("identical numeric OTPs remain distinct across bound challenges", async () => {
  const f = fixture();
  const owner = f.addUser("owner@example.invalid");
  const business = f.addBusiness(owner.id);
  const firstEmail = "same-code-a@example.invalid";
  const secondEmail = "same-code-b@example.invalid";
  const firstCustomer = f.addCustomer(business.id, firstEmail);
  const secondCustomer = f.addCustomer(business.id, secondEmail);
  const firstInvitation = f.addInvitation({
    businessId: business.id,
    customerId: firstCustomer.id,
    email: firstEmail,
  });
  const secondInvitation = f.addInvitation({
    businessId: business.id,
    customerId: secondCustomer.id,
    email: secondEmail,
  });
  const first = await issueInvitationChallenge(
    f.database,
    { email: firstEmail, invitationToken: firstInvitation.token },
    { secret: SECRET, ip: IP, now: baseNow, otpSource: () => 1234 },
  );
  const second = await issueInvitationChallenge(
    f.database,
    { email: secondEmail, invitationToken: secondInvitation.token },
    { secret: SECRET, ip: IP, now: baseNow, otpSource: () => 1234 },
  );
  assert.equal(first.issued, true);
  assert.equal(second.issued, true);
  if (!first.issued || !second.issued) return;
  assert.equal(first.otp, second.otp);
  const same = await f.transaction((tx) =>
    verifyClientChallenge(
      tx,
      invitationVerifyInput(first.challenge.id, secondEmail, secondInvitation.invitation.id, "001234"),
      {
        secret: SECRET,
        expectedPurpose: "INVITATION",
        ip: IP,
        now: baseNow + 1,
      },
    ),
  );
  assert.deepEqual(same, { verified: false, reason: "invalid" });
  assert.equal(f.state.challenges.find((row) => row.id === first.challenge.id)!.attempts, 0);
  assert.equal(f.state.challenges.find((row) => row.id === second.challenge.id)!.attempts, 0);
  for (const [entry, email] of [
    [first, firstEmail],
    [second, secondEmail],
  ] as const) {
    const result = await f.transaction((tx) =>
      verifyClientChallenge(
        tx,
        invitationVerifyInput(
          entry.challenge.id,
          email,
          entry.challenge.invitationId!,
          entry.otp,
        ),
        {
          secret: SECRET,
          expectedPurpose: "INVITATION",
          ip: IP,
          now: baseNow + 2,
        },
      ),
    );
    assert.equal(result.verified, true);
  }
});

test("returning-login verification revalidates current identity, verified email and active relationship", async () => {
  const f = fixture();
  const seeded = f.seededReturningIdentity("returning-verify@example.invalid");
  const issued = await issueReturningLoginChallenge(
    f.database,
    { email: seeded.user.email },
    { secret: SECRET, ip: IP, now: baseNow, otpSource: () => 4321 },
  );
  assert.equal(issued.issued, true);
  const input = returningVerifyInput(
    issued.challenge.id,
    seeded.user.email,
    seeded.user.id,
    seeded.verified.id,
    "004321",
  );

  seeded.user.emailVerified = false;
  const unverified = await f.transaction((tx) =>
    verifyClientChallenge(tx, input, {
      secret: SECRET,
      expectedPurpose: "RETURNING_LOGIN",
      ip: IP,
      now: baseNow + 1,
    }),
  );
  assert.deepEqual(unverified, { verified: false, reason: "invalid" });
  seeded.user.emailVerified = true;

  seeded.relationship.state = "REVOKED";
  const revoked = await f.transaction((tx) =>
    verifyClientChallenge(tx, input, {
      secret: SECRET,
      expectedPurpose: "RETURNING_LOGIN",
      ip: IP,
      now: baseNow + 2,
    }),
  );
  assert.deepEqual(revoked, { verified: false, reason: "invalid" });
  seeded.relationship.state = "ACTIVE";

  seeded.user.email = "changed-current@example.invalid";
  const changedEmail = await f.transaction((tx) =>
    verifyClientChallenge(tx, input, {
      secret: SECRET,
      expectedPurpose: "RETURNING_LOGIN",
      ip: IP,
      now: baseNow + 3,
    }),
  );
  assert.deepEqual(changedEmail, { verified: false, reason: "invalid" });
  seeded.user.email = seeded.verified.email;

  f.state.verifiedEmails = f.state.verifiedEmails.filter(
    (row) => row.id !== seeded.verified.id,
  );
  const missingVerified = await f.transaction((tx) =>
    verifyClientChallenge(tx, input, {
      secret: SECRET,
      expectedPurpose: "RETURNING_LOGIN",
      ip: IP,
      now: baseNow + 4,
    }),
  );
  assert.deepEqual(missingVerified, { verified: false, reason: "invalid" });
  assert.equal(f.state.challenges[0].attempts, 0);
  assert.equal(f.state.challenges[0].state, "PENDING");

  f.addVerifiedEmail(seeded.user.id, seeded.user.email, seeded.verified.id);
  const verified = await f.transaction((tx) =>
    verifyClientChallenge(tx, input, {
      secret: SECRET,
      expectedPurpose: "RETURNING_LOGIN",
      ip: IP,
      now: baseNow + 5,
    }),
  );
  assert.equal(verified.verified, true);
  assert.equal(f.state.challenges[0].state, "CONSUMED");
  assert.equal(f.state.challenges[0].attempts, 0);
  assert.equal(f.state.challenges[0].consumedAt!.getTime(), baseNow + 5);

  const wrongPurpose = await f.transaction((tx) =>
    verifyClientChallenge(tx, input, {
      secret: SECRET,
      expectedPurpose: "INVITATION",
      ip: IP,
      now: baseNow + 6,
    }),
  );
  assert.deepEqual(wrongPurpose, { verified: false, reason: "invalid" });
});

test("verification transaction rollback restores consumption and failed-attempt accounting", async () => {
  const f = fixture();
  const owner = f.addUser("owner@example.invalid");
  const business = f.addBusiness(owner.id);
  const email = "rollback@example.invalid";
  const customer = f.addCustomer(business.id, email);
  const { invitation, token } = f.addInvitation({
    businessId: business.id,
    customerId: customer.id,
    email,
  });
  const issued = await issueInvitationChallenge(
    f.database,
    { email, invitationToken: token },
    { secret: SECRET, ip: IP, now: baseNow, otpSource: () => 1234 },
  );
  assert.equal(issued.issued, true);
  const wrong = invitationVerifyInput(issued.challenge.id, email, invitation.id, "999999");
  const correct = invitationVerifyInput(issued.challenge.id, email, invitation.id, "001234");

  await assert.rejects(
    f.database.$transaction(async (tx) => {
      const result = await verifyClientChallenge(
        tx as unknown as ClientChallengeVerificationDatabase,
        wrong,
        { secret: SECRET, expectedPurpose: "INVITATION", ip: IP, now: baseNow + 1 },
      );
      assert.equal(result.verified, false);
      throw new Error("caller aborted transaction");
    }),
    /caller aborted transaction/,
  );
  assert.equal(f.state.challenges[0].attempts, 0);

  await assert.rejects(
    f.database.$transaction(async (tx) => {
      const result = await verifyClientChallenge(
        tx as unknown as ClientChallengeVerificationDatabase,
        correct,
        { secret: SECRET, expectedPurpose: "INVITATION", ip: IP, now: baseNow + 2 },
      );
      assert.equal(result.verified, true);
      throw new Error("future finalization failed");
    }),
    /future finalization failed/,
  );
  assert.equal(f.state.challenges[0].state, "PENDING");
  assert.equal(f.state.challenges[0].consumedAt, null);

  // A normal failed result committed by the caller persists the attempt and
  // still allows a later correct submission.
  const failed = await f.transaction((tx) =>
    verifyClientChallenge(tx, wrong, {
      secret: SECRET,
      expectedPurpose: "INVITATION",
      ip: IP,
      now: baseNow + 3,
    }),
  );
  assert.deepEqual(failed, { verified: false, reason: "invalid" });
  assert.equal(f.state.challenges[0].attempts, 1);
  const success = await f.transaction((tx) =>
    verifyClientChallenge(tx, correct, {
      secret: SECRET,
      expectedPurpose: "INVITATION",
      ip: IP,
      now: baseNow + 4,
    }),
  );
  assert.equal(success.verified, true);
  assert.equal(f.state.challenges[0].state, "CONSUMED");
  assert.equal(f.state.challenges[0].attempts, 1);
});

test("concurrent correct and incorrect verification cannot bypass limits", async () => {
  const f = fixture();
  const owner = f.addUser("owner@example.invalid");
  const business = f.addBusiness(owner.id);
  const email = "concurrent-verify@example.invalid";
  const customer = f.addCustomer(business.id, email);
  const { invitation, token } = f.addInvitation({
    businessId: business.id,
    customerId: customer.id,
    email,
  });
  const issued = await issueInvitationChallenge(
    f.database,
    { email, invitationToken: token },
    { secret: SECRET, ip: IP, now: baseNow, otpSource: () => 1234 },
  );
  assert.equal(issued.issued, true);
  const result = await Promise.all([
    f.transaction((tx) =>
      verifyClientChallenge(
        tx,
        invitationVerifyInput(issued.challenge.id, email, invitation.id, "999999"),
        { secret: SECRET, expectedPurpose: "INVITATION", ip: IP, now: baseNow + 1 },
      ),
    ),
    f.transaction((tx) =>
      verifyClientChallenge(
        tx,
        invitationVerifyInput(issued.challenge.id, email, invitation.id, "001234"),
        { secret: SECRET, expectedPurpose: "INVITATION", ip: IP, now: baseNow + 1 },
      ),
    ),
  ]);
  assert.deepEqual(result.map((entry) => entry.verified).sort(), [false, true]);
  const row = f.state.challenges[0];
  assert.equal(row.state, "CONSUMED");
  assert.ok(row.attempts <= 1);
  assert.equal(row.consumedAt!.getTime(), baseNow + 1);

  const twoCorrectEmail = "concurrent-correct@example.invalid";
  const secondCustomer = f.addCustomer(business.id, twoCorrectEmail);
  const second = f.addInvitation({
    businessId: business.id,
    customerId: secondCustomer.id,
    email: twoCorrectEmail,
  });
  const secondIssued = await issueInvitationChallenge(
    f.database,
    { email: twoCorrectEmail, invitationToken: second.token },
    { secret: SECRET, ip: OTHER_IP, now: baseNow, otpSource: () => 7777 },
  );
  assert.equal(secondIssued.issued, true);
  const twoCorrect = await Promise.all([
    f.transaction((tx) =>
      verifyClientChallenge(
        tx,
        invitationVerifyInput(secondIssued.challenge.id, twoCorrectEmail, second.invitation.id, "007777"),
        { secret: SECRET, expectedPurpose: "INVITATION", ip: OTHER_IP, now: baseNow + 1 },
      ),
    ),
    f.transaction((tx) =>
      verifyClientChallenge(
        tx,
        invitationVerifyInput(secondIssued.challenge.id, twoCorrectEmail, second.invitation.id, "007777"),
        { secret: SECRET, expectedPurpose: "INVITATION", ip: OTHER_IP, now: baseNow + 1 },
      ),
    ),
  ]);
  assert.deepEqual(twoCorrect.map((entry) => entry.verified).sort(), [false, true]);
  const secondRow = f.state.challenges.find((row) => row.id === secondIssued.challenge.id)!;
  assert.equal(secondRow.state, "CONSUMED");
  assert.equal(secondRow.attempts, 0);
});

test("invitation cancellation, reissue and customer email correction supersede issued challenges", async () => {
  const f = fixture();
  const owner = f.addUser("owner@example.invalid");
  const business = f.addBusiness(owner.id, "business-owner");

  const cancelEmail = "cancel-case@example.invalid";
  const cancelCustomer = f.addCustomer(business.id, cancelEmail, "customer-cancel");
  const cancelEntry = f.addInvitation({
    businessId: business.id,
    customerId: cancelCustomer.id,
    email: cancelEmail,
  });
  const cancelIssue = await issueInvitationChallenge(
    f.database,
    { email: cancelEmail, invitationToken: cancelEntry.token },
    { secret: SECRET, ip: IP, now: baseNow, otpSource: () => 1111 },
  );
  assert.equal(cancelIssue.issued, true);
  await cancelInvitation(
    f.database as unknown as Parameters<typeof cancelInvitation>[0],
    identity(owner.id),
    cancelCustomer.id,
    cancelEntry.invitation.id,
  );
  const cancelRow = f.state.challenges.find((row) => row.id === cancelIssue.challenge.id)!;
  assert.equal(cancelRow.state, "SUPERSEDED");
  assert.equal(
    (
      await f.transaction((tx) =>
        verifyClientChallenge(
          tx,
          invitationVerifyInput(cancelIssue.challenge.id, cancelEmail, cancelEntry.invitation.id, "001111"),
          { secret: SECRET, expectedPurpose: "INVITATION", ip: IP, now: baseNow + 1 },
        ),
      )
    ).verified,
    false,
  );
  assert.equal(cancelRow.attempts, 0);

  const reissueEmail = "reissue-case@example.invalid";
  const reissueCustomer = f.addCustomer(business.id, reissueEmail, "customer-reissue");
  const reissueEntry = f.addInvitation({
    businessId: business.id,
    customerId: reissueCustomer.id,
    email: reissueEmail,
  });
  const reissueIssue = await issueInvitationChallenge(
    f.database,
    { email: reissueEmail, invitationToken: reissueEntry.token },
    { secret: SECRET, ip: IP, now: baseNow, otpSource: () => 2222 },
  );
  assert.equal(reissueIssue.issued, true);
  const reissued = await reissueInvitation(
    f.database as unknown as Parameters<typeof reissueInvitation>[0],
    identity(owner.id),
    reissueCustomer.id,
  );
  assert.equal(reissued.invitation.state, "PENDING");
  const reissueRow = f.state.challenges.find((row) => row.id === reissueIssue.challenge.id)!;
  assert.equal(reissueRow.state, "SUPERSEDED");
  assert.equal(
    (
      await f.transaction((tx) =>
        verifyClientChallenge(
          tx,
          invitationVerifyInput(reissueIssue.challenge.id, reissueEmail, reissueEntry.invitation.id, "002222"),
          { secret: SECRET, expectedPurpose: "INVITATION", ip: IP, now: baseNow + 1 },
        ),
      )
    ).verified,
    false,
  );

  const correctionEmail = "correction-old@example.invalid";
  const correctionCustomer = f.addCustomer(business.id, correctionEmail, "customer-correction");
  const correctionEntry = f.addInvitation({
    businessId: business.id,
    customerId: correctionCustomer.id,
    email: correctionEmail,
  });
  const correctionIssue = await issueInvitationChallenge(
    f.database,
    { email: correctionEmail, invitationToken: correctionEntry.token },
    { secret: SECRET, ip: IP, now: baseNow, otpSource: () => 3333 },
  );
  assert.equal(correctionIssue.issued, true);
  await updateCustomer(
    f.database as unknown as Parameters<typeof updateCustomer>[0],
    identity(owner.id),
    correctionCustomer.id,
    { email: "correction-new@example.invalid" },
  );
  const correctionRow = f.state.challenges.find(
    (row) => row.id === correctionIssue.challenge.id,
  )!;
  assert.equal(correctionRow.state, "SUPERSEDED");
  assert.equal(correctionEntry.invitation.state, "CANCELLED");
  assert.equal(
    (
      await f.transaction((tx) =>
        verifyClientChallenge(
          tx,
          invitationVerifyInput(correctionIssue.challenge.id, correctionEmail, correctionEntry.invitation.id, "003333"),
          { secret: SECRET, expectedPurpose: "INVITATION", ip: IP, now: baseNow + 1 },
        ),
      )
    ).verified,
    false,
  );
  assert.equal(f.state.users.some((row) => row.email.startsWith("client")), false);
  assert.equal(f.state.relationships.length, 0);
});

test("issuance limits enforce email cooldown/hour and IP minute/hour with an unresolved-IP fallback", async () => {
  const f = fixture();
  const owner = f.addUser("owner@example.invalid");
  const business = f.addBusiness(owner.id);
  const createInvitation = (label: string) => {
    const email = `limit-${label}@example.invalid`;
    const customer = f.addCustomer(business.id, email);
    return { email, ...f.addInvitation({ businessId: business.id, customerId: customer.id, email }) };
  };
  const first = createInvitation("email-one");
  const issued = await issueInvitationChallenge(
    f.database,
    { email: first.email, invitationToken: first.token },
    { secret: SECRET, ip: IP, now: baseNow, otpSource: () => 1234 },
  );
  assert.equal(issued.issued, true);
  await assert.rejects(
    issueInvitationChallenge(
      f.database,
      { email: first.email, invitationToken: first.token },
      { secret: SECRET, ip: IP, now: baseNow + 1_000, otpSource: () => 1234 },
    ),
    (error: unknown) => error instanceof RequestError && error.status === 429,
  );
  // All applicable scopes were consumed even though one rule denied.
  const key = (scope: string, subject: string) => expectedLimitKey(scope, subject);
  assert.equal(
    f.state.rateLimits.find((row) => row.key === key("client-challenge-issue-email-hour", `email:${first.email}`))?.count,
    2,
  );
  assert.equal(
    f.state.rateLimits.find((row) => row.key === key("client-challenge-issue-ip-minute", `ip:${IP}`))?.count,
    2,
  );
  assert.equal(
    f.state.rateLimits.find((row) => row.key === key("client-challenge-issue-ip-hour", `ip:${IP}`))?.count,
    2,
  );
  const afterCooldown = await issueInvitationChallenge(
    f.database,
    { email: first.email, invitationToken: first.token },
    { secret: SECRET, ip: IP, now: baseNow + 61_000, otpSource: () => 1234 },
  );
  assert.equal(afterCooldown.issued, true);

  const hourly = createInvitation("hourly");
  for (let index = 0; index < 5; index++) {
    const result = await issueInvitationChallenge(
      f.database,
      { email: hourly.email, invitationToken: hourly.token },
      {
        secret: SECRET,
        ip: OTHER_IP,
        now: baseNow + index * 61_000,
        otpSource: () => 1234,
      },
    );
    assert.equal(result.issued, true);
  }
  await assert.rejects(
    issueInvitationChallenge(
      f.database,
      { email: hourly.email, invitationToken: hourly.token },
      {
        secret: SECRET,
        ip: OTHER_IP,
        now: baseNow + 5 * 61_000,
        otpSource: () => 1234,
      },
    ),
    (error: unknown) => error instanceof RequestError && error.status === 429,
  );

  const ipMinuteEntries = Array.from({ length: 6 }, (_, index) =>
    createInvitation(`ip-minute-${index}`),
  );
  for (let index = 0; index < 5; index++) {
    const entry = ipMinuteEntries[index];
    const result = await issueInvitationChallenge(
      f.database,
      { email: entry.email, invitationToken: entry.token },
      { secret: SECRET, ip: "203.0.113.10", now: baseNow, otpSource: () => 1234 },
    );
    assert.equal(result.issued, true);
  }
  await assert.rejects(
    issueInvitationChallenge(
      f.database,
      { email: ipMinuteEntries[5].email, invitationToken: ipMinuteEntries[5].token },
      { secret: SECRET, ip: "203.0.113.10", now: baseNow, otpSource: () => 1234 },
    ),
    (error: unknown) => error instanceof RequestError && error.status === 429,
  );

  assert.equal(normalizeClientIpSubject(null), UNRESOLVED_CLIENT_IP);
  assert.equal(normalizeClientIpSubject("  "), UNRESOLVED_CLIENT_IP);
  assert.equal(normalizeClientIpSubject("2001:DB8::1"), "2001:db8::1");
  assert.equal(await consumeClientChallengeIssueLimits(f.database, SECRET, "fallback-a@example.invalid", null, baseNow), true);
  const fallbackKey = key("client-challenge-issue-ip-minute", `ip:${UNRESOLVED_CLIENT_IP}`);
  assert.ok(f.state.rateLimits.some((row) => row.key === fallbackKey));

  const ipHourEmail = "ip-hour@example.invalid";
  for (let index = 0; index < 20; index++) {
    assert.equal(
      await consumeClientChallengeIssueLimits(
        f.database,
        SECRET,
        `ip-hour-${index}@example.invalid`,
        "192.0.2.50",
        baseNow + index * 61_000,
      ),
      true,
    );
  }
  assert.equal(
    await consumeClientChallengeIssueLimits(
      f.database,
      SECRET,
      ipHourEmail,
      "192.0.2.50",
      baseNow + 20 * 61_000,
    ),
    false,
  );
  // Distinct emails/IP budgets remain independent; keys never contain raw values.
  assert.equal(
    await consumeClientChallengeIssueLimits(
      f.database,
      SECRET,
      "fallback-b@example.invalid",
      "192.0.2.51",
      baseNow,
    ),
    true,
  );
  assert.equal(
    f.state.rateLimits.some((row) => /@example\.invalid|203\.0\.113|no-trusted-ip/.test(row.key)),
    false,
  );
});

test("verification limits return rate_limited for email and unresolved IP buckets", async () => {
  const f = fixture();
  const limitedEmail = "verify-limit@example.invalid";
  for (let attempt = 0; attempt < 10; attempt++) {
    const result = await f.transaction((tx) =>
      verifyClientChallenge(
        tx,
        invitationVerifyInput(
          randomUUID(),
          limitedEmail,
          randomUUID(),
          "123456",
        ),
        {
          secret: SECRET,
          expectedPurpose: "INVITATION",
          ip: IP,
          now: baseNow,
        },
      ),
    );
    assert.deepEqual(result, { verified: false, reason: "invalid" });
  }
  const emailLimited = await f.transaction((tx) =>
    verifyClientChallenge(
      tx,
      invitationVerifyInput(
        randomUUID(),
        limitedEmail,
        randomUUID(),
        "123456",
      ),
      { secret: SECRET, expectedPurpose: "INVITATION", ip: IP, now: baseNow },
    ),
  );
  assert.deepEqual(emailLimited, { verified: false, reason: "rate_limited" });

  for (let index = 0; index < 20; index++) {
    const result = await f.transaction((tx) =>
      verifyClientChallenge(
        tx,
        invitationVerifyInput(
          randomUUID(),
          `verify-ip-limit-${index}@example.invalid`,
          randomUUID(),
          "123456",
        ),
        {
          secret: SECRET,
          expectedPurpose: "INVITATION",
          ip: null,
          now: baseNow,
        },
      ),
    );
    assert.deepEqual(result, { verified: false, reason: "invalid" });
  }
  const ipLimited = await f.transaction((tx) =>
    verifyClientChallenge(
      tx,
      invitationVerifyInput(
        randomUUID(),
        "verify-ip-limit-new@example.invalid",
        randomUUID(),
        "123456",
      ),
      { secret: SECRET, expectedPurpose: "INVITATION", ip: null, now: baseNow },
    ),
  );
  assert.deepEqual(ipLimited, { verified: false, reason: "rate_limited" });
  assert.equal(
    await consumeClientChallengeVerificationLimits(
      f.database,
      SECRET,
      "verify-ip-limit-new@example.invalid",
      null,
      baseNow,
    ),
    false,
  );
  assert.equal(
    f.state.rateLimits.some((row) => /@example\.invalid/.test(row.key)),
    false,
  );
});

test("delivery is bounded, redacted and never mutates stale or replacement challenge state", async (t) => {
  const logs: unknown[][] = [];
  t.mock.method(console, "error", (...args: unknown[]) => logs.push(args));
  const failed = await deliverClientChallengeOtp(
    {
      sendEmail: async () => {
        throw new Error("private smtp detail");
      },
      deadlineMs: 20,
    },
    { email: "client@example.invalid", otp: "001234" },
  );
  assert.equal(failed, "failed");
  assert.deepEqual(logs, [["client_challenge_delivery_failed"]]);

  logs.length = 0;
  let resolveSend: (() => void) | undefined;
  const sending = deliverClientChallengeOtp(
    {
      sendEmail: () => new Promise<void>((resolve) => {
        resolveSend = resolve;
      }),
      deadlineMs: 10,
    },
    { email: "client@example.invalid", otp: "001234" },
  );
  const uncertain = await sending;
  assert.equal(uncertain, "uncertain");
  assert.deepEqual(logs, [["client_challenge_delivery_uncertain"]]);
  resolveSend?.();

  // Late completion has no database handle and cannot alter replacement state.
  const f = fixture();
  const replacement = {
    id: randomUUID(),
    purpose: "RETURNING_LOGIN" as const,
    state: "PENDING" as const,
    invitationId: null,
    userId: "user-1",
    verifiedEmailId: "verified-1",
    email: "late@example.invalid",
    codeHash: "a".repeat(64),
    attempts: 0,
    expiresAt: new Date(baseNow + LIFETIME),
    consumedAt: null,
    supersededAt: null,
    createdAt: new Date(baseNow),
  };
  f.state.challenges.push(replacement);
  const before = JSON.stringify(f.state.challenges);
  const deferred = deliverClientChallengeOtp(
    {
      sendEmail: () => new Promise<void>((resolve) => {
        resolveSend = resolve;
      }),
      deadlineMs: 100,
    },
    { email: "late@example.invalid", otp: "009999" },
  );
  resolveSend?.();
  assert.equal(await deferred, "accepted");
  assert.equal(JSON.stringify(f.state.challenges), before);
  assert.equal(f.state.challenges[0].state, "PENDING");
});

function endpoint(f: ReturnType<typeof authFixture>, name: string) {
  const api = f.auth.api as unknown as Record<
    string,
    (input: {
      body: unknown;
      headers?: Headers;
      returnHeaders?: boolean;
    }) => Promise<unknown>
  >;
  return api[name];
}

const ISSUE_CHALLENGE_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function assertIssuedResponse(result: unknown, expectedId?: string) {
  assert.ok(result !== null && typeof result === "object");
  const shaped = result as Record<string, unknown>;
  assert.deepEqual(Object.keys(shaped).sort(), ["challengeId", "success"]);
  assert.equal(shaped.success, true);
  assert.equal(typeof shaped.challengeId, "string");
  assert.match(shaped.challengeId as string, ISSUE_CHALLENGE_ID);
  if (expectedId) assert.equal(shaped.challengeId, expectedId);
  return shaped.challengeId as string;
}

async function expectApiFailure(
  run: () => Promise<unknown>,
  statusCode: number,
  message: RegExp,
) {
  try {
    await run();
    assert.fail("Expected a safe API error.");
  } catch (error) {
    assert.ok(error instanceof Error);
    const shaped = error as Error & {
      statusCode?: number;
      status?: number;
      body?: { message?: unknown };
    };
    assert.equal(shaped.statusCode ?? shaped.status, statusCode);
    const publicMessage =
      typeof shaped.body?.message === "string" ? shaped.body.message : shaped.message;
    assert.match(publicMessage, message);
    return shaped;
  }
}

test("server-only plugin issues generic responses only after commit and exposes no verification route", async () => {
  const f = fixture();
  const owner = f.addUser("owner@example.invalid");
  const business = f.addBusiness(owner.id);
  const email = "plugin@example.invalid";
  const customer = f.addCustomer(business.id, email);
  const { invitation, token } = f.addInvitation({
    businessId: business.id,
    customerId: customer.id,
    email,
  });
  const sent: AuthEmail[] = [];
  let countAtSend = -1;
  let clock = baseNow;
  const auth = authFixture({
    clientChallenges: {
      database: () => f.database,
      otpSource: () => 1234,
      clock: () => clock,
      deliveryDeadlineMs: 50,
    },
    sendEmail: async (message) => {
      sent.push(message);
      countAtSend = f.state.challenges.length;
    },
  });
  const issue = endpoint(auth, "issueInvitationChallenge");
  const result = await issue({
    body: { email, invitationToken: token },
    headers: new Headers(),
  });
  assertIssuedResponse(result, f.state.challenges[0]?.id ?? "");
  assert.equal(countAtSend, 1);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, email);
  assert.match(sent[0].text, /001234/);
  assert.doesNotMatch(sent[0].text, new RegExp(token));
  assert.equal(f.state.challenges.length, 1);
  assert.equal(f.state.challenges[0].state, "PENDING");
  assert.equal(
    (result as { challengeId: string }).challengeId,
    f.state.challenges[0].id,
  );
  assert.doesNotMatch(JSON.stringify(f.state.challenges), /001234/);
  assert.doesNotMatch(JSON.stringify(result), /001234|hash|client@example\.invalid/i);
  assert.equal(auth.records.user.length, 0);
  assert.equal(auth.records.session.length, 0);
  assert.equal(auth.records.account.length, 0);
  assert.equal(f.state.users.length, 1);
  assert.equal(f.state.relationships.length, 0);

  const verification = await f.transaction((tx) =>
    verifyClientChallenge(
      tx,
      invitationVerifyInput(
        f.state.challenges[0].id,
        email,
        invitation.id,
        "001234",
      ),
      {
        secret: AUTH_SECRET,
        expectedPurpose: "INVITATION",
        ip: null,
        now: baseNow + 1,
      },
    ),
  );
  assert.equal(verification.verified, true);

  clock += 61_000;
  const headersResult = await issue({
    body: { email, invitationToken: token },
    headers: new Headers(),
    returnHeaders: true,
  }) as { headers: Headers; response: unknown };
  const secondPending = f.state.challenges.find((row) => row.state === "PENDING");
  assert.ok(secondPending);
  assertIssuedResponse(headersResult.response, secondPending.id);
  assert.match(headersResult.headers.get("cache-control") ?? "", /no-store/);
  assert.equal(sent.length, 2);
  assert.match(sent[1].text, /001234/);

  const ineligibleEmail = "plugin-ineligible@example.invalid";
  const invalid = await issue({
    body: { email: ineligibleEmail, invitationToken: randomBytes(32).toString("base64url") },
    headers: new Headers(),
  });
  const decoyId = assertIssuedResponse(invalid);
  assert.equal(f.state.challenges.some((row) => row.id === decoyId), false);
  assert.equal(sent.length, 2);

  const returningEmail = "plugin-returning@example.invalid";
  const seeded = f.seededReturningIdentity(returningEmail);
  auth.records.user.length = 0;
  const returningAuth = authFixture({
    clientChallenges: {
      database: () => f.database,
      otpSource: () => 78,
      clock: () => clock,
      deliveryDeadlineMs: 50,
    },
    sendEmail: async (message) => {
      sent.push(message);
    },
  });
  const issueReturning = endpoint(returningAuth, "issueReturningLoginChallenge");
  const returning = await issueReturning({
    body: { email: returningEmail },
    headers: new Headers(),
  });
  const returningPending = f.state.challenges.find(
    (row) => row.email === returningEmail && row.state === "PENDING",
  );
  assert.ok(returningPending);
  assertIssuedResponse(returning, returningPending.id);
  assert.equal(returningPending?.userId, seeded.user.id);
  const ineligible = await issueReturning({
    body: { email: "missing-plugin@example.invalid" },
    headers: new Headers(),
  });
  const returningDecoy = assertIssuedResponse(ineligible);
  assert.equal(f.state.challenges.some((row) => row.id === returningDecoy), false);
  assert.equal(sent.length, 3);
  assert.match(sent[2].text, /000078/);

  const publicRoute = await auth.post("issueInvitationChallenge", {
    email,
    invitationToken: token,
  });
  assert.equal(publicRoute.status, 404);
  assert.equal((auth.auth.api as unknown as Record<string, unknown>).verifyClientChallenge, undefined);
  assert.equal((auth.auth.api as unknown as Record<string, unknown>).verifyChallenge, undefined);
});

test("plugin rate limits, validation and unexpected failures are generic and redacted", async (t) => {
  const logs: unknown[][] = [];
  t.mock.method(console, "error", (...args: unknown[]) => logs.push(args));
  const f = fixture();
  const owner = f.addUser("owner@example.invalid");
  const business = f.addBusiness(owner.id);
  const email = "generic@example.invalid";
  const customer = f.addCustomer(business.id, email);
  const entry = f.addInvitation({
    businessId: business.id,
    customerId: customer.id,
    email,
  });
  const auth = authFixture({
    clientChallenges: {
      database: () => f.database,
      otpSource: () => 1234,
      clock: () => baseNow,
      deliveryDeadlineMs: 50,
    },
  });
  const issue = endpoint(auth, "issueInvitationChallenge");
  const issuedRateLimited = await issue({
    body: { email, invitationToken: entry.token },
    headers: new Headers(),
  });
  assertIssuedResponse(issuedRateLimited, f.state.challenges[0].id);
  await expectApiFailure(
    () =>
      endpoint(auth, "issueInvitationChallenge")({
        body: { email, invitationToken: entry.token },
        headers: new Headers(),
      }),
    429,
    /Please wait before trying again/,
  );
  const secondEmail = "ineligible-generic@example.invalid";
  const secondIneligible = await endpoint(auth, "issueInvitationChallenge")({
    body: { email: secondEmail, invitationToken: randomBytes(32).toString("base64url") },
    headers: new Headers(),
  });
  const secondDecoy = assertIssuedResponse(secondIneligible);
  assert.equal(f.state.challenges.some((row) => row.id === secondDecoy), false);

  const invalidBodyError = await expectApiFailure(
    () =>
      endpoint(auth, "issueInvitationChallenge")({
        body: { email, invitationToken: entry.token, extra: "field" },
        headers: new Headers(),
      }),
    400,
    /Unrecognized key|Invalid/i,
  );
  assert.doesNotMatch(JSON.stringify(invalidBodyError), /synthetic|postgresql|BETTER_AUTH_SECRET/);

  const broken = authFixture({
    clientChallenges: {
      database: () => {
        throw new Error("private postgresql://synthetic:secret@provider/db");
      },
      clock: () => baseNow,
    },
  });
  const failure = await expectApiFailure(
    () =>
      endpoint(broken, "issueReturningLoginChallenge")({
        body: { email: "failure@example.invalid" },
        headers: new Headers(),
      }),
    500,
    /Unable to complete this request/,
  );
  assert.doesNotMatch(JSON.stringify(failure), /private|postgresql|synthetic|provider/);
  assert.ok(logs.some((entryLogs) => JSON.stringify(entryLogs) === JSON.stringify(["client_challenge_operation_failed"])));
  assert.equal(logs.flat().some((value) => /private|postgresql|synthetic/.test(String(value))), false);

  const deliveryLogs: unknown[][] = [];
  t.mock.method(console, "error", (...args: unknown[]) => deliveryLogs.push(args));
  const deliveryFailed = f.addCustomer(business.id, "delivery-failed@example.invalid");
  const deliveryEntry = f.addInvitation({
    businessId: business.id,
    customerId: deliveryFailed.id,
    email: deliveryFailed.email!,
  });
  const failedFixture = authFixture({
    clientChallenges: {
      database: () => f.database,
      clock: () => baseNow + 61_000,
      otpSource: () => 1234,
      deliveryDeadlineMs: 20,
    },
    sendEmail: async () => {
      throw new Error("smtp secret detail");
    },
  });
  const failedResult = await endpoint(failedFixture, "issueInvitationChallenge")({
    body: { email: deliveryFailed.email!, invitationToken: deliveryEntry.token },
    headers: new Headers(),
  });
  assertIssuedResponse(failedResult);
  assert.ok(deliveryLogs.some((entryLogs) => entryLogs[0] === "client_challenge_delivery_failed"));
  assert.equal(deliveryLogs.flat().some((value) => /smtp|secret/.test(String(value))), false);

  const uncertainEmail = "delivery-uncertain@example.invalid";
  const uncertainCustomer = f.addCustomer(business.id, uncertainEmail);
  const uncertainEntry = f.addInvitation({
    businessId: business.id,
    customerId: uncertainCustomer.id,
    email: uncertainEmail,
  });
  const uncertainFixture = authFixture({
    clientChallenges: {
      database: () => f.database,
      clock: () => baseNow + 122_000,
      otpSource: () => 1234,
      deliveryDeadlineMs: 15,
    },
    sendEmail: () => new Promise<void>(() => {}),
  });
  const started = Date.now();
  const uncertainResult = await endpoint(uncertainFixture, "issueInvitationChallenge")({
    body: { email: uncertainEmail, invitationToken: uncertainEntry.token },
    headers: new Headers(),
  });
  assertIssuedResponse(uncertainResult);
  assert.ok(Date.now() - started < 1_000);
  assert.ok(deliveryLogs.some((entryLogs) => entryLogs[0] === "client_challenge_delivery_uncertain"));
});

async function pluginAcceptanceCase(options: {
  email?: string;
  now?: number;
} = {}) {
  const f = fixture();
  const owner = f.addUser("plugin-owner@example.invalid");
  const business = f.addBusiness(owner.id);
  const email = options.email ?? "plugin-acceptance@example.invalid";
  const customer = f.addCustomer(business.id, email);
  const entry = f.addInvitation({
    businessId: business.id,
    customerId: customer.id,
    email,
  });
  const now = options.now ?? baseNow;
  const issued = await issueInvitationChallenge(
    f.database,
    { email, invitationToken: entry.token },
    { secret: AUTH_SECRET, ip: IP, now, otpSource: () => 2468 },
  );
  assert.equal(issued.issued, true);
  if (!issued.issued) throw new Error("Plugin acceptance challenge was not issued.");
  return {
    f,
    owner,
    business,
    customer,
    email,
    invitation: entry.invitation,
    token: entry.token,
    challenge: issued.challenge,
    otp: issued.otp,
    now,
    body: clientAcceptanceBody({
      token: entry.token,
      email,
      challengeId: issued.challenge.id,
      otp: issued.otp,
    }),
  };
}

function sharedAuthRecords(f: ReturnType<typeof fixture>) {
  return {
    user: f.state.users as unknown as Record<string, unknown>[],
    session: f.state.sessions as unknown as Record<string, unknown>[],
    account: f.state.accounts as unknown as Record<string, unknown>[],
    verification: [],
    rateLimit: f.state.rateLimits as unknown as Record<string, unknown>[],
  };
}

async function pluginReturningCase(options: {
  email?: string;
  now?: number;
  otpNumber?: number;
} = {}) {
  const f = fixture();
  const email = (options.email ?? "plugin-returning-auth@example.invalid").toLowerCase();
  const seeded = f.seededReturningIdentity(email);
  const now = options.now ?? baseNow;
  const otpNumber = options.otpNumber ?? 2468;
  const issued = await issueReturningLoginChallenge(
    f.database,
    { email },
    {
      secret: AUTH_SECRET,
      ip: IP,
      now,
      otpSource: () => otpNumber,
    },
  );
  assert.equal(issued.issued, true);
  if (!issued.issued) throw new Error("Plugin returning challenge was not issued.");
  return {
    f,
    seeded,
    email,
    now,
    issued,
    challenge: issued.challenge,
    otp: issued.otp,
    body: {
      email,
      challengeId: issued.challenge.id,
      otp: issued.otp,
    },
  };
}

test("plugin acceptance sets a secure seven-day cookie only after commit and Better Auth retrieves and revokes the CLIENT session", async () => {
  const c = await pluginAcceptanceCase({
    email: "plugin-session@example.invalid",
  });
  const auth = authFixture({
    clientChallenges: {
      database: () => c.f.database,
      clock: () => c.now + 1_000,
    },
    records: sharedAuthRecords(c.f),
  });
  const accept = endpoint(auth, "acceptClientInvitation");
  assert.equal((await auth.post("acceptClientInvitation", c.body)).status, 404);

  const result = (await accept({
    body: c.body,
    headers: new Headers({ "user-agent": "Synthetic Plugin Browser" }),
    returnHeaders: true,
  })) as { headers: Headers; response: unknown };
  assert.deepEqual(result.response, { success: true });
  const cookieEntry = result.headers
    .getSetCookie()
    .find((entry) => entry.startsWith("better-auth.session_token="));
  assert.ok(cookieEntry);
  assert.match(cookieEntry, /HttpOnly/i);
  assert.match(cookieEntry, /SameSite=Lax/i);
  assert.match(cookieEntry, /Path=\//i);
  assert.match(cookieEntry, new RegExp(`Max-Age=${SESSION_SECONDS}`, "i"));
  assert.doesNotMatch(cookieEntry, /;\s*Secure/i);

  const sessionRow = c.f.state.sessions.find((row) => row.userId !== c.owner.id)!;
  assert.equal(c.f.state.sessions.length, 1);
  assert.equal(sessionRow.capability, "CLIENT");
  assert.equal(sessionRow.ipAddress, "127.0.0.1");
  assert.equal(sessionRow.userAgent, "Synthetic Plugin Browser");
  assert.equal(sessionRow.expiresAt.getTime(), sessionRow.createdAt.getTime() + SESSION_SECONDS * 1000);
  assert.equal(
    c.f.state.challenges.find((row) => row.id === c.challenge.id)!.state,
    "CONSUMED",
  );
  assert.equal(
    c.f.state.invitations.find((row) => row.id === c.invitation.id)!.state,
    "ACCEPTED",
  );

  assert.doesNotMatch(JSON.stringify(result.response), new RegExp(sessionRow.token));
  assert.doesNotMatch(JSON.stringify(result.response), /2468|002468|@example|session_token/i);

  const cookie = cookieEntry.split(";", 1)[0];
  const session = await auth.session(cookie);
  assert.ok(session);
  assert.equal(session!.user.id, sessionRow.userId);
  assert.equal(session!.user.email, c.email);
  assert.equal(session!.user.emailVerified, true);
  assert.equal(session!.session.capability, "CLIENT");
  assert.equal(session!.session.expiresAt.getTime(), sessionRow.expiresAt.getTime());
  assert.equal(requireClientCapability(session), sessionRow.userId);
  assert.throws(
    () => requireTailorCapability(session),
    (error: unknown) => error instanceof RequestError && error.status === 403,
  );

  const second = await auth.session(cookie);
  assert.ok(second);
  assert.equal(second!.session.expiresAt.getTime(), sessionRow.expiresAt.getTime());
  assert.equal(sessionRow.expiresAt.getTime(), session!.session.expiresAt.getTime());

  const signOut = await auth.post("sign-out", {}, cookie);
  assert.equal(signOut.status, 200);
  assert.equal(await auth.session(cookie), null);
  assert.equal(auth.records.session.length, 0);
});

test("Better Auth treats a directly created CLIENT session as expired after seven days", async () => {
  const c = await pluginAcceptanceCase({ email: "plugin-expiry@example.invalid" });
  const auth = authFixture({
    clientChallenges: {
      database: () => c.f.database,
      clock: () => c.now + 1_000,
    },
    records: sharedAuthRecords(c.f),
  });
  const result = (await endpoint(auth, "acceptClientInvitation")({
    body: c.body,
    headers: new Headers(),
    returnHeaders: true,
  })) as { headers: Headers; response: unknown };
  assert.deepEqual(result.response, { success: true });
  const cookieEntry = result.headers
    .getSetCookie()
    .find((entry) => entry.startsWith("better-auth.session_token="));
  assert.ok(cookieEntry);
  const cookie = cookieEntry.split(";", 1)[0];
  assert.ok(await auth.session(cookie));
  const sessionRow = c.f.state.sessions[0];
  sessionRow.expiresAt = new Date(Date.now() - 1);
  assert.equal(await auth.session(cookie), null);
});

test("server-only client authentication operations refuse conflicting sessions before consuming challenges or accepting invitations", async () => {
  const c = await pluginAcceptanceCase({
    email: "plugin-switch-accept@example.invalid",
  });
  const returningEmail = "plugin-switch-returning@example.invalid";
  const seeded = c.f.seededReturningIdentity(returningEmail);
  const returningIssued = await issueReturningLoginChallenge(
    c.f.database,
    { email: returningEmail },
    {
      secret: AUTH_SECRET,
      ip: IP,
      now: c.now,
      otpSource: () => 2468,
    },
  );
  assert.equal(returningIssued.issued, true);
  if (!returningIssued.issued) throw new Error("Returning challenge was not issued.");
  const returningBody = {
    email: returningEmail,
    challengeId: returningIssued.challenge.id,
    otp: returningIssued.otp,
  };

  const auth = authFixture({
    clientChallenges: {
      database: () => c.f.database,
      clock: () => c.now + 1_000,
      otpSource: () => 1111,
    },
  });
  await auth.register("plugin-switch-tailor@example.invalid");
  await auth.verify("plugin-switch-tailor@example.invalid");
  const login = await auth.login("plugin-switch-tailor@example.invalid");
  assert.equal(login.status, 200);
  const cookie = cookies(login);
  const headers = new Headers({ cookie });
  assert.ok(await auth.session(cookie));

  const rateLimitsBefore = c.f.state.rateLimits.length;
  const usersBefore = c.f.state.users.length;
  const relationshipsBefore = c.f.state.relationships.length;
  const termsBefore = c.f.state.termsAcceptances.length;
  const accept = endpoint(auth, "acceptClientInvitation");
  const acceptFailure = await expectApiFailure(
    () => accept({ body: c.body, headers }),
    403,
    /^Sign out before signing in with a different account or capability\.$/,
  );
  assert.equal(
    (acceptFailure.body as { code?: unknown }).code,
    "SESSION_SWITCH_REQUIRED",
  );
  assert.equal(
    c.f.state.challenges.find((row) => row.id === c.challenge.id)!.state,
    "PENDING",
  );
  assert.equal(
    c.f.state.challenges.find((row) => row.id === c.challenge.id)!.attempts,
    0,
  );
  assert.equal(
    c.f.state.invitations.find((row) => row.id === c.invitation.id)!.state,
    "PENDING",
  );
  assert.equal(
    c.f.state.users.some((row) => row.email === c.email),
    false,
  );
  assert.equal(c.f.state.users.length, usersBefore);
  assert.equal(c.f.state.relationships.length, relationshipsBefore);
  assert.equal(c.f.state.termsAcceptances.length, termsBefore);
  assert.equal(c.f.state.sessions.length, 0);
  assert.equal(c.f.state.rateLimits.length, rateLimitsBefore);

  const authenticate = endpoint(auth, "authenticateReturningClient");
  const returningFailure = await expectApiFailure(
    () => authenticate({ body: returningBody, headers }),
    403,
    /^Sign out before signing in with a different account or capability\.$/,
  );
  assert.equal(
    (returningFailure.body as { code?: unknown }).code,
    "SESSION_SWITCH_REQUIRED",
  );
  assert.equal(
    c.f.state.challenges.find(
      (row) => row.id === returningIssued.challenge.id,
    )!.state,
    "PENDING",
  );
  assert.equal(
    c.f.state.challenges.find(
      (row) => row.id === returningIssued.challenge.id,
    )!.attempts,
    0,
  );
  assert.equal(c.f.state.sessions.length, 0);
  assert.equal(c.f.state.rateLimits.length, rateLimitsBefore);

  const operations = createClientAuthOperations(auth.auth);
  const conflictMessage =
    "Sign out before signing in with a different account or capability.";
  await assert.rejects(
    () =>
      operations.acceptClientInvitation(
        c.body as Parameters<typeof operations.acceptClientInvitation>[0],
        headers,
      ),
    (error: unknown) =>
      error instanceof RequestError &&
      error.status === 403 &&
      error.message === conflictMessage,
  );
  await assert.rejects(
    () => operations.authenticateReturningClient(returningBody, headers),
    (error: unknown) =>
      error instanceof RequestError &&
      error.status === 403 &&
      error.message === conflictMessage,
  );
  assert.equal(
    c.f.state.challenges.find((row) => row.id === c.challenge.id)!.state,
    "PENDING",
  );
  assert.equal(
    c.f.state.challenges.find(
      (row) => row.id === returningIssued.challenge.id,
    )!.state,
    "PENDING",
  );
  assert.equal(c.f.state.sessions.length, 0);
  assert.equal(c.f.state.rateLimits.length, rateLimitsBefore);
  assert.equal(seeded.user.id, returningIssued.challenge.userId);
});

test("server-only plugin allows a same-email active CLIENT session to accept another invitation but refuses a different email", async () => {
  const f = fixture();
  const email = "plugin-active-client@example.invalid";
  const owner = f.addUser("plugin-active-owner@example.invalid");
  const business = f.addBusiness(owner.id);
  const customer = f.addCustomer(business.id, email);
  const target = f.addInvitation({
    businessId: business.id,
    customerId: customer.id,
    email,
  });
  const now = baseNow;
  const issued = await issueInvitationChallenge(
    f.database,
    { email, invitationToken: target.token },
    { secret: AUTH_SECRET, ip: IP, now, otpSource: () => 8642 },
  );
  assert.equal(issued.issued, true);
  if (!issued.issued) throw new Error("Active-client challenge was not issued.");

  // The active browser session lives in Better Auth's own memory records while
  // the acceptance transaction uses the client-auth fixture database. This
  // isolates the plugin's session-switch policy from identity reuse, which the
  // guarded PostgreSQL integration test covers end to end.
  const auth = authFixture({
    clientChallenges: {
      database: () => f.database,
      clock: () => now + 1_000,
    },
  });
  assert.equal((await auth.register(email)).status, 200);
  await auth.verify(email);
  const login = await auth.login(email);
  assert.equal(login.status, 200);
  const cookie = cookies(login);
  const existingSession = auth.records.session[0] as {
    id: string;
    userId: string;
    capability: string;
  };
  assert.equal(existingSession.capability, "TAILOR");
  existingSession.capability = "CLIENT";

  const acceptance = (await endpoint(auth, "acceptClientInvitation")({
    body: clientAcceptanceBody({
      token: target.token,
      email,
      challengeId: issued.challenge.id,
      otp: issued.otp,
    }),
    headers: new Headers({ cookie }),
    returnHeaders: true,
  })) as { headers: Headers; response: unknown };
  assert.deepEqual(acceptance.response, { success: true });
  assert.ok(
    acceptance.headers
      .getSetCookie()
      .some((entry) => entry.startsWith("better-auth.session_token=")),
  );
  assert.equal(auth.records.session.length, 1);
  assert.equal(auth.records.session[0].id, existingSession.id);
  assert.equal(auth.records.session[0].capability, "CLIENT");
  assert.equal(f.state.sessions.length, 1);
  const acceptedSession = f.state.sessions[0];
  const acceptedUser = f.state.users.find((row) => row.email === email);
  assert.ok(acceptedUser);
  assert.equal(acceptedSession.userId, acceptedUser!.id);
  assert.equal(acceptedSession.capability, "CLIENT");
  assert.equal(
    f.state.challenges.find((row) => row.id === issued.challenge.id)!.state,
    "CONSUMED",
  );
  assert.equal(
    f.state.invitations.find((row) => row.id === target.invitation.id)!.state,
    "ACCEPTED",
  );
  assert.equal(f.state.relationships.length, 1);
  assert.equal(f.state.relationships[0].userId, acceptedUser!.id);
  assert.equal(f.state.relationships[0].email, email);
  assert.equal(f.state.verifiedEmails.length, 1);
  assert.equal(f.state.verifiedEmails[0].userId, acceptedUser!.id);
  assert.equal(f.state.termsAcceptances.length, 1);

  const otherEmail = "plugin-active-other@example.invalid";
  const otherCustomer = f.addCustomer(business.id, otherEmail);
  const otherInvitation = f.addInvitation({
    businessId: business.id,
    customerId: otherCustomer.id,
    email: otherEmail,
  });
  const otherIssued = await issueInvitationChallenge(
    f.database,
    { email: otherEmail, invitationToken: otherInvitation.token },
    { secret: AUTH_SECRET, ip: OTHER_IP, now, otpSource: () => 9753 },
  );
  assert.equal(otherIssued.issued, true);
  if (!otherIssued.issued) throw new Error("Other-email challenge was not issued.");
  const refused = await expectApiFailure(
    () =>
      endpoint(auth, "acceptClientInvitation")({
        body: clientAcceptanceBody({
          token: otherInvitation.token,
          email: otherEmail,
          challengeId: otherIssued.challenge.id,
          otp: otherIssued.otp,
        }),
        headers: new Headers({ cookie }),
        returnHeaders: true,
      }),
    403,
    /^Sign out before signing in with a different account or capability\.$/,
  );
  assert.equal(
    (refused.body as { code?: unknown }).code,
    "SESSION_SWITCH_REQUIRED",
  );
  assert.equal(
    f.state.challenges.find((row) => row.id === otherIssued.challenge.id)!
      .state,
    "PENDING",
  );
  assert.equal(
    f.state.invitations.find((row) => row.id === otherInvitation.invitation.id)!
      .state,
    "PENDING",
  );
  assert.equal(
    f.state.users.some((row) => row.email === otherEmail),
    false,
  );
  assert.equal(f.state.relationships.length, 1);
  assert.equal(f.state.termsAcceptances.length, 1);
  assert.equal(f.state.sessions.length, 1);
  assert.equal(auth.records.session.length, 1);
});

test("cookie failure after acceptance commit is generic and retries do not duplicate the relationship", async (t) => {
  const logs: unknown[][] = [];
  t.mock.method(console, "error", (...args: unknown[]) => logs.push(args));
  const c = await pluginAcceptanceCase({ email: "cookie-failure@example.invalid" });
  const auth = authFixture({
    clientChallenges: {
      database: () => c.f.database,
      clock: () => c.now + 1_000,
      writeSessionCookie: async () => {
        throw new Error("cookie-secret-value");
      },
    },
  });
  const accept = endpoint(auth, "acceptClientInvitation");
  const failure = await expectApiFailure(
    () => accept({ body: c.body, headers: new Headers() }),
    500,
    /Unable to complete this request/,
  );
  assert.doesNotMatch(
    JSON.stringify(failure),
    /cookie-secret|token|session|2468|@example/,
  );
  assert.ok(
    logs.some(
      (entry) => JSON.stringify(entry) === JSON.stringify(["client_invitation_cookie_failed"]),
    ),
  );
  assert.equal(
    logs.flat().some((value) =>
      /cookie-secret|synthetic|token|session|@example/.test(String(value)),
    ),
    false,
  );

  assert.equal(
    c.f.state.invitations.find((row) => row.id === c.invitation.id)!.state,
    "ACCEPTED",
  );
  assert.equal(c.f.state.users.filter((row) => row.email === c.email).length, 1);
  assert.equal(c.f.state.verifiedEmails.length, 1);
  assert.equal(c.f.state.termsAcceptances.length, 1);
  assert.equal(c.f.state.relationships.length, 1);
  assert.equal(c.f.state.sessions.length, 1);
  assert.equal(c.f.state.challenges[0].state, "CONSUMED");

  const counts = {
    users: c.f.state.users.length,
    verifiedEmails: c.f.state.verifiedEmails.length,
    terms: c.f.state.termsAcceptances.length,
    relationships: c.f.state.relationships.length,
    sessions: c.f.state.sessions.length,
    invitationAcceptedAt: c.f.state.invitations.find(
      (row) => row.id === c.invitation.id,
    )!.acceptedAt!.getTime(),
  };
  const retry = await expectApiFailure(
    () => accept({ body: c.body, headers: new Headers() }),
    400,
    /Unable to accept this invitation/,
  );
  assert.doesNotMatch(JSON.stringify(retry), /token|session|2468|@example/i);
  assert.equal(c.f.state.users.length, counts.users);
  assert.equal(c.f.state.verifiedEmails.length, counts.verifiedEmails);
  assert.equal(c.f.state.termsAcceptances.length, counts.terms);
  assert.equal(c.f.state.relationships.length, counts.relationships);
  assert.equal(c.f.state.sessions.length, counts.sessions);
  assert.equal(
    c.f.state.invitations.find((row) => row.id === c.invitation.id)!.acceptedAt!.getTime(),
    counts.invitationAcceptedAt,
  );
});

test("acceptance plugin validation, rejected verification, rate limits and unexpected errors are generic", async (t) => {
  const logs: unknown[][] = [];
  t.mock.method(console, "error", (...args: unknown[]) => logs.push(args));
  const c = await pluginAcceptanceCase({ email: "plugin-errors@example.invalid" });
  const auth = authFixture({
    clientChallenges: {
      database: () => c.f.database,
      clock: () => c.now + 1_000,
    },
  });
  const accept = endpoint(auth, "acceptClientInvitation");

  const invalidBody = await expectApiFailure(
    () =>
      accept({
        body: { ...c.body, extra: "field" },
        headers: new Headers(),
      }),
    400,
    /Unrecognized key|Invalid/i,
  );
  assert.doesNotMatch(
    JSON.stringify(invalidBody),
    /synthetic|@example|2468|002468/,
  );
  assert.equal(c.f.state.challenges[0].attempts, 0);

  const wrongCode = await expectApiFailure(
    () =>
      accept({
        body: { ...c.body, otp: "999999" },
        headers: new Headers(),
      }),
    400,
    /Unable to accept this invitation/,
  );
  assert.doesNotMatch(
    JSON.stringify(wrongCode),
    /token|session|@example|999999|2468/,
  );
  assert.equal(c.f.state.challenges[0].attempts, 1);
  assert.equal(c.f.state.challenges[0].state, "PENDING");
  assert.equal(c.f.state.users.some((row) => row.email === c.email), false);
  assert.equal(c.f.state.relationships.length, 0);
  assert.equal(c.f.state.sessions.length, 0);
  assert.ok(c.f.state.rateLimits.length >= 1);

  const limited = await pluginAcceptanceCase({ email: "plugin-limited@example.invalid" });
  const limitedAuth = authFixture({
    clientChallenges: {
      database: () => limited.f.database,
      clock: () => limited.now + 1_000,
    },
  });
  const limitedAccept = endpoint(limitedAuth, "acceptClientInvitation");
  for (let index = 0; index < 10; index++) {
    const result = await acceptClientInvitation(
      limited.f.database,
      { ...limited.body, challengeId: randomUUID() },
      { secret: AUTH_SECRET, ip: IP, now: limited.now + 1_000 },
    );
    assert.deepEqual(result, { accepted: false, reason: "invalid" });
  }
  const limitedError = await expectApiFailure(
    () => limitedAccept({ body: limited.body, headers: new Headers() }),
    429,
    /Please wait before trying again/,
  );
  assert.doesNotMatch(JSON.stringify(limitedError), /@example|synthetic|2468/);
  assert.equal(limited.f.state.challenges[0].state, "PENDING");
  assert.equal(limited.f.state.challenges[0].attempts, 0);
  assert.equal(limited.f.state.relationships.length, 0);
  assert.equal(limited.f.state.sessions.length, 0);

  const broken = authFixture({
    clientChallenges: {
      database: () =>
        ({
          $transaction: async () => {
            throw new Error("private postgresql://synthetic:secret@provider/db");
          },
        }) as unknown as ClientAuthDatabase,
      clock: () => baseNow + 1_000,
    },
  });
  const brokenError = await expectApiFailure(
    () =>
      endpoint(broken, "acceptClientInvitation")({
        body: c.body,
        headers: new Headers(),
      }),
    500,
    /Unable to complete this request/,
  );
  assert.doesNotMatch(
    JSON.stringify(brokenError),
    /private|postgresql|synthetic|secret|@example/,
  );
  assert.ok(
    logs.some(
      (entry) =>
        JSON.stringify(entry) === JSON.stringify(["client_invitation_acceptance_failed"]),
    ),
  );
  assert.equal(
    logs.flat().some((value) =>
      /private|postgresql|synthetic|secret|@example/.test(String(value)),
    ),
    false,
  );
});

test("plugin returning authentication sets a secure seven-day CLIENT cookie only after commit and remains usable before Terms acceptance", async () => {
  const c = await pluginReturningCase({
    email: "plugin-returning-success@example.invalid",
  });
  const auth = authFixture({
    clientChallenges: {
      database: () => c.f.database,
      clock: () => c.now + 1_000,
    },
    records: sharedAuthRecords(c.f),
  });
  const authenticate = endpoint(auth, "authenticateReturningClient");
  assert.notEqual(authenticate, undefined);
  assert.equal(
    (await auth.post("authenticateReturningClient", c.body)).status,
    404,
  );
  const result = (await authenticate({
    body: c.body,
    headers: new Headers({ "user-agent": "Synthetic Returning Browser" }),
    returnHeaders: true,
  })) as { headers: Headers; response: unknown };
  assert.deepEqual(result.response, { success: true });
  assert.match(result.headers.get("cache-control") ?? "", /no-store/);
  const cookieEntry = result.headers
    .getSetCookie()
    .find((entry) => entry.startsWith("better-auth.session_token="));
  assert.ok(cookieEntry);
  assert.match(cookieEntry, /HttpOnly/i);
  assert.match(cookieEntry, /SameSite=Lax/i);
  assert.match(cookieEntry, /Path=\//i);
  assert.match(cookieEntry, new RegExp(`Max-Age=${SESSION_SECONDS}`, "i"));
  assert.doesNotMatch(cookieEntry, /;\s*Secure/i);

  const sessionRow = c.f.state.sessions.find(
    (row) => row.userId === c.seeded.user.id,
  )!;
  assert.equal(c.f.state.sessions.length, 1);
  assert.equal(sessionRow.capability, "CLIENT");
  assert.equal(sessionRow.ipAddress, "127.0.0.1");
  assert.equal(sessionRow.userAgent, "Synthetic Returning Browser");
  assert.equal(
    sessionRow.expiresAt.getTime(),
    sessionRow.createdAt.getTime() + SESSION_SECONDS * 1000,
  );
  assert.equal(
    c.f.state.challenges.find((row) => row.id === c.challenge.id)!.state,
    "CONSUMED",
  );
  assert.equal(c.f.state.termsAcceptances.length, 0);
  assert.equal(c.f.state.relationships.length, 1);
  assert.doesNotMatch(
    JSON.stringify(result.response),
    new RegExp(`${sessionRow.token}|${c.otp}|@example|session_token|hash`, "i"),
  );

  const cookie = cookieEntry.split(";", 1)[0];
  const session = await auth.session(cookie);
  assert.ok(session);
  assert.equal(session!.user.id, c.seeded.user.id);
  assert.equal(session!.user.email, c.email);
  assert.equal(session!.user.emailVerified, true);
  assert.equal(session!.session.capability, "CLIENT");
  assert.equal(session!.session.expiresAt.getTime(), sessionRow.expiresAt.getTime());
  assert.equal(requireClientCapability(session), c.seeded.user.id);
  assert.throws(
    () => requireTailorCapability(session),
    (error: unknown) => error instanceof RequestError && error.status === 403,
  );

  // Authentication without current Terms created a CLIENT session, but the
  // protected boundary still denies access until current Terms are accepted.
  await expectRequestFailure(
    () =>
      requireClientContext(
        clientAuthorizationDatabase(c.f),
        session as unknown as VerifiedSessionInput,
      ),
    403,
    /Accept the current client terms to continue\./,
  );
  c.f.addTermsAcceptance(
    c.seeded.user.id,
    CLIENT_TERMS_VERSION,
    new Date(c.now + 1_000),
  );
  const context = await requireClientContext(
    clientAuthorizationDatabase(c.f),
    session as unknown as VerifiedSessionInput,
  );
  assert.equal(context.userId, c.seeded.user.id);
  assert.equal(context.email, c.email);
  assert.equal(context.verifiedEmailId, c.seeded.verified.id);
});

test("returning authentication cookie failure is generic, keeps the committed session and recovers with a fresh challenge", async (t) => {
  const logs: unknown[][] = [];
  t.mock.method(console, "error", (...args: unknown[]) => logs.push(args));
  const c = await pluginReturningCase({
    email: "plugin-returning-cookie-failure@example.invalid",
  });
  let clock = c.now + 1_000;
  const failingAuth = authFixture({
    clientChallenges: {
      database: () => c.f.database,
      clock: () => clock,
      writeSessionCookie: async () => {
        throw new Error("returning-cookie-secret-value");
      },
    },
    records: sharedAuthRecords(c.f),
  });
  const authenticate = endpoint(failingAuth, "authenticateReturningClient");
  const failure = await expectApiFailure(
    () => authenticate({ body: c.body, headers: new Headers() }),
    500,
    /Unable to complete this request/,
  );
  assert.doesNotMatch(
    JSON.stringify(failure),
    /returning-cookie-secret|token|session|2468|002468|@example/i,
  );
  assert.ok(
    logs.some(
      (entry) =>
        JSON.stringify(entry) === JSON.stringify(["client_returning_cookie_failed"]),
    ),
  );
  assert.equal(
    logs.flat().some((value) =>
      /returning-cookie-secret|synthetic|token|session|@example/.test(String(value)),
    ),
    false,
  );
  assert.equal(c.f.state.sessions.length, 1);
  assert.equal(c.f.state.sessions[0].capability, "CLIENT");
  assert.equal(
    c.f.state.challenges.find((row) => row.id === c.challenge.id)!.state,
    "CONSUMED",
  );
  const counts = {
    users: c.f.state.users.length,
    verifiedEmails: c.f.state.verifiedEmails.length,
    relationships: c.f.state.relationships.length,
    terms: c.f.state.termsAcceptances.length,
  };
  const retry = await expectApiFailure(
    () => authenticate({ body: c.body, headers: new Headers() }),
    400,
    /Unable to sign in/,
  );
  assert.doesNotMatch(JSON.stringify(retry), /@example|002468|session|token/i);
  assert.equal(c.f.state.sessions.length, 1);
  assert.equal(c.f.state.users.length, counts.users);
  assert.equal(c.f.state.verifiedEmails.length, counts.verifiedEmails);
  assert.equal(c.f.state.relationships.length, counts.relationships);
  assert.equal(c.f.state.termsAcceptances.length, counts.terms);

  const fresh = await issueReturningLoginChallenge(
    c.f.database,
    { email: c.email },
    {
      secret: AUTH_SECRET,
      ip: IP,
      now: c.now + 61_000,
      otpSource: () => 1357,
    },
  );
  assert.equal(fresh.issued, true);
  if (!fresh.issued) throw new Error("Expected fresh returning challenge.");
  clock = c.now + 62_000;
  const recoveryAuth = authFixture({
    clientChallenges: {
      database: () => c.f.database,
      clock: () => clock,
    },
    records: sharedAuthRecords(c.f),
  });
  const recovered = (await endpoint(
    recoveryAuth,
    "authenticateReturningClient",
  )({
    body: {
      email: c.email,
      challengeId: fresh.challenge.id,
      otp: fresh.otp,
    },
    headers: new Headers(),
    returnHeaders: true,
  })) as { headers: Headers; response: unknown };
  assert.deepEqual(recovered.response, { success: true });
  assert.ok(
    recovered.headers
      .getSetCookie()
      .some((entry) => entry.startsWith("better-auth.session_token=")),
  );
  assert.equal(c.f.state.sessions.length, 2);
  assert.equal(
    c.f.state.challenges.find((row) => row.id === fresh.challenge.id)!.state,
    "CONSUMED",
  );
  assert.equal(c.f.state.users.length, counts.users);
  assert.equal(c.f.state.verifiedEmails.length, counts.verifiedEmails);
  assert.equal(c.f.state.relationships.length, counts.relationships);
  assert.equal(c.f.state.termsAcceptances.length, counts.terms);
  assert.equal(
    c.f.state.rateLimits.find(
      (row) =>
        row.key ===
        expectedLimitKey(
          "client-challenge-verify-email",
          `email:${c.email}`,
          AUTH_SECRET,
        ),
    )?.count,
    3,
  );
});

test("returning authentication plugin validation, wrong codes, rate limits and unexpected failures are generic and redacted", async (t) => {
  const logs: unknown[][] = [];
  t.mock.method(console, "error", (...args: unknown[]) => logs.push(args));
  const c = await pluginReturningCase({
    email: "plugin-returning-errors@example.invalid",
  });
  const auth = authFixture({
    clientChallenges: {
      database: () => c.f.database,
      clock: () => c.now + 1_000,
    },
  });
  const authenticate = endpoint(auth, "authenticateReturningClient");

  const invalidBody = await expectApiFailure(
    () =>
      authenticate({
        body: { ...c.body, extra: "field" },
        headers: new Headers(),
      }),
    400,
    /Unrecognized key|Invalid/i,
  );
  assert.doesNotMatch(
    JSON.stringify(invalidBody),
    /synthetic|@example|2468|002468/,
  );
  assert.equal(c.f.state.challenges[0].attempts, 0);
  assert.equal(c.f.state.sessions.length, 0);

  const wrongCode = await expectApiFailure(
    () =>
      authenticate({
        body: { ...c.body, otp: "999999" },
        headers: new Headers(),
      }),
    400,
    /Unable to sign in/,
  );
  assert.doesNotMatch(
    JSON.stringify(wrongCode),
    /@example|999999|002468|2468|session|token|hash/i,
  );
  assert.equal(c.f.state.challenges[0].attempts, 1);
  assert.equal(c.f.state.challenges[0].state, "PENDING");
  assert.equal(c.f.state.sessions.length, 0);
  assert.equal(
    c.f.state.rateLimits.find(
      (row) =>
        row.key ===
        expectedLimitKey(
          "client-challenge-verify-email",
          `email:${c.email}`,
          AUTH_SECRET,
        ),
    )?.count,
    1,
  );

  const limitedCase = await pluginReturningCase({
    email: "plugin-returning-limited@example.invalid",
  });
  const limitedAuth = authFixture({
    clientChallenges: {
      database: () => limitedCase.f.database,
      clock: () => limitedCase.now + 1_000,
    },
  });
  const limitedAuthenticate = endpoint(
    limitedAuth,
    "authenticateReturningClient",
  );
  for (let index = 0; index < 10; index++) {
    const invalid = await expectApiFailure(
      () =>
        limitedAuthenticate({
          body: {
            email: limitedCase.email,
            challengeId: randomUUID(),
            otp: "001234",
          },
          headers: new Headers(),
        }),
      400,
      /Unable to sign in/,
    );
    assert.doesNotMatch(JSON.stringify(invalid), /@example|001234|session/i);
  }
  const limited = await expectApiFailure(
    () =>
      limitedAuthenticate({
        body: limitedCase.body,
        headers: new Headers(),
      }),
    429,
    /Please wait before trying again/,
  );
  assert.doesNotMatch(JSON.stringify(limited), /@example|002468|synthetic/i);
  assert.equal(limitedCase.f.state.challenges[0].state, "PENDING");
  assert.equal(limitedCase.f.state.challenges[0].attempts, 0);
  assert.equal(limitedCase.f.state.sessions.length, 0);
  assert.equal(
    limitedCase.f.state.rateLimits.find(
      (row) =>
        row.key ===
        expectedLimitKey(
          "client-challenge-verify-email",
          `email:${limitedCase.email}`,
          AUTH_SECRET,
        ),
    )?.count,
    10,
  );

  const brokenCase = await pluginReturningCase({
    email: "plugin-returning-broken@example.invalid",
  });
  const brokenDatabase = {
    ...brokenCase.f.database,
    $transaction: async () => {
      throw new Error("private postgresql://synthetic:secret@provider/db");
    },
  } as unknown as ClientAuthDatabase;
  const brokenAuth = authFixture({
    clientChallenges: {
      database: () => brokenDatabase,
      clock: () => brokenCase.now + 1_000,
    },
  });
  const broken = await expectApiFailure(
    () =>
      endpoint(brokenAuth, "authenticateReturningClient")({
        body: brokenCase.body,
        headers: new Headers(),
      }),
    500,
    /Unable to complete this request/,
  );
  assert.doesNotMatch(
    JSON.stringify(broken),
    /private|postgresql|synthetic|secret|@example/,
  );
  assert.ok(
    logs.some(
      (entry) =>
        JSON.stringify(entry) ===
        JSON.stringify(["client_returning_authentication_failed"]),
    ),
  );
  assert.equal(
    logs.flat().some((value) =>
      /private|postgresql|synthetic|secret|@example/.test(String(value)),
    ),
    false,
  );
  assert.equal(brokenCase.f.state.challenges[0].attempts, 0);
  assert.equal(brokenCase.f.state.sessions.length, 0);
});

test("stale plugin delivery cannot mutate a replacement challenge", async () => {
  const f = fixture();
  const owner = f.addUser("owner@example.invalid");
  const business = f.addBusiness(owner.id);
  const email = "stale@example.invalid";
  const customer = f.addCustomer(business.id, email);
  const entry = f.addInvitation({
    businessId: business.id,
    customerId: customer.id,
    email,
  });
  const returningSeeded = f.seededReturningIdentity(email);
  let clock = baseNow;
  let resolveSend: (() => void) | undefined;
  let markStarted: (() => void) | undefined;
  const started = new Promise<void>((resolve) => {
    markStarted = resolve;
  });
  const auth = authFixture({
    clientChallenges: {
      database: () => f.database,
      otpSource: () => 1234,
      clock: () => clock,
      deliveryDeadlineMs: 500,
    },
    sendEmail: () => {
      markStarted?.();
      return new Promise<void>((resolve) => {
        resolveSend = resolve;
      });
    },
  });
  const pending = endpoint(auth, "issueInvitationChallenge")({
    body: { email, invitationToken: entry.token },
    headers: new Headers(),
  });
  await started;
  assert.equal(f.state.challenges.length, 1);
  assert.equal(f.state.challenges[0].state, "PENDING");
  const originalId = f.state.challenges[0].id;
  clock = baseNow + 61_000;
  const replacement = await issueReturningLoginChallenge(
    f.database,
    { email },
    { secret: AUTH_SECRET, ip: null, now: clock, otpSource: () => 5678 },
  );
  assert.equal(replacement.issued, true);
  const replacementId = replacement.challenge.id;
  resolveSend?.();
  assertIssuedResponse(await pending, originalId);
  const original = f.state.challenges.find((row) => row.id === originalId)!;
  const current = f.state.challenges.find((row) => row.id === replacementId)!;
  assert.equal(original.state, "SUPERSEDED");
  assert.equal(current.state, "PENDING");
  assert.equal(returningSeeded.user.email, email);
  assert.equal(f.state.challenges.filter((row) => row.state === "PENDING").length, 1);
});

test("plugin wiring keeps passwordless endpoints and setPassword blocked while tailor auth still works", async () => {
  const f = fixture();
  const auth = authFixture({
    clientChallenges: {
      database: () => f.database,
      otpSource: () => 1234,
      clock: () => baseNow,
    },
  });
  await auth.register();
  await auth.verify();
  const login = await auth.login();
  assert.equal(login.status, 200);
  assert.equal(auth.records.session.length, 1);
  const cookie = login.headers.getSetCookie().map((value) => value.split(";", 1)[0]).join("; ");

  const api = auth.auth.api as unknown as Record<
    string,
    (input: { body: unknown; headers: Headers }) => Promise<unknown>
  >;
  const before = auth.records.account[0].password;
  await assert.rejects(
    api.setPassword({
      body: { newPassword: "Another-synthetic-password-456" },
      headers: new Headers({ cookie }),
    }),
  );
  await assert.rejects(
    api.signInEmailOTP({
      body: { email: "tailor@example.invalid", otp: "123456" },
      headers: new Headers({ cookie }),
    }),
  );
  assert.equal(auth.records.account[0].password, before);
  assert.equal(auth.records.session.length, 1);
  assert.equal((await auth.session(cookie))!.session.capability, "TAILOR");
  assert.equal(auth.post("sign-in/email-otp", {}) instanceof Promise, true);
  assert.equal((await auth.post("sign-in/email-otp", {})).status, 404);
  assert.equal(TEST_PASSWORD.length > 0, true);
  assert.equal(TEST_ORIGIN, "http://localhost:3000");
});

test("returning-client authentication creates one atomic CLIENT session without changing identity, relationship or Terms rows", async () => {
  const c = await returningLoginCase({
    email: "returning-login@example.invalid",
    now: baseNow,
    otpNumber: 2468,
    ip: IP,
  });
  const existingSession = c.f.addSession({
    userId: c.seeded.user.id,
    capability: "CLIENT",
  });
  const existingSessionBefore = structuredClone(existingSession);
  const userBefore = structuredClone(c.seeded.user);
  const relationshipBefore = structuredClone(c.seeded.relationship);
  const countsBefore = {
    users: c.f.state.users.length,
    sessions: c.f.state.sessions.length,
    accounts: c.f.state.accounts.length,
    tailorEnrollments: c.f.state.tailorEnrollments.length,
    verifiedEmails: c.f.state.verifiedEmails.length,
    invitations: c.f.state.invitations.length,
    relationships: c.f.state.relationships.length,
    terms: c.f.state.termsAcceptances.length,
  };
  const now = c.now + 1_000;
  const result = await authenticateReturningClient(c.f.database, c.body, {
    secret: c.secret,
    ip: ` ${IP} `,
    userAgent: "  Synthetic Returning Browser  ",
    now,
  });
  assert.equal(result.authenticated, true);
  if (!result.authenticated) throw new Error("Returning authentication was rejected.");
  assert.equal(result.user.id, c.seeded.user.id);
  assert.equal(result.user.email, c.email);
  assert.equal(result.session.userId, c.seeded.user.id);
  assert.equal(result.session.capability, "CLIENT");
  assert.match(result.session.token, /^[0-9a-f]{64}$/);
  assert.equal(result.session.createdAt.getTime(), now);
  assert.equal(result.session.updatedAt.getTime(), now);
  assert.equal(
    result.session.expiresAt.getTime(),
    now + SESSION_SECONDS * 1000,
  );
  assert.equal(result.session.ipAddress, IP);
  assert.equal(result.session.userAgent, "Synthetic Returning Browser");

  const sessionRow = c.f.state.sessions.find(
    (row) => row.id === result.session.id,
  );
  assert.ok(sessionRow);
  assert.deepEqual(
    {
      token: sessionRow.token,
      userId: sessionRow.userId,
      capability: sessionRow.capability,
      createdAt: sessionRow.createdAt,
      updatedAt: sessionRow.updatedAt,
      expiresAt: sessionRow.expiresAt,
      ipAddress: sessionRow.ipAddress,
      userAgent: sessionRow.userAgent,
    },
    {
      token: result.session.token,
      userId: c.seeded.user.id,
      capability: "CLIENT",
      createdAt: new Date(now),
      updatedAt: new Date(now),
      expiresAt: new Date(now + SESSION_SECONDS * 1000),
      ipAddress: IP,
      userAgent: "Synthetic Returning Browser",
    },
  );
  assert.deepEqual(
    c.f.state.sessions.find((row) => row.id === existingSession.id),
    existingSessionBefore,
  );

  const challengeRow = c.f.state.challenges.find(
    (row) => row.id === c.challenge.id,
  )!;
  assert.equal(challengeRow.state, "CONSUMED");
  assert.equal(challengeRow.attempts, 0);
  assert.equal(challengeRow.consumedAt!.getTime(), now);
  assert.equal(challengeRow.consumedAt!.getTime() >= challengeRow.createdAt.getTime(), true);

  assert.equal(c.f.state.users.length, countsBefore.users);
  assert.equal(c.f.state.sessions.length, countsBefore.sessions + 1);
  assert.equal(c.f.state.accounts.length, countsBefore.accounts);
  assert.equal(
    c.f.state.tailorEnrollments.length,
    countsBefore.tailorEnrollments,
  );
  assert.equal(c.f.state.verifiedEmails.length, countsBefore.verifiedEmails);
  assert.equal(c.f.state.invitations.length, countsBefore.invitations);
  assert.equal(c.f.state.relationships.length, countsBefore.relationships);
  assert.equal(c.f.state.termsAcceptances.length, countsBefore.terms);
  assert.deepEqual(c.seeded.user, userBefore);
  assert.deepEqual(c.seeded.relationship, relationshipBefore);

  const emailLimit = c.f.state.rateLimits.find(
    (row) =>
      row.key ===
      expectedLimitKey(
        "client-challenge-verify-email",
        `email:${c.email}`,
      ),
  );
  const ipLimit = c.f.state.rateLimits.find(
    (row) =>
      row.key ===
      expectedLimitKey("client-challenge-verify-ip", `ip:${IP}`),
  );
  assert.equal(emailLimit?.count, 1);
  assert.equal(ipLimit?.count, 1);

  // Authentication itself is allowed without current client Terms. Protected
  // client access is denied until a current Terms acceptance exists.
  const session = verifiedClientSession({
    userId: c.seeded.user.id,
    sessionId: result.session.id,
    expiresAt: result.session.expiresAt,
  });
  await expectRequestFailure(
    () => requireClientContext(clientAuthorizationDatabase(c.f), session),
    403,
    /Accept the current client terms to continue\./,
  );
  c.f.addTermsAcceptance(
    c.seeded.user.id,
    CLIENT_TERMS_VERSION,
    new Date(now),
  );
  const context = await requireClientContext(
    clientAuthorizationDatabase(c.f),
    session,
  );
  assert.deepEqual(context, {
    userId: c.seeded.user.id,
    email: c.email,
    verifiedEmailId: c.seeded.verified.id,
  });
});

test("returning authentication rejects unknown and ineligible identities without sessions or row writes while keeping limits durable", async () => {
  const missing = fixture();
  const missingEmail = "missing-returning@example.invalid";
  const missingResult = await authenticateReturningClient(
    missing.database,
    { email: missingEmail, challengeId: randomUUID(), otp: "001234" },
    { secret: SECRET, ip: IP, now: baseNow },
  );
  assert.deepEqual(missingResult, {
    authenticated: false,
    reason: "invalid",
  });
  assert.equal(missing.state.users.length, 0);
  assert.equal(missing.state.sessions.length, 0);
  assert.equal(missing.state.challenges.length, 0);
  assert.equal(
    missing.state.rateLimits.find(
      (row) =>
        row.key ===
        expectedLimitKey(
          "client-challenge-verify-email",
          `email:${missingEmail}`,
        ),
    )?.count,
    1,
  );
  assert.equal(
    missing.state.rateLimits.find(
      (row) =>
        row.key ===
        expectedLimitKey("client-challenge-verify-ip", `ip:${IP}`),
    )?.count,
    1,
  );

  const c = await returningLoginCase({
    email: "returning-ineligible@example.invalid",
    now: baseNow,
    otpNumber: 2468,
    ip: IP,
  });
  const countsBefore = {
    users: c.f.state.users.length,
    sessions: c.f.state.sessions.length,
    verifiedEmails: c.f.state.verifiedEmails.length,
    relationships: c.f.state.relationships.length,
    terms: c.f.state.termsAcceptances.length,
  };
  const authenticate = (now: number) =>
    authenticateReturningClient(c.f.database, c.body, {
      secret: c.secret,
      ip: IP,
      now,
    });
  const expectStillPending = (includeVerifiedEmailCount = true) => {
    const challenge = c.f.state.challenges.find(
      (row) => row.id === c.challenge.id,
    )!;
    assert.equal(challenge.state, "PENDING");
    assert.equal(challenge.attempts, 0);
    assert.equal(challenge.consumedAt, null);
    assert.equal(c.f.state.sessions.length, countsBefore.sessions);
    assert.equal(c.f.state.users.length, countsBefore.users);
    if (includeVerifiedEmailCount) {
      assert.equal(c.f.state.verifiedEmails.length, countsBefore.verifiedEmails);
    }
    assert.equal(c.f.state.relationships.length, countsBefore.relationships);
    assert.equal(c.f.state.termsAcceptances.length, countsBefore.terms);
  };

  const currentUser = () =>
    c.f.state.users.find((row) => row.id === c.seeded.user.id)!;
  const currentRelationship = () =>
    c.f.state.relationships.find(
      (row) => row.id === c.seeded.relationship.id,
    )!;

  currentUser().emailVerified = false;
  assert.deepEqual(await authenticate(baseNow + 1_000), {
    authenticated: false,
    reason: "invalid",
  });
  expectStillPending();
  currentUser().emailVerified = true;

  currentRelationship().state = "REVOKED";
  assert.deepEqual(await authenticate(baseNow + 2_000), {
    authenticated: false,
    reason: "invalid",
  });
  expectStillPending();
  currentRelationship().state = "ACTIVE";

  const verifiedIndex = c.f.state.verifiedEmails.findIndex(
    (row) => row.id === c.seeded.verified.id,
  );
  assert.notEqual(verifiedIndex, -1);
  const [savedVerified] = c.f.state.verifiedEmails.splice(verifiedIndex, 1);
  assert.deepEqual(await authenticate(baseNow + 3_000), {
    authenticated: false,
    reason: "invalid",
  });
  expectStillPending(false);
  c.f.state.verifiedEmails.push(savedVerified);

  const originalEmail = currentUser().email;
  currentUser().email = "changed-returning@example.invalid";
  assert.deepEqual(await authenticate(baseNow + 4_000), {
    authenticated: false,
    reason: "invalid",
  });
  expectStillPending();
  currentUser().email = originalEmail;

  const recovered = await authenticate(baseNow + 5_000);
  assert.equal(recovered.authenticated, true);
  if (!recovered.authenticated) throw new Error("Expected recovery authentication.");
  assert.equal(recovered.session.userId, c.seeded.user.id);
  assert.equal(recovered.session.capability, "CLIENT");
  assert.equal(
    c.f.state.rateLimits.find(
      (row) =>
        row.key ===
        expectedLimitKey(
          "client-challenge-verify-email",
          `email:${c.email}`,
        ),
    )?.count,
    5,
  );
});

test("returning authentication enforces the three-attempt cap and recovers through a superseding challenge", async () => {
  const c = await returningLoginCase({
    email: "returning-attempts@example.invalid",
    now: baseNow,
    otpNumber: 2468,
    ip: IP,
  });
  const wrongBody = { ...c.body, otp: "999999" };
  for (let attempt = 1; attempt <= 3; attempt++) {
    const result = await authenticateReturningClient(c.f.database, wrongBody, {
      secret: c.secret,
      ip: IP,
      now: baseNow + attempt * 1_000,
    });
    assert.deepEqual(result, { authenticated: false, reason: "invalid" });
    const challenge = c.f.state.challenges.find(
      (row) => row.id === c.challenge.id,
    )!;
    assert.equal(challenge.state, "PENDING");
    assert.equal(challenge.attempts, attempt);
    assert.equal(challenge.consumedAt, null);
    assert.equal(c.f.state.sessions.length, 0);
  }
  assert.deepEqual(
    await authenticateReturningClient(c.f.database, c.body, {
      secret: c.secret,
      ip: IP,
      now: baseNow + 4_000,
    }),
    { authenticated: false, reason: "invalid" },
  );
  const blocked = c.f.state.challenges.find(
    (row) => row.id === c.challenge.id,
  )!;
  assert.equal(blocked.state, "PENDING");
  assert.equal(blocked.attempts, 3);
  assert.equal(blocked.consumedAt, null);
  const limit = () =>
    c.f.state.rateLimits.find(
      (row) =>
        row.key ===
        expectedLimitKey(
          "client-challenge-verify-email",
          `email:${c.email}`,
        ),
    )?.count;
  assert.equal(limit(), 4);

  const reissued = await issueReturningLoginChallenge(
    c.f.database,
    { email: c.email },
    {
      secret: c.secret,
      ip: IP,
      now: baseNow + 61_000,
      otpSource: () => 1357,
    },
  );
  assert.equal(reissued.issued, true);
  if (!reissued.issued) throw new Error("Expected replacement returning challenge.");
  const superseded = c.f.state.challenges.find(
    (row) => row.id === c.challenge.id,
  )!;
  assert.equal(superseded.state, "SUPERSEDED");
  assert.equal(superseded.attempts, 3);
  assert.equal(superseded.supersededAt!.getTime(), baseNow + 61_000);
  assert.equal(superseded.consumedAt, null);

  const recovered = await authenticateReturningClient(
    c.f.database,
    {
      email: c.email,
      challengeId: reissued.challenge.id,
      otp: reissued.otp,
    },
    { secret: c.secret, ip: IP, now: baseNow + 62_000 },
  );
  assert.equal(recovered.authenticated, true);
  const consumed = c.f.state.challenges.find(
    (row) => row.id === reissued.challenge.id,
  )!;
  assert.equal(consumed.state, "CONSUMED");
  assert.equal(consumed.attempts, 0);
  assert.equal(consumed.consumedAt!.getTime(), baseNow + 62_000);
  assert.equal(c.f.state.sessions.length, 1);
  assert.equal(limit(), 5);
});

test("returning authentication rolls back challenge consumption on session failure while retaining durable verification limits", async () => {
  const c = await returningLoginCase({
    email: "returning-rollback@example.invalid",
    now: baseNow,
    otpNumber: 2468,
    ip: IP,
  });
  const countsBefore = {
    users: c.f.state.users.length,
    sessions: c.f.state.sessions.length,
    verifiedEmails: c.f.state.verifiedEmails.length,
    relationships: c.f.state.relationships.length,
    terms: c.f.state.termsAcceptances.length,
  };
  const limitCount = () =>
    c.f.state.rateLimits.find(
      (row) =>
        row.key ===
        expectedLimitKey(
          "client-challenge-verify-email",
          `email:${c.email}`,
        ),
    )?.count;

  c.f.failNextWrite("session");
  assert.deepEqual(
    await authenticateReturningClient(c.f.database, c.body, {
      secret: c.secret,
      ip: IP,
      now: baseNow + 1_000,
    }),
    { authenticated: false, reason: "conflict" },
  );
  assert.equal(c.f.state.challenges[0].state, "PENDING");
  assert.equal(c.f.state.challenges[0].attempts, 0);
  assert.equal(c.f.state.challenges[0].consumedAt, null);
  assert.equal(c.f.state.sessions.length, countsBefore.sessions);
  assert.equal(c.f.state.users.length, countsBefore.users);
  assert.equal(c.f.state.verifiedEmails.length, countsBefore.verifiedEmails);
  assert.equal(c.f.state.relationships.length, countsBefore.relationships);
  assert.equal(c.f.state.termsAcceptances.length, countsBefore.terms);
  assert.equal(limitCount(), 1);

  c.f.failNextWrite("session", new Error("synthetic returning write failure"));
  await assert.rejects(
    () =>
      authenticateReturningClient(c.f.database, c.body, {
        secret: c.secret,
        ip: IP,
        now: baseNow + 2_000,
      }),
    /synthetic returning write failure/,
  );
  assert.equal(c.f.state.challenges[0].state, "PENDING");
  assert.equal(c.f.state.challenges[0].attempts, 0);
  assert.equal(c.f.state.challenges[0].consumedAt, null);
  assert.equal(c.f.state.sessions.length, countsBefore.sessions);
  assert.equal(c.f.state.users.length, countsBefore.users);
  assert.equal(limitCount(), 2);

  const recovered = await authenticateReturningClient(c.f.database, c.body, {
    secret: c.secret,
    ip: IP,
    now: baseNow + 3_000,
  });
  assert.equal(recovered.authenticated, true);
  assert.equal(c.f.state.challenges[0].state, "CONSUMED");
  assert.equal(c.f.state.challenges[0].attempts, 0);
  assert.equal(c.f.state.challenges[0].consumedAt!.getTime(), baseNow + 3_000);
  assert.equal(c.f.state.sessions.length, countsBefore.sessions + 1);
  assert.equal(c.f.state.users.length, countsBefore.users);
  assert.equal(c.f.state.verifiedEmails.length, countsBefore.verifiedEmails);
  assert.equal(c.f.state.relationships.length, countsBefore.relationships);
  assert.equal(c.f.state.termsAcceptances.length, countsBefore.terms);
  assert.equal(limitCount(), 3);
});

test("concurrent returning authentication consumes one challenge once and creates one CLIENT session", async () => {
  const c = await returningLoginCase({
    email: "returning-concurrent@example.invalid",
    now: baseNow,
    otpNumber: 2468,
    ip: IP,
  });
  const results = await Promise.all([
    authenticateReturningClient(c.f.database, c.body, {
      secret: c.secret,
      ip: IP,
      now: baseNow + 1_000,
    }),
    authenticateReturningClient(c.f.database, c.body, {
      secret: c.secret,
      ip: IP,
      now: baseNow + 1_000,
    }),
  ]);
  assert.equal(results.filter((result) => result.authenticated).length, 1);
  const rejected = results.filter((result) => !result.authenticated);
  assert.deepEqual(rejected, [{ authenticated: false, reason: "invalid" }]);
  assert.equal(c.f.state.sessions.length, 1);
  assert.equal(c.f.state.sessions[0].capability, "CLIENT");
  const challenge = c.f.state.challenges.find(
    (row) => row.id === c.challenge.id,
  )!;
  assert.equal(challenge.state, "CONSUMED");
  assert.equal(challenge.attempts, 0);
  assert.equal(challenge.consumedAt!.getTime(), baseNow + 1_000);
  assert.equal(
    c.f.state.rateLimits.find(
      (row) =>
        row.key ===
        expectedLimitKey(
          "client-challenge-verify-email",
          `email:${c.email}`,
        ),
    )?.count,
    2,
  );
});

test("client context authorization revalidates session, identity, verified email and current Terms", async () => {
  const f = fixture();
  const seeded = f.seededReturningIdentity("client-context@example.invalid");
  const session = f.addSession({
    userId: seeded.user.id,
    capability: "CLIENT",
  });
  const input = verifiedClientSession({
    userId: seeded.user.id,
    sessionId: session.id,
    expiresAt: session.expiresAt,
  });
  const db = clientAuthorizationDatabase(f);

  await expectRequestFailure(() => requireClientContext(db, null), 401);
  await expectRequestFailure(
    () =>
      requireClientContext(
        db,
        verifiedClientSession({
          userId: seeded.user.id,
          sessionId: session.id,
          expiresAt: new Date(Date.now() - 1),
        }),
      ),
    401,
  );
  await expectRequestFailure(
    () =>
      requireClientContext(
        db,
        verifiedClientSession({
          userId: seeded.user.id,
          sessionId: session.id,
          expiresAt: session.expiresAt,
          emailVerified: false,
        }),
      ),
    403,
    /Verify your email to continue\./,
  );
  for (const capability of ["TAILOR", "NONE", "UNKNOWN"]) {
    await expectRequestFailure(
      () =>
        requireClientContext(
          db,
          verifiedClientSession({
            userId: seeded.user.id,
            sessionId: session.id,
            expiresAt: session.expiresAt,
            capability,
          }),
        ),
      403,
      /Client access required\./,
    );
  }
  await expectRequestFailure(
    () =>
      requireClientContext(
        db,
        verifiedClientSession({
          userId: seeded.user.id,
          sessionId: "missing-session-id",
          expiresAt: session.expiresAt,
        }),
      ),
    401,
  );
  const foreignUser = f.addUser("foreign-context@example.invalid");
  const foreignSession = f.addSession({
    userId: foreignUser.id,
    capability: "CLIENT",
  });
  await expectRequestFailure(
    () =>
      requireClientContext(
        db,
        verifiedClientSession({
          userId: seeded.user.id,
          sessionId: foreignSession.id,
          expiresAt: foreignSession.expiresAt,
        }),
      ),
    401,
  );
  const nonClientSession = f.addSession({
    userId: seeded.user.id,
    capability: "TAILOR",
  });
  await expectRequestFailure(
    () =>
      requireClientContext(
        db,
        verifiedClientSession({
          userId: seeded.user.id,
          sessionId: nonClientSession.id,
          expiresAt: nonClientSession.expiresAt,
        }),
      ),
    401,
  );
  const expiredStoredSession = f.addSession({
    userId: seeded.user.id,
    capability: "CLIENT",
    expiresAt: new Date(Date.now() - 1_000),
  });
  await expectRequestFailure(
    () =>
      requireClientContext(
        db,
        verifiedClientSession({
          userId: seeded.user.id,
          sessionId: expiredStoredSession.id,
          expiresAt: new Date(Date.now() + 60_000),
        }),
      ),
    401,
  );

  seeded.user.emailVerified = false;
  await expectRequestFailure(
    () => requireClientContext(db, input),
    403,
    /Verify your email to continue\./,
  );
  seeded.user.emailVerified = true;

  const verifiedIndex = f.state.verifiedEmails.findIndex(
    (row) => row.id === seeded.verified.id,
  );
  const [savedVerified] = f.state.verifiedEmails.splice(verifiedIndex, 1);
  await expectRequestFailure(
    () => requireClientContext(db, input),
    403,
    /Verify your email to continue\./,
  );
  f.state.verifiedEmails.push(savedVerified);

  await expectRequestFailure(
    () => requireClientContext(db, input),
    403,
    /Accept the current client terms to continue\./,
  );
  f.addTermsAcceptance(seeded.user.id, "client-demo-2026-12-13");
  // An outdated historical acceptance alone must not satisfy current Terms.
  await expectRequestFailure(
    () => requireClientContext(db, input),
    403,
    /Accept the current client terms to continue\./,
  );
  f.addTermsAcceptance(seeded.user.id, CLIENT_TERMS_VERSION);
  const context = await requireClientContext(db, input);
  assert.deepEqual(context, {
    userId: seeded.user.id,
    email: seeded.user.email,
    verifiedEmailId: seeded.verified.id,
  });
});

test("relationship authorization and discovery expose only independently authorized ACTIVE relationships", async () => {
  const f = fixture();
  const primary = f.seededReturningIdentity("client-discovery@example.invalid");
  const user = primary.user;
  const verified = primary.verified;
  primary.business.name = "Primary Synthetic Studio";
  primary.customer.fullName = "Primary Synthetic Customer";
  f.addTermsAcceptance(user.id, CLIENT_TERMS_VERSION);
  const session = f.addSession({ userId: user.id, capability: "CLIENT" });
  const input = verifiedClientSession({
    userId: user.id,
    sessionId: session.id,
    expiresAt: session.expiresAt,
  });
  const db = clientAuthorizationDatabase(f);

  const secondBusiness = f.addBusiness(primary.owner.id);
  secondBusiness.name = "Second Synthetic Studio";
  const secondCustomer = f.addCustomer(secondBusiness.id, user.email);
  secondCustomer.fullName = "Second Synthetic Customer";
  const secondInvitation = f.addInvitation({
    businessId: secondBusiness.id,
    customerId: secondCustomer.id,
    email: user.email,
    state: "ACCEPTED",
  }).invitation;
  const secondRelationship = f.addRelationship({
    businessId: secondBusiness.id,
    customerId: secondCustomer.id,
    userId: user.id,
    invitationId: secondInvitation.id,
    verifiedEmailId: verified.id,
    email: user.email,
  });

  const revokedCustomer = f.addCustomer(primary.business.id, user.email);
  revokedCustomer.fullName = "Revoked Synthetic Customer";
  const revokedInvitation = f.addInvitation({
    businessId: primary.business.id,
    customerId: revokedCustomer.id,
    email: user.email,
    state: "ACCEPTED",
  }).invitation;
  const revokedRelationship = f.addRelationship({
    businessId: primary.business.id,
    customerId: revokedCustomer.id,
    userId: user.id,
    invitationId: revokedInvitation.id,
    verifiedEmailId: verified.id,
    email: user.email,
    state: "REVOKED",
  });

  const foreign = f.seededReturningIdentity("foreign-client@example.invalid");
  foreign.relationship.state = "ACTIVE";

  const wrongVerifiedCustomer = f.addCustomer(primary.business.id, user.email);
  wrongVerifiedCustomer.fullName = "Wrong Evidence Customer";
  const wrongVerifiedInvitation = f.addInvitation({
    businessId: primary.business.id,
    customerId: wrongVerifiedCustomer.id,
    email: user.email,
    state: "ACCEPTED",
  }).invitation;
  const wrongVerifiedRelationship = f.addRelationship({
    businessId: primary.business.id,
    customerId: wrongVerifiedCustomer.id,
    userId: user.id,
    invitationId: wrongVerifiedInvitation.id,
    verifiedEmailId: "different-verified-email-id",
    email: user.email,
  });

  const active = [primary.relationship, secondRelationship].sort((a, b) =>
    a.id.localeCompare(b.id),
  );
  const summaries = await listClientRelationships(db, input);
  assert.deepEqual(
    summaries,
    active.map((row) => {
      const customer =
        row.customerId === primary.customer.id
          ? primary.customer
          : secondCustomer;
      const business =
        row.businessId === primary.business.id
          ? primary.business
          : secondBusiness;
      return {
        relationshipId: row.id,
        businessId: row.businessId,
        businessName: business.name,
        customerId: row.customerId,
        customerName: customer.fullName,
        authorizedAt: row.authorizedAt,
      };
    }),
  );
  for (const summary of summaries) {
    assert.deepEqual(Object.keys(summary).sort(), [
      "authorizedAt",
      "businessId",
      "businessName",
      "customerId",
      "customerName",
      "relationshipId",
    ]);
  }
  const summaryIds = summaries.map((summary) => summary.relationshipId);
  assert.equal(summaryIds.includes(revokedRelationship.id), false);
  assert.equal(summaryIds.includes(foreign.relationship.id), false);
  assert.equal(summaryIds.includes(wrongVerifiedRelationship.id), false);

  const firstAuthorized = await requireClientRelationship(
    db,
    input,
    primary.relationship.id,
  );
  assert.deepEqual(firstAuthorized, {
    userId: user.id,
    email: user.email,
    verifiedEmailId: verified.id,
    relationship: {
      id: primary.relationship.id,
      businessId: primary.relationship.businessId,
      customerId: primary.relationship.customerId,
      authorizedAt: new Date(primary.relationship.authorizedAt),
    },
  });
  const secondAuthorized = await requireClientRelationship(
    db,
    input,
    secondRelationship.id,
  );
  assert.equal(secondAuthorized.relationship.businessId, secondBusiness.id);
  assert.equal(secondAuthorized.relationship.customerId, secondCustomer.id);

  for (const relationshipId of [
    revokedRelationship.id,
    foreign.relationship.id,
    wrongVerifiedRelationship.id,
    randomUUID(),
    "bad relationship id",
    "",
  ]) {
    await expectRequestFailure(
      () => requireClientRelationship(db, input, relationshipId),
      404,
      /Relationship not found\./,
    );
  }

  const lockedActive = await f.transaction((tx) =>
    lockActiveClientRelationshipsForUser(tx, {
      userId: user.id,
      email: user.email,
      verifiedEmailId: verified.id,
    }),
  );
  assert.deepEqual(
    lockedActive.map((row) => row.id),
    active.map((row) => row.id),
  );
  const lockedRevoked = await f.transaction((tx) =>
    lockClientRelationshipRow(tx, revokedRelationship.id),
  );
  assert.equal(lockedRevoked?.state, "REVOKED");

  // Current Terms are a protected-access boundary for both discovery and
  // relationship-scoped authorization.
  const savedTerms = f.state.termsAcceptances.splice(0);
  await expectRequestFailure(
    () => listClientRelationships(db, input),
    403,
    /Accept the current client terms to continue\./,
  );
  await expectRequestFailure(
    () => requireClientRelationship(db, input, primary.relationship.id),
    403,
    /Accept the current client terms to continue\./,
  );
  f.state.termsAcceptances.push(...savedTerms);
  assert.equal((await requireClientRelationship(db, input, primary.relationship.id)).relationship.id, primary.relationship.id);
});

test("returning authentication locks User before ordered relationships and challenge and documents the revocation contract", async () => {
  const lockSource = readFileSync(
    new URL("../../src/modules/client-auth/lock.ts", import.meta.url),
    "utf8",
  );
  // Normalize the line-wrapped comment so the documented lock order is
  // asserted as complete prose rather than by fragile line breaks.
  const lockProse = lockSource.replace(/\r?\n\s*\/\/\s?/g, " ");
  assert.match(
    lockProse,
    /User -> Customer -> ClientRelationship \(id ASC\) -> ClientChallenge \(id ASC\)/,
  );
  assert.match(lockProse, /Relationship revocation locks the affected client User/);
  assert.match(lockProse, /locks the Customer via lockCustomerRow/);
  assert.match(lockSource, /lockCustomerRow/);
  assert.match(lockSource, /lockClientRelationshipRow/);
  assert.match(lockProse, /state to REVOKED without deleting rows or sessions/);
  assert.match(
    lockProse,
    /existing CLIENT sessions stay usable for other relationships/,
  );
  assert.match(lockProse, /only that identity's pending RETURNING_LOGIN challenges/);
  assert.match(lockProse, /invitation challenges are never touched/);

  const c = await returningLoginCase({
    email: "returning-lock-order@example.invalid",
    now: baseNow,
    otpNumber: 2468,
    ip: IP,
  });
  const recorded: string[] = [];
  const rawTarget = c.f.database as unknown as {
    $queryRaw: (
      strings: TemplateStringsArray,
      ...values: unknown[]
    ) => Promise<unknown>;
  };
  const original = rawTarget.$queryRaw;
  rawTarget.$queryRaw = async (strings, ...values) => {
    const sql = strings.join("");
    if (sql.includes('FROM "User"')) recorded.push("User");
    else if (sql.includes('FROM "Customer"')) recorded.push("Customer");
    else if (sql.includes('FROM "ClientRelationship"')) {
      recorded.push("ClientRelationship");
    } else if (sql.includes('FROM "ClientChallenge"')) {
      recorded.push("ClientChallenge");
    }
    return await original(strings, ...values);
  };
  try {
    const result = await authenticateReturningClient(c.f.database, c.body, {
      secret: c.secret,
      ip: IP,
      now: baseNow + 1_000,
    });
    assert.equal(result.authenticated, true);
  } finally {
    rawTarget.$queryRaw = original;
  }
  const firstUser = recorded.indexOf("User");
  const firstRelationship = recorded.indexOf("ClientRelationship");
  const firstChallenge = recorded.indexOf("ClientChallenge");
  assert.equal(firstUser, 0);
  assert.ok(firstRelationship > firstUser);
  assert.ok(firstChallenge > firstRelationship);
  assert.equal(recorded.includes("Customer"), false);
});

test("client-auth database integration refuses missing approval before opening a database", () => {
  const result = spawnSync(
    process.execPath,
    ["--import", "./scripts/load-test-env.mjs", "tests/integration/client-auth.test.ts"],
    {
      encoding: "utf8",
      env: {
        ...process.env,
        DATABASE_URL: "postgresql://dev_role:synthetic@localhost:5432/stitchtrack_mvp_dev",
        TEST_DATABASE_URL: "postgresql://test_role:synthetic@127.0.0.1:5432/stitchtrack_mvp_test",
      },
    },
  );
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Client auth database tests refused/);
  assert.doesNotMatch(result.stdout + result.stderr, /postgresql:|synthetic|ECONNREFUSED/);
});

test("client returning-auth database integration refuses missing approval before opening a database", () => {
  const result = spawnSync(
    process.execPath,
    [
      "--import",
      "./scripts/load-test-env.mjs",
      "tests/integration/client-auth-returning.test.ts",
    ],
    {
      encoding: "utf8",
      env: {
        ...process.env,
        DATABASE_URL:
          "postgresql://dev_role:synthetic@localhost:5432/stitchtrack_mvp_dev",
        TEST_DATABASE_URL:
          "postgresql://test_role:synthetic@127.0.0.1:5432/stitchtrack_mvp_test",
      },
    },
  );
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Client returning authentication database tests refused/);
  assert.doesNotMatch(
    result.stdout + result.stderr,
    /postgresql:|synthetic|ECONNREFUSED/,
  );
});

test("client terms and relationship revocation database integration refuses missing approval before opening a database", () => {
  const result = spawnSync(
    process.execPath,
    [
      "--import",
      "./scripts/load-test-env.mjs",
      "tests/integration/client-auth-revocation-terms.test.ts",
    ],
    {
      encoding: "utf8",
      env: {
        ...process.env,
        DATABASE_URL:
          "postgresql://dev_role:synthetic@localhost:5432/stitchtrack_mvp_dev",
        TEST_DATABASE_URL:
          "postgresql://test_role:synthetic@127.0.0.1:5432/stitchtrack_mvp_test",
      },
    },
  );
  assert.equal(result.status, 1);
  assert.match(
    result.stderr,
    /Client terms and relationship revocation database tests refused/,
  );
  assert.doesNotMatch(
    result.stdout + result.stderr,
    /postgresql:|synthetic|ECONNREFUSED/,
  );
});

type TermsDatabase = Parameters<typeof getClientTerms>[0];
type RevocationDatabase = Parameters<typeof revokeClientRelationship>[0];
type RevocationHandlerDependencies = Parameters<typeof handleRelationshipRevokeRequest>[1];
type RevocationHandlerDatabase = ReturnType<RevocationHandlerDependencies["database"]>;

function termsDatabase(f: ReturnType<typeof fixture>) {
  return f.database as unknown as TermsDatabase;
}

function revocationDatabase(f: ReturnType<typeof fixture>) {
  return f.database as unknown as RevocationDatabase;
}

function revocationHandlerDatabase(f: ReturnType<typeof fixture>) {
  return f.database as unknown as RevocationHandlerDatabase;
}

function stateCounts(f: ReturnType<typeof fixture>) {
  const state = f.state;
  return {
    users: state.users.length,
    sessions: state.sessions.length,
    accounts: state.accounts.length,
    tailorEnrollments: state.tailorEnrollments.length,
    verifiedEmails: state.verifiedEmails.length,
    businesses: state.businesses.length,
    customers: state.customers.length,
    invitations: state.invitations.length,
    challenges: state.challenges.length,
    relationships: state.relationships.length,
    termsAcceptances: state.termsAcceptances.length,
    rateLimits: state.rateLimits.length,
  };
}

function authorizedClientCase(email = "client-terms-revocation@example.invalid") {
  const f = fixture();
  const seeded = f.seededReturningIdentity(email);
  const terms = f.addTermsAcceptance(
    seeded.user.id,
    CLIENT_TERMS_VERSION,
    new Date(baseNow),
  );
  const session = f.addSession({
    userId: seeded.user.id,
    capability: "CLIENT",
  });
  const input = verifiedClientSession({
    userId: seeded.user.id,
    sessionId: session.id,
    expiresAt: session.expiresAt,
  });
  const tailorSession = identity(seeded.owner.id);
  return { f, seeded, terms, session, input, tailorSession };
}

function addActiveRelationshipFor(
  f: ReturnType<typeof fixture>,
  args: {
    businessId: string;
    customerId?: string;
    userId: string;
    verifiedEmailId: string;
    email: string;
  },
) {
  const customer = f.addCustomer(args.businessId, args.email, args.customerId);
  const invitation = f.addInvitation({
    businessId: args.businessId,
    customerId: customer.id,
    email: args.email,
    state: "ACCEPTED",
  }).invitation;
  const relationship = f.addRelationship({
    businessId: args.businessId,
    customerId: customer.id,
    userId: args.userId,
    invitationId: invitation.id,
    verifiedEmailId: args.verifiedEmailId,
    email: args.email,
  });
  return { customer, invitation, relationship };
}

test("client terms acceptance validation requires the exact current version and explicit acceptance without client timestamps", () => {
  const valid = {
    termsVersion: CLIENT_TERMS_VERSION,
    termsAccepted: true,
  };
  assert.deepEqual(parseClientTermsAcceptance(valid), valid);
  for (const invalid of [
    null,
    undefined,
    [],
    "yes",
    {},
    { termsVersion: CLIENT_TERMS_VERSION },
    { termsAccepted: true },
    { termsVersion: CLIENT_TERMS_VERSION, termsAccepted: false },
    { termsVersion: CLIENT_TERMS_VERSION, termsAccepted: "true" },
    { termsVersion: CLIENT_TERMS_VERSION, termsAccepted: 1 },
    { termsVersion: "client-demo-2026-12-13", termsAccepted: true },
    { termsVersion: "client-demo-2026-12-15", termsAccepted: true },
    { termsVersion: ` ${CLIENT_TERMS_VERSION} `, termsAccepted: true },
    {
      termsVersion: CLIENT_TERMS_VERSION,
      termsAccepted: true,
      acceptedAt: new Date().toISOString(),
    },
    {
      termsVersion: CLIENT_TERMS_VERSION,
      termsAccepted: true,
      userId: "user-1",
    },
    {
      termsVersion: CLIENT_TERMS_VERSION,
      termsAccepted: true,
      extra: true,
    },
  ]) {
    assert.throws(
      () => parseClientTermsAcceptance(invalid),
      (error: unknown) => error instanceof RequestError && error.status === 400,
    );
  }
});

test("client Terms review and acceptance are available before acceptance and grant no protected relationship access", async () => {
  const f = fixture();
  const seeded = f.seededReturningIdentity(
    "terms-preacceptance@example.invalid",
  );
  const session = f.addSession({
    userId: seeded.user.id,
    capability: "CLIENT",
  });
  const input = verifiedClientSession({
    userId: seeded.user.id,
    sessionId: session.id,
    expiresAt: session.expiresAt,
  });
  const authorizationDb = clientAuthorizationDatabase(f);
  const termsDb = termsDatabase(f);
  const countsBefore = stateCounts(f);
  const userBefore = structuredClone(seeded.user);
  const relationshipBefore = structuredClone(seeded.relationship);
  const verifiedBefore = structuredClone(seeded.verified);

  assert.deepEqual(
    await requireClientIdentity(authorizationDb, input),
    {
      userId: seeded.user.id,
      email: seeded.user.email,
      verifiedEmailId: seeded.verified.id,
    },
  );
  assert.deepEqual(
    await requireEligibleClientIdentity(authorizationDb, input),
    {
      userId: seeded.user.id,
      email: seeded.user.email,
      verifiedEmailId: seeded.verified.id,
    },
  );

  await expectRequestFailure(
    () => requireClientContext(authorizationDb, input),
    403,
    /Accept the current client terms to continue\./,
  );
  await expectRequestFailure(
    () => listClientRelationships(authorizationDb, input),
    403,
    /Accept the current client terms to continue\./,
  );
  await expectRequestFailure(
    () =>
      requireClientRelationship(
        authorizationDb,
        input,
        seeded.relationship.id,
      ),
    403,
    /Accept the current client terms to continue\./,
  );

  const review = await getClientTerms(termsDb, input);
  assert.deepEqual(Object.keys(review).sort(), [
    "accepted",
    "acceptedAt",
    "notice",
    "sections",
    "title",
    "version",
  ]);
  assert.equal(review.version, CLIENT_TERMS_VERSION);
  assert.equal(review.title, CLIENT_TERMS_DOCUMENT.title);
  assert.equal(review.notice, CLIENT_TERMS_DOCUMENT.notice);
  assert.deepEqual(review.sections, CLIENT_TERMS_DOCUMENT.sections);
  assert.equal(review.accepted, false);
  assert.equal(review.acceptedAt, null);
  assert.deepEqual(stateCounts(f), countsBefore);

  const acceptedAt = baseNow + 4_000;
  const accepted = await acceptClientTerms(
    termsDb,
    input,
    { termsVersion: CLIENT_TERMS_VERSION, termsAccepted: true },
    { now: acceptedAt },
  );
  assert.equal(accepted.termsVersion, CLIENT_TERMS_VERSION);
  assert.equal(accepted.acceptedAt.getTime(), acceptedAt);
  assert.equal(f.state.termsAcceptances.length, 1);
  const acceptance = f.state.termsAcceptances[0];
  assert.equal(acceptance.userId, seeded.user.id);
  assert.equal(acceptance.termsVersion, CLIENT_TERMS_VERSION);
  assert.equal(acceptance.acceptedAt.getTime(), acceptedAt);
  assert.match(acceptance.id, /^[0-9a-f-]{36}$/);

  // Acceptance writes only immutable Terms evidence: no User Terms fields,
  // credentials, relationships, sessions, users or identity evidence change.
  assert.deepEqual(stateCounts(f), {
    ...countsBefore,
    termsAcceptances: 1,
  });
  assert.deepEqual(seeded.user, userBefore);
  assert.equal(seeded.user.termsVersion, null);
  assert.equal(seeded.user.termsAcceptedAt, null);
  assert.deepEqual(f.state.relationships, [relationshipBefore]);
  assert.deepEqual(f.state.verifiedEmails, [verifiedBefore]);
  assert.equal(f.state.accounts.length, 0);
  assert.equal(
    f.state.sessions.find((row) => row.id === session.id)?.capability,
    "CLIENT",
  );

  assert.deepEqual(
    await requireClientContext(authorizationDb, input),
    {
      userId: seeded.user.id,
      email: seeded.user.email,
      verifiedEmailId: seeded.verified.id,
    },
  );
  assert.deepEqual(
    (await listClientRelationships(authorizationDb, input)).map(
      (row) => row.relationshipId,
    ),
    [seeded.relationship.id],
  );
  assert.equal(
    (
      await requireClientRelationship(
        authorizationDb,
        input,
        seeded.relationship.id,
      )
    ).relationship.id,
    seeded.relationship.id,
  );

  const reviewAfter = await getClientTerms(termsDb, input);
  assert.equal(reviewAfter.accepted, true);
  assert.equal(reviewAfter.acceptedAt?.getTime(), acceptedAt);
  assert.deepEqual(Object.keys(reviewAfter).sort(), Object.keys(review).sort());
});

test("client Terms acceptance rejects invalid sessions, unverified identities, invalid inputs and ineligible relationships without writes", async () => {
  const validPayload = {
    termsVersion: CLIENT_TERMS_VERSION,
    termsAccepted: true,
  };

  const expiredCapabilityInput = (
    input: VerifiedSessionInput,
    capability: string,
  ): VerifiedSessionInput =>
    ({
      ...input!,
      session: { ...input!.session, capability },
    }) as VerifiedSessionInput;

  const scenarios: Array<{
    name: string;
    status: number;
    message: RegExp;
    mutate: (
      f: ReturnType<typeof fixture>,
      seeded: ReturnType<
        ReturnType<typeof fixture>["seededReturningIdentity"]
      >,
      session: ReturnType<ReturnType<typeof fixture>["addSession"]>,
      input: VerifiedSessionInput,
      tailorSession: VerifiedSessionInput,
    ) => VerifiedSessionInput;
  }> = [
    {
      name: "missing session",
      status: 401,
      message: /Sign in to continue\./,
      mutate: () => null,
    },
    {
      name: "expired auth session",
      status: 401,
      message: /Sign in to continue\./,
      mutate: (_f, _seeded, _session, input) =>
        ({
          ...input!,
          session: {
            ...input!.session,
            expiresAt: new Date(Date.now() - 1_000),
          },
        }) as VerifiedSessionInput,
    },
    {
      name: "non-client capability",
      status: 403,
      message: /Client access required\./,
      mutate: (_f, _seeded, _session, input) =>
        expiredCapabilityInput(input, "TAILOR"),
    },
    {
      name: "none capability",
      status: 403,
      message: /Client access required\./,
      mutate: (_f, _seeded, _session, input) =>
        expiredCapabilityInput(input, "NONE"),
    },
    {
      name: "unverified user",
      status: 403,
      message: /Verify your email to continue\./,
      mutate: (f, seeded, session) => {
        seeded.user.emailVerified = false;
        return verifiedClientSession({
          userId: seeded.user.id,
          sessionId: session.id,
          expiresAt: session.expiresAt,
          emailVerified: false,
        });
      },
    },
    {
      name: "missing verified email evidence",
      status: 403,
      message: /Verify your email to continue\./,
      mutate: (f, seeded) => {
        const index = f.state.verifiedEmails.findIndex(
          (row) => row.id === seeded.verified.id,
        );
        f.state.verifiedEmails.splice(index, 1);
        return verifiedClientSession({
          userId: seeded.user.id,
          sessionId: f.state.sessions[0].id,
          expiresAt: f.state.sessions[0].expiresAt,
        });
      },
    },
    {
      name: "missing persisted session",
      status: 401,
      message: /Sign in to continue\./,
      mutate: (_f, seeded) =>
        verifiedClientSession({
          userId: seeded.user.id,
          sessionId: randomUUID(),
          expiresAt: new Date(Date.now() + 60_000),
        }),
    },
    {
      name: "persisted session belongs to another user",
      status: 401,
      message: /Sign in to continue\./,
      mutate: (f, seeded) => {
        const foreign = f.addUser("foreign-persisted-session@example.invalid");
        const foreignSession = f.addSession({
          userId: foreign.id,
          capability: "CLIENT",
        });
        return verifiedClientSession({
          userId: seeded.user.id,
          sessionId: foreignSession.id,
          expiresAt: foreignSession.expiresAt,
        });
      },
    },
    {
      name: "persisted session capability is not CLIENT",
      status: 401,
      message: /Sign in to continue\./,
      mutate: (f, seeded) => {
        const tailorPersisted = f.addSession({
          userId: seeded.user.id,
          capability: "TAILOR",
        });
        return verifiedClientSession({
          userId: seeded.user.id,
          sessionId: tailorPersisted.id,
          expiresAt: tailorPersisted.expiresAt,
        });
      },
    },
    {
      name: "expired persisted session",
      status: 401,
      message: /Sign in to continue\./,
      mutate: (f, seeded) => {
        const expiredStored = f.addSession({
          userId: seeded.user.id,
          capability: "CLIENT",
          expiresAt: new Date(Date.now() - 1_000),
        });
        return verifiedClientSession({
          userId: seeded.user.id,
          sessionId: expiredStored.id,
          expiresAt: new Date(Date.now() + 60_000),
        });
      },
    },
    {
      name: "no active eligible relationship",
      status: 403,
      message: /Client access requires an active client relationship\./,
      mutate: (f, seeded, _session, input) => {
        seeded.relationship.state = "REVOKED";
        seeded.relationship.revokedAt = new Date(baseNow + 1_000);
        return input;
      },
    },
  ];

  for (const scenario of scenarios) {
    const c = authorizedClientCase(
      `terms-reject-${randomUUID()}@example.invalid`,
    );
    const sessionInput = scenario.mutate(
      c.f,
      c.seeded,
      c.session,
      c.input,
      c.tailorSession,
    );
    const countsBefore = stateCounts(c.f);
    await expectRequestFailure(
      () => getClientTerms(termsDatabase(c.f), sessionInput),
      scenario.status,
      scenario.message,
    );
    assert.deepEqual(
      stateCounts(c.f),
      countsBefore,
      `${scenario.name} must not write during Terms review`,
    );
    await expectRequestFailure(
      () =>
        acceptClientTerms(
          termsDatabase(c.f),
          sessionInput,
          validPayload,
          { now: baseNow + 5_000 },
        ),
      scenario.status,
      scenario.message,
    );
    assert.deepEqual(
      stateCounts(c.f),
      countsBefore,
      `${scenario.name} must not write during acceptance`,
    );
  }

  // Invalid payloads are rejected before any transaction or Terms write even
  // for an otherwise eligible authenticated client.
  const c = authorizedClientCase("terms-invalid-payload@example.invalid");
  const countsBefore = stateCounts(c.f);
  for (const payload of [
    undefined,
    {},
    { termsVersion: CLIENT_TERMS_VERSION, termsAccepted: false },
    { termsVersion: "client-demo-2026-12-13", termsAccepted: true },
    {
      termsVersion: CLIENT_TERMS_VERSION,
      termsAccepted: true,
      acceptedAt: baseNow,
    },
    {
      termsVersion: CLIENT_TERMS_VERSION,
      termsAccepted: true,
      extra: true,
    },
  ]) {
    await expectRequestFailure(
      () =>
        acceptClientTerms(
          termsDatabase(c.f),
          c.input,
          payload,
          { now: baseNow + 5_000 },
        ),
      400,
      /Invalid client terms acceptance request\./,
    );
    assert.deepEqual(stateCounts(c.f), countsBefore);
  }
});

test("client Terms acceptance is idempotent, preserves historical evidence and rolls back failures and concurrent conflicts", async () => {
  // Repeated explicit acceptance preserves the original server-owned timestamp.
  const once = authorizedClientCase("terms-create-once@example.invalid");
  once.f.state.termsAcceptances.splice(0);
  const createAcceptedAt = baseNow + 5_000;
  const rawOnce = once.f.database.clientTermsAcceptance as unknown as {
    create: (args: unknown) => Promise<unknown>;
  };
  const originalOnceCreate = rawOnce.create;
  let onceCreates = 0;
  rawOnce.create = async (args: unknown) => {
    onceCreates += 1;
    return originalOnceCreate(args);
  };
  try {
    const created = await acceptClientTerms(
      termsDatabase(once.f),
      once.input,
      { termsVersion: CLIENT_TERMS_VERSION, termsAccepted: true },
      { now: createAcceptedAt },
    );
    assert.equal(created.acceptedAt.getTime(), createAcceptedAt);
    assert.equal(onceCreates, 1);
    const repeatedResult = await acceptClientTerms(
      termsDatabase(once.f),
      once.input,
      { termsVersion: CLIENT_TERMS_VERSION, termsAccepted: true },
      { now: createAcceptedAt + 60_000 },
    );
    assert.equal(repeatedResult.acceptedAt.getTime(), createAcceptedAt);
    assert.equal(onceCreates, 1);
    assert.equal(once.f.state.termsAcceptances.length, 1);
  } finally {
    rawOnce.create = originalOnceCreate;
  }

  // A concurrent unique conflict recovers the committed row without
  // overwriting its original timestamp or producing a duplicate.
  const concurrent = authorizedClientCase("terms-concurrent@example.invalid");
  concurrent.f.state.termsAcceptances.splice(0);
  const concurrentAcceptedAt = new Date(baseNow + 9_000);
  const concurrentRow: TermsAcceptanceRow = {
    id: randomUUID(),
    userId: concurrent.seeded.user.id,
    termsVersion: CLIENT_TERMS_VERSION,
    acceptedAt: concurrentAcceptedAt,
  };
  const rawTransaction = concurrent.f.database as unknown as {
    $transaction: (run: (tx: unknown) => Promise<unknown>) => Promise<unknown>;
  };
  const originalTransaction = rawTransaction.$transaction;
  rawTransaction.$transaction = async (run) => {
    try {
      return await originalTransaction(run);
    } catch (error) {
      if (
        error !== null &&
        typeof error === "object" &&
        "code" in error &&
        (error as { code?: unknown }).code === "P2002"
      ) {
        concurrent.f.state.termsAcceptances.push(structuredClone(concurrentRow));
      }
      throw error;
    }
  };
  try {
    concurrent.f.failNextWrite("clientTermsAcceptance", { code: "P2002" });
    const recovered = await acceptClientTerms(
      termsDatabase(concurrent.f),
      concurrent.input,
      { termsVersion: CLIENT_TERMS_VERSION, termsAccepted: true },
      { now: baseNow + 30_000 },
    );
    assert.equal(recovered.acceptedAt.getTime(), concurrentAcceptedAt.getTime());
    assert.equal(concurrent.f.state.termsAcceptances.length, 1);
    assert.deepEqual(concurrent.f.state.termsAcceptances[0], concurrentRow);
  } finally {
    rawTransaction.$transaction = originalTransaction;
  }

  // A unique conflict without a visible committed row propagates and leaves
  // no partial acceptance.
  const unresolvable = authorizedClientCase("terms-p2002@example.invalid");
  unresolvable.f.state.termsAcceptances.splice(0);
  const unresolvableBefore = stateCounts(unresolvable.f);
  unresolvable.f.failNextWrite("clientTermsAcceptance", { code: "P2002" });
  await assert.rejects(
    () =>
      acceptClientTerms(
        termsDatabase(unresolvable.f),
        unresolvable.input,
        { termsVersion: CLIENT_TERMS_VERSION, termsAccepted: true },
        { now: baseNow + 10_000 },
      ),
    (error: unknown) =>
      error !== null &&
      typeof error === "object" &&
      "code" in error &&
      (error as { code?: unknown }).code === "P2002",
  );
  assert.deepEqual(stateCounts(unresolvable.f), unresolvableBefore);

  // A failed write rolls back; historical outperformed Terms evidence remains
  // untouched and a later retry appends the current-version evidence.
  const rolledBack = authorizedClientCase("terms-rollback@example.invalid");
  rolledBack.f.state.termsAcceptances.splice(0);
  const historicalAt = new Date(baseNow - 86_400_000);
  const historical = rolledBack.f.addTermsAcceptance(
    rolledBack.seeded.user.id,
    "client-demo-2026-12-13",
    historicalAt,
  );
  const historicalBefore = structuredClone(historical);
  const rolledBackBefore = stateCounts(rolledBack.f);
  rolledBack.f.failNextWrite(
    "clientTermsAcceptance",
    new Error("synthetic terms write failure"),
  );
  await assert.rejects(
    () =>
      acceptClientTerms(
        termsDatabase(rolledBack.f),
        rolledBack.input,
        { termsVersion: CLIENT_TERMS_VERSION, termsAccepted: true },
        { now: baseNow + 11_000 },
      ),
    /synthetic terms write failure/,
  );
  assert.deepEqual(stateCounts(rolledBack.f), rolledBackBefore);
  assert.deepEqual(rolledBack.f.state.termsAcceptances, [historicalBefore]);
  // Historical outdated evidence alone never satisfies current Terms.
  await expectRequestFailure(
    () => requireClientContext(clientAuthorizationDatabase(rolledBack.f), rolledBack.input),
    403,
    /Accept the current client terms to continue\./,
  );
  const retryAt = baseNow + 12_000;
  const retried = await acceptClientTerms(
    termsDatabase(rolledBack.f),
    rolledBack.input,
    { termsVersion: CLIENT_TERMS_VERSION, termsAccepted: true },
    { now: retryAt },
  );
  assert.equal(retried.acceptedAt.getTime(), retryAt);
  assert.equal(rolledBack.f.state.termsAcceptances.length, 2);
  assert.deepEqual(rolledBack.f.state.termsAcceptances[0], historicalBefore);
  assert.equal(
    rolledBack.f.state.termsAcceptances[1].termsVersion,
    CLIENT_TERMS_VERSION,
  );
  assert.equal(
    rolledBack.f.state.termsAcceptances[1].acceptedAt.getTime(),
    retryAt,
  );
  assert.equal(rolledBack.seeded.user.termsVersion, null);
  assert.equal(rolledBack.seeded.user.termsAcceptedAt, null);
  assert.equal(rolledBack.f.state.accounts.length, 0);
});

test("relationship revocation transitions one owned ACTIVE relationship to REVOKED while preserving other access and evidence", async () => {
  const c = authorizedClientCase("revoke-core@example.invalid");
  const { f, seeded, input, tailorSession } = c;
  const sameBusiness = addActiveRelationshipFor(f, {
    businessId: seeded.business.id,
    userId: seeded.user.id,
    verifiedEmailId: seeded.verified.id,
    email: seeded.user.email,
  });
  const otherOwner = f.addUser("revoke-other-owner@example.invalid");
  const otherBusiness = f.addBusiness(otherOwner.id);
  const otherBusinessClient = addActiveRelationshipFor(f, {
    businessId: otherBusiness.id,
    userId: seeded.user.id,
    verifiedEmailId: seeded.verified.id,
    email: seeded.user.email,
  });
  const otherClient = f.addUser("revoke-other-client@example.invalid");
  const otherClientVerified = f.addVerifiedEmail(
    otherClient.id,
    otherClient.email,
  );
  const otherClientRelationship = addActiveRelationshipFor(f, {
    businessId: seeded.business.id,
    userId: otherClient.id,
    verifiedEmailId: otherClientVerified.id,
    email: otherClient.email,
  });
  const otherClientSession = f.addSession({
    userId: otherClient.id,
    capability: "CLIENT",
  });
  f.addSession({ userId: otherOwner.id, capability: "TAILOR" });

  // A pending returning challenge remains usable because other eligible ACTIVE
  // relationships remain for the same identity binding.
  const issued = await issueReturningLoginChallenge(
    f.database,
    { email: seeded.user.email },
    {
      secret: SECRET,
      ip: IP,
      now: baseNow + 1_000,
      otpSource: () => 2468,
    },
  );
  assert.equal(issued.issued, true);
  if (!issued.issued) throw new Error("Expected returning challenge issuance.");

  const sessionsBefore = structuredClone(f.state.sessions);
  const termsBefore = structuredClone(f.state.termsAcceptances);
  const verifiedBefore = structuredClone(f.state.verifiedEmails);
  const usersBefore = structuredClone(f.state.users);
  const businessesBefore = structuredClone(f.state.businesses);
  const invitationsBefore = structuredClone(f.state.invitations);
  const revokeAt = baseNow + 10_000;
  const result = await revokeClientRelationship(
    revocationDatabase(f),
    tailorSession,
    seeded.customer.id,
    seeded.relationship.id,
    { now: revokeAt },
  );
  assert.deepEqual(Object.keys(result).sort(), [
    "authorizedAt",
    "businessId",
    "customerId",
    "id",
    "revokedAt",
    "state",
  ]);
  assert.equal(result.id, seeded.relationship.id);
  assert.equal(result.businessId, seeded.business.id);
  assert.equal(result.customerId, seeded.customer.id);
  assert.equal(result.state, "REVOKED");
  assert.equal(result.authorizedAt.getTime(), seeded.relationship.authorizedAt.getTime());
  assert.equal(result.revokedAt?.getTime(), revokeAt);

  const revokedRow = f.state.relationships.find(
    (row) => row.id === seeded.relationship.id,
  )!;
  assert.equal(revokedRow.state, "REVOKED");
  assert.equal(revokedRow.revokedAt?.getTime(), revokeAt);
  assert.equal(revokedRow.updatedAt.getTime(), revokeAt);
  assert.equal(revokedRow.authorizedAt.getTime(), baseNow);
  assert.equal(revokedRow.email, seeded.user.email);
  assert.equal(revokedRow.verifiedEmailId, seeded.verified.id);
  assert.equal(
    f.state.relationships.find(
      (row) => row.id === sameBusiness.relationship.id,
    )?.state,
    "ACTIVE",
  );
  assert.equal(
    f.state.relationships.find((row) => row.id === otherBusinessClient.relationship.id)
      ?.state,
    "ACTIVE",
  );
  assert.equal(
    f.state.relationships.find((row) => row.id === otherClientRelationship.relationship.id)
      ?.state,
    "ACTIVE",
  );
  assert.deepEqual(f.state.sessions, sessionsBefore);
  assert.deepEqual(f.state.termsAcceptances, termsBefore);
  assert.deepEqual(f.state.verifiedEmails, verifiedBefore);
  assert.deepEqual(f.state.users, usersBefore);
  assert.deepEqual(f.state.businesses, businessesBefore);
  assert.deepEqual(f.state.invitations, invitationsBefore);
  assert.equal(
    f.state.sessions.some((row) => row.id === otherClientSession.id),
    true,
  );

  const bypassedChallenge = f.state.challenges.find(
    (row) => row.id === issued.challenge.id,
  )!;
  assert.equal(bypassedChallenge.state, "PENDING");
  assert.equal(bypassedChallenge.supersededAt, null);
  assert.equal(bypassedChallenge.attempts, 0);

  const authorizationDb = clientAuthorizationDatabase(f);
  await expectRequestFailure(
    () =>
      requireClientRelationship(
        authorizationDb,
        input,
        seeded.relationship.id,
      ),
    404,
    /Relationship not found\./,
  );
  assert.equal(
    (
      await requireClientRelationship(
        authorizationDb,
        input,
        sameBusiness.relationship.id,
      )
    ).relationship.id,
    sameBusiness.relationship.id,
  );
  assert.equal(
    (
      await requireClientRelationship(
        authorizationDb,
        input,
        otherBusinessClient.relationship.id,
      )
    ).relationship.id,
    otherBusinessClient.relationship.id,
  );
  assert.deepEqual(
    (await listClientRelationships(authorizationDb, input))
      .map((row) => row.relationshipId)
      .sort(),
    [
      sameBusiness.relationship.id,
      otherBusinessClient.relationship.id,
    ].sort(),
  );

  const authenticated = await authenticateReturningClient(
    f.database,
    {
      email: seeded.user.email,
      challengeId: issued.challenge.id,
      otp: issued.otp,
    },
    { secret: SECRET, ip: IP, now: revokeAt + 1_000 },
  );
  assert.equal(authenticated.authenticated, true);
  if (!authenticated.authenticated) throw new Error("Expected returning authentication.");
  assert.equal(authenticated.session.capability, "CLIENT");
  assert.equal(
    f.state.challenges.find((row) => row.id === issued.challenge.id)?.state,
    "CONSUMED",
  );
  assert.equal(
    f.state.challenges.find((row) => row.id === issued.challenge.id)?.consumedAt
      ?.getTime(),
    revokeAt + 1_000,
  );
  assert.equal(f.state.sessions.length, sessionsBefore.length + 1);
  assert.equal(f.state.relationships.length, 4);
  assert.equal(f.state.termsAcceptances.length, 1);
  assert.equal(requireTailorCapability(tailorSession), seeded.owner.id);
});

test("last-relationship revocation denies protected access and returning authentication and supersedes only affected returning challenges", async () => {
  const c = authorizedClientCase("revoke-last@example.invalid");
  const { f, seeded, session, input, tailorSession } = c;

  const issued = await issueReturningLoginChallenge(
    f.database,
    { email: seeded.user.email },
    {
      secret: SECRET,
      ip: IP,
      now: baseNow + 1_000,
      otpSource: () => 2468,
    },
  );
  assert.equal(issued.issued, true);
  if (!issued.issued) throw new Error("Expected returning challenge issuance.");

  // Unrelated returning challenge for another independently authorized client.
  const otherEmail = "revoke-other-returning@example.invalid";
  const otherOwner = f.addUser("revoke-last-other-owner@example.invalid");
  const otherBusiness = f.addBusiness(otherOwner.id);
  const otherClientUser = f.addUser(otherEmail);
  const otherVerified = f.addVerifiedEmail(otherClientUser.id, otherEmail);
  addActiveRelationshipFor(f, {
    businessId: otherBusiness.id,
    userId: otherClientUser.id,
    verifiedEmailId: otherVerified.id,
    email: otherEmail,
  });
  const otherReturning = await issueReturningLoginChallenge(
    f.database,
    { email: otherEmail },
    {
      secret: SECRET,
      ip: IP,
      now: baseNow + 2_000,
      otpSource: () => 1357,
    },
  );
  assert.equal(otherReturning.issued, true);
  if (!otherReturning.issued) throw new Error("Expected other returning challenge.");

  // Unrelated pending invitation challenge for a third customer.
  const invitationEmail = "revoke-unrelated-invitation@example.invalid";
  const invitationOwner = f.addUser("revoke-invitation-owner@example.invalid");
  const invitationBusiness = f.addBusiness(invitationOwner.id);
  const invitationCustomer = f.addCustomer(
    invitationBusiness.id,
    invitationEmail,
  );
  const pendingInvitation = f.addInvitation({
    businessId: invitationBusiness.id,
    customerId: invitationCustomer.id,
    email: invitationEmail,
  });
  const invitationChallenge = await issueInvitationChallenge(
    f.database,
    {
      email: invitationEmail,
      invitationToken: pendingInvitation.token,
    },
    {
      secret: SECRET,
      ip: IP,
      now: baseNow + 3_000,
      otpSource: () => 8642,
    },
  );
  assert.equal(invitationChallenge.issued, true);
  if (!invitationChallenge.issued) {
    throw new Error("Expected invitation challenge issuance.");
  }

  const sessionsBefore = structuredClone(f.state.sessions);
  const termsBefore = structuredClone(f.state.termsAcceptances);
  const revokeAt = baseNow + 10_000;
  const result = await revokeClientRelationship(
    revocationDatabase(f),
    tailorSession,
    seeded.customer.id,
    seeded.relationship.id,
    { now: revokeAt },
  );
  assert.equal(result.state, "REVOKED");
  assert.equal(result.revokedAt?.getTime(), revokeAt);

  const revoked = f.state.relationships.find(
    (row) => row.id === seeded.relationship.id,
  )!;
  assert.equal(revoked.state, "REVOKED");
  assert.equal(revoked.revokedAt?.getTime(), revokeAt);

  const superseded = f.state.challenges.find(
    (row) => row.id === issued.challenge.id,
  )!;
  assert.equal(superseded.state, "SUPERSEDED");
  assert.equal(superseded.supersededAt?.getTime(), revokeAt);
  assert.equal(superseded.attempts, 0);
  assert.equal(superseded.consumedAt, null);

  const untouchedOther = f.state.challenges.find(
    (row) => row.id === otherReturning.challenge.id,
  )!;
  assert.equal(untouchedOther.state, "PENDING");
  assert.equal(untouchedOther.supersededAt, null);
  const untouchedInvitation = f.state.challenges.find(
    (row) => row.id === invitationChallenge.challenge.id,
  )!;
  assert.equal(untouchedInvitation.state, "PENDING");
  assert.equal(untouchedInvitation.supersededAt, null);
  assert.equal(
    f.state.relationships.find(
      (row) =>
        row.userId === otherClientUser.id &&
        row.businessId === otherBusiness.id,
    )?.state,
    "ACTIVE",
  );
  assert.deepEqual(f.state.sessions, sessionsBefore);
  assert.deepEqual(f.state.termsAcceptances, termsBefore);
  assert.equal(
    f.state.sessions.find((row) => row.id === session.id)?.capability,
    "CLIENT",
  );

  const authorizationDb = clientAuthorizationDatabase(f);
  assert.deepEqual(await listClientRelationships(authorizationDb, input), []);
  await expectRequestFailure(
    () =>
      requireClientRelationship(
        authorizationDb,
        input,
        seeded.relationship.id,
      ),
    404,
    /Relationship not found\./,
  );
  assert.deepEqual(await requireClientIdentity(authorizationDb, input), {
    userId: seeded.user.id,
    email: seeded.user.email,
    verifiedEmailId: seeded.verified.id,
  });
  await expectRequestFailure(
    () => requireEligibleClientIdentity(authorizationDb, input),
    403,
    /Client access requires an active client relationship\./,
  );
  await expectRequestFailure(
    () => getClientTerms(termsDatabase(f), input),
    403,
    /Client access requires an active client relationship\./,
  );
  await expectRequestFailure(
    () =>
      acceptClientTerms(
        termsDatabase(f),
        input,
        { termsVersion: CLIENT_TERMS_VERSION, termsAccepted: true },
        { now: revokeAt + 500 },
      ),
    403,
    /Client access requires an active client relationship\./,
  );

  const sessionCountBeforeReturn = f.state.sessions.length;
  const authenticated = await authenticateReturningClient(
    f.database,
    {
      email: seeded.user.email,
      challengeId: issued.challenge.id,
      otp: issued.otp,
    },
    { secret: SECRET, ip: IP, now: revokeAt + 1_000 },
  );
  assert.deepEqual(authenticated, { authenticated: false, reason: "invalid" });
  assert.equal(f.state.sessions.length, sessionCountBeforeReturn);
  assert.equal(
    f.state.challenges.find((row) => row.id === issued.challenge.id)?.state,
    "SUPERSEDED",
  );

  const reissue = await issueReturningLoginChallenge(
    f.database,
    { email: seeded.user.email },
    {
      secret: SECRET,
      ip: IP,
      now: revokeAt + 70_000,
      otpSource: () => 2468,
    },
  );
  assert.deepEqual(reissue, { issued: false, reason: "ineligible" });
  assert.equal(
    f.state.challenges.filter((row) => row.email === seeded.user.email).length,
    1,
  );
  // The revoked customer record and email match still grant nothing, while
  // unrelated relationships, sessions and tailors remain untouched.
  assert.equal(f.state.relationships.find((row) => row.id === seeded.relationship.id)?.state, "REVOKED");
  assert.equal(f.state.challenges.find((row) => row.id === otherReturning.challenge.id)?.state, "PENDING");
  assert.equal(f.state.challenges.find((row) => row.id === invitationChallenge.challenge.id)?.state, "PENDING");
  assert.equal(requireTailorCapability(tailorSession), seeded.owner.id);
});

test("repeated relationship revocation preserves the original timestamp and performs no writes or challenge side effects", async () => {
  const c = authorizedClientCase("revoke-repeat@example.invalid");
  const { f, seeded, tailorSession } = c;
  const firstAt = baseNow + 10_000;
  const first = await revokeClientRelationship(
    revocationDatabase(f),
    tailorSession,
    seeded.customer.id,
    seeded.relationship.id,
    { now: firstAt },
  );
  assert.equal(first.state, "REVOKED");
  assert.equal(first.revokedAt?.getTime(), firstAt);

  const rawRelationship = f.database.clientRelationship as unknown as {
    updateMany: (args: unknown) => Promise<unknown>;
  };
  const rawChallenge = f.database.clientChallenge as unknown as {
    updateMany: (args: unknown) => Promise<unknown>;
  };
  const originalRelationshipUpdate = rawRelationship.updateMany;
  const originalChallengeUpdate = rawChallenge.updateMany;
  let relationshipUpdates = 0;
  let challengeUpdates = 0;
  rawRelationship.updateMany = async (args: unknown) => {
    relationshipUpdates += 1;
    return originalRelationshipUpdate(args);
  };
  rawChallenge.updateMany = async (args: unknown) => {
    challengeUpdates += 1;
    return originalChallengeUpdate(args);
  };
  const relationshipsBefore = structuredClone(f.state.relationships);
  const challengesBefore = structuredClone(f.state.challenges);
  const sessionsBefore = structuredClone(f.state.sessions);
  const termsBefore = structuredClone(f.state.termsAcceptances);
  try {
    const repeated = await revokeClientRelationship(
      revocationDatabase(f),
      tailorSession,
      seeded.customer.id,
      seeded.relationship.id,
      { now: baseNow + 30_000 },
    );
    assert.deepEqual(repeated, first);
    assert.equal(repeated.revokedAt?.getTime(), firstAt);
    assert.equal(relationshipUpdates, 0);
    assert.equal(challengeUpdates, 0);
    assert.deepEqual(f.state.relationships, relationshipsBefore);
    assert.deepEqual(f.state.challenges, challengesBefore);
    assert.deepEqual(f.state.sessions, sessionsBefore);
    assert.deepEqual(f.state.termsAcceptances, termsBefore);
  } finally {
    rawRelationship.updateMany = originalRelationshipUpdate;
    rawChallenge.updateMany = originalChallengeUpdate;
  }

  // A lagging server clock is clamped to authorizedAt without client time.
  const lagging = authorizedClientCase("revoke-clock@example.invalid");
  const clamped = await revokeClientRelationship(
    revocationDatabase(lagging.f),
    lagging.tailorSession,
    lagging.seeded.customer.id,
    lagging.seeded.relationship.id,
    { now: baseNow - 5_000 },
  );
  assert.equal(clamped.revokedAt?.getTime(), clamped.authorizedAt.getTime());
  assert.equal(clamped.revokedAt?.getTime(), baseNow);
});

test("relationship revocation rejects missing, malformed, cross-business, cross-customer and non-tailor callers without writes", async () => {
  const c = authorizedClientCase("revoke-denied@example.invalid");
  const { f, seeded, input, tailorSession } = c;
  const otherCustomerSameBusiness = f.addCustomer(
    seeded.business.id,
    "revoke-wrong-customer@example.invalid",
  );
  const foreignOwner = f.addUser("revoke-denied-foreign-owner@example.invalid");
  const foreignBusiness = f.addBusiness(foreignOwner.id);
  const foreignClient = f.addUser("revoke-denied-foreign-client@example.invalid");
  const foreignVerified = f.addVerifiedEmail(
    foreignClient.id,
    foreignClient.email,
  );
  const foreign = addActiveRelationshipFor(f, {
    businessId: foreignBusiness.id,
    userId: foreignClient.id,
    verifiedEmailId: foreignVerified.id,
    email: foreignClient.email,
  });
  const noBusinessOwner = f.addUser("revoke-denied-no-business@example.invalid");

  const initialRelationships = structuredClone(f.state.relationships);
  const initialCounts = stateCounts(f);
  const attempt = (
    session: VerifiedSessionInput,
    customerId: string,
    relationshipId: string,
    status: number,
    message: RegExp,
  ) =>
    expectRequestFailure(
      () =>
        revokeClientRelationship(
          revocationDatabase(f),
          session,
          customerId,
          relationshipId,
          { now: baseNow + 5_000 },
        ),
      status,
      message,
    );

  await attempt(
    null,
    seeded.customer.id,
    seeded.relationship.id,
    401,
    /Sign in to continue\./,
  );
  await attempt(
    {
      user: { id: seeded.owner.id, emailVerified: true },
      session: {
        expiresAt: new Date(Date.now() - 1_000),
        capability: "TAILOR",
      },
    },
    seeded.customer.id,
    seeded.relationship.id,
    401,
    /Sign in to continue\./,
  );
  for (const capability of ["CLIENT", "NONE", "UNKNOWN"]) {
    await attempt(
      inputForCapability(seeded.owner.id, capability),
      seeded.customer.id,
      seeded.relationship.id,
      403,
      /Tailor access required\./,
    );
  }
  await attempt(
    {
      user: { id: seeded.owner.id, emailVerified: false },
      session: { expiresAt: new Date(Date.now() + 60_000), capability: "TAILOR" },
    },
    seeded.customer.id,
    seeded.relationship.id,
    403,
    /Verify your email to continue\./,
  );
  await attempt(
    tailorSession,
    "bad customer id",
    seeded.relationship.id,
    404,
    /Customer not found\./,
  );
  await attempt(
    tailorSession,
    seeded.customer.id,
    "bad relationship id",
    404,
    /Relationship not found\./,
  );
  await attempt(
    tailorSession,
    seeded.customer.id,
    "",
    404,
    /Relationship not found\./,
  );
  await attempt(
    tailorSession,
    seeded.customer.id,
    randomUUID(),
    404,
    /Relationship not found\./,
  );

  // Correct relationship id but a different customer in the same business.
  await attempt(
    tailorSession,
    otherCustomerSameBusiness.id,
    seeded.relationship.id,
    404,
    /Relationship not found\./,
  );
  // A foreign business relationship cannot be revoked through this business,
  // and a tailor who owns another business cannot revoke the primary's rows.
  await attempt(
    tailorSession,
    foreign.customer.id,
    foreign.relationship.id,
    404,
    /Relationship not found\./,
  );
  await attempt(
    identity(foreignOwner.id),
    seeded.customer.id,
    seeded.relationship.id,
    404,
    /Relationship not found\./,
  );
  await attempt(
    identity(noBusinessOwner.id),
    seeded.customer.id,
    seeded.relationship.id,
    409,
    /Set up your business before managing customers\./,
  );
  // A foreign customer with a foreign relationship is still not owned.
  assert.deepEqual(f.state.relationships, initialRelationships);
  const after = stateCounts(f);
  assert.equal(after.relationships, initialCounts.relationships);
  assert.equal(after.challenges, initialCounts.challenges);
  assert.equal(after.sessions, initialCounts.sessions);
  assert.equal(after.termsAcceptances, initialCounts.termsAcceptances);
  assert.ok(input);
  assert.match(input.user.id, /^[0-9a-f-]{36}$/);
});

function inputForCapability(
  userId: string,
  capability: string,
): VerifiedSessionInput {
  return {
    user: { id: userId, emailVerified: true },
    session: {
      expiresAt: new Date(Date.now() + 60_000),
      capability,
    },
  } as unknown as VerifiedSessionInput;
}

test("relationship revocation locks User, Customer, relationship and challenge in the documented order", async () => {
  const c = authorizedClientCase("revoke-lock-order@example.invalid");
  const { f, seeded, tailorSession } = c;
  const issued = await issueReturningLoginChallenge(
    f.database,
    { email: seeded.user.email },
    {
      secret: SECRET,
      ip: IP,
      now: baseNow + 1_000,
      otpSource: () => 2468,
    },
  );
  assert.equal(issued.issued, true);

  const recorded: string[] = [];
  const rawTarget = f.database as unknown as {
    $queryRaw: (
      strings: TemplateStringsArray,
      ...values: unknown[]
    ) => Promise<unknown>;
  };
  const original = rawTarget.$queryRaw;
  rawTarget.$queryRaw = async (strings, ...values) => {
    const sql = strings.join("");
    if (sql.includes('FROM "User"')) recorded.push("User");
    else if (sql.includes('FROM "Customer"')) recorded.push("Customer");
    else if (sql.includes('FROM "ClientRelationship"')) {
      recorded.push("ClientRelationship");
    } else if (sql.includes('FROM "ClientChallenge"')) {
      recorded.push("ClientChallenge");
    }
    return await original(strings, ...values);
  };
  try {
    await revokeClientRelationship(
      revocationDatabase(f),
      tailorSession,
      seeded.customer.id,
      seeded.relationship.id,
      { now: baseNow + 10_000 },
    );
  } finally {
    rawTarget.$queryRaw = original;
  }
  assert.deepEqual(recorded, [
    "User",
    "Customer",
    "ClientRelationship",
    "ClientChallenge",
  ]);
});

test("relationship revocation rolls back relationship and challenge state when either write fails and allows a clean retry", async () => {
  // Relationship write failure.
  const relationshipFailure = authorizedClientCase(
    "revoke-fail-relationship@example.invalid",
  );
  const r = relationshipFailure;
  const issued = await issueReturningLoginChallenge(
    r.f.database,
    { email: r.seeded.user.email },
    {
      secret: SECRET,
      ip: IP,
      now: baseNow + 1_000,
      otpSource: () => 2468,
    },
  );
  assert.equal(issued.issued, true);
  const relationshipBefore = structuredClone(r.seeded.relationship);
  const challengeBefore = structuredClone(r.f.state.challenges);
  r.f.failNextWrite(
    "clientRelationship",
    new Error("synthetic revocation relationship failure"),
  );
  await assert.rejects(
    () =>
      revokeClientRelationship(
        revocationDatabase(r.f),
        r.tailorSession,
        r.seeded.customer.id,
        r.seeded.relationship.id,
        { now: baseNow + 10_000 },
      ),
    /synthetic revocation relationship failure/,
  );
  assert.deepEqual(
    r.f.state.relationships.find((row) => row.id === r.seeded.relationship.id),
    relationshipBefore,
  );
  assert.deepEqual(r.f.state.challenges, challengeBefore);

  const retried = await revokeClientRelationship(
    revocationDatabase(r.f),
    r.tailorSession,
    r.seeded.customer.id,
    r.seeded.relationship.id,
    { now: baseNow + 11_000 },
  );
  assert.equal(retried.state, "REVOKED");
  assert.equal(
    r.f.state.relationships.find((row) => row.id === r.seeded.relationship.id)
      ?.state,
    "REVOKED",
  );
  assert.equal(
    r.f.state.challenges.find((row) => row.id === issued.challenge.id)?.state,
    "SUPERSEDED",
  );

  // Challenge write failure after the relationship update must roll back the
  // relationship transition and preserve the pending challenge.
  const challengeFailure = authorizedClientCase(
    "revoke-fail-challenge@example.invalid",
  );
  const ch = challengeFailure;
  const challengeIssued = await issueReturningLoginChallenge(
    ch.f.database,
    { email: ch.seeded.user.email },
    {
      secret: SECRET,
      ip: IP,
      now: baseNow + 1_000,
      otpSource: () => 2468,
    },
  );
  assert.equal(challengeIssued.issued, true);
  const relationshipBeforeChallengeFailure = structuredClone(
    ch.seeded.relationship,
  );
  const sessionsBefore = structuredClone(ch.f.state.sessions);
  const termsBefore = structuredClone(ch.f.state.termsAcceptances);
  const rawChallenge = ch.f.database.clientChallenge as unknown as {
    updateMany: (args: unknown) => Promise<unknown>;
  };
  const originalUpdateMany = rawChallenge.updateMany;
  rawChallenge.updateMany = async () => {
    throw new Error("synthetic revocation challenge failure");
  };
  try {
    await assert.rejects(
      () =>
        revokeClientRelationship(
          revocationDatabase(ch.f),
          ch.tailorSession,
          ch.seeded.customer.id,
          ch.seeded.relationship.id,
          { now: baseNow + 10_000 },
        ),
      /synthetic revocation challenge failure/,
    );
  } finally {
    rawChallenge.updateMany = originalUpdateMany;
  }
  assert.deepEqual(
    ch.f.state.relationships.find(
      (row) => row.id === ch.seeded.relationship.id,
    ),
    relationshipBeforeChallengeFailure,
  );
  const stillPending = ch.f.state.challenges.find(
    (row) => row.id === challengeIssued.challenge.id,
  )!;
  assert.equal(stillPending.state, "PENDING");
  assert.equal(stillPending.supersededAt, null);
  assert.equal(stillPending.consumedAt, null);
  assert.deepEqual(ch.f.state.sessions, sessionsBefore);
  assert.deepEqual(ch.f.state.termsAcceptances, termsBefore);

  const recovered = await revokeClientRelationship(
    revocationDatabase(ch.f),
    ch.tailorSession,
    ch.seeded.customer.id,
    ch.seeded.relationship.id,
    { now: baseNow + 11_000 },
  );
  assert.equal(recovered.state, "REVOKED");
  assert.equal(
    ch.f.state.relationships.find(
      (row) => row.id === ch.seeded.relationship.id,
    )?.state,
    "REVOKED",
  );
  assert.equal(
    ch.f.state.challenges.find(
      (row) => row.id === challengeIssued.challenge.id,
    )?.state,
    "SUPERSEDED",
  );
});

test("revoked relationships can be re-established only through a new invitation, OTP and acceptance while preserving history", async () => {
  const c = authorizedClientCase("reestablish@example.invalid");
  const { f, seeded, session, input, tailorSession } = c;
  const revokedAt = Date.now() + 1_000;
  const revoked = await revokeClientRelationship(
    revocationDatabase(f),
    tailorSession,
    seeded.customer.id,
    seeded.relationship.id,
    { now: revokedAt },
  );
  assert.equal(revoked.state, "REVOKED");
  const oldRelationship = structuredClone(
    f.state.relationships.find((row) => row.id === seeded.relationship.id),
  );
  assert.ok(oldRelationship);
  assert.equal(oldRelationship.state, "REVOKED");
  assert.equal(oldRelationship.revokedAt?.getTime(), revokedAt);

  // The customer record still matches the client email, but matching contact
  // details and the old session alone grant no access.
  const authorizationDb = clientAuthorizationDatabase(f);
  assert.equal(seeded.customer.email, seeded.user.email);
  assert.deepEqual(await listClientRelationships(authorizationDb, input), []);
  await expectRequestFailure(
    () => requireEligibleClientIdentity(authorizationDb, input),
    403,
    /Client access requires an active client relationship\./,
  );
  assert.equal(f.state.termsAcceptances.length, 1);
  const originalTermsAcceptedAt = f.state.termsAcceptances[0].acceptedAt.getTime();
  const originalInvitation = structuredClone(seeded.invitation);
  const originalVerified = structuredClone(seeded.verified);
  const originalUser = structuredClone(seeded.user);

  const issuedInvitation = await issueInvitation(
    f.database as unknown as Parameters<typeof issueInvitation>[0],
    tailorSession,
    seeded.customer.id,
  );
  assert.equal(issuedInvitation.invitation.state, "PENDING");
  assert.equal(issuedInvitation.invitation.email, seeded.user.email);
  assert.notEqual(issuedInvitation.invitation.id, seeded.invitation.id);

  const challengeNow = Date.now() + 2_000;
  const issuedChallenge = await issueInvitationChallenge(
    f.database,
    {
      email: seeded.user.email,
      invitationToken: issuedInvitation.token,
    },
    {
      secret: SECRET,
      ip: IP,
      now: challengeNow,
      otpSource: () => 4321,
    },
  );
  assert.equal(issuedChallenge.issued, true);
  if (!issuedChallenge.issued) throw new Error("Expected invitation challenge.");

  const acceptedAt = Date.now() + 4_000;
  const acceptance = await acceptClientInvitation(
    f.database,
    {
      invitationToken: issuedInvitation.token,
      email: seeded.user.email,
      challengeId: issuedChallenge.challenge.id,
      otp: issuedChallenge.otp,
      termsVersion: CLIENT_TERMS_VERSION,
      termsAccepted: true,
    },
    { secret: SECRET, ip: IP, now: acceptedAt },
  );
  assert.equal(acceptance.accepted, true);
  if (!acceptance.accepted) throw new Error("Expected re-invitation acceptance.");
  assert.equal(acceptance.user.id, seeded.user.id);
  assert.equal(acceptance.session.userId, seeded.user.id);
  assert.equal(acceptance.session.capability, "CLIENT");

  const relationships = f.state.relationships.filter(
    (row) =>
      row.businessId === seeded.business.id &&
      row.customerId === seeded.customer.id,
  );
  assert.equal(relationships.length, 2);
  const preservedOld = relationships.find(
    (row) => row.id === seeded.relationship.id,
  )!;
  assert.deepEqual(preservedOld, oldRelationship);
  const reestablished = relationships.find(
    (row) => row.id !== seeded.relationship.id,
  )!;
  assert.equal(reestablished.state, "ACTIVE");
  assert.equal(reestablished.revokedAt, null);
  assert.equal(reestablished.invitationId, issuedInvitation.invitation.id);
  assert.equal(reestablished.userId, seeded.user.id);
  assert.equal(reestablished.verifiedEmailId, seeded.verified.id);
  assert.equal(reestablished.email, seeded.user.email);
  assert.equal(reestablished.authorizedAt.getTime(), acceptedAt);

  const oldInvitationRow = f.state.invitations.find(
    (row) => row.id === seeded.invitation.id,
  )!;
  assert.deepEqual(oldInvitationRow, originalInvitation);
  const newInvitationRow = f.state.invitations.find(
    (row) => row.id === issuedInvitation.invitation.id,
  )!;
  assert.equal(newInvitationRow.state, "ACCEPTED");
  assert.equal(newInvitationRow.acceptedAt?.getTime(), acceptedAt);
  assert.equal(newInvitationRow.acceptedByUserId, seeded.user.id);
  assert.equal(newInvitationRow.acceptedEmailId, seeded.verified.id);
  assert.equal(newInvitationRow.expiresAt.getTime(), newInvitationRow.createdAt.getTime() + 72 * HOUR_MS);

  // Reuses the existing verified email, user, Terms evidence and no credentials.
  assert.equal(f.state.verifiedEmails.length, 1);
  assert.deepEqual(f.state.verifiedEmails[0], originalVerified);
  assert.equal(f.state.users.length, 2); // owner + client
  assert.deepEqual(
    f.state.users.find((row) => row.id === seeded.user.id),
    originalUser,
  );
  assert.equal(f.state.accounts.length, 0);
  assert.equal(f.state.termsAcceptances.length, 1);
  assert.equal(
    f.state.termsAcceptances[0].acceptedAt.getTime(),
    originalTermsAcceptedAt,
  );
  assert.equal(
    f.state.sessions.some((row) => row.id === session.id),
    true,
  );
  assert.equal(
    f.state.sessions.filter((row) => row.userId === seeded.user.id).length,
    2,
  );

  const refreshedAuthorizationDb = clientAuthorizationDatabase(f);
  assert.deepEqual(
    (await listClientRelationships(refreshedAuthorizationDb, input)).map(
      (row) => row.relationshipId,
    ),
    [reestablished.id],
  );
  await expectRequestFailure(
    () =>
      requireClientRelationship(
        refreshedAuthorizationDb,
        input,
        seeded.relationship.id,
      ),
    404,
    /Relationship not found\./,
  );
  assert.equal(
    (
      await requireClientRelationship(
        refreshedAuthorizationDb,
        input,
        reestablished.id,
      )
    ).relationship.id,
    reestablished.id,
  );

  // The consumed invitation cannot be replayed for another relationship.
  const replay = await acceptClientInvitation(
    f.database,
    {
      invitationToken: issuedInvitation.token,
      email: seeded.user.email,
      challengeId: issuedChallenge.challenge.id,
      otp: issuedChallenge.otp,
      termsVersion: CLIENT_TERMS_VERSION,
      termsAccepted: true,
    },
    { secret: SECRET, ip: IP, now: acceptedAt + 1_000 },
  );
  assert.equal(replay.accepted, false);
  assert.equal(
    f.state.relationships.filter(
      (row) =>
        row.businessId === seeded.business.id &&
        row.customerId === seeded.customer.id,
    ).length,
    2,
  );
});

test("relationship revocation handler enforces method, origin, session, body and sanitized error contracts", async () => {
  const c = authorizedClientCase("revoke-handler@example.invalid");
  const { f, seeded, tailorSession } = c;
  const handlerDb = revocationHandlerDatabase(f);
  const url = `${TEST_ORIGIN}/api/customers/${seeded.customer.id}/relationships/${seeded.relationship.id}/revoke`;
  const validDeps = (overrides: Partial<RevocationHandlerDependencies> = {}): RevocationHandlerDependencies => ({
    session: async () => tailorSession,
    database: () => handlerDb,
    origin: TEST_ORIGIN,
    secret: SECRET,
    ...overrides,
  });
  let sessionCalls = 0;
  let databaseCalls = 0;
  const forbiddenDeps = (): RevocationHandlerDependencies => ({
    session: async () => {
      sessionCalls += 1;
      throw new Error("session must not be reached");
    },
    database: () => {
      databaseCalls += 1;
      throw new Error("database must not be reached");
    },
    origin: TEST_ORIGIN,
    secret: SECRET,
  });
  const validButUnreachableDatabaseDeps = (): RevocationHandlerDependencies => ({
    session: async () => tailorSession,
    database: () => {
      databaseCalls += 1;
      throw new Error("database must not be reached");
    },
    origin: TEST_ORIGIN,
    secret: SECRET,
  });
  const handler = (
    request: Request,
    deps: RevocationHandlerDependencies,
    customerId = seeded.customer.id,
    relationshipId = seeded.relationship.id,
  ) => handleRelationshipRevokeRequest(request, deps, customerId, relationshipId);

  // Method not allowed.
  const getResponse = await handler(
    new Request(url, { method: "GET" }),
    forbiddenDeps(),
  );
  assert.equal(getResponse.status, 405);
  assert.equal(getResponse.headers.get("cache-control"), "no-store");
  assert.deepEqual(await getResponse.json(), { error: "Method not allowed." });

  // Unexpected query parameters.
  const queryResponse = await handler(
    new Request(`${url}?force=true`, {
      method: "POST",
      headers: { origin: TEST_ORIGIN, "content-type": "application/json" },
      body: "{}",
    }),
    forbiddenDeps(),
  );
  assert.equal(queryResponse.status, 400);
  assert.equal(queryResponse.headers.get("cache-control"), "no-store");
  assert.deepEqual(await queryResponse.json(), {
    error: "Unexpected query parameters.",
  });

  // Origin and cross-site fetch checks.
  const originCases: Array<Record<string, string>> = [
    { origin: "http://evil.invalid", "content-type": "application/json" },
    {
      origin: TEST_ORIGIN,
      "sec-fetch-site": "cross-site",
      "content-type": "application/json",
    },
    { "content-type": "application/json" },
  ];
  for (const headers of originCases) {
    const response = await handler(
      new Request(url, { method: "POST", headers, body: "{}" }),
      forbiddenDeps(),
    );
    assert.equal(response.status, 403);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.deepEqual(await response.json(), {
      error: "Request origin is not permitted.",
    });
  }
  assert.equal(sessionCalls, 0);
  assert.equal(databaseCalls, 0);

  // Session authorization failures propagate safely without database access.
  const missingResponse = await handler(
    new Request(url, {
      method: "POST",
      headers: { origin: TEST_ORIGIN, "content-type": "application/json" },
      body: "{}",
    }),
    forbiddenDepsWithSession(async () => {
      throw new RequestError(401, "Sign in to continue.");
    }),
  );
  assert.equal(missingResponse.status, 401);
  assert.equal(missingResponse.headers.get("cache-control"), "no-store");
  assert.deepEqual(await missingResponse.json(), { error: "Sign in to continue." });

  for (const capability of ["CLIENT", "NONE"] as const) {
    const response = await handler(
      new Request(url, {
        method: "POST",
        headers: { origin: TEST_ORIGIN, "content-type": "application/json" },
        body: "{}",
      }),
      forbiddenDepsWithSession(async () =>
        inputForCapability(seeded.owner.id, capability),
      ),
    );
    assert.equal(response.status, 403);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.deepEqual(await response.json(), {
      error: "Tailor access required.",
    });
  }

  // Strict bounded JSON body validation occurs before rate limiting or writes.
  const bodyCases: Array<{ request: Request; error: string }> = [
    {
      request: new Request(url, {
        method: "POST",
        headers: { origin: TEST_ORIGIN, "content-type": "application/json" },
        body: "{",
      }),
      error: "Send a valid JSON relationship revocation request.",
    },
    {
      request: new Request(url, {
        method: "POST",
        headers: { origin: TEST_ORIGIN, "content-type": "text/plain" },
        body: "{}",
      }),
      error: "Send a valid JSON relationship revocation request.",
    },
    {
      request: new Request(url, {
        method: "POST",
        headers: { origin: TEST_ORIGIN, "content-type": "application/json" },
      }),
      error: "Send a valid JSON relationship revocation request.",
    },
    {
      request: new Request(url, {
        method: "POST",
        headers: { origin: TEST_ORIGIN, "content-type": "application/json" },
        body: JSON.stringify({ extra: "not allowed" }),
      }),
      error: "This request does not accept additional fields.",
    },
    {
      request: new Request(url, {
        method: "POST",
        headers: { origin: TEST_ORIGIN, "content-type": "application/json" },
        body: "null",
      }),
      error: "This request does not accept additional fields.",
    },
    {
      request: new Request(url, {
        method: "POST",
        headers: { origin: TEST_ORIGIN, "content-type": "application/json" },
        body: JSON.stringify({ padding: "x".repeat(9_000) }),
      }),
      error: "Send a valid JSON relationship revocation request.",
    },
  ];
  const countsBeforeBodyErrors = stateCounts(f);
  for (const bodyCase of bodyCases) {
    const response = await handler(
      bodyCase.request,
      validButUnreachableDatabaseDeps(),
    );
    assert.equal(response.status, 400);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.deepEqual(await response.json(), { error: bodyCase.error });
  }
  assert.deepEqual(stateCounts(f), countsBeforeBodyErrors);
  assert.equal(databaseCalls, 0);

  // Unexpected storage failures log only the fixed event and return a
  // sanitized no-store 503 without leaking private values.
  const logged: unknown[][] = [];
  const originalConsoleError = console.error;
  console.error = (...args: unknown[]) => {
    logged.push(args);
  };
  let unavailableResponse!: Response;
  let serviceFailureResponse!: Response;
  const rawRelationship = f.database.clientRelationship as unknown as {
    updateMany: (args: unknown) => Promise<unknown>;
  };
  const originalUpdateMany = rawRelationship.updateMany;
  try {
    unavailableResponse = await handler(
      new Request(url, {
        method: "POST",
        headers: { origin: TEST_ORIGIN, "content-type": "application/json" },
        body: "{}",
      }),
      {
        session: async () => tailorSession,
        database: () => {
          throw new Error("synthetic private database failure");
        },
        origin: TEST_ORIGIN,
        secret: SECRET,
      },
    );
    rawRelationship.updateMany = async () => {
      throw new Error("synthetic private revoke failure");
    };
    serviceFailureResponse = await handler(
      new Request(url, {
        method: "POST",
        headers: { origin: TEST_ORIGIN, "content-type": "application/json" },
        body: "{}",
      }),
      validDeps(),
    );
  } finally {
    rawRelationship.updateMany = originalUpdateMany;
    console.error = originalConsoleError;
  }
  assert.equal(unavailableResponse.status, 503);
  assert.equal(unavailableResponse.headers.get("cache-control"), "no-store");
  assert.deepEqual(await unavailableResponse.json(), {
    error: "Relationship revocation is temporarily unavailable. Please try again.",
  });
  assert.equal(serviceFailureResponse.status, 503);
  assert.equal(serviceFailureResponse.headers.get("cache-control"), "no-store");
  assert.deepEqual(await serviceFailureResponse.json(), {
    error: "Relationship revocation is temporarily unavailable. Please try again.",
  });
  assert.deepEqual(logged, [
    ["relationship_revocation_failed"],
    ["relationship_revocation_failed"],
  ]);
  const loggedText = JSON.stringify(logged);
  assert.doesNotMatch(loggedText, /synthetic|secret|@example\.invalid/);
  assert.equal(
    f.state.relationships.find((row) => row.id === seeded.relationship.id)?.state,
    "ACTIVE",
  );

  // Persistent rate limit denies before any relationship mutation.
  const limited = authorizedClientCase("revoke-handler-limit@example.invalid");
  const limitedOwnerId = limited.seeded.owner.id;
  const limitedUrl = `${TEST_ORIGIN}/api/customers/${limited.seeded.customer.id}/relationships/${limited.seeded.relationship.id}/revoke`;
  limited.f.state.rateLimits.push({
    id: randomUUID(),
    key: expectedLimitKey("relationship-revoke", limitedOwnerId),
    count: RELATIONSHIP_REVOKE_LIMIT.max,
    lastRequest: BigInt(Date.now()),
  });
  const limitedRaw = limited.f.database.clientRelationship as unknown as {
    updateMany: (args: unknown) => Promise<unknown>;
  };
  const limitedOriginalUpdate = limitedRaw.updateMany;
  let limitedUpdates = 0;
  limitedRaw.updateMany = async (args: unknown) => {
    limitedUpdates += 1;
    return limitedOriginalUpdate(args);
  };
  let limitedResponse!: Response;
  try {
    limitedResponse = await handleRelationshipRevokeRequest(
      new Request(limitedUrl, {
        method: "POST",
        headers: { origin: TEST_ORIGIN, "content-type": "application/json" },
        body: "{}",
      }),
      {
        session: async () => identity(limited.seeded.owner.id),
        database: () => revocationHandlerDatabase(limited.f),
        origin: TEST_ORIGIN,
        secret: SECRET,
      },
      limited.seeded.customer.id,
      limited.seeded.relationship.id,
    );
  } finally {
    limitedRaw.updateMany = limitedOriginalUpdate;
  }
  assert.equal(limitedResponse.status, 429);
  assert.equal(limitedResponse.headers.get("cache-control"), "no-store");
  assert.deepEqual(await limitedResponse.json(), {
    error:
      "Too many relationship revocation requests. Please wait and try again.",
  });
  assert.equal(limitedUpdates, 0);
  assert.equal(
    limited.f.state.relationships.find(
      (row) => row.id === limited.seeded.relationship.id,
    )?.state,
    "ACTIVE",
  );
  assert.equal(
    limited.f.state.rateLimits.find(
      (row) =>
        row.key === expectedLimitKey("relationship-revoke", limitedOwnerId),
    )?.count,
    RELATIONSHIP_REVOKE_LIMIT.max,
  );

  // Successful response exposes only allowlisted relationship metadata.
  const ok = authorizedClientCase("revoke-handler-ok@example.invalid");
  const okUrl = `${TEST_ORIGIN}/api/customers/${ok.seeded.customer.id}/relationships/${ok.seeded.relationship.id}/revoke`;
  const okRaw = ok.f.database.clientRelationship as unknown as {
    updateMany: (args: unknown) => Promise<unknown>;
  };
  const okOriginalUpdate = okRaw.updateMany;
  let okUpdates = 0;
  okRaw.updateMany = async (args: unknown) => {
    okUpdates += 1;
    return okOriginalUpdate(args);
  };
  let firstResponse!: Response;
  let secondResponse!: Response;
  try {
    const request = () =>
      new Request(okUrl, {
        method: "POST",
        headers: { origin: TEST_ORIGIN, "content-type": "application/json" },
        body: "{}",
      });
    firstResponse = await handleRelationshipRevokeRequest(
      request(),
      {
        session: async () => identity(ok.seeded.owner.id),
        database: () => revocationHandlerDatabase(ok.f),
        origin: TEST_ORIGIN,
        secret: SECRET,
      },
      ok.seeded.customer.id,
      ok.seeded.relationship.id,
    );
    secondResponse = await handleRelationshipRevokeRequest(
      request(),
      {
        session: async () => identity(ok.seeded.owner.id),
        database: () => revocationHandlerDatabase(ok.f),
        origin: TEST_ORIGIN,
        secret: SECRET,
      },
      ok.seeded.customer.id,
      ok.seeded.relationship.id,
    );
  } finally {
    okRaw.updateMany = okOriginalUpdate;
  }
  assert.equal(firstResponse.status, 200);
  assert.equal(firstResponse.headers.get("cache-control"), "no-store");
  const firstBody = (await firstResponse.json()) as {
    relationship: Record<string, unknown>;
  };
  assert.deepEqual(Object.keys(firstBody), ["relationship"]);
  assert.deepEqual(Object.keys(firstBody.relationship).sort(), [
    "authorizedAt",
    "businessId",
    "customerId",
    "id",
    "revokedAt",
    "state",
  ]);
  assert.equal(firstBody.relationship.id, ok.seeded.relationship.id);
  assert.equal(firstBody.relationship.businessId, ok.seeded.business.id);
  assert.equal(firstBody.relationship.customerId, ok.seeded.customer.id);
  assert.equal(firstBody.relationship.state, "REVOKED");
  assert.equal(
    firstBody.relationship.authorizedAt,
    ok.seeded.relationship.authorizedAt.toISOString(),
  );
  assert.equal(
    typeof firstBody.relationship.revokedAt,
    "string",
  );
  assert.equal(
    new Date(String(firstBody.relationship.revokedAt)).getTime() >=
      ok.seeded.relationship.authorizedAt.getTime(),
    true,
  );
  const firstBodyText = JSON.stringify(firstBody);
  assert.doesNotMatch(
    firstBodyText,
    new RegExp(
      [
        ok.seeded.user.id,
        ok.seeded.verified.id,
        ok.seeded.invitation.id,
        ok.seeded.user.email.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
        "userId",
        "verifiedEmailId",
        "invitationId",
        "token",
      ].join("|"),
    ),
  );
  assert.equal(secondResponse.status, 200);
  assert.equal(secondResponse.headers.get("cache-control"), "no-store");
  assert.deepEqual(await secondResponse.json(), firstBody);
  assert.equal(okUpdates, 1);
  const okLimitKey = expectedLimitKey(
    "relationship-revoke",
    ok.seeded.owner.id,
  );
  assert.equal(
    ok.f.state.rateLimits.find((row) => row.key === okLimitKey)?.count,
    2,
  );
  assert.equal(okLimitKey.includes(ok.seeded.owner.id), false);
  assert.equal(
    ok.f.state.relationships.find(
      (row) => row.id === ok.seeded.relationship.id,
    )?.state,
    "REVOKED",
  );
});

function forbiddenDepsWithSession(
  session: RevocationHandlerDependencies["session"],
): RevocationHandlerDependencies {
  return {
    session,
    database: () => {
      throw new Error("database must not be reached");
    },
    origin: TEST_ORIGIN,
    secret: SECRET,
  };
}

test("relationship revocation persistent rate limit hashes the tailor subject and enforces its window", async () => {
  const f = fixture();
  const userId = randomUUID();
  const limitDb = f.database as unknown as Parameters<
    typeof consumeRelationshipRevocationLimit
  >[0];
  const key = expectedLimitKey("relationship-revoke", userId);
  for (let attempt = 1; attempt <= RELATIONSHIP_REVOKE_LIMIT.max; attempt++) {
    assert.equal(
      await consumeRelationshipRevocationLimit(
        limitDb,
        SECRET,
        userId,
        baseNow,
      ),
      true,
    );
    assert.equal(f.state.rateLimits.length, 1);
    assert.equal(f.state.rateLimits[0].key, key);
    assert.equal(f.state.rateLimits[0].count, attempt);
    assert.equal(f.state.rateLimits[0].lastRequest, BigInt(baseNow));
  }
  assert.equal(
    await consumeRelationshipRevocationLimit(
      limitDb,
      SECRET,
      userId,
      baseNow + 1_000,
    ),
    false,
  );
  assert.equal(f.state.rateLimits[0].count, RELATIONSHIP_REVOKE_LIMIT.max);

  const nextWindow = baseNow + RELATIONSHIP_REVOKE_LIMIT.windowSeconds * 1_000;
  assert.equal(
    await consumeRelationshipRevocationLimit(
      limitDb,
      SECRET,
      userId,
      nextWindow,
    ),
    true,
  );
  assert.equal(f.state.rateLimits[0].count, 1);
  assert.equal(f.state.rateLimits[0].lastRequest, BigInt(nextWindow));

  // Distinct secrets and users use independently hashed buckets.
  const otherUser = randomUUID();
  assert.equal(
    await consumeRelationshipRevocationLimit(
      limitDb,
      `${SECRET}-other`,
      userId,
      nextWindow,
    ),
    true,
  );
  assert.equal(f.state.rateLimits.length, 2);
  assert.equal(
    await consumeRelationshipRevocationLimit(
      limitDb,
      SECRET,
      otherUser,
      nextWindow,
    ),
    true,
  );
  assert.equal(f.state.rateLimits.length, 3);
  for (const row of f.state.rateLimits) {
    assert.match(row.key, /^email:[0-9a-f]{64}$/);
    assert.equal(row.key.includes(userId), false);
    assert.equal(row.key.includes(otherUser), false);
    assert.equal(row.key.includes(SECRET), false);
  }
});

test("client HTTP route handlers are narrowly scoped alongside the approved client UI while revocation remains tailor-only", () => {
  const appRoot = fileURLToPath(new URL("../../src/app/", import.meta.url));
  const listFiles = (directory: string, prefix = ""): Array<{ path: string; fullPath: string }> =>
    readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
      const path = prefix ? `${prefix}/${entry.name}` : entry.name;
      const fullPath = join(directory, entry.name);
      return entry.isDirectory()
        ? listFiles(fullPath, path)
        : [{ path, fullPath }];
    });
  const files = listFiles(appRoot);
  const routeFiles = files.filter(
    (file) => file.path.startsWith("api/") && file.path.endsWith("/route.ts"),
  );
  // Only the approved client pages exist; no separate portal route tree.
  assert.deepEqual(
    files
      .filter(
        (file) =>
          /(^|\/)(client|portal)(\/|$)/i.test(file.path) &&
          !file.path.startsWith("api/client/"),
      )
      .map((file) => file.path)
      .sort(),
    [
      "client/invite/page.tsx",
      "client/layout.tsx",
      "client/login/page.tsx",
      "client/page.tsx",
      "client/relationships/[relationshipId]/agreements/[agreementId]/page.tsx",
      "client/relationships/[relationshipId]/page.tsx",
      "client/terms/page.tsx",
    ],
  );
  assert.deepEqual(
    routeFiles
      .filter((file) => file.path.startsWith("api/client/"))
      .map((file) => file.path)
      .sort(),
    [
      "api/client/invitations/accept/route.ts",
      "api/client/invitations/challenge/route.ts",
      "api/client/relationships/[relationshipId]/agreements/[agreementId]/decision/route.ts",
      "api/client/relationships/[relationshipId]/agreements/[agreementId]/images/[kind]/[variant]/route.ts",
      "api/client/relationships/[relationshipId]/agreements/[agreementId]/route.ts",
      "api/client/relationships/[relationshipId]/agreements/route.ts",
      "api/client/relationships/[relationshipId]/change-requests/[requestId]/withdraw/route.ts",
      "api/client/relationships/[relationshipId]/change-requests/route.ts",
      "api/client/relationships/route.ts",
      "api/client/returning-login/authenticate/route.ts",
      "api/client/returning-login/challenge/route.ts",
      "api/client/session/route.ts",
      "api/client/terms/route.ts",
    ],
  );
  assert.deepEqual(
    routeFiles
      .filter((file) => /(^|\/)terms(\/|$)/i.test(file.path))
      .map((file) => file.path),
    ["api/client/terms/route.ts"],
  );
  assert.deepEqual(
    routeFiles
      .filter((file) => file.path.includes("/relationships/"))
      .map((file) => file.path)
      .sort(),
    [
      "api/client/relationships/[relationshipId]/agreements/[agreementId]/decision/route.ts",
      "api/client/relationships/[relationshipId]/agreements/[agreementId]/images/[kind]/[variant]/route.ts",
      "api/client/relationships/[relationshipId]/agreements/[agreementId]/route.ts",
      "api/client/relationships/[relationshipId]/agreements/route.ts",
      "api/client/relationships/[relationshipId]/change-requests/[requestId]/withdraw/route.ts",
      "api/client/relationships/[relationshipId]/change-requests/route.ts",
      "api/client/relationships/route.ts",
      "api/customers/[id]/relationships/[relationshipId]/revoke/route.ts",
    ],
  );
  const sourceOf = (path: string) =>
    readFileSync(files.find((file) => file.path === path)!.fullPath, "utf8");
  const revocationRouteSource = sourceOf(
    "api/customers/[id]/relationships/[relationshipId]/revoke/route.ts",
  );
  assert.match(revocationRouteSource, /relationshipRevokeRequest/);
  assert.match(revocationRouteSource, /export async function POST/);
  const expectedRoutes: Array<[string, string, string[]]> = [
    [
      "api/client/invitations/challenge/route.ts",
      "invitationChallengeRequest",
      ["POST"],
    ],
    [
      "api/client/invitations/accept/route.ts",
      "invitationAcceptanceRequest",
      ["POST"],
    ],
    [
      "api/client/returning-login/challenge/route.ts",
      "returningLoginChallengeRequest",
      ["POST"],
    ],
    [
      "api/client/returning-login/authenticate/route.ts",
      "returningAuthenticationRequest",
      ["POST"],
    ],
    ["api/client/session/route.ts", "clientSessionRequest", ["GET"]],
    ["api/client/relationships/route.ts", "clientRelationshipsRequest", ["GET"]],
    ["api/client/terms/route.ts", "clientTermsRequest", ["GET", "POST"]],
  ];
  for (const [path, handlerName, methods] of expectedRoutes) {
    const source = sourceOf(path);
    assert.match(source, new RegExp(handlerName));
    assert.match(source, /@\/modules\/client-auth\/server/);
    for (const method of ["GET", "POST", "PUT", "PATCH", "DELETE"]) {
      if (methods.includes(method)) {
        assert.match(source, new RegExp(`export function ${method}\\(`));
      } else {
        assert.doesNotMatch(source, new RegExp(`export (async )?function ${method}\\(`));
      }
    }
  }
  const expectedAgreementRoutes: Array<[string, string]> = [
    [
      "api/client/relationships/[relationshipId]/agreements/route.ts",
      "clientAgreementsRequest",
    ],
    [
      "api/client/relationships/[relationshipId]/agreements/[agreementId]/route.ts",
      "clientAgreementRequest",
    ],
    [
      "api/client/relationships/[relationshipId]/agreements/[agreementId]/images/[kind]/[variant]/route.ts",
      "clientAgreementImageRequest",
    ],
  ];
  for (const [path, handlerName] of expectedAgreementRoutes) {
    const source = sourceOf(path);
    assert.match(source, new RegExp(handlerName));
    assert.match(source, /@\/modules\/agreement\/server/);
    assert.match(source, /export async function GET\(/);
    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
      assert.doesNotMatch(source, new RegExp(`export (async )?function ${method}\\(`));
    }
  }
  const clientDecisionRouteSource = sourceOf(
    "api/client/relationships/[relationshipId]/agreements/[agreementId]/decision/route.ts",
  );
  assert.match(clientDecisionRouteSource, /clientAgreementDecisionRequest/);
  assert.match(clientDecisionRouteSource, /@\/modules\/agreement\/server/);
  assert.match(clientDecisionRouteSource, /export const POST = handle;/);
  for (const file of files) {
    const source = readFileSync(file.fullPath, "utf8");
    assert.doesNotMatch(
      source,
      /terms-service|getClientTerms|acceptClientTerms|client-auth\/handler|client-auth\/operations/,
      `${file.path} must expose client Terms only through the approved server route boundary`,
    );
  }
  const termsSource = readFileSync(
    new URL("../../src/modules/client-auth/terms-service.ts", import.meta.url),
    "utf8",
  );
  assert.match(termsSource, /export async function getClientTerms/);
  assert.match(termsSource, /export async function acceptClientTerms/);
});

type HttpClientDatabase = ReturnType<ClientAuthHttpDependencies["database"]>;

type HttpClientFixtureOptions = {
  f: ReturnType<typeof fixture>;
  otpNumber?: number;
  clock?: () => number;
  writeSessionCookie?: ClientChallengesPluginOptions["writeSessionCookie"];
  sendEmail?: (message: AuthEmail) => Promise<void>;
};

function httpClientFixture(options: HttpClientFixtureOptions) {
  const f = options.f;
  const sent: AuthEmail[] = [];
  const auth = authFixture({
    clientChallenges: {
      database: () => f.database,
      otpSource: () => options.otpNumber ?? 1234,
      clock: options.clock ?? (() => baseNow),
      deliveryDeadlineMs: 50,
      ...(options.writeSessionCookie
        ? { writeSessionCookie: options.writeSessionCookie }
        : {}),
    },
    records: sharedAuthRecords(f),
    sendEmail:
      options.sendEmail ??
      (async (message) => {
        sent.push(message);
      }),
  });
  const operations = createClientAuthOperations(auth.auth);
  const dependencies: ClientAuthHttpDependencies = {
    session: async (headers) => {
      if (!headers.get("cookie")) return null;
      try {
        return (await auth.auth.api.getSession({
          headers,
        })) as VerifiedSessionInput;
      } catch {
        throw new RequestError(
          503,
          "Authentication is temporarily unavailable.",
        );
      }
    },
    database: () => f.database as unknown as HttpClientDatabase,
    operations,
    origin: TEST_ORIGIN,
  };
  return { f, auth, sent, operations, dependencies };
}

function jsonRequest(
  path: string,
  body: unknown,
  headers: Record<string, string> = {},
) {
  return new Request(TEST_ORIGIN + path, {
    method: "POST",
    headers: {
      origin: TEST_ORIGIN,
      "content-type": "application/json",
      ...headers,
    },
    body: JSON.stringify(body),
  });
}

function getRequest(path: string, headers: Record<string, string> = {}) {
  return new Request(TEST_ORIGIN + path, { method: "GET", headers });
}

test("client HTTP invitation flow issues opaque challenge IDs, sets cookies only after commit, and enforces Terms and logout boundaries", async () => {
  const f = fixture();
  const owner = f.addUser("http-owner@example.invalid");
  const business = f.addBusiness(owner.id);
  const email = "http-acceptance@example.invalid";
  const customer = f.addCustomer(business.id, email);
  const entry = f.addInvitation({
    businessId: business.id,
    customerId: customer.id,
    email,
  });
  const h = httpClientFixture({ f, otpNumber: 1234 });

  const challengeResponse = await handleInvitationChallengeRequest(
    jsonRequest("/api/client/invitations/challenge", {
      email,
      invitationToken: entry.token,
    }),
    h.dependencies,
  );
  assert.equal(challengeResponse.status, 200);
  assert.equal(challengeResponse.headers.get("cache-control"), "no-store");
  assert.equal(challengeResponse.headers.get("set-cookie"), null);
  const challengeBody = (await challengeResponse.json()) as Record<
    string,
    unknown
  >;
  assert.deepEqual(Object.keys(challengeBody), ["challengeId"]);
  assert.match(challengeBody.challengeId as string, ISSUE_CHALLENGE_ID);
  const pending = f.state.challenges.find(
    (row) => row.email === email && row.state === "PENDING",
  )!;
  assert.equal(challengeBody.challengeId, pending.id);
  assert.equal(h.sent.length, 1);
  assert.doesNotMatch(
    JSON.stringify(challengeBody),
    /001234|http-acceptance|@example/i,
  );

  // A wrong challenge identifier and an incorrect OTP both fail without a
  // cookie or state change; challenge-scoped attempts remain durable.
  const wrongChallenge = await handleInvitationAcceptanceRequest(
    jsonRequest(
      "/api/client/invitations/accept",
      clientAcceptanceBody({
        token: entry.token,
        email,
        challengeId: randomUUID(),
        otp: "001234",
      }),
    ),
    h.dependencies,
  );
  assert.equal(wrongChallenge.status, 400);
  assert.equal(wrongChallenge.headers.get("set-cookie"), null);
  assert.deepEqual(await wrongChallenge.json(), {
    error: "Unable to accept this invitation.",
  });
  const wrongOtp = await handleInvitationAcceptanceRequest(
    jsonRequest(
      "/api/client/invitations/accept",
      clientAcceptanceBody({
        token: entry.token,
        email,
        challengeId: pending.id,
        otp: "999999",
      }),
    ),
    h.dependencies,
  );
  assert.equal(wrongOtp.status, 400);
  assert.equal(wrongOtp.headers.get("set-cookie"), null);
  assert.equal(
    f.state.challenges.find((row) => row.id === pending.id)!.attempts,
    1,
  );
  assert.equal(f.state.relationships.length, 0);
  assert.equal(f.state.termsAcceptances.length, 0);

  // A challenge cannot be verified by email alone or by selecting the latest
  // challenge; the exact challengeId and OTP are required.
  const missingChallenge = await handleInvitationAcceptanceRequest(
    jsonRequest("/api/client/invitations/accept", {
      invitationToken: entry.token,
      email,
      otp: "001234",
      termsVersion: CLIENT_TERMS_VERSION,
      termsAccepted: true,
    }),
    h.dependencies,
  );
  assert.equal(missingChallenge.status, 400);
  assert.equal(missingChallenge.headers.get("set-cookie"), null);

  const acceptResponse = await handleInvitationAcceptanceRequest(
    jsonRequest(
      "/api/client/invitations/accept",
      clientAcceptanceBody({
        token: entry.token,
        email,
        challengeId: pending.id,
        otp: "001234",
      }),
    ),
    h.dependencies,
  );
  assert.equal(acceptResponse.status, 200);
  assert.equal(acceptResponse.headers.get("cache-control"), "no-store");
  assert.equal(acceptResponse.headers.get("referrer-policy"), "no-referrer");
  assert.deepEqual(await acceptResponse.json(), { success: true });
  const sessionCookieEntry = acceptResponse
    .headers.getSetCookie()
    .find((entryCookie) => entryCookie.startsWith("better-auth.session_token="));
  assert.ok(sessionCookieEntry);
  assert.match(sessionCookieEntry, /HttpOnly/i);
  assert.match(sessionCookieEntry, /SameSite=Lax/i);
  assert.match(sessionCookieEntry, /Path=\//i);
  assert.match(sessionCookieEntry, new RegExp(`Max-Age=${SESSION_SECONDS}`, "i"));
  assert.doesNotMatch(sessionCookieEntry, /;\s*Secure/i);
  const cookieHeader = cookies(acceptResponse);

  const sessionRow = f.state.sessions.find((row) => row.userId !== owner.id)!;
  assert.equal(sessionRow.capability, "CLIENT");
  assert.equal(
    sessionRow.expiresAt.getTime() - sessionRow.createdAt.getTime(),
    SESSION_SECONDS * 1000,
  );
  assert.equal(
    f.state.invitations.find((row) => row.id === entry.invitation.id)!.state,
    "ACCEPTED",
  );
  assert.equal(f.state.relationships.length, 1);
  assert.equal(f.state.termsAcceptances.length, 1);

  const sessionResponse = await handleClientSessionRequest(
    getRequest("/api/client/session", { cookie: cookieHeader }),
    h.dependencies,
  );
  assert.equal(sessionResponse.status, 200);
  assert.equal(sessionResponse.headers.get("cache-control"), "no-store");
  const sessionBody = await sessionResponse.json();
  assert.deepEqual(sessionBody, {
    user: { id: sessionRow.userId, email },
    session: {
      capability: "CLIENT",
      expiresAt: sessionRow.expiresAt.toISOString(),
    },
  });
  const sessionText = JSON.stringify(sessionBody);
  assert.doesNotMatch(sessionText, new RegExp(sessionRow.token));
  assert.doesNotMatch(sessionText, /session_token|001234/i);

  const relationshipResponse = await handleClientRelationshipsRequest(
    getRequest("/api/client/relationships", { cookie: cookieHeader }),
    h.dependencies,
  );
  assert.equal(relationshipResponse.status, 200);
  const relationshipBody = (await relationshipResponse.json()) as {
    relationships: Array<Record<string, unknown>>;
  };
  assert.equal(relationshipBody.relationships.length, 1);
  assert.deepEqual(
    Object.keys(relationshipBody.relationships[0]).sort(),
    [
      "authorizedAt",
      "businessId",
      "businessName",
      "customerId",
      "customerName",
      "relationshipId",
    ],
  );
  assert.equal(
    relationshipBody.relationships[0].relationshipId,
    f.state.relationships[0].id,
  );
  assert.equal(
    relationshipBody.relationships[0].authorizedAt,
    f.state.relationships[0].authorizedAt.toISOString(),
  );
  const relationshipText = JSON.stringify(relationshipBody);
  assert.doesNotMatch(relationshipText, new RegExp(sessionRow.token));
  assert.doesNotMatch(relationshipText, /001234|@example/i);

  const termsResponse = await handleClientTermsRequest(
    getRequest("/api/client/terms", { cookie: cookieHeader }),
    h.dependencies,
  );
  assert.equal(termsResponse.status, 200);
  const termsBody = (await termsResponse.json()) as Record<string, unknown>;
  assert.deepEqual(Object.keys(termsBody).sort(), [
    "accepted",
    "acceptedAt",
    "notice",
    "sections",
    "title",
    "version",
  ]);
  assert.equal(termsBody.version, CLIENT_TERMS_VERSION);
  assert.equal(termsBody.accepted, true);
  assert.equal(typeof termsBody.acceptedAt, "string");
  const acceptedAt = termsBody.acceptedAt as string;

  const termsAcceptResponse = await handleClientTermsRequest(
    jsonRequest(
      "/api/client/terms",
      { termsVersion: CLIENT_TERMS_VERSION, termsAccepted: true },
      { cookie: cookieHeader },
    ),
    h.dependencies,
  );
  assert.equal(termsAcceptResponse.status, 200);
  assert.deepEqual(await termsAcceptResponse.json(), {
    termsVersion: CLIENT_TERMS_VERSION,
    acceptedAt,
  });
  assert.equal(f.state.termsAcceptances.length, 1);

  // Existing logout revokes the CLIENT session and protected endpoints then
  // reject the revoked cookie without issuing another cookie.
  const signOut = await h.auth.post("sign-out", {}, cookieHeader);
  assert.equal(signOut.status, 200);
  for (const response of [
    await handleClientSessionRequest(
      getRequest("/api/client/session", { cookie: cookieHeader }),
      h.dependencies,
    ),
    await handleClientRelationshipsRequest(
      getRequest("/api/client/relationships", { cookie: cookieHeader }),
      h.dependencies,
    ),
    await handleClientTermsRequest(
      jsonRequest(
        "/api/client/terms",
        { termsVersion: CLIENT_TERMS_VERSION, termsAccepted: true },
        { cookie: cookieHeader },
      ),
      h.dependencies,
    ),
  ]) {
    assert.equal(response.status, 401);
    assert.equal(response.headers.get("set-cookie"), null);
    assert.deepEqual(await response.json(), { error: "Sign in to continue." });
  }
});

test("client HTTP returning authentication permits Terms review before acceptance and blocks relationship discovery until accepted", async () => {
  const f = fixture();
  const email = "http-returning@example.invalid";
  const seeded = f.seededReturningIdentity(email);
  const h = httpClientFixture({ f, otpNumber: 2468 });

  const challengeResponse = await handleReturningLoginChallengeRequest(
    jsonRequest("/api/client/returning-login/challenge", { email }),
    h.dependencies,
  );
  assert.equal(challengeResponse.status, 200);
  assert.equal(challengeResponse.headers.get("set-cookie"), null);
  const challengeBody = (await challengeResponse.json()) as {
    challengeId: string;
  };
  assert.deepEqual(Object.keys(challengeBody), ["challengeId"]);
  assert.match(challengeBody.challengeId, ISSUE_CHALLENGE_ID);
  const pending = f.state.challenges.find(
    (row) =>
      row.email === email &&
      row.purpose === "RETURNING_LOGIN" &&
      row.state === "PENDING",
  )!;
  assert.equal(challengeBody.challengeId, pending.id);
  assert.equal(h.sent.length, 1);
  assert.doesNotMatch(
    JSON.stringify(challengeBody),
    /002468|http-returning|@example/i,
  );

  const authenticateResponse = await handleReturningAuthenticationRequest(
    jsonRequest("/api/client/returning-login/authenticate", {
      email,
      challengeId: pending.id,
      otp: "002468",
    }),
    h.dependencies,
  );
  assert.equal(authenticateResponse.status, 200);
  const authenticateResponseText = await authenticateResponse.clone().text();
  assert.deepEqual(await authenticateResponse.json(), { success: true });
  assert.ok(
    authenticateResponse.headers
      .getSetCookie()
      .some((value) => value.startsWith("better-auth.session_token=")),
  );
  const cookieHeader = cookies(authenticateResponse);
  const sessionRow = f.state.sessions.find(
    (row) => row.userId === seeded.user.id,
  )!;
  assert.equal(sessionRow.capability, "CLIENT");
  assert.equal(f.state.termsAcceptances.length, 0);
  assert.doesNotMatch(
    authenticateResponseText,
    new RegExp(sessionRow.token),
  );

  const sessionResponse = await handleClientSessionRequest(
    getRequest("/api/client/session", { cookie: cookieHeader }),
    h.dependencies,
  );
  assert.equal(sessionResponse.status, 200);
  assert.deepEqual(await sessionResponse.json(), {
    user: { id: seeded.user.id, email },
    session: {
      capability: "CLIENT",
      expiresAt: sessionRow.expiresAt.toISOString(),
    },
  });

  const blockedRelationships = await handleClientRelationshipsRequest(
    getRequest("/api/client/relationships", { cookie: cookieHeader }),
    h.dependencies,
  );
  assert.equal(blockedRelationships.status, 403);
  assert.deepEqual(await blockedRelationships.json(), {
    error: "Accept the current client terms to continue.",
  });

  const termsReview = await handleClientTermsRequest(
    getRequest("/api/client/terms", { cookie: cookieHeader }),
    h.dependencies,
  );
  assert.equal(termsReview.status, 200);
  const reviewBody = (await termsReview.json()) as Record<string, unknown>;
  assert.equal(reviewBody.version, CLIENT_TERMS_VERSION);
  assert.equal(reviewBody.accepted, false);
  assert.equal(reviewBody.acceptedAt, null);
  assert.deepEqual(Object.keys(reviewBody).sort(), [
    "accepted",
    "acceptedAt",
    "notice",
    "sections",
    "title",
    "version",
  ]);

  for (const invalid of [
    { termsVersion: "wrong-version", termsAccepted: true },
    { termsVersion: CLIENT_TERMS_VERSION, termsAccepted: false },
    { termsVersion: CLIENT_TERMS_VERSION, termsAccepted: true, extra: true },
    { termsVersion: CLIENT_TERMS_VERSION, termsAccepted: true, acceptedAt: "forged" },
  ]) {
    const rejected = await handleClientTermsRequest(
      jsonRequest("/api/client/terms", invalid, { cookie: cookieHeader }),
      h.dependencies,
    );
    assert.equal(rejected.status, 400);
    assert.equal(rejected.headers.get("set-cookie"), null);
  }
  assert.equal(f.state.termsAcceptances.length, 0);

  const accepted = await handleClientTermsRequest(
    jsonRequest(
      "/api/client/terms",
      { termsVersion: CLIENT_TERMS_VERSION, termsAccepted: true },
      { cookie: cookieHeader },
    ),
    h.dependencies,
  );
  assert.equal(accepted.status, 200);
  const acceptedBody = (await accepted.json()) as {
    termsVersion: string;
    acceptedAt: string;
  };
  assert.deepEqual(Object.keys(acceptedBody).sort(), [
    "acceptedAt",
    "termsVersion",
  ]);
  assert.equal(acceptedBody.termsVersion, CLIENT_TERMS_VERSION);
  assert.equal(f.state.termsAcceptances.length, 1);
  assert.equal(
    f.state.termsAcceptances[0].acceptedAt.toISOString(),
    acceptedBody.acceptedAt,
  );

  const repeated = await handleClientTermsRequest(
    jsonRequest(
      "/api/client/terms",
      { termsVersion: CLIENT_TERMS_VERSION, termsAccepted: true },
      { cookie: cookieHeader },
    ),
    h.dependencies,
  );
  assert.equal(repeated.status, 200);
  assert.deepEqual(await repeated.json(), acceptedBody);
  assert.equal(f.state.termsAcceptances.length, 1);

  const relationshipsResponse = await handleClientRelationshipsRequest(
    getRequest("/api/client/relationships", { cookie: cookieHeader }),
    h.dependencies,
  );
  assert.equal(relationshipsResponse.status, 200);
  const relationshipsBody = (await relationshipsResponse.json()) as {
    relationships: Array<Record<string, unknown>>;
  };
  assert.deepEqual(
    relationshipsBody.relationships.map((row) => row.relationshipId),
    [seeded.relationship.id],
  );

  // A CLIENT session is denied on tailor-only endpoints such as relationship
  // revocation; no authorization is inferred from matching contact details.
  const tailorAttempt = await handleRelationshipRevokeRequest(
    new Request(
      `${TEST_ORIGIN}/api/customers/${seeded.customer.id}/relationships/${seeded.relationship.id}/revoke`,
      {
        method: "POST",
        headers: {
          origin: TEST_ORIGIN,
          "content-type": "application/json",
          cookie: cookieHeader,
        },
        body: "{}",
      },
    ),
    {
      session: h.dependencies.session,
      database: () => revocationHandlerDatabase(f),
      origin: TEST_ORIGIN,
      secret: AUTH_SECRET,
    },
    seeded.customer.id,
    seeded.relationship.id,
  );
  assert.equal(tailorAttempt.status, 403);
  assert.deepEqual(await tailorAttempt.json(), {
    error: "Tailor access required.",
  });
  assert.equal(
    f.state.relationships.find((row) => row.id === seeded.relationship.id)!.state,
    "ACTIVE",
  );

  // Revoking the active relationship removes eligibility and discovery access.
  const relationshipRow = f.state.relationships.find(
    (row) => row.id === seeded.relationship.id,
  )!;
  relationshipRow.state = "REVOKED";
  relationshipRow.revokedAt = new Date();
  const deniedSession = await handleClientSessionRequest(
    getRequest("/api/client/session", { cookie: cookieHeader }),
    h.dependencies,
  );
  assert.equal(deniedSession.status, 403);
  assert.deepEqual(await deniedSession.json(), {
    error: "Client access requires an active client relationship.",
  });
  const deniedTerms = await handleClientTermsRequest(
    getRequest("/api/client/terms", { cookie: cookieHeader }),
    h.dependencies,
  );
  assert.equal(deniedTerms.status, 403);
  assert.deepEqual(await deniedTerms.json(), {
    error: "Client access requires an active client relationship.",
  });
  const deniedTermsAccept = await handleClientTermsRequest(
    jsonRequest(
      "/api/client/terms",
      { termsVersion: CLIENT_TERMS_VERSION, termsAccepted: true },
      { cookie: cookieHeader },
    ),
    h.dependencies,
  );
  assert.equal(deniedTermsAccept.status, 403);
  const revokedDiscovery = await handleClientRelationshipsRequest(
    getRequest("/api/client/relationships", { cookie: cookieHeader }),
    h.dependencies,
  );
  assert.equal(revokedDiscovery.status, 200);
  assert.deepEqual(await revokedDiscovery.json(), { relationships: [] });
});

test("client HTTP challenge issuance is non-enumerating, correlates opaque IDs, and enforces resend cooldown", async () => {
  const f = fixture();
  const owner = f.addUser("http-enum-owner@example.invalid");
  const business = f.addBusiness(owner.id);
  const email = "http-enum@example.invalid";
  const customer = f.addCustomer(business.id, email);
  const entry = f.addInvitation({
    businessId: business.id,
    customerId: customer.id,
    email,
  });
  let clock = baseNow;
  const h = httpClientFixture({
    f,
    otpNumber: 1234,
    clock: () => clock,
  });

  const eligible = await handleInvitationChallengeRequest(
    jsonRequest("/api/client/invitations/challenge", {
      email,
      invitationToken: entry.token,
    }),
    h.dependencies,
  );
  assert.equal(eligible.status, 200);
  const eligibleBody = (await eligible.json()) as Record<string, unknown>;
  assert.deepEqual(Object.keys(eligibleBody), ["challengeId"]);
  const firstChallenge = f.state.challenges.find(
    (row) => row.email === email && row.state === "PENDING",
  )!;
  assert.equal(eligibleBody.challengeId, firstChallenge.id);
  assert.equal(eligible.headers.get("set-cookie"), null);
  assert.equal(h.sent.length, 1);

  const ineligible = await handleInvitationChallengeRequest(
    jsonRequest("/api/client/invitations/challenge", {
      email: "ineligible-http@example.invalid",
      invitationToken: randomBytes(32).toString("base64url"),
    }),
    h.dependencies,
  );
  assert.equal(ineligible.status, 200);
  const ineligibleBody = (await ineligible.json()) as Record<string, unknown>;
  assert.deepEqual(Object.keys(ineligibleBody), Object.keys(eligibleBody));
  assert.match(ineligibleBody.challengeId as string, ISSUE_CHALLENGE_ID);
  assert.notEqual(ineligibleBody.challengeId, eligibleBody.challengeId);
  assert.equal(
    f.state.challenges.some((row) => row.id === ineligibleBody.challengeId),
    false,
  );
  assert.equal(ineligible.headers.get("set-cookie"), null);
  assert.equal(h.sent.length, 1);

  const cooldown = await handleInvitationChallengeRequest(
    jsonRequest("/api/client/invitations/challenge", {
      email,
      invitationToken: entry.token,
    }),
    h.dependencies,
  );
  assert.equal(cooldown.status, 429);
  assert.equal(cooldown.headers.get("retry-after"), "60");
  assert.equal(cooldown.headers.get("set-cookie"), null);
  assert.deepEqual(await cooldown.json(), {
    error: "Please wait before trying again.",
  });
  assert.equal(h.sent.length, 1);
  assert.equal(
    f.state.challenges.find((row) => row.id === firstChallenge.id)!.state,
    "PENDING",
  );

  clock += 61_000;
  const resend = await handleInvitationChallengeRequest(
    jsonRequest("/api/client/invitations/challenge", {
      email,
      invitationToken: entry.token,
    }),
    h.dependencies,
  );
  assert.equal(resend.status, 200);
  const resendBody = (await resend.json()) as Record<string, unknown>;
  assert.deepEqual(Object.keys(resendBody), ["challengeId"]);
  assert.notEqual(resendBody.challengeId, firstChallenge.id);
  assert.equal(
    f.state.challenges.find((row) => row.id === firstChallenge.id)!.state,
    "SUPERSEDED",
  );
  const secondChallenge = f.state.challenges.find(
    (row) => row.email === email && row.state === "PENDING",
  )!;
  assert.equal(resendBody.challengeId, secondChallenge.id);
  assert.equal(h.sent.length, 2);
  assert.match(h.sent[1].text, /001234/);

  const returningEmail = "http-enum-returning@example.invalid";
  const returningSeeded = f.seededReturningIdentity(returningEmail);
  const returningEligible = await handleReturningLoginChallengeRequest(
    jsonRequest("/api/client/returning-login/challenge", {
      email: returningEmail,
    }),
    h.dependencies,
  );
  assert.equal(returningEligible.status, 200);
  const returningBody = (await returningEligible.json()) as Record<string, unknown>;
  assert.deepEqual(Object.keys(returningBody), ["challengeId"]);
  const returningPending = f.state.challenges.find(
    (row) =>
      row.email === returningEmail &&
      row.purpose === "RETURNING_LOGIN" &&
      row.state === "PENDING",
  )!;
  assert.equal(returningBody.challengeId, returningPending.id);
  assert.equal(returningPending.userId, returningSeeded.user.id);
  assert.equal(returningEligible.headers.get("set-cookie"), null);
  assert.equal(h.sent.length, 3);

  const returningIneligible = await handleReturningLoginChallengeRequest(
    jsonRequest("/api/client/returning-login/challenge", {
      email: "missing-http-returning@example.invalid",
    }),
    h.dependencies,
  );
  assert.equal(returningIneligible.status, 200);
  const returningIneligibleBody = (await returningIneligible.json()) as Record<
    string,
    unknown
  >;
  assert.deepEqual(
    Object.keys(returningIneligibleBody),
    Object.keys(returningBody),
  );
  assert.match(returningIneligibleBody.challengeId as string, ISSUE_CHALLENGE_ID);
  assert.equal(
    f.state.challenges.some(
      (row) => row.id === returningIneligibleBody.challengeId,
    ),
    false,
  );
  assert.equal(h.sent.length, 3);
  assert.doesNotMatch(
    JSON.stringify([eligibleBody, ineligibleBody, resendBody, returningBody, returningIneligibleBody]),
    /001234|002468|@example/i,
  );
});

test("client HTTP returning authentication accounts for incorrect OTP attempts and never sets unauthorized cookies", async () => {
  const f = fixture();
  const email = "http-attempts@example.invalid";
  const seeded = f.seededReturningIdentity(email);
  const h = httpClientFixture({ f, otpNumber: 2468 });
  const challengeResponse = await handleReturningLoginChallengeRequest(
    jsonRequest("/api/client/returning-login/challenge", { email }),
    h.dependencies,
  );
  assert.equal(challengeResponse.status, 200);
  const { challengeId } = (await challengeResponse.json()) as {
    challengeId: string;
  };
  const pending = f.state.challenges.find(
    (row) => row.id === challengeId,
  )!;

  for (let attempt = 1; attempt <= 3; attempt += 1) {
    const failed = await handleReturningAuthenticationRequest(
      jsonRequest("/api/client/returning-login/authenticate", {
        email,
        challengeId,
        otp: "000000",
      }),
      h.dependencies,
    );
    assert.equal(failed.status, 400);
    assert.equal(failed.headers.get("set-cookie"), null);
    assert.deepEqual(await failed.json(), { error: "Unable to sign in." });
    assert.equal(
      f.state.challenges.find((row) => row.id === challengeId)!.attempts,
      attempt,
    );
    assert.equal(f.state.sessions.length, 0);
    assert.equal(f.state.termsAcceptances.length, 0);
  }

  const exhausted = await handleReturningAuthenticationRequest(
    jsonRequest("/api/client/returning-login/authenticate", {
      email,
      challengeId,
      otp: "002468",
    }),
    h.dependencies,
  );
  assert.equal(exhausted.status, 400);
  assert.equal(exhausted.headers.get("set-cookie"), null);
  assert.deepEqual(await exhausted.json(), { error: "Unable to sign in." });
  assert.equal(
    f.state.challenges.find((row) => row.id === pending.id)!.attempts,
    3,
  );
  assert.equal(f.state.sessions.length, 0);
  assert.equal(
    f.state.relationships.find((row) => row.id === seeded.relationship.id)!
      .state,
    "ACTIVE",
  );
});

test("client HTTP cookie failure after commit returns sanitized 503 without cookie or duplicate writes", async (t) => {
  const logs: unknown[][] = [];
  t.mock.method(console, "error", (...args: unknown[]) => logs.push(args));
  const f = fixture();
  const owner = f.addUser("http-cookie-owner@example.invalid");
  const business = f.addBusiness(owner.id);
  const email = "http-cookie-failure@example.invalid";
  const customer = f.addCustomer(business.id, email);
  const entry = f.addInvitation({
    businessId: business.id,
    customerId: customer.id,
    email,
  });
  let clock = baseNow;
  const h = httpClientFixture({
    f,
    otpNumber: 1234,
    clock: () => clock,
    writeSessionCookie: async () => {
      throw new Error("cookie-secret-001234");
    },
  });
  const challengeResponse = await handleInvitationChallengeRequest(
    jsonRequest("/api/client/invitations/challenge", {
      email,
      invitationToken: entry.token,
    }),
    h.dependencies,
  );
  const { challengeId } = (await challengeResponse.json()) as {
    challengeId: string;
  };
  const body = clientAcceptanceBody({
    token: entry.token,
    email,
    challengeId,
    otp: "001234",
  });
  const failed = await handleInvitationAcceptanceRequest(
    jsonRequest("/api/client/invitations/accept", body),
    h.dependencies,
  );
  assert.equal(failed.status, 503);
  assert.equal(failed.headers.get("set-cookie"), null);
  assert.equal(failed.headers.get("cache-control"), "no-store");
  assert.deepEqual(await failed.json(), {
    error: "Unable to complete this request.",
  });
  assert.equal(
    logs.some((entryLogs) =>
      entryLogs.some((value) => /cookie-secret|001234|@example/.test(String(value))),
    ),
    false,
  );
  assert.ok(
    logs.some(
      (entryLogs) =>
        entryLogs[0] === "client_invitation_cookie_failed",
    ),
  );
  assert.equal(f.state.relationships.length, 1);
  assert.equal(f.state.termsAcceptances.length, 1);
  assert.equal(f.state.sessions.length, 1);
  assert.equal(
    f.state.invitations.find((row) => row.id === entry.invitation.id)!.state,
    "ACCEPTED",
  );

  const retry = await handleInvitationAcceptanceRequest(
    jsonRequest("/api/client/invitations/accept", body),
    h.dependencies,
  );
  assert.equal(retry.status, 400);
  assert.equal(retry.headers.get("set-cookie"), null);
  assert.deepEqual(await retry.json(), {
    error: "Unable to accept this invitation.",
  });
  assert.equal(f.state.relationships.length, 1);
  assert.equal(f.state.sessions.length, 1);

  // Returning authentication after the committed acceptance also fails
  // generically without forwarding a cookie when the cookie writer fails.
  clock += 61_000;
  const returningChallenge = await handleReturningLoginChallengeRequest(
    jsonRequest("/api/client/returning-login/challenge", { email }),
    h.dependencies,
  );
  assert.equal(returningChallenge.status, 200);
  const { challengeId: returningChallengeId } =
    (await returningChallenge.json()) as { challengeId: string };
  const returningFailed = await handleReturningAuthenticationRequest(
    jsonRequest("/api/client/returning-login/authenticate", {
      email,
      challengeId: returningChallengeId,
      otp: "001234",
    }),
    h.dependencies,
  );
  assert.equal(returningFailed.status, 503);
  assert.equal(returningFailed.headers.get("set-cookie"), null);
  assert.deepEqual(await returningFailed.json(), {
    error: "Unable to complete this request.",
  });
  assert.equal(
    logs.some((entryLogs) =>
      entryLogs.some((value) => /cookie-secret|001234|@example/.test(String(value))),
    ),
    false,
  );
});

test("client HTTP authentication mutations enforce the session-switching policy", async () => {
  const f = fixture();
  const email = "http-conflict@example.invalid";
  let operationCalls = 0;
  let databaseCalls = 0;
  const sessionFor = (
    capability: string,
    sessionEmail?: string,
    expiresAt = new Date(Date.now() + 60_000),
  ) =>
    ({
      user: {
        id: "synthetic-user",
        emailVerified: true,
        ...(sessionEmail === undefined ? {} : { email: sessionEmail }),
      },
      session: {
        id: "synthetic-session",
        expiresAt,
        capability,
      },
    }) as unknown as VerifiedSessionInput;
  const depsWith = (existing: VerifiedSessionInput | null): ClientAuthHttpDependencies => ({
    session: async () => existing,
    database: () => {
      databaseCalls += 1;
      throw new Error("database must not be reached");
    },
    operations: {
      issueInvitationChallenge: async () => {
        operationCalls += 1;
        return { challengeId: randomUUID() };
      },
      issueReturningLoginChallenge: async () => {
        operationCalls += 1;
        return { challengeId: randomUUID() };
      },
      acceptClientInvitation: async () => {
        operationCalls += 1;
        return { cookies: ["better-auth.session_token=synthetic; Path=/; HttpOnly"] };
      },
      authenticateReturningClient: async () => {
        operationCalls += 1;
        return { cookies: ["better-auth.session_token=synthetic; Path=/; HttpOnly"] };
      },
    },
    origin: TEST_ORIGIN,
  });
  const acceptanceBody = clientAcceptanceBody({
    token: "A".repeat(43),
    email,
    challengeId: randomUUID(),
    otp: "001234",
  });
  const returningBody = {
    email,
    challengeId: randomUUID(),
    otp: "001234",
  };
  for (const existing of [
    identity("tailor-user"),
    sessionFor("TAILOR", email),
    sessionFor("NONE", email),
    sessionFor("UNKNOWN", email),
    sessionFor("CLIENT"),
    sessionFor("CLIENT", "other@example.invalid"),
  ]) {
    for (const response of [
      await handleInvitationAcceptanceRequest(
        jsonRequest("/api/client/invitations/accept", acceptanceBody),
        depsWith(existing),
      ),
      await handleReturningAuthenticationRequest(
        jsonRequest("/api/client/returning-login/authenticate", returningBody),
        depsWith(existing),
      ),
    ]) {
      assert.equal(response.status, 403);
      assert.equal(response.headers.get("set-cookie"), null);
      assert.deepEqual(await response.json(), {
        error: "Sign out before signing in with a different account or capability.",
      });
    }
  }
  assert.equal(operationCalls, 0);
  assert.equal(databaseCalls, 0);

  const allowedSessions: VerifiedSessionInput[] = [
    null,
    sessionFor("CLIENT", email),
    sessionFor("CLIENT", `  ${email.toUpperCase()}  `),
    sessionFor("TAILOR", email, new Date(Date.now() - 1)),
    sessionFor("CLIENT", "other@example.invalid", new Date(Date.now() - 1)),
  ];
  for (const existing of allowedSessions) {
    for (const response of [
      await handleInvitationAcceptanceRequest(
        jsonRequest("/api/client/invitations/accept", acceptanceBody),
        depsWith(existing),
      ),
      await handleReturningAuthenticationRequest(
        jsonRequest("/api/client/returning-login/authenticate", returningBody),
        depsWith(existing),
      ),
    ]) {
      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), { success: true });
      assert.equal(response.headers.getSetCookie().length, 1);
    }
  }
  assert.equal(operationCalls, allowedSessions.length * 2);
  assert.equal(databaseCalls, 0);
  assert.equal(f.state.users.length, 0);
});

test("client HTTP boundaries enforce methods, same-origin, query rejection, strict bounded bodies and sanitized failures", async (t) => {
  const logs: unknown[][] = [];
  t.mock.method(console, "error", (...args: unknown[]) => logs.push(args));
  let operationCalls = 0;
  let sessionCalls = 0;
  let databaseCalls = 0;
  const clientSession: VerifiedSessionInput = {
    user: { id: "client-user", emailVerified: true },
    session: {
      expiresAt: new Date(Date.now() + 60_000),
      capability: "CLIENT",
    },
  };
  const makeDeps = (
    sessionValue: VerifiedSessionInput | null,
    operations?: Partial<ClientAuthOperations>,
  ): ClientAuthHttpDependencies => ({
    session: async () => {
      sessionCalls += 1;
      return sessionValue;
    },
    database: () => {
      databaseCalls += 1;
      throw new Error("database must not be reached");
    },
    operations: {
      issueInvitationChallenge: async () => {
        operationCalls += 1;
        return { challengeId: randomUUID() };
      },
      issueReturningLoginChallenge: async () => {
        operationCalls += 1;
        return { challengeId: randomUUID() };
      },
      acceptClientInvitation: async () => {
        operationCalls += 1;
        return { cookies: [] };
      },
      authenticateReturningClient: async () => {
        operationCalls += 1;
        return { cookies: [] };
      },
      ...operations,
    },
    origin: TEST_ORIGIN,
  });
  const noSessionDeps = makeDeps(null);
  const clientDeps = makeDeps(clientSession);
  const validToken = "A".repeat(43);
  const mutationCases: Array<{
    path: string;
    body: unknown;
    handler: (r: Request, d: ClientAuthHttpDependencies) => Promise<Response>;
  }> = [
    {
      path: "/api/client/invitations/challenge",
      body: { email: "valid@example.invalid", invitationToken: validToken },
      handler: handleInvitationChallengeRequest,
    },
    {
      path: "/api/client/invitations/accept",
      body: clientAcceptanceBody({
        token: validToken,
        email: "valid@example.invalid",
        challengeId: randomUUID(),
        otp: "001234",
      }),
      handler: handleInvitationAcceptanceRequest,
    },
    {
      path: "/api/client/returning-login/challenge",
      body: { email: "valid@example.invalid" },
      handler: handleReturningLoginChallengeRequest,
    },
    {
      path: "/api/client/returning-login/authenticate",
      body: {
        email: "valid@example.invalid",
        challengeId: randomUUID(),
        otp: "001234",
      },
      handler: handleReturningAuthenticationRequest,
    },
    {
      path: "/api/client/terms",
      body: { termsVersion: CLIENT_TERMS_VERSION, termsAccepted: true },
      handler: handleClientTermsRequest,
    },
  ];
  const readCases: Array<{
    path: string;
    handler: (r: Request, d: ClientAuthHttpDependencies) => Promise<Response>;
  }> = [
    { path: "/api/client/session", handler: handleClientSessionRequest },
    { path: "/api/client/relationships", handler: handleClientRelationshipsRequest },
    { path: "/api/client/terms", handler: handleClientTermsRequest },
  ];

  for (const item of mutationCases) {
    const disallowedMethods =
      item.path === "/api/client/terms"
        ? ["PUT", "PATCH", "DELETE"]
        : ["GET", "PUT", "PATCH", "DELETE"];
    for (const method of disallowedMethods) {
      const response = await item.handler(
        new Request(TEST_ORIGIN + item.path, { method }),
        noSessionDeps,
      );
      assert.equal(response.status, 405);
      assert.equal(response.headers.get("cache-control"), "no-store");
      assert.deepEqual(await response.json(), { error: "Method not allowed." });
    }
    const originCases: Array<Record<string, string>> = [
      { "content-type": "application/json" },
      { origin: "http://evil.invalid", "content-type": "application/json" },
      {
        origin: TEST_ORIGIN,
        "sec-fetch-site": "cross-site",
        "content-type": "application/json",
      },
    ];
    for (const headers of originCases) {
      const response = await item.handler(
        new Request(TEST_ORIGIN + item.path, {
          method: "POST",
          headers,
          body: JSON.stringify(item.body),
        }),
        noSessionDeps,
      );
      assert.equal(response.status, 403);
      assert.equal(response.headers.get("set-cookie"), null);
      assert.deepEqual(await response.json(), {
        error: "Request origin is not permitted.",
      });
    }
    const queryResponse = await item.handler(
      new Request(
        `${TEST_ORIGIN}${item.path}?invitationToken=querySecret&otp=123456&email=leak@example.invalid`,
        {
          method: "POST",
          headers: { origin: TEST_ORIGIN, "content-type": "application/json" },
          body: JSON.stringify(item.body),
        },
      ),
      noSessionDeps,
    );
    assert.equal(queryResponse.status, 400);
    const queryBody = await queryResponse.json();
    assert.deepEqual(queryBody, {
      error: "Unexpected query parameters.",
    });
    const queryText = JSON.stringify(queryBody);
    assert.doesNotMatch(queryText, /querySecret|123456|leak@example/);
  }
  for (const item of readCases) {
    const disallowedMethods =
      item.path === "/api/client/terms"
        ? ["PUT", "PATCH", "DELETE"]
        : ["POST", "PUT", "PATCH", "DELETE"];
    for (const method of disallowedMethods) {
      const response = await item.handler(
        new Request(TEST_ORIGIN + item.path, { method }),
        noSessionDeps,
      );
      assert.equal(response.status, 405);
      assert.equal(response.headers.get("set-cookie"), null);
    }
    const queryResponse = await item.handler(
      getRequest(`${item.path}?otp=123456&token=querySecret`),
      clientDeps,
    );
    assert.equal(queryResponse.status, 400);
    const queryBody = await queryResponse.json();
    assert.deepEqual(queryBody, {
      error: "Unexpected query parameters.",
    });
    const queryText = JSON.stringify(queryBody);
    assert.doesNotMatch(queryText, /123456|querySecret/);
  }
  assert.equal(operationCalls, 0);
  assert.equal(sessionCalls, 0);
  assert.equal(databaseCalls, 0);

  for (const item of mutationCases) {
    const deps =
      item.path === "/api/client/terms" ? clientDeps : noSessionDeps;
    const cases: Array<{ headers: Record<string, string>; body: string }> = [
      { headers: { "content-type": "text/plain" }, body: JSON.stringify(item.body) },
      { headers: { "content-type": "application/json" }, body: "{" },
      {
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...(item.body as Record<string, unknown>), extra: "field" }),
      },
      {
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          ...(item.body as Record<string, unknown>),
          padding: "x".repeat(9_000),
        }),
      },
    ];
    if (item.path === "/api/client/invitations/challenge") {
      cases.push({
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: "bad", invitationToken: "short" }),
      });
    }
    if (item.path === "/api/client/invitations/accept") {
      cases.push({
        headers: { "content-type": "application/json" },
        body: JSON.stringify(
          clientAcceptanceBody({
            token: "short",
            email: "valid@example.invalid",
            challengeId: "bad id!",
            otp: "12345",
          }),
        ),
      });
    }
    if (item.path === "/api/client/returning-login/challenge") {
      cases.push({
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: "not-an-email" }),
      });
    }
    if (item.path === "/api/client/returning-login/authenticate") {
      cases.push({
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          email: "valid@example.invalid",
          challengeId: "bad id!",
          otp: "12345",
        }),
      });
    }
    if (item.path === "/api/client/terms") {
      cases.push({
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          termsVersion: "wrong",
          termsAccepted: true,
        }),
      });
    }
    for (const testCase of cases) {
      const response = await item.handler(
        new Request(TEST_ORIGIN + item.path, {
          method: "POST",
          headers: { origin: TEST_ORIGIN, ...testCase.headers },
          body: testCase.body,
        }),
        deps,
      );
      assert.equal(response.status, 400);
      assert.equal(response.headers.get("set-cookie"), null);
      assert.equal(response.headers.get("cache-control"), "no-store");
      assert.deepEqual(await response.json(), { error: "Invalid request." });
    }
  }
  assert.equal(operationCalls, 0);
  assert.equal(databaseCalls, 0);
  assert.equal(logs.length, 0);

  const failingDeps = makeDeps(null, {
    acceptClientInvitation: async () => {
      throw new Error("private postgresql://secret:password?otp=001234");
    },
  });
  const failed = await handleInvitationAcceptanceRequest(
    jsonRequest(
      "/api/client/invitations/accept",
      clientAcceptanceBody({
        token: validToken,
        email: "valid@example.invalid",
        challengeId: randomUUID(),
        otp: "001234",
      }),
    ),
    failingDeps,
  );
  assert.equal(failed.status, 503);
  assert.equal(failed.headers.get("set-cookie"), null);
  assert.deepEqual(await failed.json(), {
    error: "Authentication is temporarily unavailable. Please try again.",
  });
  assert.equal(
    logs.some((entryLogs) =>
      entryLogs.some((value) => /private|postgresql|secret|001234/.test(String(value))),
    ),
    false,
  );
  assert.ok(
    logs.some((entryLogs) => entryLogs[0] === "client_auth_request_failed"),
  );
});

test("client HTTP protected endpoints require persisted verified CLIENT sessions and revalidate eligibility", async () => {
  const f = fixture();
  const email = "http-protected@example.invalid";
  const seeded = f.seededReturningIdentity(email);
  const noOperations = {} as ClientAuthOperations;
  const depsFor = (
    session: VerifiedSessionInput | null,
  ): ClientAuthHttpDependencies => ({
    session: async () => session,
    database: () => f.database as unknown as HttpClientDatabase,
    operations: noOperations,
    origin: TEST_ORIGIN,
  });
  const validTermsBody = {
    termsVersion: CLIENT_TERMS_VERSION,
    termsAccepted: true,
  };
  const requests = (
    deps: ClientAuthHttpDependencies,
    includeTermsPost = true,
  ): Array<Promise<Response>> => [
    handleClientSessionRequest(getRequest("/api/client/session"), deps),
    handleClientRelationshipsRequest(
      getRequest("/api/client/relationships"),
      deps,
    ),
    handleClientTermsRequest(getRequest("/api/client/terms"), deps),
    ...(includeTermsPost
      ? [
          handleClientTermsRequest(
            jsonRequest("/api/client/terms", validTermsBody),
            deps,
          ),
        ]
      : []),
  ];

  for (const [session, status, message] of [
    [null, 401, "Sign in to continue."],
    [identity(seeded.owner.id), 403, "Client access required."],
    [
      {
        user: { id: seeded.user.id, emailVerified: true },
        session: {
          id: "none-session",
          expiresAt: new Date(Date.now() + 60_000),
          capability: "NONE",
        },
      } as VerifiedSessionInput,
      403,
      "Client access required.",
    ],
    [
      verifiedClientSession({
        userId: seeded.user.id,
        sessionId: randomUUID(),
        expiresAt: new Date(Date.now() + 60_000),
        emailVerified: false,
      }),
      403,
      "Verify your email to continue.",
    ],
  ] as const) {
    for (const response of await Promise.all(requests(depsFor(session)))) {
      assert.equal(response.status, status);
      assert.equal(response.headers.get("set-cookie"), null);
      assert.deepEqual(await response.json(), { error: message });
    }
  }

  for (const missing of [
    verifiedClientSession({
      userId: seeded.user.id,
      sessionId: randomUUID(),
    }),
    verifiedClientSession({
      userId: seeded.user.id,
      sessionId: randomUUID(),
      expiresAt: new Date(Date.now() - 1_000),
    }),
  ]) {
    for (const response of await Promise.all(requests(depsFor(missing)))) {
      assert.equal(response.status, 401);
      assert.equal(response.headers.get("set-cookie"), null);
      assert.deepEqual(await response.json(), { error: "Sign in to continue." });
    }
  }

  const expiredRow = f.addSession({
    userId: seeded.user.id,
    capability: "CLIENT",
    expiresAt: new Date(Date.now() - 1_000),
  });
  const expiredPersisted = verifiedClientSession({
    userId: seeded.user.id,
    sessionId: expiredRow.id,
    expiresAt: new Date(Date.now() + 60_000),
  });
  for (const response of await Promise.all(requests(depsFor(expiredPersisted)))) {
    assert.equal(response.status, 401);
    assert.deepEqual(await response.json(), { error: "Sign in to continue." });
  }

  const mismatchedRow = f.addSession({
    userId: seeded.user.id,
    capability: "TAILOR",
  });
  const mismatchedPersisted = verifiedClientSession({
    userId: seeded.user.id,
    sessionId: mismatchedRow.id,
    expiresAt: mismatchedRow.expiresAt,
  });
  for (const response of await Promise.all(requests(depsFor(mismatchedPersisted)))) {
    assert.equal(response.status, 401);
    assert.deepEqual(await response.json(), { error: "Sign in to continue." });
  }

  const persistedRow = f.addSession({
    userId: seeded.user.id,
    capability: "CLIENT",
  });
  const persisted = verifiedClientSession({
    userId: seeded.user.id,
    sessionId: persistedRow.id,
    expiresAt: persistedRow.expiresAt,
  });
  const persistedDeps = depsFor(persisted);
  const preTermsResponses = await Promise.all(requests(persistedDeps, false));
  for (const [index, response] of preTermsResponses.entries()) {
    // Session and Terms review remain available before Terms acceptance;
    // relationship discovery is blocked until the current Terms are accepted.
    assert.equal(response.status, index === 1 ? 403 : 200);
    assert.equal(response.headers.get("set-cookie"), null);
  }
  const blockedRelationships = preTermsResponses[1];
  assert.deepEqual(await blockedRelationships.json(), {
    error: "Accept the current client terms to continue.",
  });
  const acceptedTerms = await handleClientTermsRequest(
    jsonRequest("/api/client/terms", validTermsBody),
    persistedDeps,
  );
  assert.equal(acceptedTerms.status, 200);
  const relationships = await handleClientRelationshipsRequest(
    getRequest("/api/client/relationships"),
    persistedDeps,
  );
  assert.equal(relationships.status, 200);
  assert.deepEqual(
    ((await relationships.json()) as { relationships: Array<{ relationshipId: string }> })
      .relationships.map((row) => row.relationshipId),
    [seeded.relationship.id],
  );
});

test("internal client Better Auth operations remain inaccessible through the catch-all HTTP handler", async () => {
  const f = fixture();
  const auth = authFixture({
    clientChallenges: {
      database: () => f.database,
      clock: () => baseNow,
      otpSource: () => 1234,
    },
  });
  const before = JSON.stringify(f.state);
  for (const operation of CLIENT_CHALLENGE_OPERATION_IDS) {
    for (const body of [
      {},
      {
        email: "direct-http@example.invalid",
        invitationToken: "A".repeat(43),
        challengeId: randomUUID(),
        otp: "001234",
        termsVersion: CLIENT_TERMS_VERSION,
        termsAccepted: true,
      },
    ]) {
      const response = await auth.post(operation, body);
      assert.equal(response.status, 404);
      assert.equal(response.headers.get("cache-control"), "no-store");
      assert.equal(response.headers.get("set-cookie"), null);
      const text = await response.text();
      assert.doesNotMatch(text, /direct-http|001234|A{20}/);
    }
  }
  assert.equal(JSON.stringify(f.state), before);
  assert.equal(auth.records.user.length, 0);
  assert.equal(auth.records.session.length, 0);
});

test("client Auth operation wrappers map failures safely and reject malformed plugin responses", async (t) => {
  const logs: unknown[][] = [];
  t.mock.method(console, "error", (...args: unknown[]) => logs.push(args));
  const f = fixture();
  const owner = f.addUser("wrapper-owner@example.invalid");
  const business = f.addBusiness(owner.id);
  const email = "wrapper@example.invalid";
  const customer = f.addCustomer(business.id, email);
  const entry = f.addInvitation({
    businessId: business.id,
    customerId: customer.id,
    email,
  });
  const auth = authFixture({
    clientChallenges: {
      database: () => f.database,
      clock: () => baseNow,
      otpSource: () => 1234,
      deliveryDeadlineMs: 50,
    },
  });
  const operations = createClientAuthOperations(auth.auth);
  const first = await operations.issueInvitationChallenge(
    { email, invitationToken: entry.token },
    new Headers(),
  );
  assert.match(first.challengeId, ISSUE_CHALLENGE_ID);
  await assert.rejects(
    () =>
      operations.issueInvitationChallenge(
        { email, invitationToken: entry.token },
        new Headers(),
      ),
    (error: unknown) =>
      error instanceof RequestError &&
      error.status === 429 &&
      error.message === "Please wait before trying again.",
  );
  await assert.rejects(
    () =>
      operations.issueInvitationChallenge(
        { email: "not-an-email", invitationToken: "short" } as never,
        new Headers(),
      ),
    (error: unknown) =>
      error instanceof RequestError &&
      error.status === 400 &&
      error.message === "Invalid request.",
  );

  const broken = authFixture({
    clientChallenges: {
      database: () => {
        throw new Error("private postgresql://synthetic:secret@provider/db");
      },
      clock: () => baseNow,
    },
  });
  const brokenOperations = createClientAuthOperations(broken.auth);
  await assert.rejects(
    () =>
      brokenOperations.issueReturningLoginChallenge(
        { email: "failure@example.invalid" },
        new Headers(),
      ),
    (error: unknown) =>
      error instanceof RequestError &&
      error.status === 503 &&
      error.message === "Unable to complete this request.",
  );
  assert.equal(
    logs.some((entryLogs) =>
      entryLogs.some((value) => /private|postgresql|synthetic|secret/.test(String(value))),
    ),
    false,
  );
  assert.ok(
    logs.some((entryLogs) => entryLogs[0] === "client_auth_operation_failed"),
  );

  const malformed = createClientAuthOperations({
    api: {
      issueInvitationChallenge: async () => ({
        headers: new Headers(),
        response: { success: true, challengeId: "leaked-secret", extra: "value" },
      }),
      acceptClientInvitation: async () => ({
        headers: new Headers({ "set-cookie": "better-auth.session_token=leak; Path=/" }),
        response: { success: false },
      }),
    },
  } as never);
  await assert.rejects(
    () =>
      malformed.issueInvitationChallenge(
        { email: "valid@example.invalid", invitationToken: "A".repeat(43) },
        new Headers(),
      ),
    (error: unknown) =>
      error instanceof RequestError &&
      error.status === 503 &&
      error.message === "Unable to complete this request." &&
      !/leaked-secret/.test(error.message),
  );
  await assert.rejects(
    () =>
      malformed.acceptClientInvitation(
        {
          invitationToken: "A".repeat(43),
          email: "valid@example.invalid",
          challengeId: randomUUID(),
          otp: "001234",
          termsVersion: CLIENT_TERMS_VERSION,
          termsAccepted: true,
        },
        new Headers(),
      ),
    (error: unknown) =>
      error instanceof RequestError &&
      error.status === 503 &&
      error.message === "Unable to complete this request.",
  );
});
