import assert, { AssertionError } from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { approvedAuthTarget, openApprovedAuthDatabase } from "../helpers/approved-auth-database.ts";
import type { Prisma } from "../../src/generated/prisma/client.ts";

const target = (() => {
  try {
    return approvedAuthTarget(process.argv.slice(2));
  } catch {
    console.error("Client access database tests refused. Supply --allow-write --database APPROVED_NAME_test for the isolated local test database.");
    process.exit(1);
  }
})();
const db = await openApprovedAuthDatabase(target).catch(() => {
  console.error("Client access test database identity or isolation could not be verified.");
  process.exit(1);
});

const INVITATION_LIFETIME_MS = 72 * 60 * 60 * 1000;
const CHALLENGE_LIFETIME_MS = 5 * 60 * 1000;

type DriverCause = {
  kind?: unknown;
  originalCode?: unknown;
  originalMessage?: unknown;
  message?: unknown;
  constraint?: unknown;
};

function prismaCode(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null) return undefined;
  const code = (error as { code?: unknown }).code;
  return typeof code === "string" ? code : undefined;
}

function driverCause(error: unknown): DriverCause | undefined {
  if (typeof error !== "object" || error === null) return undefined;
  const meta = (error as { meta?: unknown }).meta;
  if (typeof meta !== "object" || meta === null) return undefined;
  const adapterError = (meta as { driverAdapterError?: unknown }).driverAdapterError;
  if (typeof adapterError !== "object" || adapterError === null) return undefined;
  const cause = (adapterError as { cause?: unknown }).cause;
  return typeof cause === "object" && cause !== null ? (cause as DriverCause) : undefined;
}

function driverText(error: unknown): string {
  const cause = driverCause(error);
  return [cause?.message, cause?.originalMessage]
    .filter((part): part is string => typeof part === "string")
    .join(" ");
}

function constraintName(error: unknown): string | undefined {
  const constraint = driverCause(error)?.constraint;
  if (typeof constraint !== "object" || constraint === null) return undefined;
  const index = (constraint as { index?: unknown }).index;
  return typeof index === "string" ? index : undefined;
}

const checkFailure = (name: string) => (error: unknown) =>
  prismaCode(error) === "P2039" &&
  driverCause(error)?.originalCode === "23514" &&
  (constraintName(error) === name || driverText(error).includes(`check constraint "${name}"`));

const uniqueFailure = (name: string) => (error: unknown) =>
  prismaCode(error) === "P2002" &&
  driverCause(error)?.originalCode === "23505" &&
  (constraintName(error) === name || driverText(error).includes(`unique constraint "${name}"`));

const foreignKeyFailure = (name: string) => (error: unknown) => {
  const cause = driverCause(error);
  return prismaCode(error) === "P2003" &&
    (cause?.originalCode === "23503" || cause?.originalCode === "23001") &&
    (constraintName(error) === name || driverText(error).includes(`foreign key constraint "${name}"`));
};

const foreignKeyCodeFailure = (error: unknown) => {
  const cause = driverCause(error);
  return prismaCode(error) === "P2003" &&
    (cause?.originalCode === "23503" || cause?.originalCode === "23001");
};

function sanitizedDiagnostic(label: string, error: unknown): string {
  const parts = [`stage="${stage}"`, `testCase="${label}"`];
  const code = prismaCode(error);
  if (code !== undefined) parts.push(`prismaCode=${code}`);
  const cause = driverCause(error);
  if (typeof cause?.originalCode === "string") parts.push(`sqlstate=${cause.originalCode}`);
  if (typeof cause?.kind === "string") parts.push(`driverKind=${cause.kind}`);
  const constraint = constraintName(error) ?? /constraint "([^"]+)"/.exec(driverText(error))?.[1];
  if (constraint !== undefined) parts.push(`constraint=${constraint}`);
  return parts.join(" ");
}

class SanitizedTestFailure extends Error {}

async function expectRejection(
  label: string,
  operation: () => Promise<unknown>,
  expected: (error: unknown) => boolean,
): Promise<void> {
  testCase = label;
  try {
    await operation();
  } catch (error) {
    if (expected(error)) return;
    throw new SanitizedTestFailure("Unexpected database rejection: " + sanitizedDiagnostic(label, error));
  }
  throw new SanitizedTestFailure("Expected a database rejection but the write succeeded: " + sanitizedDiagnostic(label, undefined));
}

function uniqueEmail(label: string): string {
  return `client-access-${label}-${randomUUID()}@example.invalid`.toLowerCase();
}

function hex64(): string {
  return (randomUUID() + randomUUID()).replaceAll("-", "");
}

function addMs(date: Date, delta: number): Date {
  return new Date(date.getTime() + delta);
}

type InvitationInput = Prisma.ClientInvitationUncheckedCreateInput;
type ChallengeInput = Prisma.ClientChallengeUncheckedCreateInput;
type RelationshipInput = Prisma.ClientRelationshipUncheckedCreateInput;
type VerifiedEmailInput = Prisma.VerifiedEmailUncheckedCreateInput;
type TermsInput = Prisma.ClientTermsAcceptanceUncheckedCreateInput;
type EnrollmentInput = Prisma.TailorEnrollmentUncheckedCreateInput;
type SessionInput = Prisma.SessionUncheckedCreateInput;

type ChallengeBinding = {
  purpose: "INVITATION" | "RETURNING_LOGIN";
  invitationId: string | null;
  userId: string | null;
  verifiedEmailId: string | null;
  email: string;
};

function invitationBinding(invitation: { id: string; email: string }): ChallengeBinding {
  return {
    purpose: "INVITATION",
    invitationId: invitation.id,
    userId: null,
    verifiedEmailId: null,
    email: invitation.email,
  };
}

function returningBinding(userId: string, snapshot: { id: string; email: string }): ChallengeBinding {
  return {
    purpose: "RETURNING_LOGIN",
    invitationId: null,
    userId,
    verifiedEmailId: snapshot.id,
    email: snapshot.email,
  };
}

function sessionData(userId: string, overrides: Partial<SessionInput> = {}): SessionInput {
  return {
    ...overrides,
    id: overrides.id ?? randomUUID(),
    token: overrides.token ?? randomUUID(),
    expiresAt: overrides.expiresAt ?? addMs(new Date(), 60 * 60 * 1000),
    userId,
  };
}

function enrollmentData(userId: string, overrides: Partial<EnrollmentInput> = {}): EnrollmentInput {
  return {
    ...overrides,
    id: overrides.id ?? randomUUID(),
    userId,
    enrolledAt: overrides.enrolledAt ?? new Date(),
  };
}

function verifiedEmailData(
  userId: string,
  email: string,
  overrides: Partial<VerifiedEmailInput> = {},
): VerifiedEmailInput {
  return {
    ...overrides,
    id: overrides.id ?? randomUUID(),
    userId,
    email,
    verifiedAt: overrides.verifiedAt ?? new Date(),
  };
}

function invitationData(
  businessId: string,
  customerId: string,
  overrides: Partial<InvitationInput> = {},
): InvitationInput {
  const createdAt = overrides.createdAt instanceof Date ? overrides.createdAt : new Date();
  return {
    ...overrides,
    id: overrides.id ?? randomUUID(),
    businessId,
    customerId,
    email: overrides.email ?? uniqueEmail("invitation"),
    tokenHash: overrides.tokenHash ?? hex64(),
    state: overrides.state ?? "PENDING",
    deliveryState: overrides.deliveryState ?? "PENDING",
    createdAt,
    expiresAt: overrides.expiresAt ?? addMs(createdAt, INVITATION_LIFETIME_MS),
  };
}

function challengeData(
  binding: ChallengeBinding,
  overrides: Partial<ChallengeInput> = {},
): ChallengeInput {
  const createdAt = overrides.createdAt instanceof Date ? overrides.createdAt : new Date();
  return {
    ...overrides,
    id: overrides.id ?? randomUUID(),
    purpose: overrides.purpose ?? binding.purpose,
    state: overrides.state ?? "PENDING",
    invitationId: overrides.invitationId !== undefined ? overrides.invitationId : binding.invitationId,
    userId: overrides.userId !== undefined ? overrides.userId : binding.userId,
    verifiedEmailId: overrides.verifiedEmailId !== undefined ? overrides.verifiedEmailId : binding.verifiedEmailId,
    email: overrides.email ?? binding.email,
    codeHash: overrides.codeHash ?? hex64(),
    attempts: overrides.attempts ?? 0,
    createdAt,
    expiresAt: overrides.expiresAt ?? addMs(createdAt, CHALLENGE_LIFETIME_MS),
  };
}

