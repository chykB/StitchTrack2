import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import {
  approvedAuthTarget,
  openApprovedAuthDatabase,
  type ApprovedAuthDatabase,
} from "../helpers/approved-auth-database.ts";
import type { VerifiedSessionInput } from "../../src/modules/auth/identity.ts";
import type { ClientChallengeAuthConfig } from "../../src/modules/auth/auth.ts";

const target = (() => {
  try {
    return approvedAuthTarget(process.argv.slice(2));
  } catch {
    console.error(
      "Client returning authentication database tests refused. Supply --allow-write --database APPROVED_NAME_test for the isolated local test database.",
    );
    process.exit(1);
  }
})();
const db: ApprovedAuthDatabase = await openApprovedAuthDatabase(target).catch(
  () => {
    console.error(
      "Client returning authentication test database identity or isolation could not be verified.",
    );
    process.exit(1);
  },
);

const { RequestError } = await import("../../src/lib/request.ts");
const {
  CLIENT_CHALLENGE_LIFETIME_MS,
  CLIENT_ISSUE_LIMIT_RULES,
  CLIENT_VERIFY_LIMIT_RULES,
} = await import("../../src/modules/client-auth/policy.ts");
const {
  issueReturningLoginChallenge,
  authenticateReturningClient,
} = await import("../../src/modules/client-auth/service.ts");
const { normalizeClientIpSubject } = await import(
  "../../src/modules/client-auth/rate-limit.ts"
);
const { requireClientContext, requireClientRelationship } = await import(
  "../../src/modules/client-auth/authorization.ts"
);
const { listClientRelationships } = await import(
  "../../src/modules/client-auth/relationships.ts"
);
const { CLIENT_TERMS_VERSION } = await import(
  "../../src/modules/client-auth/terms.ts"
);
const { createAuth } = await import("../../src/modules/auth/auth.ts");
const { prismaAdapter } = await import("better-auth/adapters/prisma");
const { SESSION_SECONDS } = await import("../../src/modules/auth/policy.ts");
const { requireClientCapability } = await import(
  "../../src/modules/auth/identity.ts"
);

const ORIGIN = "http://localhost:3000";
const secret = "client-auth-returning-integration-" + randomUUID();

const userIds = new Set<string>();
const businessIds = new Set<string>();
const customerIds = new Set<string>();
const emails = new Set<string>();
const trackedIps = new Set<string>();
let ipCounter = 0;

const addMs = (date: Date, delta: number) => new Date(date.getTime() + delta);
const hex64 = () => (randomUUID() + randomUUID()).replaceAll("-", "");

function uniqueEmail(label: string) {
  const email =
    `returning-${label}-${randomUUID()}@example.invalid`.toLowerCase();
  emails.add(email);
  return email;
}

function nextIp() {
  ipCounter += 1;
  const ip = `198.51.100.${ipCounter}`;
  trackedIps.add(normalizeClientIpSubject(ip));
  return ip;
}

function trackIp(ip: string | null | undefined) {
  trackedIps.add(normalizeClientIpSubject(ip));
  return ip;
}

function limitKey(scope: string, subject: string) {
  return (
    "email:" +
    createHmac("sha256", secret)
      .update(scope + ":" + subject.toLowerCase())
      .digest("hex")
  );
}

function rateLimitKeysForFixtures() {
  const keys = new Set<string>();
  for (const email of emails) {
    for (const rule of [
      ...CLIENT_ISSUE_LIMIT_RULES,
      ...CLIENT_VERIFY_LIMIT_RULES,
    ]) {
      if (rule.subject === "email") {
        keys.add(limitKey(rule.scope, `email:${email}`));
      }
    }
  }
  for (const ip of trackedIps) {
    for (const rule of [
      ...CLIENT_ISSUE_LIMIT_RULES,
      ...CLIENT_VERIFY_LIMIT_RULES,
    ]) {
      if (rule.subject === "ip") {
        keys.add(limitKey(rule.scope, `ip:${ip}`));
      }
    }
  }
  return [...keys];
}

async function createUser(
  label: string,
  email = uniqueEmail(label),
  emailVerified = true,
) {
  const id = randomUUID();
  await db.user.create({
    data: { id, name: `Synthetic ${label}`, email, emailVerified },
  });
  userIds.add(id);
  return { id, email };
}

async function createBusiness(ownerId: string, label: string) {
  const id = randomUUID();
  const name = `Synthetic ${label}`;
  await db.business.create({
    data: {
      id,
      name,
      contactEmail: uniqueEmail(`${label}-contact`),
      ownerId,
    },
  });
  businessIds.add(id);
  return { id, name };
}

async function createCustomer(
  businessId: string,
  label: string,
  email: string | null,
) {
  const id = randomUUID();
  const fullName = `Synthetic ${label}`;
  await db.customer.create({
    data: { id, businessId, fullName, email },
  });
  customerIds.add(id);
  return { id, email, fullName };
}

async function createVerifiedEmail(userId: string, email: string) {
  const id = randomUUID();
  await db.verifiedEmail.create({
    data: { id, userId, email, verifiedAt: new Date() },
  });
  return { id, email };
}

async function createAcceptedInvitation(args: {
  businessId: string;
  customerId: string;
  email: string;
  userId: string;
  verifiedEmailId: string;
}) {
  const id = randomUUID();
  const createdAt = new Date(Date.now() - 120_000);
  const acceptedAt = addMs(createdAt, 60_000);
  await db.clientInvitation.create({
    data: {
      id,
      businessId: args.businessId,
      customerId: args.customerId,
      email: args.email,
      tokenHash: hex64(),
      state: "ACCEPTED",
      deliveryState: "PENDING",
      createdAt,
      expiresAt: addMs(createdAt, 72 * 60 * 60 * 1000),
      acceptedAt,
      acceptedByUserId: args.userId,
      acceptedEmailId: args.verifiedEmailId,
    },
  });
  return { id };
}