function relationshipData(
  args: {
    businessId: string;
    customerId: string;
    userId: string;
    invitationId: string;
    verifiedEmailId: string;
    email: string;
  },
  overrides: Partial<RelationshipInput> = {},
): RelationshipInput {
  const createdAt = overrides.createdAt instanceof Date ? overrides.createdAt : new Date();
  return {
    ...overrides,
    id: overrides.id ?? randomUUID(),
    businessId: args.businessId,
    customerId: args.customerId,
    userId: overrides.userId ?? args.userId,
    invitationId: overrides.invitationId ?? args.invitationId,
    verifiedEmailId: overrides.verifiedEmailId ?? args.verifiedEmailId,
    email: overrides.email ?? args.email,
    state: overrides.state ?? "ACTIVE",
    createdAt,
    authorizedAt: overrides.authorizedAt ?? createdAt,
  };
}

function termsData(
  userId: string,
  termsVersion: string,
  overrides: Partial<TermsInput> = {},
): TermsInput {
  return {
    ...overrides,
    id: overrides.id ?? randomUUID(),
    userId,
    termsVersion,
    acceptedAt: overrides.acceptedAt ?? new Date(),
  };
}

const userIds: string[] = [];
const sessionIds: string[] = [];
const businessIds: string[] = [];
const customerIds: string[] = [];
const enrollmentIds: string[] = [];
const verifiedEmailIds: string[] = [];
const invitationIds: string[] = [];
const challengeIds: string[] = [];
const relationshipIds: string[] = [];
const termsIds: string[] = [];

async function createUser(
  label: string,
  overrides: { email?: string; emailVerified?: boolean; termsVersion?: string; termsAcceptedAt?: Date } = {},
) {
  const id = randomUUID();
  const email = overrides.email ?? uniqueEmail(label);
  await db.user.create({
    data: { id, name: `Synthetic ${label}`, ...overrides, email },
  });
  userIds.push(id);
  return { id, email };
}

async function createBusiness(ownerId: string, label: string) {
  const id = randomUUID();
  await db.business.create({
    data: {
      id,
      name: `Synthetic ${label}`,
      contactEmail: uniqueEmail(label),
      ownerId,
    },
  });
  businessIds.push(id);
  return id;
}

async function createCustomer(businessId: string, label: string) {
  const id = randomUUID();
  await db.customer.create({
    data: { id, businessId, fullName: `Synthetic ${label}` },
  });
  customerIds.push(id);
  return id;
}

async function insertSession(data: SessionInput) {
  sessionIds.push(data.id!);
  return db.session.create({ data });
}

async function createSession(userId: string, overrides: Partial<SessionInput> = {}) {
  return insertSession(sessionData(userId, overrides));
}

async function insertEnrollment(data: EnrollmentInput) {
  enrollmentIds.push(data.id!);
  return db.tailorEnrollment.create({ data });
}

async function insertVerifiedEmail(data: VerifiedEmailInput) {
  verifiedEmailIds.push(data.id!);
  return db.verifiedEmail.create({ data });
}

async function createVerifiedEmail(userId: string, email: string) {
  const saved = await insertVerifiedEmail(verifiedEmailData(userId, email));
  return { id: saved.id, email: saved.email };
}

async function createFreshVerifiedEmail(userId: string, label: string) {
  return createVerifiedEmail(userId, uniqueEmail(label));
}

async function insertInvitation(data: InvitationInput) {
  invitationIds.push(data.id!);
  return db.clientInvitation.create({ data });
}

async function insertChallenge(data: ChallengeInput) {
  challengeIds.push(data.id!);
  return db.clientChallenge.create({ data });
}

async function insertRelationship(data: RelationshipInput) {
  relationshipIds.push(data.id!);
  return db.clientRelationship.create({ data });
}

async function insertTerms(data: TermsInput) {
  termsIds.push(data.id!);
  return db.clientTermsAcceptance.create({ data });
}

async function createAcceptedInvitation(args: {
  businessId: string;
  customerId: string;
  email: string;
  userId: string;
  verifiedEmailId: string;
  createdAt?: Date;
  acceptedAt?: Date;
}) {
  const createdAt = args.createdAt ?? new Date();
  const acceptedAt = args.acceptedAt ?? addMs(createdAt, 60_000);
  return insertInvitation(invitationData(args.businessId, args.customerId, {
    email: args.email,
    createdAt,
    acceptedAt,
    state: "ACCEPTED",
    acceptedByUserId: args.userId,
    acceptedEmailId: args.verifiedEmailId,
  }));
}

class RollbackMarker extends Error {}

async function verifyMigrationSqlIsolated(): Promise<void> {
  const migration = readFileSync("prisma/migrations/20261215000000_client_access/migration.sql", "utf8");
  const backfillSql = migration.match(/INSERT INTO "TailorEnrollment"[\s\S]*?;/)?.[0];
  const sessionInvalidationSql = migration.match(/UPDATE "Session"[\s\S]*?;/)?.[0];
  assert.ok(backfillSql, "The applied migration must contain the reviewed tailor enrollment backfill statement.");
  assert.ok(sessionInvalidationSql, "The applied migration must contain the reviewed session invalidation statement.");

  const marker = new RollbackMarker();
  try {
    await db.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(
        'CREATE TEMP TABLE "User" ("id" TEXT PRIMARY KEY, "emailVerified" BOOLEAN NOT NULL DEFAULT false, "termsVersion" TEXT, "termsAcceptedAt" TIMESTAMP(3))',
      );
      await tx.$executeRawUnsafe(
        'CREATE TEMP TABLE "Account" ("id" TEXT PRIMARY KEY, "userId" TEXT NOT NULL, "providerId" TEXT NOT NULL, "password" TEXT)',
      );
      await tx.$executeRawUnsafe(
        'CREATE TEMP TABLE "Business" ("id" TEXT PRIMARY KEY, "ownerId" TEXT NOT NULL)',
      );
      await tx.$executeRawUnsafe(
        'CREATE TEMP TABLE "TailorEnrollment" ("id" TEXT PRIMARY KEY, "userId" TEXT NOT NULL UNIQUE, "enrolledAt" TIMESTAMP(3) NOT NULL)',
      );
      await tx.$executeRawUnsafe(
        'CREATE TEMP TABLE "Session" ("id" TEXT PRIMARY KEY, "expiresAt" TIMESTAMP(3) NOT NULL, "updatedAt" TIMESTAMP(3) NOT NULL, "capability" TEXT NOT NULL)',
      );
      await tx.$executeRawUnsafe("SET LOCAL search_path TO pg_temp");

      const eligibleUnverified = randomUUID();
      const eligibleVerified = randomUUID();
      const missingVersion = randomUUID();
      const missingAcceptedAt = randomUUID();
      const nonCredential = randomUUID();
      const nullPassword = randomUUID();
      const blankPassword = randomUUID();
      const businessOnly = randomUUID();
      const eligibleUnverifiedAcceptedAt = "2025-02-03 04:05:06";
      const eligibleVerifiedAcceptedAt = "2025-03-04 05:06:07";

      await tx.$executeRaw`
        INSERT INTO "User" ("id", "emailVerified", "termsVersion", "termsAcceptedAt")
        VALUES (${eligibleUnverified}, ${false}, ${"terms-v1"}, CAST(${eligibleUnverifiedAcceptedAt} AS timestamp(3)))
      `;
      await tx.$executeRaw`
        INSERT INTO "User" ("id", "emailVerified", "termsVersion", "termsAcceptedAt")
        VALUES (${eligibleVerified}, ${true}, ${"terms-v1"}, CAST(${eligibleVerifiedAcceptedAt} AS timestamp(3)))
      `;
      await tx.$executeRaw`
        INSERT INTO "User" ("id", "emailVerified", "termsVersion", "termsAcceptedAt")
        VALUES (${missingVersion}, ${false}, ${null}, CAST(${eligibleUnverifiedAcceptedAt} AS timestamp(3)))
      `;
      await tx.$executeRaw`
        INSERT INTO "User" ("id", "emailVerified", "termsVersion", "termsAcceptedAt")
        VALUES (${missingAcceptedAt}, ${false}, ${"terms-v1"}, ${null})
      `;
      await tx.$executeRaw`
        INSERT INTO "User" ("id", "emailVerified", "termsVersion", "termsAcceptedAt")
        VALUES (${nonCredential}, ${false}, ${"terms-v1"}, CAST(${eligibleUnverifiedAcceptedAt} AS timestamp(3)))
      `;
      await tx.$executeRaw`
        INSERT INTO "User" ("id", "emailVerified", "termsVersion", "termsAcceptedAt")
        VALUES (${nullPassword}, ${false}, ${"terms-v1"}, CAST(${eligibleUnverifiedAcceptedAt} AS timestamp(3)))
      `;
      await tx.$executeRaw`
        INSERT INTO "User" ("id", "emailVerified", "termsVersion", "termsAcceptedAt")
        VALUES (${blankPassword}, ${false}, ${"terms-v1"}, CAST(${eligibleUnverifiedAcceptedAt} AS timestamp(3)))
      `;
      await tx.$executeRaw`
        INSERT INTO "User" ("id", "emailVerified", "termsVersion", "termsAcceptedAt")
        VALUES (${businessOnly}, ${false}, ${"terms-v1"}, CAST(${eligibleUnverifiedAcceptedAt} AS timestamp(3)))
      `;

      await tx.$executeRaw`
        INSERT INTO "Account" ("id", "userId", "providerId", "password")
        VALUES (${randomUUID()}, ${eligibleUnverified}, ${"credential"}, ${"synthetic-hash-1"})
      `;
      await tx.$executeRaw`
        INSERT INTO "Account" ("id", "userId", "providerId", "password")
        VALUES (${randomUUID()}, ${eligibleVerified}, ${"credential"}, ${"synthetic-hash-2"})
      `;
      await tx.$executeRaw`
        INSERT INTO "Account" ("id", "userId", "providerId", "password")
        VALUES (${randomUUID()}, ${missingVersion}, ${"credential"}, ${"synthetic-hash-3"})
      `;
      await tx.$executeRaw`
        INSERT INTO "Account" ("id", "userId", "providerId", "password")
        VALUES (${randomUUID()}, ${missingAcceptedAt}, ${"credential"}, ${"synthetic-hash-4"})
      `;
      await tx.$executeRaw`
        INSERT INTO "Account" ("id", "userId", "providerId", "password")
        VALUES (${randomUUID()}, ${nonCredential}, ${"google"}, ${"synthetic-hash-5"})
      `;
      await tx.$executeRaw`
        INSERT INTO "Account" ("id", "userId", "providerId", "password")
        VALUES (${randomUUID()}, ${nullPassword}, ${"credential"}, ${null})
      `;
      await tx.$executeRaw`
        INSERT INTO "Account" ("id", "userId", "providerId", "password")
        VALUES (${randomUUID()}, ${blankPassword}, ${"credential"}, ${"   "})
      `;
      await tx.$executeRaw`
        INSERT INTO "Business" ("id", "ownerId")
        VALUES (${randomUUID()}, ${businessOnly})
      `;

      await tx.$executeRawUnsafe(backfillSql);

      const enrollments = await tx.$queryRaw<Array<{ id: string; userId: string; enrolledAt: string }>>`
        SELECT "id", "userId", to_char("enrolledAt", 'YYYY-MM-DD HH24:MI:SS.MS') AS "enrolledAt"
        FROM "TailorEnrollment"
        ORDER BY "userId"
      `;
      assert.equal(enrollments.length, 2);
      const enrollmentByUser = new Map(enrollments.map((row) => [row.userId, row]));
      assert.deepEqual(
        [...enrollmentByUser.keys()].sort(),
        [eligibleUnverified, eligibleVerified].sort(),
      );
      assert.equal(
        enrollmentByUser.get(eligibleUnverified)?.id,
        `tailor_enrollment_${eligibleUnverified}`,
      );
      assert.equal(
        enrollmentByUser.get(eligibleUnverified)?.enrolledAt,
        `${eligibleUnverifiedAcceptedAt}.000`,
      );
      assert.equal(
        enrollmentByUser.get(eligibleVerified)?.id,
        `tailor_enrollment_${eligibleVerified}`,
      );
      assert.equal(
        enrollmentByUser.get(eligibleVerified)?.enrolledAt,
        `${eligibleVerifiedAcceptedAt}.000`,
      );

      const sessionFutureOne = randomUUID();
      const sessionFutureTwo = randomUUID();
      const sessionExpired = randomUUID();
      await tx.$executeRaw`
        INSERT INTO "Session" ("id", "expiresAt", "updatedAt", "capability")
        VALUES (${sessionFutureOne}, TIMESTAMP '2099-01-01 00:00:00', TIMESTAMP '1999-01-01 00:00:00', ${"TAILOR"})
      `;
      await tx.$executeRaw`
        INSERT INTO "Session" ("id", "expiresAt", "updatedAt", "capability")
        VALUES (${sessionFutureTwo}, TIMESTAMP '2099-01-01 00:00:00', TIMESTAMP '1999-01-01 00:00:00', ${"CLIENT"})
      `;
      await tx.$executeRaw`
        INSERT INTO "Session" ("id", "expiresAt", "updatedAt", "capability")
        VALUES (${sessionExpired}, TIMESTAMP '2000-01-01 00:00:00', TIMESTAMP '1999-01-01 00:00:00', ${"CLIENT"})
      `;

      await tx.$executeRawUnsafe(sessionInvalidationSql);

      const sessions = await tx.$queryRaw<Array<{
        id: string;
        capability: string;
        cappedToNow: boolean;
        preserved: boolean;
        touched: boolean;
      }>>`
        SELECT "id", "capability",
          ("expiresAt" > TIMESTAMP '2000-01-01 00:00:00' AND "expiresAt" < TIMESTAMP '2099-01-01 00:00:00') AS "cappedToNow",
          ("expiresAt" = TIMESTAMP '2000-01-01 00:00:00') AS "preserved",
          ("updatedAt" > TIMESTAMP '1999-01-01 00:00:00') AS "touched"
        FROM "Session"
        ORDER BY "id"
      `;
      assert.equal(sessions.length, 3);
      const sessionById = new Map(sessions.map((row) => [row.id, row]));
      for (const id of [sessionFutureOne, sessionFutureTwo]) {
        assert.equal(sessionById.get(id)?.capability, "NONE");
        assert.equal(sessionById.get(id)?.cappedToNow, true);
        assert.equal(sessionById.get(id)?.preserved, false);
        assert.equal(sessionById.get(id)?.touched, true);
      }
      assert.equal(sessionById.get(sessionExpired)?.capability, "NONE");
      assert.equal(sessionById.get(sessionExpired)?.cappedToNow, false);
      assert.equal(sessionById.get(sessionExpired)?.preserved, true);
      assert.equal(sessionById.get(sessionExpired)?.touched, true);

      throw marker;
    }, { timeout: 15_000 });
  } catch (error) {
    if (!(error instanceof RollbackMarker)) throw error;
  }
}

let stage = "fixture setup";
let testCase = "fixture setup";
let failed = false;

function setStage(label: string) {
  stage = label;
  testCase = label;
}