async function createRelationship(args: {
  businessId: string;
  customerId: string;
  userId: string;
  invitationId: string;
  verifiedEmailId: string;
  email: string;
}) {
  const id = randomUUID();
  const timestamp = new Date();
  await db.clientRelationship.create({
    data: {
      id,
      businessId: args.businessId,
      customerId: args.customerId,
      userId: args.userId,
      invitationId: args.invitationId,
      verifiedEmailId: args.verifiedEmailId,
      email: args.email,
      state: "ACTIVE",
      authorizedAt: timestamp,
      createdAt: timestamp,
      updatedAt: timestamp,
    },
  });
  return { id, authorizedAt: timestamp };
}

async function createReturningIdentity(label: string) {
  const owner = await createUser(`${label}-owner`);
  const business = await createBusiness(owner.id, label);
  const email = uniqueEmail(`${label}-client`);
  const customer = await createCustomer(business.id, label, email);
  const client = await createUser(`${label}-client`, email);
  const verified = await createVerifiedEmail(client.id, email);
  const invitation = await createAcceptedInvitation({
    businessId: business.id,
    customerId: customer.id,
    email,
    userId: client.id,
    verifiedEmailId: verified.id,
  });
  const relationship = await createRelationship({
    businessId: business.id,
    customerId: customer.id,
    userId: client.id,
    invitationId: invitation.id,
    verifiedEmailId: verified.id,
    email,
  });
  return {
    owner,
    business,
    customer,
    client,
    verified,
    invitation,
    relationship,
    email,
  };
}

async function addRelationshipForExistingClient(args: {
  clientId: string;
  verifiedEmailId: string;
  email: string;
  label: string;
}) {
  const owner = await createUser(`${args.label}-owner`);
  const business = await createBusiness(owner.id, args.label);
  const customer = await createCustomer(business.id, args.label, args.email);
  const invitation = await createAcceptedInvitation({
    businessId: business.id,
    customerId: customer.id,
    email: args.email,
    userId: args.clientId,
    verifiedEmailId: args.verifiedEmailId,
  });
  const relationship = await createRelationship({
    businessId: business.id,
    customerId: customer.id,
    userId: args.clientId,
    invitationId: invitation.id,
    verifiedEmailId: args.verifiedEmailId,
    email: args.email,
  });
  return { business, customer, invitation, relationship };
}

async function issueReturningChallenge(
  email: string,
  now: number,
  otpNumber: number,
  ip: string,
) {
  const issued = await issueReturningLoginChallenge(
    db,
    { email },
    { secret, ip, now, otpSource: () => otpNumber },
  );
  assert.equal(issued.issued, true);
  if (!issued.issued) throw new Error("Returning challenge was not issued.");
  return issued;
}

function returningBody(email: string, challengeId: string, otp: string) {
  return { email, challengeId, otp };
}

function clientSessionInput(args: {
  userId: string;
  sessionId: string;
  expiresAt: Date;
}): VerifiedSessionInput {
  return {
    user: { id: args.userId, emailVerified: true },
    session: {
      id: args.sessionId,
      expiresAt: args.expiresAt,
      capability: "CLIENT",
    },
  } as VerifiedSessionInput;
}

async function expectRequestFailure(
  run: () => Promise<unknown>,
  statusCode: number,
  message: RegExp,
) {
  let caught: unknown;
  try {
    await run();
  } catch (error) {
    caught = error;
  }
  assert.ok(caught instanceof RequestError, "Expected a RequestError.");
  assert.equal(caught.status, statusCode);
  assert.match(caught.message, message);
  return caught;
}

function createTestAuth(clientChallenges: ClientChallengeAuthConfig) {
  return createAuth({
    database: prismaAdapter(db, {
      provider: "postgresql",
      transaction: true,
    }),
    enrollment: {
      has: async (userId) =>
        Boolean(
          await db.tailorEnrollment.findUnique({
            where: { userId },
            select: { id: true },
          }),
        ),
      ensure: async (userId) => {
        await db.tailorEnrollment.upsert({
          where: { userId },
          create: { userId },
          update: {},
        });
      },
    },
    env: { BETTER_AUTH_URL: ORIGIN, BETTER_AUTH_SECRET: secret },
    sendEmail: async () => {},
    schedule: () => {},
    clientChallenges,
  });
}

function authApi(auth: ReturnType<typeof createAuth>) {
  return auth.api as unknown as Record<
    string,
    (input: {
      body: unknown;
      headers?: Headers;
      returnHeaders?: boolean;
    }) => Promise<unknown>
  >;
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
      typeof shaped.body?.message === "string"
        ? shaped.body.message
        : shaped.message;
    assert.match(publicMessage, message);
    return shaped;
  }
}

let stage = "fixture setup";
let failed = false;