try {
  setStage("synthetic identity and business fixtures");
  const ownerA = await createUser("owner-a");
  const ownerB = await createUser("owner-b");
  const businessAId = await createBusiness(ownerA.id, "business-a");
  const businessBId = await createBusiness(ownerB.id, "business-b");
  const client1 = await createUser("client-one");
  const client2 = await createUser("client-two");
  const verified1 = await createVerifiedEmail(client1.id, client1.email);
  const verified2 = await createVerifiedEmail(client2.id, client2.email);

  setStage("session capability default");
  const defaultSession = await createSession(client1.id);
  const savedDefaultSession = await db.session.findUniqueOrThrow({ where: { id: defaultSession.id } });
  assert.equal(savedDefaultSession.capability, "NONE");

  setStage("one tailor enrollment per identity");
  const tailorUser = await createUser("tailor-enrollment");
  const enrollment = await insertEnrollment(enrollmentData(tailorUser.id));
  assert.equal(enrollment.userId, tailorUser.id);
  await expectRejection(
    "duplicate tailor enrollment for one user",
    () => insertEnrollment(enrollmentData(tailorUser.id)),
    uniqueFailure("TailorEnrollment_userId_key"),
  );

  setStage("invitation exact expiry and token hash");
  const expiryCustomer = await createCustomer(businessAId, "invitation-expiry");
  const invitationCreatedAt = new Date(Date.now() - 10_000);
  const validInvitation = await insertInvitation(invitationData(businessAId, expiryCustomer, {
    createdAt: invitationCreatedAt,
  }));
  assert.equal(
    validInvitation.expiresAt.getTime() - validInvitation.createdAt.getTime(),
    INVITATION_LIFETIME_MS,
  );
  for (const [label, delta] of [
    ["shorter", INVITATION_LIFETIME_MS - 1_000],
    ["longer", INVITATION_LIFETIME_MS + 1_000],
  ] as const) {
    const customer = await createCustomer(businessAId, `invitation-expiry-${label}`);
    const createdAt = new Date();
    const invalid = invitationData(businessAId, customer, {
      createdAt,
      expiresAt: addMs(createdAt, delta),
    });
    await expectRejection(
      `invitation expiry ${label}`,
      () => insertInvitation(invalid),
      checkFailure("ClientInvitation_expiry_check"),
    );
  }
  for (const [label, tokenHash] of [
    ["short", "a".repeat(63)],
    ["uppercase", "A".repeat(64)],
    ["non-hex", "g".repeat(64)],
  ] as const) {
    const customer = await createCustomer(businessAId, `invitation-token-${label}`);
    const invalid = invitationData(businessAId, customer, { tokenHash });
    await expectRejection(
      `invalid invitation token hash (${label})`,
      () => insertInvitation(invalid),
      checkFailure("ClientInvitation_token_hash_check"),
    );
  }

  setStage("challenge exact expiry and code hash");
  const validChallenge = await insertChallenge(challengeData(
    returningBinding(client1.id, verified1),
    { createdAt: new Date(Date.now() - 5_000) },
  ));
  assert.equal(
    validChallenge.expiresAt.getTime() - validChallenge.createdAt.getTime(),
    CHALLENGE_LIFETIME_MS,
  );
  for (const [label, delta] of [
    ["shorter", CHALLENGE_LIFETIME_MS - 1_000],
    ["longer", CHALLENGE_LIFETIME_MS + 1_000],
  ] as const) {
    const snapshot = await createFreshVerifiedEmail(client1.id, `challenge-expiry-${label}`);
    const createdAt = new Date();
    const invalid = challengeData(returningBinding(client1.id, snapshot), {
      createdAt,
      expiresAt: addMs(createdAt, delta),
    });
    await expectRejection(
      `challenge expiry ${label}`,
      () => insertChallenge(invalid),
      checkFailure("ClientChallenge_expiry_check"),
    );
  }
  for (const [label, codeHash] of [
    ["short", "b".repeat(63)],
    ["uppercase", "B".repeat(64)],
    ["non-hex", "z".repeat(64)],
  ] as const) {
    const snapshot = await createFreshVerifiedEmail(client1.id, `challenge-hash-${label}`);
    const invalid = challengeData(returningBinding(client1.id, snapshot), { codeHash });
    await expectRejection(
      `invalid challenge code hash (${label})`,
      () => insertChallenge(invalid),
      checkFailure("ClientChallenge_code_hash_check"),
    );
  }

  setStage("challenge attempts and consumption limit");
  for (const [label, attempts] of [
    ["negative", -1],
    ["above-maximum", 4],
  ] as const) {
    const snapshot = await createFreshVerifiedEmail(client1.id, `attempts-${label}`);
    const invalid = challengeData(returningBinding(client1.id, snapshot), { attempts });
    await expectRejection(
      `challenge attempts ${label}`,
      () => insertChallenge(invalid),
      checkFailure("ClientChallenge_attempts_check"),
    );
  }
  const exhaustedSnapshot = await createFreshVerifiedEmail(client1.id, "attempts-exhausted");
  const exhaustedChallenge = await insertChallenge(challengeData(
    returningBinding(client1.id, exhaustedSnapshot),
    { attempts: 3, createdAt: new Date(Date.now() - 10_000) },
  ));
  await expectRejection(
    "challenge consumption after three incorrect attempts",
    () => db.clientChallenge.update({
      where: { id: exhaustedChallenge.id },
      data: {
        state: "CONSUMED",
        consumedAt: addMs(exhaustedChallenge.createdAt, 60_000),
      },
    }),
    checkFailure("ClientChallenge_state_timestamps_check"),
  );
  const consumableSnapshot = await createFreshVerifiedEmail(client1.id, "consumable");
  const consumableChallenge = await insertChallenge(challengeData(
    returningBinding(client1.id, consumableSnapshot),
    { attempts: 2, createdAt: new Date(Date.now() - 10_000) },
  ));
  const consumedChallenge = await db.clientChallenge.update({
    where: { id: consumableChallenge.id },
    data: {
      state: "CONSUMED",
      consumedAt: addMs(consumableChallenge.createdAt, 60_000),
    },
  });
  assert.equal(consumedChallenge.state, "CONSUMED");

  setStage("acceptance and consumption expiry boundaries");
  const boundaryCustomer = await createCustomer(businessAId, "expiry-boundary-invitation");
  const boundaryInvitation = await insertInvitation(invitationData(businessAId, boundaryCustomer, {
    email: verified1.email,
    createdAt: new Date(Date.now() - 10_000),
  }));
  const boundaryAcceptance = {
    state: "ACCEPTED" as const,
    acceptedByUserId: client1.id,
    acceptedEmailId: verified1.id,
  };
  await expectRejection(
    "invitation accepted exactly at expiry",
    () => db.clientInvitation.update({
      where: { id: boundaryInvitation.id },
      data: { ...boundaryAcceptance, acceptedAt: boundaryInvitation.expiresAt },
    }),
    checkFailure("ClientInvitation_state_timestamps_check"),
  );
  await expectRejection(
    "invitation accepted after expiry",
    () => db.clientInvitation.update({
      where: { id: boundaryInvitation.id },
      data: { ...boundaryAcceptance, acceptedAt: addMs(boundaryInvitation.expiresAt, 1_000) },
    }),
    checkFailure("ClientInvitation_state_timestamps_check"),
  );
  const acceptedBoundaryInvitation = await db.clientInvitation.update({
    where: { id: boundaryInvitation.id },
    data: { ...boundaryAcceptance, acceptedAt: addMs(boundaryInvitation.createdAt, 60_000) },
  });
  assert.equal(acceptedBoundaryInvitation.state, "ACCEPTED");

  const boundarySnapshot = await createFreshVerifiedEmail(client1.id, "expiry-boundary-challenge");
  const boundaryChallenge = await insertChallenge(challengeData(
    returningBinding(client1.id, boundarySnapshot),
    { createdAt: new Date(Date.now() - 10_000) },
  ));
  await expectRejection(
    "challenge consumed exactly at expiry",
    () => db.clientChallenge.update({
      where: { id: boundaryChallenge.id },
      data: { state: "CONSUMED", consumedAt: boundaryChallenge.expiresAt },
    }),
    checkFailure("ClientChallenge_state_timestamps_check"),
  );
  await expectRejection(
    "challenge consumed after expiry",
    () => db.clientChallenge.update({
      where: { id: boundaryChallenge.id },
      data: { state: "CONSUMED", consumedAt: addMs(boundaryChallenge.expiresAt, 1_000) },
    }),
    checkFailure("ClientChallenge_state_timestamps_check"),
  );
  const consumedBoundaryChallenge = await db.clientChallenge.update({
    where: { id: boundaryChallenge.id },
    data: {
      state: "CONSUMED",
      consumedAt: addMs(boundaryChallenge.createdAt, 60_000),
    },
  });
  assert.equal(consumedBoundaryChallenge.state, "CONSUMED");

  setStage("invitation lifecycle constraints");
  const lifecycleInvitationCustomer = await createCustomer(businessAId, "invitation-lifecycle");
  const lifecycleInvitation = await insertInvitation(invitationData(businessAId, lifecycleInvitationCustomer, {
    email: verified1.email,
    createdAt: new Date(Date.now() - 60_000),
  }));
  const lifecycleAcceptedAt = addMs(lifecycleInvitation.createdAt, 60_000);
  await expectRejection(
    "accepted invitation missing acceptedAt",
    () => db.clientInvitation.update({
      where: { id: lifecycleInvitation.id },
      data: {
        state: "ACCEPTED",
        acceptedByUserId: client1.id,
        acceptedEmailId: verified1.id,
      },
    }),
    checkFailure("ClientInvitation_state_timestamps_check"),
  );
  await expectRejection(
    "invitation accepted before creation",
    () => db.clientInvitation.update({
      where: { id: lifecycleInvitation.id },
      data: {
        state: "ACCEPTED",
        acceptedAt: addMs(lifecycleInvitation.createdAt, -1_000),
        acceptedByUserId: client1.id,
        acceptedEmailId: verified1.id,
      },
    }),
    checkFailure("ClientInvitation_state_timestamps_check"),
  );
  await expectRejection(
    "accepted invitation carrying cancelledAt",
    () => db.clientInvitation.update({
      where: { id: lifecycleInvitation.id },
      data: {
        state: "ACCEPTED",
        acceptedAt: lifecycleAcceptedAt,
        acceptedByUserId: client1.id,
        acceptedEmailId: verified1.id,
        cancelledAt: lifecycleAcceptedAt,
      },
    }),
    checkFailure("ClientInvitation_state_timestamps_check"),
  );
  await expectRejection(
    "cancelled invitation missing cancelledAt",
    () => db.clientInvitation.update({
      where: { id: lifecycleInvitation.id },
      data: { state: "CANCELLED" },
    }),
    checkFailure("ClientInvitation_state_timestamps_check"),
  );
  await expectRejection(
    "invitation cancelled before creation",
    () => db.clientInvitation.update({
      where: { id: lifecycleInvitation.id },
      data: {
        state: "CANCELLED",
        cancelledAt: addMs(lifecycleInvitation.createdAt, -1_000),
      },
    }),
    checkFailure("ClientInvitation_state_timestamps_check"),
  );
  await expectRejection(
    "pending invitation carrying cancelledAt",
    () => db.clientInvitation.update({
      where: { id: lifecycleInvitation.id },
      data: { cancelledAt: lifecycleAcceptedAt },
    }),
    checkFailure("ClientInvitation_state_timestamps_check"),
  );

  setStage("challenge lifecycle constraints");
  const lifecycleSnapshot = await createFreshVerifiedEmail(client1.id, "challenge-lifecycle");
  const lifecycleChallenge = await insertChallenge(challengeData(
    returningBinding(client1.id, lifecycleSnapshot),
    { createdAt: new Date(Date.now() - 60_000) },
  ));
  const lifecycleConsumedAt = addMs(lifecycleChallenge.createdAt, 60_000);
  await expectRejection(
    "consumed challenge missing consumedAt",
    () => db.clientChallenge.update({
      where: { id: lifecycleChallenge.id },
      data: { state: "CONSUMED" },
    }),
    checkFailure("ClientChallenge_state_timestamps_check"),
  );
  await expectRejection(
    "challenge consumed before creation",
    () => db.clientChallenge.update({
      where: { id: lifecycleChallenge.id },
      data: {
        state: "CONSUMED",
        consumedAt: addMs(lifecycleChallenge.createdAt, -1_000),
      },
    }),
    checkFailure("ClientChallenge_state_timestamps_check"),
  );
  await expectRejection(
    "consumed challenge carrying supersededAt",
    () => db.clientChallenge.update({
      where: { id: lifecycleChallenge.id },
      data: {
        state: "CONSUMED",
        consumedAt: lifecycleConsumedAt,
        supersededAt: lifecycleConsumedAt,
      },
    }),
    checkFailure("ClientChallenge_state_timestamps_check"),
  );
  await expectRejection(
    "superseded challenge missing supersededAt",
    () => db.clientChallenge.update({
      where: { id: lifecycleChallenge.id },
      data: { state: "SUPERSEDED" },
    }),
    checkFailure("ClientChallenge_state_timestamps_check"),
  );
  await expectRejection(
    "challenge superseded before creation",
    () => db.clientChallenge.update({
      where: { id: lifecycleChallenge.id },
      data: {
        state: "SUPERSEDED",
        supersededAt: addMs(lifecycleChallenge.createdAt, -1_000),
      },
    }),
    checkFailure("ClientChallenge_state_timestamps_check"),
  );
  await expectRejection(
    "pending challenge carrying consumedAt",
    () => db.clientChallenge.update({
      where: { id: lifecycleChallenge.id },
      data: { consumedAt: lifecycleConsumedAt },
    }),
    checkFailure("ClientChallenge_state_timestamps_check"),
  );

  setStage("relationship lifecycle constraints");
  const lifecycleRelationshipCustomer = await createCustomer(businessAId, "relationship-lifecycle");
  const lifecycleRelationshipInvitation = await createAcceptedInvitation({
    businessId: businessAId,
    customerId: lifecycleRelationshipCustomer,
    email: verified1.email,
    userId: client1.id,
    verifiedEmailId: verified1.id,
    createdAt: new Date(Date.now() - 120_000),
  });
  const lifecycleRelationship = await insertRelationship(relationshipData({
    businessId: businessAId,
    customerId: lifecycleRelationshipCustomer,
    userId: client1.id,
    invitationId: lifecycleRelationshipInvitation.id,
    verifiedEmailId: verified1.id,
    email: verified1.email,
  }, { createdAt: new Date(Date.now() - 60_000) }));
  await expectRejection(
    "active relationship carrying revokedAt",
    () => db.clientRelationship.update({
      where: { id: lifecycleRelationship.id },
      data: {
        state: "ACTIVE",
        revokedAt: addMs(lifecycleRelationship.authorizedAt, 60_000),
      },
    }),
    checkFailure("ClientRelationship_state_timestamps_check"),
  );
  await expectRejection(
    "relationship authorized before creation",
    () => db.clientRelationship.update({
      where: { id: lifecycleRelationship.id },
      data: { authorizedAt: addMs(lifecycleRelationship.createdAt, -1_000) },
    }),
    checkFailure("ClientRelationship_state_timestamps_check"),
  );
  await expectRejection(
    "revoked relationship missing revokedAt",
    () => db.clientRelationship.update({
      where: { id: lifecycleRelationship.id },
      data: { state: "REVOKED" },
    }),
    checkFailure("ClientRelationship_state_timestamps_check"),
  );
  await expectRejection(
    "relationship revoked before authorization",
    () => db.clientRelationship.update({
      where: { id: lifecycleRelationship.id },
      data: {
        state: "REVOKED",
        revokedAt: addMs(lifecycleRelationship.authorizedAt, -1_000),
      },
    }),
    checkFailure("ClientRelationship_state_timestamps_check"),
  );
  await expectRejection(
    "revoked relationship with authorization before creation",
    () => db.clientRelationship.update({
      where: { id: lifecycleRelationship.id },
      data: {
        state: "REVOKED",
        authorizedAt: addMs(lifecycleRelationship.createdAt, -1_000),
        revokedAt: addMs(lifecycleRelationship.authorizedAt, 60_000),
      },
    }),
    checkFailure("ClientRelationship_state_timestamps_check"),
  );

  setStage("invitation delivery states and evidence");
  for (const deliveryState of ["SENT", "FAILED", "UNCERTAIN"] as const) {
    const customer = await createCustomer(businessAId, `delivery-valid-${deliveryState.toLowerCase()}`);
    const createdAt = new Date(Date.now() - 10_000);
    const deliveryAttemptedAt = addMs(createdAt, 1_000);
    const smtpAcceptedAt = deliveryState === "SENT" ? addMs(deliveryAttemptedAt, 1_000) : null;
    const saved = await insertInvitation(invitationData(businessAId, customer, {
      createdAt,
      deliveryState,
      deliveryAttemptedAt,
      smtpAcceptedAt,
    }));
    assert.equal(saved.deliveryState, deliveryState);
    if (deliveryState === "SENT") assert.ok(saved.smtpAcceptedAt);
    else assert.equal(saved.smtpAcceptedAt, null);
  }
  const invalidDeliveryCustomer = await createCustomer(businessAId, "delivery-invalid");
  const invalidDeliveryCreatedAt = new Date(Date.now() - 60_000);
  const invalidDeliveryInvitation = await insertInvitation(invitationData(businessAId, invalidDeliveryCustomer, {
    createdAt: invalidDeliveryCreatedAt,
  }));
  const deliveryAttemptedAt = addMs(invalidDeliveryInvitation.createdAt, 1_000);
  const smtpAcceptedAt = addMs(deliveryAttemptedAt, 1_000);
  const invalidDeliveryCases: Array<[string, Prisma.ClientInvitationUpdateInput]> = [
    ["pending invitation with attempted timestamp", { deliveryAttemptedAt }],
    ["pending invitation with SMTP acceptance timestamp", { smtpAcceptedAt }],
    ["sent invitation missing delivery timestamps", { deliveryState: "SENT" }],
    ["sent invitation missing SMTP acceptance", { deliveryState: "SENT", deliveryAttemptedAt }],
    ["sent invitation attempted before creation", {
      deliveryState: "SENT",
      deliveryAttemptedAt: addMs(invalidDeliveryInvitation.createdAt, -1_000),
      smtpAcceptedAt,
    }],
    ["sent invitation accepted before attempt", {
      deliveryState: "SENT",
      deliveryAttemptedAt,
      smtpAcceptedAt: addMs(deliveryAttemptedAt, -1_000),
    }],
    ["failed invitation missing delivery attempt", { deliveryState: "FAILED" }],
    ["failed invitation with SMTP acceptance", {
      deliveryState: "FAILED",
      deliveryAttemptedAt,
      smtpAcceptedAt,
    }],
    ["failed invitation attempted before creation", {
      deliveryState: "FAILED",
      deliveryAttemptedAt: addMs(invalidDeliveryInvitation.createdAt, -1_000),
    }],
    ["uncertain invitation missing delivery attempt", { deliveryState: "UNCERTAIN" }],
    ["uncertain invitation with SMTP acceptance", {
      deliveryState: "UNCERTAIN",
      deliveryAttemptedAt,
      smtpAcceptedAt,
    }],
    ["uncertain invitation attempted before creation", {
      deliveryState: "UNCERTAIN",
      deliveryAttemptedAt: addMs(invalidDeliveryInvitation.createdAt, -1_000),
    }],
  ];
  for (const [label, data] of invalidDeliveryCases) {
    await expectRejection(
      label,
      () => db.clientInvitation.update({
        where: { id: invalidDeliveryInvitation.id },
        data,
      }),
      checkFailure("ClientInvitation_delivery_timestamps_check"),
    );
  }

  setStage("email normalization constraints");
  const uppercaseVerifiedEmail = uniqueEmail("uppercase-verified").toUpperCase();
  await expectRejection(
    "uppercase verified email",
    () => insertVerifiedEmail(verifiedEmailData(client1.id, uppercaseVerifiedEmail)),
    checkFailure("VerifiedEmail_email_normalized_check"),
  );
  const uppercaseInvitationCustomer = await createCustomer(businessAId, "uppercase-invitation");
  const uppercaseInvitation = invitationData(businessAId, uppercaseInvitationCustomer, {
    email: uniqueEmail("uppercase-invitation").toUpperCase(),
  });
  await expectRejection(
    "uppercase invitation email",
    () => insertInvitation(uppercaseInvitation),
    checkFailure("ClientInvitation_email_normalized_check"),
  );
  const uppercaseChallengeSnapshot = await createFreshVerifiedEmail(client1.id, "uppercase-challenge");
  const uppercaseChallenge = challengeData(returningBinding(client1.id, uppercaseChallengeSnapshot), {
    email: uppercaseChallengeSnapshot.email.toUpperCase(),
  });
  await expectRejection(
    "uppercase challenge email",
    () => insertChallenge(uppercaseChallenge),
    checkFailure("ClientChallenge_email_normalized_check"),
  );
  await expectRejection(
    "uppercase relationship email",
    () => db.clientRelationship.update({
      where: { id: lifecycleRelationship.id },
      data: { email: lifecycleRelationship.email.toUpperCase() },
    }),
    checkFailure("ClientRelationship_email_normalized_check"),
  );

  setStage("one pending invitation per customer");
  const pendingInvitationCustomer = await createCustomer(businessAId, "pending-invitation-limit");
  await insertInvitation(invitationData(businessAId, pendingInvitationCustomer));
  await expectRejection(
    "second pending invitation for one customer",
    () => insertInvitation(invitationData(businessAId, pendingInvitationCustomer)),
    uniqueFailure("ClientInvitation_one_pending_per_customer_key"),
  );

  setStage("one pending challenge per email");
  await expectRejection(
    "second pending challenge for one email",
    () => insertChallenge(challengeData(returningBinding(client1.id, verified1))),
    uniqueFailure("ClientChallenge_one_pending_per_email_key"),
  );

  setStage("one active relationship per customer");
  const activeUniqueCustomer = await createCustomer(businessAId, "active-relationship-limit");
  const activeUniqueInvitation1 = await createAcceptedInvitation({
    businessId: businessAId,
    customerId: activeUniqueCustomer,
    email: verified1.email,
    userId: client1.id,
    verifiedEmailId: verified1.id,
    createdAt: new Date(Date.now() - 180_000),
  });
  const activeUniqueRelationship1 = await insertRelationship(relationshipData({
    businessId: businessAId,
    customerId: activeUniqueCustomer,
    userId: client1.id,
    invitationId: activeUniqueInvitation1.id,
    verifiedEmailId: verified1.id,
    email: verified1.email,
  }, { createdAt: new Date(Date.now() - 120_000) }));
  const activeUniqueInvitation2 = await createAcceptedInvitation({
    businessId: businessAId,
    customerId: activeUniqueCustomer,
    email: verified1.email,
    userId: client1.id,
    verifiedEmailId: verified1.id,
    createdAt: new Date(Date.now() - 60_000),
  });
  await expectRejection(
    "second active relationship for one customer",
    () => insertRelationship(relationshipData({
      businessId: businessAId,
      customerId: activeUniqueCustomer,
      userId: client1.id,
      invitationId: activeUniqueInvitation2.id,
      verifiedEmailId: verified1.id,
      email: verified1.email,
    }, { createdAt: new Date(Date.now() - 30_000) })),
    uniqueFailure("ClientRelationship_one_active_per_customer_key"),
  );

  setStage("cross-business and cross-customer foreign keys");
  const crossBusinessInvitationCustomer = await createCustomer(businessAId, "cross-business-invitation");
  await expectRejection(
    "invitation customer from another business",
    () => insertInvitation(invitationData(businessBId, crossBusinessInvitationCustomer)),
    foreignKeyFailure("ClientInvitation_customerId_businessId_fkey"),
  );
  const crossCustomerInvitationCustomer = await createCustomer(businessAId, "cross-customer-invitation");
  const crossCustomerInvitation = await createAcceptedInvitation({
    businessId: businessAId,
    customerId: crossCustomerInvitationCustomer,
    email: verified1.email,
    userId: client1.id,
    verifiedEmailId: verified1.id,
    createdAt: new Date(Date.now() - 120_000),
  });
  const crossCustomerTarget = await createCustomer(businessAId, "cross-customer-target");
  await expectRejection(
    "relationship customer mismatch with accepted invitation",
    () => insertRelationship(relationshipData({
      businessId: businessAId,
      customerId: crossCustomerTarget,
      userId: client1.id,
      invitationId: crossCustomerInvitation.id,
      verifiedEmailId: verified1.id,
      email: verified1.email,
    })),
    foreignKeyFailure("ClientRelationship_invitationId_businessId_customerId_emai_fkey"),
  );
  const crossBusinessRelationshipInvitationCustomer = await createCustomer(
    businessAId,
    "cross-business-relationship-invitation",
  );
  const crossBusinessInvitation = await createAcceptedInvitation({
    businessId: businessAId,
    customerId: crossBusinessRelationshipInvitationCustomer,
    email: verified1.email,
    userId: client1.id,
    verifiedEmailId: verified1.id,
    createdAt: new Date(Date.now() - 120_000),
  });
  const crossBusinessTarget = await createCustomer(businessBId, "cross-business-target");
  await expectRejection(
    "relationship business mismatch with accepted invitation",
    () => insertRelationship(relationshipData({
      businessId: businessBId,
      customerId: crossBusinessTarget,
      userId: client1.id,
      invitationId: crossBusinessInvitation.id,
      verifiedEmailId: verified1.id,
      email: verified1.email,
    })),
    foreignKeyFailure("ClientRelationship_invitationId_businessId_customerId_emai_fkey"),
  );

  setStage("mismatched acceptor, verified identity and email references");
  const mismatchInvitationCustomer = await createCustomer(businessAId, "mismatch-acceptor");
  const mismatchInvitation = await insertInvitation(invitationData(businessAId, mismatchInvitationCustomer, {
    email: verified1.email,
    createdAt: new Date(Date.now() - 60_000),
  }));
  const mismatchAcceptedAt = addMs(mismatchInvitation.createdAt, 60_000);
  await expectRejection(
    "invitation acceptor does not own accepted verified email",
    () => db.clientInvitation.update({
      where: { id: mismatchInvitation.id },
      data: {
        state: "ACCEPTED",
        acceptedAt: mismatchAcceptedAt,
        acceptedByUserId: client2.id,
        acceptedEmailId: verified1.id,
      },
    }),
    foreignKeyFailure("ClientInvitation_acceptedEmailId_acceptedByUserId_email_fkey"),
  );
  await expectRejection(
    "invitation accepted verified email belongs to another identity",
    () => db.clientInvitation.update({
      where: { id: mismatchInvitation.id },
      data: {
        state: "ACCEPTED",
        acceptedAt: mismatchAcceptedAt,
        acceptedByUserId: client1.id,
        acceptedEmailId: verified2.id,
      },
    }),
    foreignKeyFailure("ClientInvitation_acceptedEmailId_acceptedByUserId_email_fkey"),
  );
  const mismatchInvitationEmailCustomer = await createCustomer(businessAId, "mismatch-invitation-email");
  const mismatchInvitationEmail = await insertInvitation(invitationData(
    businessAId,
    mismatchInvitationEmailCustomer,
    {
      email: uniqueEmail("mismatch-invite-email"),
      createdAt: new Date(Date.now() - 60_000),
    },
  ));
  await expectRejection(
    "invitation email does not match accepted verified email",
    () => db.clientInvitation.update({
      where: { id: mismatchInvitationEmail.id },
      data: {
        state: "ACCEPTED",
        acceptedAt: addMs(mismatchInvitationEmail.createdAt, 60_000),
        acceptedByUserId: client1.id,
        acceptedEmailId: verified1.id,
      },
    }),
    foreignKeyFailure("ClientInvitation_acceptedEmailId_acceptedByUserId_email_fkey"),
  );
  const mismatchRelationshipCustomer = await createCustomer(businessAId, "mismatch-relationship-verified");
  const mismatchAcceptedInvitation = await createAcceptedInvitation({
    businessId: businessAId,
    customerId: mismatchRelationshipCustomer,
    email: verified1.email,
    userId: client1.id,
    verifiedEmailId: verified1.id,
    createdAt: new Date(Date.now() - 120_000),
  });
  await expectRejection(
    "relationship verified email does not match identity and email",
    () => insertRelationship(relationshipData({
      businessId: businessAId,
      customerId: mismatchRelationshipCustomer,
      userId: client1.id,
      invitationId: mismatchAcceptedInvitation.id,
      verifiedEmailId: verified2.id,
      email: verified1.email,
    })),
    foreignKeyFailure("ClientRelationship_verifiedEmailId_userId_email_fkey"),
  );
  const mismatchChallengeSnapshot = await createFreshVerifiedEmail(client1.id, "challenge-verified-mismatch");
  await expectRejection(
    "returning-login challenge identity does not own verified email",
    () => insertChallenge(challengeData(
      returningBinding(client1.id, mismatchChallengeSnapshot),
      { userId: client2.id },
    )),
    foreignKeyFailure("ClientChallenge_verifiedEmailId_userId_email_fkey"),
  );
  const mismatchChallengeEmail = await createFreshVerifiedEmail(client1.id, "challenge-email-mismatch");
  await expectRejection(
    "returning-login challenge email does not match verified email",
    () => insertChallenge(challengeData(
      returningBinding(client1.id, mismatchChallengeEmail),
      { email: uniqueEmail("challenge-other-email") },
    )),
    foreignKeyFailure("ClientChallenge_verifiedEmailId_userId_email_fkey"),
  );
  await expectRejection(
    "invitation challenge email does not match invitation",
    () => insertChallenge(challengeData(
      invitationBinding(mismatchAcceptedInvitation),
      { email: uniqueEmail("challenge-invite-other") },
    )),
    foreignKeyFailure("ClientChallenge_invitationId_email_fkey"),
  );

  setStage("challenge purpose binding constraints");
  const purposeInvitationCustomer = await createCustomer(businessAId, "purpose-invitation");
  const purposeInvitation = await insertInvitation(invitationData(businessAId, purposeInvitationCustomer, {
    email: uniqueEmail("purpose-invitation"),
  }));
  const validInvitationChallenge = await insertChallenge(challengeData(invitationBinding(purposeInvitation)));
  assert.equal(validInvitationChallenge.purpose, "INVITATION");
  assert.equal(validInvitationChallenge.invitationId, purposeInvitation.id);
  assert.equal(validInvitationChallenge.verifiedEmailId, null);
  assert.equal(validInvitationChallenge.userId, null);
  await expectRejection(
    "invitation challenge missing invitationId",
    () => insertChallenge(challengeData(invitationBinding(purposeInvitation), {
      invitationId: null,
      email: uniqueEmail("purpose-missing-invitation"),
    })),
    checkFailure("ClientChallenge_purpose_binding_check"),
  );
  const purposeInvitationCustomer2 = await createCustomer(businessAId, "purpose-invitation-two");
  const purposeInvitation2 = await insertInvitation(invitationData(businessAId, purposeInvitationCustomer2, {
    email: uniqueEmail("purpose-invitation-two"),
  }));
  await expectRejection(
    "invitation challenge carrying a returning-login user",
    () => insertChallenge(challengeData(invitationBinding(purposeInvitation2), {
      userId: client1.id,
    })),
    checkFailure("ClientChallenge_purpose_binding_check"),
  );
  await expectRejection(
    "invitation challenge carrying a verified-email binding",
    () => insertChallenge(challengeData(invitationBinding(purposeInvitation2), {
      verifiedEmailId: verified1.id,
    })),
    checkFailure("ClientChallenge_purpose_binding_check"),
  );
  const returningPurposeSnapshot = await createFreshVerifiedEmail(client1.id, "purpose-returning");
  const purposeMatchingCustomer = await createCustomer(businessAId, "purpose-returning-invitation");
  const purposeMatchingInvitation = await insertInvitation(invitationData(businessAId, purposeMatchingCustomer, {
    email: returningPurposeSnapshot.email,
  }));
  await expectRejection(
    "returning-login challenge carrying an invitation",
    () => insertChallenge(challengeData(returningBinding(client1.id, returningPurposeSnapshot), {
      invitationId: purposeMatchingInvitation.id,
    })),
    checkFailure("ClientChallenge_purpose_binding_check"),
  );
  await expectRejection(
    "returning-login challenge missing verifiedEmailId",
    () => insertChallenge(challengeData(returningBinding(client1.id, returningPurposeSnapshot), {
      verifiedEmailId: null,
    })),
    checkFailure("ClientChallenge_purpose_binding_check"),
  );
  await expectRejection(
    "returning-login challenge missing userId",
    () => insertChallenge(challengeData(returningBinding(client1.id, returningPurposeSnapshot), {
      userId: null,
    })),
    checkFailure("ClientChallenge_purpose_binding_check"),
  );

  setStage("multiple independently authorized relationships");
  const sameBizCustomer1 = await createCustomer(businessAId, "multi-relationship-a1");
  const sameBizCustomer2 = await createCustomer(businessAId, "multi-relationship-a2");
  const otherBizCustomer = await createCustomer(businessBId, "multi-relationship-b1");
  const multiInvitationA1 = await createAcceptedInvitation({
    businessId: businessAId,
    customerId: sameBizCustomer1,
    email: verified1.email,
    userId: client1.id,
    verifiedEmailId: verified1.id,
  });
  const multiInvitationA2 = await createAcceptedInvitation({
    businessId: businessAId,
    customerId: sameBizCustomer2,
    email: verified1.email,
    userId: client1.id,
    verifiedEmailId: verified1.id,
  });
  const multiInvitationB1 = await createAcceptedInvitation({
    businessId: businessBId,
    customerId: otherBizCustomer,
    email: verified1.email,
    userId: client1.id,
    verifiedEmailId: verified1.id,
  });
  const multiRelationshipA1 = await insertRelationship(relationshipData({
    businessId: businessAId,
    customerId: sameBizCustomer1,
    userId: client1.id,
    invitationId: multiInvitationA1.id,
    verifiedEmailId: verified1.id,
    email: verified1.email,
  }));
  const multiRelationshipA2 = await insertRelationship(relationshipData({
    businessId: businessAId,
    customerId: sameBizCustomer2,
    userId: client1.id,
    invitationId: multiInvitationA2.id,
    verifiedEmailId: verified1.id,
    email: verified1.email,
  }));
  const multiRelationshipB1 = await insertRelationship(relationshipData({
    businessId: businessBId,
    customerId: otherBizCustomer,
    userId: client1.id,
    invitationId: multiInvitationB1.id,
    verifiedEmailId: verified1.id,
    email: verified1.email,
  }));
  const multiRelationships = await db.clientRelationship.findMany({
    where: {
      id: { in: [multiRelationshipA1.id, multiRelationshipA2.id, multiRelationshipB1.id] },
    },
  });
  assert.equal(multiRelationships.length, 3);
  assert.ok(multiRelationships.every((row) => row.userId === client1.id && row.state === "ACTIVE"));
  assert.deepEqual(
    new Set(multiRelationships.map((row) => row.businessId)),
    new Set([businessAId, businessBId]),
  );
  assert.equal(new Set(multiRelationships.map((row) => row.customerId)).size, 3);

  setStage("historical snapshots do not block user email updates");
  const mutableUser = await createUser("mutable-email-user");
  const mutableSnapshot = await createVerifiedEmail(mutableUser.id, mutableUser.email);
  const mutableChallenge = await insertChallenge(challengeData(
    returningBinding(mutableUser.id, mutableSnapshot),
  ));
  const updatedEmail = uniqueEmail("mutable-email-new");
  const updatedUser = await db.user.update({
    where: { id: mutableUser.id },
    data: { email: updatedEmail },
  });
  assert.equal(updatedUser.email, updatedEmail);
  const historicalSnapshot = await db.verifiedEmail.findUniqueOrThrow({
    where: { id: mutableSnapshot.id },
  });
  assert.equal(historicalSnapshot.email, mutableUser.email);
  assert.equal(historicalSnapshot.userId, mutableUser.id);
  assert.equal(mutableChallenge.email, mutableUser.email);
  assert.equal(mutableChallenge.userId, mutableUser.id);
  assert.equal(mutableChallenge.verifiedEmailId, mutableSnapshot.id);

  setStage("terms acceptance uniqueness");
  const termsUser = await createUser("terms-acceptance");
  await insertTerms(termsData(termsUser.id, "2026-01-01"));
  await expectRejection(
    "duplicate terms acceptance for one identity and version",
    () => insertTerms(termsData(termsUser.id, "2026-01-01")),
    uniqueFailure("ClientTermsAcceptance_userId_termsVersion_key"),
  );
  await insertTerms(termsData(termsUser.id, "2026-02-01"));
  const termsAccepted = await db.clientTermsAcceptance.findMany({
    where: { userId: termsUser.id },
  });
  assert.equal(termsAccepted.length, 2);
  assert.deepEqual(
    termsAccepted.map((row) => row.termsVersion).sort(),
    ["2026-01-01", "2026-02-01"],
  );

  setStage("cancelled, superseded and revoked history allows replacements");
  const replacementInvitationCustomer = await createCustomer(businessAId, "replacement-invitation");
  const cancelledInvitation = await insertInvitation(invitationData(businessAId, replacementInvitationCustomer, {
    createdAt: new Date(Date.now() - 60_000),
  }));
  const cancelledInvitationUpdated = await db.clientInvitation.update({
    where: { id: cancelledInvitation.id },
    data: {
      state: "CANCELLED",
      cancelledAt: addMs(cancelledInvitation.createdAt, 60_000),
    },
  });
  assert.equal(cancelledInvitationUpdated.state, "CANCELLED");
  assert.ok(cancelledInvitationUpdated.cancelledAt);
  const replacementInvitation = await insertInvitation(invitationData(
    businessAId,
    replacementInvitationCustomer,
  ));
  const preservedCancelledInvitation = await db.clientInvitation.findUniqueOrThrow({
    where: { id: cancelledInvitation.id },
  });
  assert.equal(preservedCancelledInvitation.state, "CANCELLED");
  assert.equal(replacementInvitation.state, "PENDING");

  const supersededSnapshot = await createFreshVerifiedEmail(client1.id, "superseded-challenge");
  const supersededChallenge = await insertChallenge(challengeData(
    returningBinding(client1.id, supersededSnapshot),
    { createdAt: new Date(Date.now() - 60_000) },
  ));
  const supersededUpdated = await db.clientChallenge.update({
    where: { id: supersededChallenge.id },
    data: {
      state: "SUPERSEDED",
      supersededAt: addMs(supersededChallenge.createdAt, 60_000),
    },
  });
  assert.equal(supersededUpdated.state, "SUPERSEDED");
  const replacementChallenge = await insertChallenge(challengeData(
    returningBinding(client1.id, supersededSnapshot),
  ));
  const preservedSupersededChallenge = await db.clientChallenge.findUniqueOrThrow({
    where: { id: supersededChallenge.id },
  });
  assert.equal(preservedSupersededChallenge.state, "SUPERSEDED");
  assert.equal(replacementChallenge.state, "PENDING");

  const revokedRelationshipUpdated = await db.clientRelationship.update({
    where: { id: activeUniqueRelationship1.id },
    data: {
      state: "REVOKED",
      revokedAt: addMs(activeUniqueRelationship1.authorizedAt, 1_000),
    },
  });
  assert.equal(revokedRelationshipUpdated.state, "REVOKED");
  const replacementRelationship = await insertRelationship(relationshipData({
    businessId: businessAId,
    customerId: activeUniqueCustomer,
    userId: client1.id,
    invitationId: activeUniqueInvitation2.id,
    verifiedEmailId: verified1.id,
    email: verified1.email,
  }));
  const preservedRevokedRelationship = await db.clientRelationship.findUniqueOrThrow({
    where: { id: activeUniqueRelationship1.id },
  });
  assert.equal(preservedRevokedRelationship.state, "REVOKED");
  assert.equal(replacementRelationship.state, "ACTIVE");

  setStage("restrictive foreign key protection");
  const fkEnrollmentUser = await createUser("fk-enrollment-user");
  await insertEnrollment(enrollmentData(fkEnrollmentUser.id));
  await expectRejection(
    "user referenced by tailor enrollment cannot be deleted",
    () => db.user.delete({ where: { id: fkEnrollmentUser.id } }),
    foreignKeyFailure("TailorEnrollment_userId_fkey"),
  );
  const fkVerifiedUser = await createUser("fk-verified-user");
  await createVerifiedEmail(fkVerifiedUser.id, fkVerifiedUser.email);
  await expectRejection(
    "user referenced by verified email cannot be deleted",
    () => db.user.delete({ where: { id: fkVerifiedUser.id } }),
    foreignKeyFailure("VerifiedEmail_userId_fkey"),
  );
  const fkTermsUser = await createUser("fk-terms-user");
  await insertTerms(termsData(fkTermsUser.id, "fk-terms-v1"));
  await expectRejection(
    "user referenced by client terms acceptance cannot be deleted",
    () => db.user.delete({ where: { id: fkTermsUser.id } }),
    foreignKeyFailure("ClientTermsAcceptance_userId_fkey"),
  );
  const fkCustomer = await createCustomer(businessAId, "fk-customer");
  await insertInvitation(invitationData(businessAId, fkCustomer));
  await expectRejection(
    "customer referenced by invitation cannot be deleted",
    () => db.customer.delete({ where: { id: fkCustomer } }),
    foreignKeyFailure("ClientInvitation_customerId_businessId_fkey"),
  );
  const fkAcceptedUser = await createUser("fk-accepted-email-user");
  const fkAcceptedVerified = await createVerifiedEmail(fkAcceptedUser.id, fkAcceptedUser.email);
  const fkAcceptedCustomer = await createCustomer(businessAId, "fk-accepted-email-customer");
  await createAcceptedInvitation({
    businessId: businessAId,
    customerId: fkAcceptedCustomer,
    email: fkAcceptedVerified.email,
    userId: fkAcceptedUser.id,
    verifiedEmailId: fkAcceptedVerified.id,
  });
  await expectRejection(
    "verified email referenced by accepted invitation cannot be deleted",
    () => db.verifiedEmail.delete({ where: { id: fkAcceptedVerified.id } }),
    foreignKeyFailure("ClientInvitation_acceptedEmailId_acceptedByUserId_email_fkey"),
  );
  await expectRejection(
    "user referenced by accepted invitation history cannot be deleted",
    () => db.user.delete({ where: { id: fkAcceptedUser.id } }),
    foreignKeyCodeFailure,
  );
  const fkChallengeUser = await createUser("fk-challenge-email-user");
  const fkChallengeVerified = await createVerifiedEmail(fkChallengeUser.id, fkChallengeUser.email);
  await insertChallenge(challengeData(returningBinding(fkChallengeUser.id, fkChallengeVerified)));
  await expectRejection(
    "verified email referenced by challenge cannot be deleted",
    () => db.verifiedEmail.delete({ where: { id: fkChallengeVerified.id } }),
    foreignKeyFailure("ClientChallenge_verifiedEmailId_userId_email_fkey"),
  );
  const fkChallengeCustomer = await createCustomer(businessAId, "fk-challenge-invitation-customer");
  const fkChallengeInvitation = await insertInvitation(invitationData(
    businessAId,
    fkChallengeCustomer,
    { email: uniqueEmail("fk-challenge-invitation") },
  ));
  await insertChallenge(challengeData(invitationBinding(fkChallengeInvitation)));
  await expectRejection(
    "invitation referenced by challenge cannot be deleted",
    () => db.clientInvitation.delete({ where: { id: fkChallengeInvitation.id } }),
    foreignKeyFailure("ClientChallenge_invitationId_email_fkey"),
  );
  const fkRelationshipCustomer = await createCustomer(businessAId, "fk-relationship-invitation-customer");
  const fkRelationshipInvitation = await createAcceptedInvitation({
    businessId: businessAId,
    customerId: fkRelationshipCustomer,
    email: verified1.email,
    userId: client1.id,
    verifiedEmailId: verified1.id,
  });
  await insertRelationship(relationshipData({
    businessId: businessAId,
    customerId: fkRelationshipCustomer,
    userId: client1.id,
    invitationId: fkRelationshipInvitation.id,
    verifiedEmailId: verified1.id,
    email: verified1.email,
  }));
  await expectRejection(
    "invitation referenced by relationship cannot be deleted",
    () => db.clientInvitation.delete({ where: { id: fkRelationshipInvitation.id } }),
    foreignKeyFailure("ClientRelationship_invitationId_businessId_customerId_emai_fkey"),
  );

  setStage("isolated migration SQL fixtures");
  await verifyMigrationSqlIsolated();
} catch (error) {
  failed = true;
  const detail = error instanceof SanitizedTestFailure
    ? error.message
    : sanitizedDiagnostic(testCase, error) + (error instanceof AssertionError
      ? " assertion=" + JSON.stringify(error.message.split(/\n+Caught error:/)[0])
      : "");
  console.error("Client access integration check failed: " + detail);
} finally {
  try {
    await db.$transaction([
      db.clientRelationship.deleteMany({ where: { id: { in: relationshipIds } } }),
      db.clientChallenge.deleteMany({ where: { id: { in: challengeIds } } }),
      db.clientInvitation.deleteMany({ where: { id: { in: invitationIds } } }),
      db.verifiedEmail.deleteMany({ where: { id: { in: verifiedEmailIds } } }),
      db.tailorEnrollment.deleteMany({ where: { id: { in: enrollmentIds } } }),
      db.clientTermsAcceptance.deleteMany({ where: { id: { in: termsIds } } }),
      db.session.deleteMany({ where: { id: { in: sessionIds } } }),
      db.customer.deleteMany({ where: { id: { in: customerIds } } }),
      db.business.deleteMany({ where: { id: { in: businessIds } } }),
      db.user.deleteMany({ where: { id: { in: userIds } } }),
    ]);
  } catch (error) {
    failed = true;
    console.error(
      "Client access fixture cleanup failed; review this test's synthetic fixtures. " +
      sanitizedDiagnostic("fixture cleanup", error),
    );
  }
  await db.$disconnect();
}
if (failed) process.exitCode = 1;
else console.log(
  "Guarded client-access integration passed: session capability, enrollment, expiry, lifecycle, delivery, normalization, partial uniques, composite foreign keys, historical updates, replacements, restrictive deletes and isolated migration SQL. Only synthetic fixtures were used.",
);