try {
  trackIp(null);
  trackIp("127.0.0.1");
  trackIp("::1");

  stage =
    "returning authentication creates one atomic CLIENT session without changing identity, relationship or Terms rows";
  const atomic = await createReturningIdentity("atomic");
  const atomicIssueNow = Date.now() + 5_000;
  const atomicIp = nextIp();
  const atomicIssued = await issueReturningChallenge(
    atomic.email,
    atomicIssueNow,
    2468,
    atomicIp,
  );
  assert.equal(
    atomicIssued.challenge.expiresAt.getTime(),
    atomicIssueNow + CLIENT_CHALLENGE_LIFETIME_MS,
  );
  assert.equal(atomicIssued.challenge.purpose, "RETURNING_LOGIN");
  assert.equal(atomicIssued.challenge.invitationId, null);
  assert.equal(atomicIssued.challenge.userId, atomic.client.id);
  assert.equal(atomicIssued.challenge.verifiedEmailId, atomic.verified.id);

  const authNow = atomicIssueNow + 1_000;
  const beforeUser = await db.user.findUniqueOrThrow({
    where: { id: atomic.client.id },
  });
  const beforeRelationship = await db.clientRelationship.findUniqueOrThrow({
    where: { id: atomic.relationship.id },
  });
  const atomicResult = await authenticateReturningClient(
    db,
    returningBody(
      atomic.email,
      atomicIssued.challenge.id,
      atomicIssued.otp,
    ),
    {
      secret,
      ip: `  ${atomicIp}  `,
      userAgent: "  Synthetic Returning Browser  ",
      now: authNow,
    },
  );
  assert.equal(atomicResult.authenticated, true);
  if (!atomicResult.authenticated) {
    throw new Error("Expected returning authentication.");
  }
  assert.equal(atomicResult.user.id, atomic.client.id);
  assert.equal(atomicResult.user.email, atomic.email);
  assert.equal(atomicResult.user.emailVerified, true);
  assert.equal(atomicResult.session.userId, atomic.client.id);
  assert.equal(atomicResult.session.capability, "CLIENT");
  assert.match(atomicResult.session.token, /^[0-9a-f]{64}$/);
  assert.notEqual(atomicResult.session.token, atomicIssued.otp);
  assert.equal(atomicResult.session.createdAt.getTime(), authNow);
  assert.equal(atomicResult.session.updatedAt.getTime(), authNow);
  assert.equal(
    atomicResult.session.expiresAt.getTime(),
    authNow + SESSION_SECONDS * 1000,
  );
  assert.equal(atomicResult.session.ipAddress, atomicIp);
  assert.equal(atomicResult.session.userAgent, "Synthetic Returning Browser");

  const afterUser = await db.user.findUniqueOrThrow({
    where: { id: atomic.client.id },
  });
  const afterRelationship = await db.clientRelationship.findUniqueOrThrow({
    where: { id: atomic.relationship.id },
  });
  assert.deepEqual(afterUser, beforeUser);
  assert.deepEqual(afterRelationship, beforeRelationship);
  assert.equal(
    await db.user.count({ where: { email: atomic.email } }),
    1,
  );
  assert.equal(
    await db.account.count({ where: { userId: atomic.client.id } }),
    0,
  );
  assert.equal(
    await db.tailorEnrollment.count({ where: { userId: atomic.client.id } }),
    0,
  );
  assert.equal(
    await db.verifiedEmail.count({ where: { userId: atomic.client.id } }),
    1,
  );
  assert.equal(
    await db.clientRelationship.count({ where: { userId: atomic.client.id } }),
    1,
  );
  assert.equal(
    await db.clientTermsAcceptance.count({
      where: { userId: atomic.client.id },
    }),
    0,
  );
  const atomicSessions = await db.session.findMany({
    where: { userId: atomic.client.id },
  });
  assert.equal(atomicSessions.length, 1);
  assert.equal(atomicSessions[0].id, atomicResult.session.id);
  assert.equal(atomicSessions[0].token, atomicResult.session.token);
  assert.equal(atomicSessions[0].capability, "CLIENT");
  assert.equal(atomicSessions[0].expiresAt.getTime(), atomicResult.session.expiresAt.getTime());
  const atomicChallenge = await db.clientChallenge.findUniqueOrThrow({
    where: { id: atomicIssued.challenge.id },
  });
  assert.equal(atomicChallenge.state, "CONSUMED");
  assert.equal(atomicChallenge.attempts, 0);
  assert.equal(atomicChallenge.consumedAt?.getTime(), authNow);
  assert.equal(atomicChallenge.supersededAt, null);
  assert.match(atomicChallenge.codeHash, /^[0-9a-f]{64}$/);
  assert.doesNotMatch(JSON.stringify(atomicChallenge), /002468|2468/);

  stage =
    "Terms boundary and relationship-scoped discovery authorize only active relationships of the verified client";
  const atomicSession = clientSessionInput({
    userId: atomic.client.id,
    sessionId: atomicResult.session.id,
    expiresAt: atomicResult.session.expiresAt,
  });
  await expectRequestFailure(
    () => requireClientContext(db, atomicSession),
    403,
    /Accept the current client terms to continue\./,
  );
  await expectRequestFailure(
    () => listClientRelationships(db, atomicSession),
    403,
    /Accept the current client terms to continue\./,
  );
  await expectRequestFailure(
    () =>
      requireClientRelationship(
        db,
        atomicSession,
        atomic.relationship.id,
      ),
    403,
    /Accept the current client terms to continue\./,
  );

  const second = await addRelationshipForExistingClient({
    clientId: atomic.client.id,
    verifiedEmailId: atomic.verified.id,
    email: atomic.email,
    label: "atomic-second",
  });
  const revokedCustomer = await createCustomer(
    atomic.business.id,
    "atomic-revoked",
    atomic.email,
  );
  const revokedInvitation = await createAcceptedInvitation({
    businessId: atomic.business.id,
    customerId: revokedCustomer.id,
    email: atomic.email,
    userId: atomic.client.id,
    verifiedEmailId: atomic.verified.id,
  });
  const revoked = await createRelationship({
    businessId: atomic.business.id,
    customerId: revokedCustomer.id,
    userId: atomic.client.id,
    invitationId: revokedInvitation.id,
    verifiedEmailId: atomic.verified.id,
    email: atomic.email,
  });
  await db.clientRelationship.update({
    where: { id: revoked.id },
    data: {
      state: "REVOKED",
      revokedAt: addMs(revoked.authorizedAt, 1_000),
    },
  });
  const foreign = await createReturningIdentity("atomic-foreign");

  const termsAcceptedAt = new Date(authNow + 1_000);
  await db.clientTermsAcceptance.create({
    data: {
      id: randomUUID(),
      userId: atomic.client.id,
      termsVersion: CLIENT_TERMS_VERSION,
      acceptedAt: termsAcceptedAt,
    },
  });
  const context = await requireClientContext(db, atomicSession);
  assert.deepEqual(context, {
    userId: atomic.client.id,
    email: atomic.email,
    verifiedEmailId: atomic.verified.id,
  });
  const activeRelationships = [atomic.relationship, second.relationship].sort(
    (a, b) => a.id.localeCompare(b.id),
  );
  const summaries = await listClientRelationships(db, atomicSession);
  assert.deepEqual(
    summaries,
    activeRelationships.map((row) => {
      const isPrimary = row.id === atomic.relationship.id;
      const business = isPrimary ? atomic.business : second.business;
      const customer = isPrimary ? atomic.customer : second.customer;
      return {
        relationshipId: row.id,
        businessId: business.id,
        businessName: business.name,
        customerId: customer.id,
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
  assert.equal(summaryIds.includes(revoked.id), false);
  assert.equal(summaryIds.includes(foreign.relationship.id), false);
  for (const row of activeRelationships) {
    const authorized = await requireClientRelationship(
      db,
      atomicSession,
      row.id,
    );
    assert.equal(authorized.userId, atomic.client.id);
    assert.equal(authorized.email, atomic.email);
    assert.equal(authorized.verifiedEmailId, atomic.verified.id);
    assert.equal(authorized.relationship.id, row.id);
  }
  for (const relationshipId of [
    revoked.id,
    foreign.relationship.id,
    randomUUID(),
    "bad relationship id",
    "",
  ]) {
    await expectRequestFailure(
      () => requireClientRelationship(db, atomicSession, relationshipId),
      404,
      /Relationship not found\./,
    );
  }

  stage =
    "unknown and ineligible identities are rejected without sessions or row writes while limits remain durable";
  const unknownEmail = uniqueEmail("unknown");
  const unknownIp = nextIp();
  const unknownNow = Date.now() + 10_000;
  assert.deepEqual(
    await authenticateReturningClient(
      db,
      returningBody(unknownEmail, randomUUID(), "001234"),
      { secret, ip: unknownIp, now: unknownNow },
    ),
    { authenticated: false, reason: "invalid" },
  );
  assert.equal(await db.user.count({ where: { email: unknownEmail } }), 0);
  assert.equal(
    await db.session.count({ where: { user: { email: unknownEmail } } }),
    0,
  );
  const unknownEmailLimit = await db.rateLimit.findUnique({
    where: {
      key: limitKey(
        "client-challenge-verify-email",
        `email:${unknownEmail}`,
      ),
    },
  });
  const unknownIpLimit = await db.rateLimit.findUnique({
    where: { key: limitKey("client-challenge-verify-ip", `ip:${unknownIp}`) },
  });
  assert.equal(unknownEmailLimit?.count, 1);
  assert.equal(unknownIpLimit?.count, 1);

  const unverified = await createReturningIdentity("unverified-after-issue");
  const unverifiedNow = Date.now() + 15_000;
  const unverifiedIssued = await issueReturningChallenge(
    unverified.email,
    unverifiedNow,
    2468,
    nextIp(),
  );
  await db.user.update({
    where: { id: unverified.client.id },
    data: { emailVerified: false },
  });
  assert.deepEqual(
    await authenticateReturningClient(
      db,
      returningBody(
        unverified.email,
        unverifiedIssued.challenge.id,
        unverifiedIssued.otp,
      ),
      { secret, ip: nextIp(), now: unverifiedNow + 1_000 },
    ),
    { authenticated: false, reason: "invalid" },
  );
  const unverifiedChallenge = await db.clientChallenge.findUniqueOrThrow({
    where: { id: unverifiedIssued.challenge.id },
  });
  assert.equal(unverifiedChallenge.state, "PENDING");
  assert.equal(unverifiedChallenge.attempts, 0);
  assert.equal(unverifiedChallenge.consumedAt, null);
  assert.equal(
    await db.session.count({ where: { userId: unverified.client.id } }),
    0,
  );
  assert.equal(
    await db.clientRelationship.count({
      where: { userId: unverified.client.id },
    }),
    1,
  );
  const unverifiedLimit = await db.rateLimit.findUnique({
    where: {
      key: limitKey(
        "client-challenge-verify-email",
        `email:${unverified.email}`,
      ),
    },
  });
  assert.equal(unverifiedLimit?.count, 1);

  const revokedAfterIssue = await createReturningIdentity("revoked-after-issue");
  const revokedIssueNow = Date.now() + 20_000;
  const revokedIssued = await issueReturningChallenge(
    revokedAfterIssue.email,
    revokedIssueNow,
    2468,
    nextIp(),
  );
  await db.clientRelationship.update({
    where: { id: revokedAfterIssue.relationship.id },
    data: {
      state: "REVOKED",
      revokedAt: addMs(revokedAfterIssue.relationship.authorizedAt, 1_000),
    },
  });
  assert.deepEqual(
    await authenticateReturningClient(
      db,
      returningBody(
        revokedAfterIssue.email,
        revokedIssued.challenge.id,
        revokedIssued.otp,
      ),
      { secret, ip: nextIp(), now: revokedIssueNow + 1_000 },
    ),
    { authenticated: false, reason: "invalid" },
  );
  const revokedChallengeAfterAuth = await db.clientChallenge.findUniqueOrThrow({
    where: { id: revokedIssued.challenge.id },
  });
  assert.equal(revokedChallengeAfterAuth.state, "PENDING");
  assert.equal(revokedChallengeAfterAuth.attempts, 0);
  assert.equal(revokedChallengeAfterAuth.consumedAt, null);
  assert.equal(
    await db.session.count({
      where: { userId: revokedAfterIssue.client.id },
    }),
    0,
  );

  stage =
    "three incorrect attempts block reuse and a superseding challenge recovers";
  const attempts = await createReturningIdentity("attempts");
  const attemptsIssueNow = Date.now() + 25_000;
  const attemptsIp = nextIp();
  const attemptsIssued = await issueReturningChallenge(
    attempts.email,
    attemptsIssueNow,
    2468,
    attemptsIp,
  );
  for (let attempt = 1; attempt <= 3; attempt++) {
    assert.deepEqual(
      await authenticateReturningClient(
        db,
        returningBody(
          attempts.email,
          attemptsIssued.challenge.id,
          "999999",
        ),
        {
          secret,
          ip: attemptsIp,
          now: attemptsIssueNow + attempt * 1_000,
        },
      ),
      { authenticated: false, reason: "invalid" },
    );
    const row = await db.clientChallenge.findUniqueOrThrow({
      where: { id: attemptsIssued.challenge.id },
    });
    assert.equal(row.state, "PENDING");
    assert.equal(row.attempts, attempt);
    assert.equal(row.consumedAt, null);
    assert.equal(
      await db.session.count({ where: { userId: attempts.client.id } }),
      0,
    );
  }
  assert.deepEqual(
    await authenticateReturningClient(
      db,
      returningBody(
        attempts.email,
        attemptsIssued.challenge.id,
        attemptsIssued.otp,
      ),
      {
        secret,
        ip: attemptsIp,
        now: attemptsIssueNow + 4_000,
      },
    ),
    { authenticated: false, reason: "invalid" },
  );
  const blocked = await db.clientChallenge.findUniqueOrThrow({
    where: { id: attemptsIssued.challenge.id },
  });
  assert.equal(blocked.state, "PENDING");
  assert.equal(blocked.attempts, 3);
  assert.equal(blocked.consumedAt, null);
  const attemptsEmailLimit = await db.rateLimit.findUnique({
    where: {
      key: limitKey(
        "client-challenge-verify-email",
        `email:${attempts.email}`,
      ),
    },
  });
  const attemptsIpLimit = await db.rateLimit.findUnique({
    where: {
      key: limitKey("client-challenge-verify-ip", `ip:${attemptsIp}`),
    },
  });
  assert.equal(attemptsEmailLimit?.count, 4);
  assert.equal(attemptsIpLimit?.count, 4);

  const replacement = await issueReturningChallenge(
    attempts.email,
    attemptsIssueNow + 62_000,
    1357,
    nextIp(),
  );
  const superseded = await db.clientChallenge.findUniqueOrThrow({
    where: { id: attemptsIssued.challenge.id },
  });
  assert.equal(superseded.state, "SUPERSEDED");
  assert.ok(superseded.supersededAt);
  assert.ok(
    superseded.supersededAt!.getTime() >= superseded.createdAt.getTime(),
  );
  assert.deepEqual(
    await authenticateReturningClient(
      db,
      returningBody(
        attempts.email,
        attemptsIssued.challenge.id,
        attemptsIssued.otp,
      ),
      {
        secret,
        ip: attemptsIp,
        now: attemptsIssueNow + 62_500,
      },
    ),
    { authenticated: false, reason: "invalid" },
  );
  const stillSuperseded = await db.clientChallenge.findUniqueOrThrow({
    where: { id: attemptsIssued.challenge.id },
  });
  assert.equal(stillSuperseded.state, "SUPERSEDED");
  assert.equal(stillSuperseded.attempts, 3);
  assert.equal(
    (await db.clientChallenge.findUniqueOrThrow({
      where: { id: replacement.challenge.id },
    })).state,
    "PENDING",
  );
  const attemptsRecovered = await authenticateReturningClient(
    db,
    returningBody(
      attempts.email,
      replacement.challenge.id,
      replacement.otp,
    ),
    {
      secret,
      ip: attemptsIp,
      now: attemptsIssueNow + 63_000,
    },
  );
  assert.equal(attemptsRecovered.authenticated, true);
  if (!attemptsRecovered.authenticated) {
    throw new Error("Expected superseding challenge recovery.");
  }
  const consumedReplacement = await db.clientChallenge.findUniqueOrThrow({
    where: { id: replacement.challenge.id },
  });
  assert.equal(consumedReplacement.state, "CONSUMED");
  assert.equal(consumedReplacement.attempts, 0);
  assert.equal(
    consumedReplacement.consumedAt?.getTime(),
    attemptsIssueNow + 63_000,
  );
  assert.equal(
    await db.session.count({ where: { userId: attempts.client.id } }),
    1,
  );
  const attemptsFinalLimit = await db.rateLimit.findUnique({
    where: {
      key: limitKey(
        "client-challenge-verify-email",
        `email:${attempts.email}`,
      ),
    },
  });
  assert.equal(attemptsFinalLimit?.count, 6);

  stage =
    "concurrent returning authentication consumes one challenge once and creates one CLIENT session";
  const concurrent = await createReturningIdentity("concurrent");
  const concurrentIssueNow = Date.now() + 45_000;
  const concurrentIp = nextIp();
  const concurrentIssued = await issueReturningChallenge(
    concurrent.email,
    concurrentIssueNow,
    2468,
    concurrentIp,
  );
  const concurrentBody = returningBody(
    concurrent.email,
    concurrentIssued.challenge.id,
    concurrentIssued.otp,
  );
  const concurrentOptions = {
    secret,
    ip: concurrentIp,
    now: concurrentIssueNow + 1_000,
  };
  const concurrentResults = await Promise.all([
    authenticateReturningClient(db, concurrentBody, concurrentOptions),
    authenticateReturningClient(db, concurrentBody, concurrentOptions),
  ]);
  const concurrentSuccesses = concurrentResults.filter(
    (result) => result.authenticated,
  );
  assert.equal(concurrentSuccesses.length, 1);
  assert.equal(
    concurrentResults.filter((result) => !result.authenticated).length,
    1,
  );
  assert.deepEqual(
    concurrentResults.find((result) => !result.authenticated),
    { authenticated: false, reason: "invalid" },
  );
  assert.equal(
    await db.session.count({ where: { userId: concurrent.client.id } }),
    1,
  );
  const concurrentChallenge = await db.clientChallenge.findUniqueOrThrow({
    where: { id: concurrentIssued.challenge.id },
  });
  assert.equal(concurrentChallenge.state, "CONSUMED");
  assert.equal(concurrentChallenge.attempts, 0);
  assert.equal(
    concurrentChallenge.consumedAt?.getTime(),
    concurrentIssueNow + 1_000,
  );
  const concurrentEmailLimit = await db.rateLimit.findUnique({
    where: {
      key: limitKey(
        "client-challenge-verify-email",
        `email:${concurrent.email}`,
      ),
    },
  });
  const concurrentIpLimit = await db.rateLimit.findUnique({
    where: {
      key: limitKey("client-challenge-verify-ip", `ip:${concurrentIp}`),
    },
  });
  assert.equal(concurrentEmailLimit?.count, 2);
  assert.equal(concurrentIpLimit?.count, 2);

  stage =
    "returning authentication cookie failure stays generic and fresh challenge recovery succeeds";
  let failureClock = 0;
  const failureAuth = createTestAuth({
    database: () => db,
    clock: () => failureClock,
    writeSessionCookie: async () => {
      throw new Error(
        "synthetic-returning-cookie-write-failure-private-detail-session-token",
      );
    },
  });
  const failureApi = authApi(failureAuth);
  const failureFixture = await createReturningIdentity("plugin-cookie");
  const failureIssueNow = Date.now() + 60_000;
  const failureIssued = await issueReturningChallenge(
    failureFixture.email,
    failureIssueNow,
    3579,
    nextIp(),
  );
  failureClock = failureIssueNow + 1_000;
  const failureBody = returningBody(
    failureFixture.email,
    failureIssued.challenge.id,
    failureIssued.otp,
  );
  const beforeFailureUser = await db.user.findUniqueOrThrow({
    where: { id: failureFixture.client.id },
  });
  const beforeFailureRelationship =
    await db.clientRelationship.findUniqueOrThrow({
      where: { id: failureFixture.relationship.id },
    });
  const failureError = await expectApiFailure(
    () =>
      failureApi.authenticateReturningClient({
        body: failureBody,
        headers: new Headers(),
      }),
    500,
    /Unable to complete this request/,
  );
  assert.doesNotMatch(
    JSON.stringify({
      message: failureError.message,
      body: failureError.body,
    }),
    /synthetic-returning-cookie-write-failure|private-detail|@example|003579|session_token/i,
  );
  const failureSessions = await db.session.findMany({
    where: { userId: failureFixture.client.id },
  });
  assert.equal(failureSessions.length, 1);
  assert.equal(failureSessions[0].capability, "CLIENT");
  assert.match(failureSessions[0].token, /^[0-9a-f]{64}$/);
  assert.equal(failureSessions[0].createdAt.getTime(), failureClock);
  assert.equal(
    failureSessions[0].expiresAt.getTime(),
    failureClock + SESSION_SECONDS * 1000,
  );
  if (failureSessions[0].ipAddress) trackIp(failureSessions[0].ipAddress);
  const failureChallenge = await db.clientChallenge.findUniqueOrThrow({
    where: { id: failureIssued.challenge.id },
  });
  assert.equal(failureChallenge.state, "CONSUMED");
  assert.equal(failureChallenge.attempts, 0);
  assert.equal(failureChallenge.consumedAt?.getTime(), failureClock);
  assert.deepEqual(
    await db.user.findUniqueOrThrow({
      where: { id: failureFixture.client.id },
    }),
    beforeFailureUser,
  );
  assert.deepEqual(
    await db.clientRelationship.findUniqueOrThrow({
      where: { id: failureFixture.relationship.id },
    }),
    beforeFailureRelationship,
  );
  assert.equal(
    await db.clientTermsAcceptance.count({
      where: { userId: failureFixture.client.id },
    }),
    0,
  );

  failureClock += 1_000;
  const retryError = await expectApiFailure(
    () =>
      failureApi.authenticateReturningClient({
        body: failureBody,
        headers: new Headers(),
      }),
    400,
    /Unable to sign in/,
  );
  assert.doesNotMatch(
    JSON.stringify({ message: retryError.message, body: retryError.body }),
    /@example|003579|session_token/i,
  );
  assert.equal(
    await db.session.count({ where: { userId: failureFixture.client.id } }),
    1,
  );
  assert.equal(
    await db.user.count({ where: { email: failureFixture.email } }),
    1,
  );
  assert.equal(
    await db.verifiedEmail.count({
      where: { userId: failureFixture.client.id },
    }),
    1,
  );
  assert.equal(
    await db.clientRelationship.count({
      where: { userId: failureFixture.client.id },
    }),
    1,
  );
  assert.equal(
    await db.clientTermsAcceptance.count({
      where: { userId: failureFixture.client.id },
    }),
    0,
  );

  const recoveryIssueNow = failureIssueNow + 62_000;
  const recoveryIssued = await issueReturningChallenge(
    failureFixture.email,
    recoveryIssueNow,
    4680,
    nextIp(),
  );
  failureClock = recoveryIssueNow + 1_000;
  const recoveryAuth = createTestAuth({
    database: () => db,
    clock: () => failureClock,
  });
  const recoveryApi = authApi(recoveryAuth);
  const recoveryResult = (await recoveryApi.authenticateReturningClient({
    body: returningBody(
      failureFixture.email,
      recoveryIssued.challenge.id,
      recoveryIssued.otp,
    ),
    headers: new Headers({
      "user-agent": "Synthetic Returning Integration Browser",
    }),
    returnHeaders: true,
  })) as { headers: Headers; response: unknown };
  assert.deepEqual(recoveryResult.response, { success: true });
  assert.match(
    recoveryResult.headers.get("cache-control") ?? "",
    /no-store/i,
  );
  assert.doesNotMatch(
    JSON.stringify(recoveryResult.response),
    /session|token|@example|004680|4680/i,
  );
  const recoveryCookieHeader = recoveryResult.headers
    .getSetCookie()
    .find((entry) => entry.startsWith("better-auth.session_token="));
  assert.ok(recoveryCookieHeader);
  assert.match(recoveryCookieHeader, /HttpOnly/i);
  assert.match(recoveryCookieHeader, /SameSite=Lax/i);
  assert.match(recoveryCookieHeader, /Path=\//i);
  assert.match(
    recoveryCookieHeader,
    new RegExp(`Max-Age=${SESSION_SECONDS}`, "i"),
  );
  assert.doesNotMatch(recoveryCookieHeader, /;\s*Secure/i);
  const recoveryCookie = recoveryCookieHeader!.split(";", 1)[0];
  const retrieved = await recoveryAuth.api.getSession({
    headers: new Headers({ cookie: recoveryCookie }),
  });
  assert.ok(retrieved);
  assert.equal(retrieved!.user.id, failureFixture.client.id);
  assert.equal(retrieved!.user.email, failureFixture.email);
  assert.equal(retrieved!.user.emailVerified, true);
  assert.equal(retrieved!.session.capability, "CLIENT");
  assert.equal(requireClientCapability(retrieved), failureFixture.client.id);
  assert.equal(
    retrieved!.session.expiresAt.getTime(),
    failureClock + SESSION_SECONDS * 1000,
  );
  assert.equal(
    await db.session.count({ where: { userId: failureFixture.client.id } }),
    2,
  );
  const recoveryChallenge = await db.clientChallenge.findUniqueOrThrow({
    where: { id: recoveryIssued.challenge.id },
  });
  assert.equal(recoveryChallenge.state, "CONSUMED");
  assert.equal(recoveryChallenge.attempts, 0);
  assert.equal(recoveryChallenge.consumedAt?.getTime(), failureClock);
  assert.equal(
    await db.clientTermsAcceptance.count({
      where: { userId: failureFixture.client.id },
    }),
    0,
  );
  assert.equal(
    await db.clientRelationship.count({
      where: { userId: failureFixture.client.id },
    }),
    1,
  );
  assert.equal(
    await db.user.count({ where: { email: failureFixture.email } }),
    1,
  );

  stage =
    "returning authentication rolls back challenge consumption on session failure while keeping verification limits durable and recovering on retry";
  const sessionFailureFixture = await createReturningIdentity("session-failure");
  const sessionFailureIssueNow = Date.now() + 130_000;
  const sessionFailureIp = nextIp();
  const sessionFailureIssued = await issueReturningChallenge(
    sessionFailureFixture.email,
    sessionFailureIssueNow,
    5793,
    sessionFailureIp,
  );
  const sessionFailureBody = returningBody(
    sessionFailureFixture.email,
    sessionFailureIssued.challenge.id,
    sessionFailureIssued.otp,
  );
  const beforeSessionFailureUser = await db.user.findUniqueOrThrow({
    where: { id: sessionFailureFixture.client.id },
  });
  const beforeSessionFailureRelationship =
    await db.clientRelationship.findUniqueOrThrow({
      where: { id: sessionFailureFixture.relationship.id },
    });
  let sessionCreateAttempts = 0;
  const injectedSessionFailure = new Error(
    "synthetic-session-create-failure-private-detail",
  );
  const failingTransactionDatabase = new Proxy(db, {
    get(target, property, receiver) {
      if (property === "$transaction") {
        return (run: (transaction: unknown) => Promise<unknown>) =>
          target.$transaction((transaction) =>
            run(
              new Proxy(transaction, {
                get(transactionTarget, transactionProperty, transactionReceiver) {
                  if (transactionProperty === "session") {
                    return {
                      create: async () => {
                        sessionCreateAttempts += 1;
                        throw injectedSessionFailure;
                      },
                    };
                  }
                  const value = Reflect.get(
                    transactionTarget,
                    transactionProperty,
                    transactionReceiver,
                  );
                  return typeof value === "function"
                    ? value.bind(transactionTarget)
                    : value;
                },
              }),
            ),
          );
      }
      const value = Reflect.get(target, property, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  await assert.rejects(
    () =>
      authenticateReturningClient(
        failingTransactionDatabase,
        sessionFailureBody,
        {
          secret,
          ip: sessionFailureIp,
          userAgent: "Synthetic Returning Session Failure",
          now: sessionFailureIssueNow + 1_000,
        },
      ),
    (error: unknown) =>
      error instanceof Error &&
      error.message === "synthetic-session-create-failure-private-detail",
  );
  assert.equal(sessionCreateAttempts, 1);
  const rolledBackChallenge = await db.clientChallenge.findUniqueOrThrow({
    where: { id: sessionFailureIssued.challenge.id },
  });
  assert.equal(rolledBackChallenge.state, "PENDING");
  assert.equal(rolledBackChallenge.attempts, 0);
  assert.equal(rolledBackChallenge.consumedAt, null);
  assert.equal(rolledBackChallenge.supersededAt, null);
  assert.equal(
    await db.session.count({
      where: { userId: sessionFailureFixture.client.id },
    }),
    0,
  );
  assert.equal(
    await db.user.count({ where: { email: sessionFailureFixture.email } }),
    1,
  );
  assert.deepEqual(
    await db.user.findUniqueOrThrow({
      where: { id: sessionFailureFixture.client.id },
    }),
    beforeSessionFailureUser,
  );
  assert.deepEqual(
    await db.clientRelationship.findUniqueOrThrow({
      where: { id: sessionFailureFixture.relationship.id },
    }),
    beforeSessionFailureRelationship,
  );
  assert.equal(
    await db.account.count({
      where: { userId: sessionFailureFixture.client.id },
    }),
    0,
  );
  assert.equal(
    await db.tailorEnrollment.count({
      where: { userId: sessionFailureFixture.client.id },
    }),
    0,
  );
  assert.equal(
    await db.verifiedEmail.count({
      where: { userId: sessionFailureFixture.client.id },
    }),
    1,
  );
  assert.equal(
    await db.clientTermsAcceptance.count({
      where: { userId: sessionFailureFixture.client.id },
    }),
    0,
  );
  const failedEmailLimit = await db.rateLimit.findUnique({
    where: {
      key: limitKey(
        "client-challenge-verify-email",
        `email:${sessionFailureFixture.email}`,
      ),
    },
  });
  const failedIpLimit = await db.rateLimit.findUnique({
    where: {
      key: limitKey("client-challenge-verify-ip", `ip:${sessionFailureIp}`),
    },
  });
  assert.equal(failedEmailLimit?.count, 1);
  assert.equal(failedIpLimit?.count, 1);

  const retryNow = sessionFailureIssueNow + 2_000;
  const sessionFailureRetry = await authenticateReturningClient(
    db,
    sessionFailureBody,
    {
      secret,
      ip: sessionFailureIp,
      userAgent: "Synthetic Returning Session Failure",
      now: retryNow,
    },
  );
  assert.equal(sessionFailureRetry.authenticated, true);
  if (!sessionFailureRetry.authenticated) {
    throw new Error("Expected returning authentication retry to succeed.");
  }
  assert.equal(sessionFailureRetry.user.id, sessionFailureFixture.client.id);
  assert.equal(sessionFailureRetry.session.userId, sessionFailureFixture.client.id);
  assert.equal(sessionFailureRetry.session.capability, "CLIENT");
  assert.equal(sessionFailureRetry.session.createdAt.getTime(), retryNow);
  assert.equal(
    sessionFailureRetry.session.expiresAt.getTime(),
    retryNow + SESSION_SECONDS * 1000,
  );
  const retrySessions = await db.session.findMany({
    where: { userId: sessionFailureFixture.client.id },
  });
  assert.equal(retrySessions.length, 1);
  assert.equal(retrySessions[0].id, sessionFailureRetry.session.id);
  assert.equal(retrySessions[0].capability, "CLIENT");
  const retryChallenge = await db.clientChallenge.findUniqueOrThrow({
    where: { id: sessionFailureIssued.challenge.id },
  });
  assert.equal(retryChallenge.state, "CONSUMED");
  assert.equal(retryChallenge.attempts, 0);
  assert.equal(retryChallenge.consumedAt?.getTime(), retryNow);
  const retriedEmailLimit = await db.rateLimit.findUnique({
    where: {
      key: limitKey(
        "client-challenge-verify-email",
        `email:${sessionFailureFixture.email}`,
      ),
    },
  });
  const retriedIpLimit = await db.rateLimit.findUnique({
    where: {
      key: limitKey("client-challenge-verify-ip", `ip:${sessionFailureIp}`),
    },
  });
  assert.equal(retriedEmailLimit?.count, 2);
  assert.equal(retriedIpLimit?.count, 2);
  assert.equal(
    await db.user.count({ where: { email: sessionFailureFixture.email } }),
    1,
  );
  assert.equal(
    await db.verifiedEmail.count({
      where: { userId: sessionFailureFixture.client.id },
    }),
    1,
  );
  assert.equal(
    await db.clientRelationship.count({
      where: { userId: sessionFailureFixture.client.id },
    }),
    1,
  );
  assert.equal(
    await db.clientTermsAcceptance.count({
      where: { userId: sessionFailureFixture.client.id },
    }),
    0,
  );
} catch (error) {
  failed = true;

  const details =
    error instanceof Error
      ? {
          name: error.name,
          code: "code" in error ? (error as { code?: unknown }).code : undefined,
          status:
            "status" in error
              ? (error as { status?: unknown }).status
              : undefined,
          location: error.stack?.match(
            /client-auth-returning\.test\.ts:\d+:\d+/,
          )?.[0],
        }
      : { name: "UnknownError" };

  console.error(
    "Client returning authentication integration check failed at: " + stage,
  );
  console.error("Failure details:", details);
} finally {
  try {
    const trackedUsers = await db.user.findMany({
      where: { email: { in: [...emails] } },
      select: { id: true },
    });
    for (const row of trackedUsers) userIds.add(row.id);
    const userIdList = [...userIds];
    const customerIdList = [...customerIds];
    const businessIdList = [...businessIds];
    const emailList = [...emails];
    const rateLimitKeys = rateLimitKeysForFixtures();
    await db.clientRelationship.deleteMany({
      where: {
        OR: [
          { userId: { in: userIdList } },
          { customerId: { in: customerIdList } },
        ],
      },
    });
    await db.clientChallenge.deleteMany({
      where: { email: { in: emailList } },
    });
    await db.clientInvitation.deleteMany({
      where: {
        OR: [
          { customerId: { in: customerIdList } },
          { businessId: { in: businessIdList } },
        ],
      },
    });
    await db.clientTermsAcceptance.deleteMany({
      where: { userId: { in: userIdList } },
    });
    await db.verifiedEmail.deleteMany({
      where: { userId: { in: userIdList } },
    });
    await db.tailorEnrollment.deleteMany({
      where: { userId: { in: userIdList } },
    });
    await db.account.deleteMany({
      where: { userId: { in: userIdList } },
    });
    await db.session.deleteMany({
      where: { userId: { in: userIdList } },
    });
    if (rateLimitKeys.length) {
      await db.rateLimit.deleteMany({
        where: { key: { in: rateLimitKeys } },
      });
    }
    await db.customer.deleteMany({
      where: { id: { in: customerIdList } },
    });
    await db.business.deleteMany({
      where: { id: { in: businessIdList } },
    });
    await db.user.deleteMany({ where: { id: { in: userIdList } } });
  } catch {
    failed = true;
    console.error(
      "Client returning authentication fixture cleanup failed; review this test's synthetic fixtures.",
    );
  }
  await db.$disconnect();
}

if (failed) process.exitCode = 1;
else {
  console.log(
    "Guarded client returning authentication integration passed: atomic CLIENT session creation without identity/relationship/Terms mutation, Terms-protected relationship authorization and discovery, durable limits for unknown/ineligible identities, three-attempt cap with superseding recovery, concurrent single-use consumption, generic cookie-failure recovery with Better Auth session retrieval, and session-creation-failure rollback with durable verification limits and retry recovery. Only synthetic fixtures were used.",
  );
}
