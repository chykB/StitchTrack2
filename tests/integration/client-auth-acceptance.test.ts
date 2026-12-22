import assert from "node:assert/strict";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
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
      "Client invitation acceptance database tests refused. Supply --allow-write --database APPROVED_NAME_test for the isolated local test database.",
    );
    process.exit(1);
  }
})();
const db = await openApprovedAuthDatabase(target).catch(() => {
  console.error(
    "Client invitation acceptance test database identity or isolation could not be verified.",
  );
  process.exit(1);
});

const { issueInvitation, cancelInvitation, reissueInvitation } = await import(
  "../../src/modules/invitation/service.ts"
);
const { updateCustomer } = await import("../../src/modules/customer/service.ts");
const { RequestError } = await import("../../src/lib/request.ts");
const {
  CLIENT_ISSUE_LIMIT_RULES,
  CLIENT_VERIFY_LIMIT_RULES,
} = await import("../../src/modules/client-auth/policy.ts");
const { CLIENT_TERMS_VERSION } = await import(
  "../../src/modules/client-auth/terms.ts"
);
const {
  issueInvitationChallenge,
  issueReturningLoginChallenge,
  acceptClientInvitation,
} = await import("../../src/modules/client-auth/service.ts");
const { normalizeClientIpSubject } = await import(
  "../../src/modules/client-auth/rate-limit.ts"
);
const { requireClientCapability, requireTailorCapability } = await import(
  "../../src/modules/auth/identity.ts"
);
const { createAuth } = await import("../../src/modules/auth/auth.ts");
const { prismaAdapter } = await import("better-auth/adapters/prisma");
const { SESSION_SECONDS } = await import("../../src/modules/auth/policy.ts");

const INVITATION_LIFETIME_MS = 72 * 60 * 60 * 1000;
const ORIGIN = "http://localhost:3000";
const secret = "client-auth-acceptance-integration-" + randomUUID();

const userIds = new Set<string>();
const businessIds = new Set<string>();
const customerIds = new Set<string>();
const emails = new Set<string>();
const trackedIps = new Set<string>();
let ipCounter = 0;

const identity = (userId: string): VerifiedSessionInput => ({
  user: { id: userId, emailVerified: true },
  session: { expiresAt: new Date(Date.now() + 60_000), capability: "TAILOR" },
});
const addMs = (date: Date, delta: number) => new Date(date.getTime() + delta);
const hex64 = () => (randomUUID() + randomUUID()).replaceAll("-", "");

function uniqueEmail(label: string) {
  const email =
    `acceptance-${label}-${randomUUID()}@example.invalid`.toLowerCase();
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
  await db.business.create({
    data: {
      id,
      name: `Synthetic ${label}`,
      contactEmail: uniqueEmail(`${label}-contact`),
      ownerId,
    },
  });
  businessIds.add(id);
  return { id, name: `Synthetic ${label}` };
}

async function createCustomer(
  businessId: string,
  label: string,
  email: string | null,
) {
  const id = randomUUID();
  await db.customer.create({
    data: {
      id,
      businessId,
      fullName: `Synthetic ${label}`,
      email,
    },
  });
  customerIds.add(id);
  return { id, email };
}

async function createVerifiedEmail(
  userId: string,
  email: string,
  verifiedAt = new Date(),
) {
  const id = randomUUID();
  await db.verifiedEmail.create({
    data: { id, userId, email, verifiedAt },
  });
  return { id, email, verifiedAt };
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
      expiresAt: addMs(createdAt, INVITATION_LIFETIME_MS),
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
  timestamp?: Date;
}) {
  const id = randomUUID();
  const timestamp = args.timestamp ?? new Date();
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

async function createInvitationFixture(label: string) {
  const owner = await createUser(`${label}-owner`);
  const business = await createBusiness(owner.id, label);
  const email = uniqueEmail(`${label}-client`);
  const customer = await createCustomer(business.id, label, email);
  const issued = await issueInvitation(db, identity(owner.id), customer.id);
  return {
    owner,
    business,
    customer,
    email,
    invitation: issued.invitation,
    token: issued.token,
  };
}

async function issueChallenge(
  fixture: { email: string; token: string },
  now: number,
  otpNumber: number,
) {
  const issued = await issueInvitationChallenge(
    db,
    { email: fixture.email, invitationToken: fixture.token },
    {
      secret,
      ip: nextIp(),
      now,
      otpSource: () => otpNumber,
    },
  );
  assert.equal(issued.issued, true);
  if (!issued.issued) throw new Error("Acceptance challenge was not issued.");
  return { challenge: issued.challenge, otp: issued.otp };
}

function acceptanceBody(args: {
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

function expectAccepted(
  result: Awaited<ReturnType<typeof acceptClientInvitation>>,
) {
  if (!result.accepted) {
    assert.fail(`Expected acceptance, received ${result.reason}.`);
  }
  return result;
}

async function waitForBlockedBackend() {
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    const rows = await db.$queryRaw<Array<{ waiting: number }>>`
      SELECT count(*)::int AS waiting
      FROM pg_stat_activity
      WHERE datname = current_database()
        AND pid <> pg_backend_pid()
        AND wait_event_type = 'Lock'`;
    if (Number(rows[0]?.waiting ?? 0) > 0) return;
    await new Promise<void>((resolve) => setTimeout(resolve, 20));
  }
  throw new Error("Timed out waiting for a synthetic lock wait.");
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

let second: ApprovedAuthDatabase | undefined;
let stage = "fixture setup";
let failed = false;

try {
  trackIp(null);
  trackIp("127.0.0.1");
  trackIp("::1");

  second = await openApprovedAuthDatabase(target);
  const other = second;

  stage = "new verified identity acceptance is atomic and single-use";
  const newFixture = await createInvitationFixture("new-identity");
  const newNow = Date.now() + 5_000;
  const newIssued = await issueChallenge(newFixture, newNow, 1234);
  const newIp = nextIp();
  const newAcceptedAt = newNow + 1_000;
  const newBody = acceptanceBody({
    token: newFixture.token,
    email: newFixture.email,
    challengeId: newIssued.challenge.id,
    otp: newIssued.otp,
  });
  const newResult = expectAccepted(
    await acceptClientInvitation(db, newBody, {
      secret,
      ip: `  ${newIp}  `,
      userAgent: "  Synthetic Integration Browser  ",
      now: newAcceptedAt,
    }),
  );
  assert.equal(newResult.user.email, newFixture.email);
  assert.equal(newResult.user.name, newFixture.email);
  assert.equal(newResult.user.emailVerified, true);
  assert.equal(newResult.user.image, null);
  assert.equal(newResult.user.createdAt.getTime(), newAcceptedAt);
  assert.equal(newResult.user.updatedAt.getTime(), newAcceptedAt);
  assert.equal(newResult.session.userId, newResult.user.id);
  assert.equal(newResult.session.capability, "CLIENT");
  assert.match(newResult.session.token, /^[0-9a-f]{64}$/);
  assert.notEqual(newResult.session.token, newIssued.otp);
  assert.equal(newResult.session.createdAt.getTime(), newAcceptedAt);
  assert.equal(newResult.session.updatedAt.getTime(), newAcceptedAt);
  assert.equal(
    newResult.session.expiresAt.getTime(),
    newAcceptedAt + SESSION_SECONDS * 1000,
  );
  assert.equal(newResult.session.ipAddress, newIp);
  assert.equal(newResult.session.userAgent, "Synthetic Integration Browser");

  const newUserRow = await db.user.findUniqueOrThrow({
    where: { id: newResult.user.id },
  });
  assert.equal(newUserRow.name, newFixture.email);
  assert.equal(newUserRow.email, newFixture.email);
  assert.equal(newUserRow.emailVerified, true);
  assert.equal(newUserRow.termsVersion, null);
  assert.equal(newUserRow.termsAcceptedAt, null);
  assert.equal(newUserRow.image, null);
  assert.equal(newUserRow.createdAt.getTime(), newAcceptedAt);
  assert.equal(newUserRow.updatedAt.getTime(), newAcceptedAt);
  assert.equal(
    await db.account.count({ where: { userId: newUserRow.id } }),
    0,
  );
  assert.equal(
    await db.tailorEnrollment.count({ where: { userId: newUserRow.id } }),
    0,
  );

  const newSessionRow = await db.session.findFirstOrThrow({
    where: { userId: newUserRow.id },
  });
  assert.equal(newSessionRow.id, newResult.session.id);
  assert.equal(newSessionRow.token, newResult.session.token);
  assert.equal(newSessionRow.capability, "CLIENT");
  assert.equal(newSessionRow.userId, newUserRow.id);
  assert.equal(newSessionRow.createdAt.getTime(), newAcceptedAt);
  assert.equal(newSessionRow.updatedAt.getTime(), newAcceptedAt);
  assert.equal(
    newSessionRow.expiresAt.getTime(),
    newAcceptedAt + SESSION_SECONDS * 1000,
  );
  assert.equal(newSessionRow.ipAddress, newIp);
  assert.equal(newSessionRow.userAgent, "Synthetic Integration Browser");

  const newVerifiedRows = await db.verifiedEmail.findMany({
    where: { userId: newUserRow.id, email: newFixture.email },
  });
  assert.equal(newVerifiedRows.length, 1);
  const newVerifiedRow = newVerifiedRows[0];
  assert.ok(newVerifiedRow.id);
  assert.equal(newVerifiedRow.userId, newUserRow.id);
  assert.equal(newVerifiedRow.email, newFixture.email);
  assert.equal(newVerifiedRow.verifiedAt.getTime(), newAcceptedAt);

  const newTermsRows = await db.clientTermsAcceptance.findMany({
    where: { userId: newUserRow.id },
  });
  assert.equal(newTermsRows.length, 1);
  assert.equal(newTermsRows[0].termsVersion, CLIENT_TERMS_VERSION);
  assert.equal(newTermsRows[0].acceptedAt.getTime(), newAcceptedAt);

  const newInvitationRow = await db.clientInvitation.findUniqueOrThrow({
    where: { id: newFixture.invitation.id },
  });
  assert.equal(newInvitationRow.state, "ACCEPTED");
  assert.equal(newInvitationRow.email, newFixture.email);
  assert.equal(newInvitationRow.acceptedAt?.getTime(), newAcceptedAt);
  assert.equal(newInvitationRow.acceptedByUserId, newUserRow.id);
  assert.equal(newInvitationRow.acceptedEmailId, newVerifiedRow.id);
  assert.equal(newInvitationRow.updatedAt.getTime(), newAcceptedAt);

  const newChallengeRow = await db.clientChallenge.findUniqueOrThrow({
    where: { id: newIssued.challenge.id },
  });
  assert.equal(newChallengeRow.state, "CONSUMED");
  assert.equal(newChallengeRow.attempts, 0);
  assert.equal(newChallengeRow.consumedAt?.getTime(), newAcceptedAt);

  const newRelationships = await db.clientRelationship.findMany({
    where: { userId: newUserRow.id },
  });
  assert.equal(newRelationships.length, 1);
  const newRelationship = newRelationships[0];
  assert.equal(newRelationship.businessId, newFixture.business.id);
  assert.equal(newRelationship.customerId, newFixture.customer.id);
  assert.equal(newRelationship.userId, newUserRow.id);
  assert.equal(newRelationship.invitationId, newFixture.invitation.id);
  assert.equal(newRelationship.verifiedEmailId, newVerifiedRow.id);
  assert.equal(newRelationship.email, newFixture.email);
  assert.equal(newRelationship.state, "ACTIVE");
  assert.equal(newRelationship.authorizedAt.getTime(), newAcceptedAt);
  assert.equal(newRelationship.revokedAt, null);
  assert.equal(newRelationship.createdAt.getTime(), newAcceptedAt);
  assert.equal(newRelationship.updatedAt.getTime(), newAcceptedAt);

  const newLimitRows = await db.rateLimit.findMany({
    where: { key: { in: rateLimitKeysForFixtures() } },
  });
  assert.ok(newLimitRows.length >= 1);
  for (const row of newLimitRows) {
    assert.equal(row.key.includes(newFixture.email), false);
    assert.equal(row.key.includes(newIp), false);
  }

  const replayCounts = {
    users: await db.user.count({ where: { email: newFixture.email } }),
    verified: await db.verifiedEmail.count({
      where: { userId: newUserRow.id },
    }),
    terms: await db.clientTermsAcceptance.count({
      where: { userId: newUserRow.id },
    }),
    relationships: await db.clientRelationship.count({
      where: { userId: newUserRow.id },
    }),
    sessions: await db.session.count({ where: { userId: newUserRow.id } }),
    invitationUpdatedAt: newInvitationRow.updatedAt.getTime(),
  };
  const newReplay = await acceptClientInvitation(db, newBody, {
    secret,
    ip: nextIp(),
    now: newAcceptedAt + 1_000,
  });
  assert.deepEqual(newReplay, { accepted: false, reason: "invalid" });
  assert.equal(
    await db.user.count({ where: { email: newFixture.email } }),
    replayCounts.users,
  );
  assert.equal(
    await db.verifiedEmail.count({ where: { userId: newUserRow.id } }),
    replayCounts.verified,
  );
  assert.equal(
    await db.clientTermsAcceptance.count({ where: { userId: newUserRow.id } }),
    replayCounts.terms,
  );
  assert.equal(
    await db.clientRelationship.count({ where: { userId: newUserRow.id } }),
    replayCounts.relationships,
  );
  assert.equal(
    await db.session.count({ where: { userId: newUserRow.id } }),
    replayCounts.sessions,
  );
  const replayedInvitation = await db.clientInvitation.findUniqueOrThrow({
    where: { id: newFixture.invitation.id },
  });
  assert.equal(replayedInvitation.state, "ACCEPTED");
  assert.equal(
    replayedInvitation.updatedAt.getTime(),
    replayCounts.invitationUpdatedAt,
  );
  const replayedChallenge = await db.clientChallenge.findUniqueOrThrow({
    where: { id: newIssued.challenge.id },
  });
  assert.equal(replayedChallenge.state, "CONSUMED");
  assert.equal(replayedChallenge.attempts, 0);

  stage =
    "existing verified identity reuse preserves credentials, enrollment, sessions and historical evidence";
  const reuseOwner = await createUser("reuse-owner");
  const reuseOwnerTwo = await createUser("reuse-owner-two");
  const reuseBusiness = await createBusiness(reuseOwner.id, "reuse-business");
  const reuseBusinessTwo = await createBusiness(
    reuseOwnerTwo.id,
    "reuse-business-two",
  );
  const reuseEmail = uniqueEmail("existing-client");
  const reuseOldTime = new Date(Date.now() - 400_000);
  const reuseUserId = randomUUID();
  userIds.add(reuseUserId);
  await db.user.create({
    data: {
      id: reuseUserId,
      name: "Existing Synthetic Client",
      email: reuseEmail,
      emailVerified: true,
      termsVersion: "demo-2026-11-27",
      termsAcceptedAt: reuseOldTime,
      image: "synthetic-existing-image",
      createdAt: addMs(reuseOldTime, -100_000),
      updatedAt: reuseOldTime,
    },
  });
  const reuseAccountId = randomUUID();
  await db.account.create({
    data: {
      id: reuseAccountId,
      accountId: "credential-" + reuseUserId,
      providerId: "credential",
      userId: reuseUserId,
      password: "synthetic-existing-password-hash",
    },
  });
  await db.tailorEnrollment.create({ data: { userId: reuseUserId } });
  const reuseExistingSessionId = randomUUID();
  await db.session.create({
    data: {
      id: reuseExistingSessionId,
      token: randomBytes(32).toString("hex"),
      userId: reuseUserId,
      capability: "TAILOR",
      expiresAt: new Date(Date.now() + 60 * 60 * 1000),
      createdAt: reuseOldTime,
      updatedAt: reuseOldTime,
    },
  });
  const reuseVerified = await createVerifiedEmail(
    reuseUserId,
    reuseEmail,
    addMs(reuseOldTime, -50_000),
  );
  const reuseOldTermsId = randomUUID();
  await db.clientTermsAcceptance.create({
    data: {
      id: reuseOldTermsId,
      userId: reuseUserId,
      termsVersion: "client-demo-2026-12-13",
      acceptedAt: addMs(reuseOldTime, -40_000),
    },
  });
  const reuseExistingCustomer = await createCustomer(
    reuseBusiness.id,
    "existing-relationship",
    reuseEmail,
  );
  const reuseExistingInvitation = await createAcceptedInvitation({
    businessId: reuseBusiness.id,
    customerId: reuseExistingCustomer.id,
    email: reuseEmail,
    userId: reuseUserId,
    verifiedEmailId: reuseVerified.id,
  });
  const reuseExistingRelationship = await createRelationship({
    businessId: reuseBusiness.id,
    customerId: reuseExistingCustomer.id,
    userId: reuseUserId,
    invitationId: reuseExistingInvitation.id,
    verifiedEmailId: reuseVerified.id,
    email: reuseEmail,
    timestamp: addMs(reuseOldTime, -30_000),
  });
  const reuseSnapshot = {
    user: await db.user.findUniqueOrThrow({ where: { id: reuseUserId } }),
    account: await db.account.findUniqueOrThrow({
      where: { id: reuseAccountId },
    }),
    enrollment: await db.tailorEnrollment.findUniqueOrThrow({
      where: { userId: reuseUserId },
    }),
    session: await db.session.findUniqueOrThrow({
      where: { id: reuseExistingSessionId },
    }),
    verified: await db.verifiedEmail.findUniqueOrThrow({
      where: { id: reuseVerified.id },
    }),
    oldTerms: await db.clientTermsAcceptance.findUniqueOrThrow({
      where: { id: reuseOldTermsId },
    }),
    invitation: await db.clientInvitation.findUniqueOrThrow({
      where: { id: reuseExistingInvitation.id },
    }),
    relationship: await db.clientRelationship.findUniqueOrThrow({
      where: { id: reuseExistingRelationship.id },
    }),
  };

  const reuseCustomerOne = await createCustomer(
    reuseBusiness.id,
    "new-customer-one",
    reuseEmail,
  );
  const reuseInvitationOne = await issueInvitation(
    db,
    identity(reuseOwner.id),
    reuseCustomerOne.id,
  );
  const reuseCustomerTwo = await createCustomer(
    reuseBusiness.id,
    "new-customer-two",
    reuseEmail,
  );
  const reuseInvitationTwo = await issueInvitation(
    db,
    identity(reuseOwner.id),
    reuseCustomerTwo.id,
  );
  const reuseCustomerThree = await createCustomer(
    reuseBusinessTwo.id,
    "new-customer-three",
    reuseEmail,
  );
  const reuseInvitationThree = await issueInvitation(
    db,
    identity(reuseOwnerTwo.id),
    reuseCustomerThree.id,
  );

  const reuseBase = Date.now() + 5_000;
  const reuseIssuedOne = await issueChallenge(
    { email: reuseEmail, token: reuseInvitationOne.token },
    reuseBase,
    1111,
  );
  const reuseAcceptOneAt = reuseBase + 1_000;
  const reuseAcceptedOne = expectAccepted(
    await acceptClientInvitation(
      db,
      acceptanceBody({
        token: reuseInvitationOne.token,
        email: reuseEmail,
        challengeId: reuseIssuedOne.challenge.id,
        otp: reuseIssuedOne.otp,
      }),
      { secret, ip: nextIp(), now: reuseAcceptOneAt },
    ),
  );
  assert.equal(reuseAcceptedOne.user.id, reuseUserId);

  const reuseIssuedTwo = await issueChallenge(
    { email: reuseEmail, token: reuseInvitationTwo.token },
    reuseBase + 61_000,
    2222,
  );
  const reuseAcceptTwoAt = reuseBase + 62_000;
  const reuseAcceptedTwo = expectAccepted(
    await acceptClientInvitation(
      db,
      acceptanceBody({
        token: reuseInvitationTwo.token,
        email: reuseEmail,
        challengeId: reuseIssuedTwo.challenge.id,
        otp: reuseIssuedTwo.otp,
      }),
      { secret, ip: nextIp(), now: reuseAcceptTwoAt },
    ),
  );
  assert.equal(reuseAcceptedTwo.user.id, reuseUserId);

  const reuseIssuedThree = await issueChallenge(
    { email: reuseEmail, token: reuseInvitationThree.token },
    reuseBase + 122_000,
    3333,
  );
  const reuseAcceptThreeAt = reuseBase + 123_000;
  const reuseAcceptedThree = expectAccepted(
    await acceptClientInvitation(
      db,
      acceptanceBody({
        token: reuseInvitationThree.token,
        email: reuseEmail,
        challengeId: reuseIssuedThree.challenge.id,
        otp: reuseIssuedThree.otp,
      }),
      { secret, ip: nextIp(), now: reuseAcceptThreeAt },
    ),
  );
  assert.equal(reuseAcceptedThree.user.id, reuseUserId);

  for (const accepted of [
    reuseAcceptedOne,
    reuseAcceptedTwo,
    reuseAcceptedThree,
  ]) {
    assert.equal(accepted.user.id, reuseUserId);
    assert.equal(accepted.user.name, reuseSnapshot.user.name);
    assert.equal(accepted.session.userId, reuseUserId);
    assert.equal(accepted.session.capability, "CLIENT");
  }
  assert.deepEqual(
    await db.user.findUniqueOrThrow({ where: { id: reuseUserId } }),
    reuseSnapshot.user,
  );
  assert.deepEqual(
    await db.account.findUniqueOrThrow({ where: { id: reuseAccountId } }),
    reuseSnapshot.account,
  );
  assert.deepEqual(
    await db.tailorEnrollment.findUniqueOrThrow({
      where: { userId: reuseUserId },
    }),
    reuseSnapshot.enrollment,
  );
  assert.deepEqual(
    await db.session.findUniqueOrThrow({
      where: { id: reuseExistingSessionId },
    }),
    reuseSnapshot.session,
  );
  assert.deepEqual(
    await db.verifiedEmail.findUniqueOrThrow({
      where: { id: reuseVerified.id },
    }),
    reuseSnapshot.verified,
  );
  assert.deepEqual(
    await db.clientTermsAcceptance.findUniqueOrThrow({
      where: { id: reuseOldTermsId },
    }),
    reuseSnapshot.oldTerms,
  );
  assert.deepEqual(
    await db.clientInvitation.findUniqueOrThrow({
      where: { id: reuseExistingInvitation.id },
    }),
    reuseSnapshot.invitation,
  );
  assert.deepEqual(
    await db.clientRelationship.findUniqueOrThrow({
      where: { id: reuseExistingRelationship.id },
    }),
    reuseSnapshot.relationship,
  );
  assert.equal(await db.user.count({ where: { email: reuseEmail } }), 1);
  assert.equal(
    await db.verifiedEmail.count({
      where: { userId: reuseUserId, email: reuseEmail },
    }),
    1,
  );

  const reuseTermsRows = await db.clientTermsAcceptance.findMany({
    where: { userId: reuseUserId },
  });
  assert.equal(reuseTermsRows.length, 2);
  const reuseCurrentTerms = reuseTermsRows.find(
    (row) => row.termsVersion === CLIENT_TERMS_VERSION,
  );
  assert.ok(reuseCurrentTerms);
  assert.equal(reuseCurrentTerms!.acceptedAt.getTime(), reuseAcceptOneAt);

  const reuseRelationships = await db.clientRelationship.findMany({
    where: { userId: reuseUserId },
  });
  assert.equal(reuseRelationships.length, 4);
  assert.equal(
    reuseRelationships.filter((row) => row.state === "ACTIVE").length,
    4,
  );
  assert.equal(
    new Set(reuseRelationships.map((row) => row.invitationId)).size,
    4,
  );
  const reuseNewRelationships = reuseRelationships.filter(
    (row) => row.id !== reuseExistingRelationship.id,
  );
  assert.equal(reuseNewRelationships.length, 3);
  assert.equal(
    reuseNewRelationships.filter((row) => row.businessId === reuseBusiness.id)
      .length,
    2,
  );
  assert.equal(
    reuseNewRelationships.filter(
      (row) => row.businessId === reuseBusinessTwo.id,
    ).length,
    1,
  );
  for (const relationship of reuseNewRelationships) {
    assert.equal(relationship.userId, reuseUserId);
    assert.equal(relationship.verifiedEmailId, reuseVerified.id);
    assert.equal(relationship.email, reuseEmail);
  }
  assert.equal(
    await db.clientInvitation.findUniqueOrThrow({
      where: { id: reuseInvitationOne.invitation.id },
    }).then((row) => row.acceptedAt?.getTime()),
    reuseAcceptOneAt,
  );
  assert.equal(
    await db.clientInvitation.findUniqueOrThrow({
      where: { id: reuseInvitationTwo.invitation.id },
    }).then((row) => row.acceptedAt?.getTime()),
    reuseAcceptTwoAt,
  );
  assert.equal(
    await db.clientInvitation.findUniqueOrThrow({
      where: { id: reuseInvitationThree.invitation.id },
    }).then((row) => row.acceptedAt?.getTime()),
    reuseAcceptThreeAt,
  );

  const reuseClientSessions = await db.session.findMany({
    where: { userId: reuseUserId, capability: "CLIENT" },
  });
  assert.equal(reuseClientSessions.length, 3);
  assert.equal(new Set(reuseClientSessions.map((row) => row.token)).size, 3);
  for (const session of reuseClientSessions) {
    assert.match(session.token, /^[0-9a-f]{64}$/);
    assert.equal(
      session.expiresAt.getTime() - session.createdAt.getTime(),
      SESSION_SECONDS * 1000,
    );
  }

  stage =
    "existing unverified identity is rejected without promotion or partial writes";
  const unverifiedFixture = await createInvitationFixture(
    "unverified-identity",
  );
  const unverifiedEmail = unverifiedFixture.email;
  const unverifiedUserId = randomUUID();
  userIds.add(unverifiedUserId);
  await db.user.create({
    data: {
      id: unverifiedUserId,
      name: "Existing Unverified Synthetic",
      email: unverifiedEmail,
      emailVerified: false,
      createdAt: new Date(Date.now() - 60_000),
      updatedAt: new Date(Date.now() - 30_000),
    },
  });
  const unverifiedBefore = await db.user.findUniqueOrThrow({
    where: { id: unverifiedUserId },
  });
  const unverifiedNow = Date.now() + 5_000;
  const unverifiedIssued = await issueChallenge(
    unverifiedFixture,
    unverifiedNow,
    2345,
  );
  const unverifiedResult = await acceptClientInvitation(
    db,
    acceptanceBody({
      token: unverifiedFixture.token,
      email: unverifiedEmail,
      challengeId: unverifiedIssued.challenge.id,
      otp: unverifiedIssued.otp,
    }),
    { secret, ip: nextIp(), now: unverifiedNow + 1_000 },
  );
  assert.deepEqual(unverifiedResult, {
    accepted: false,
    reason: "unverified_identity",
  });
  assert.deepEqual(
    await db.user.findUniqueOrThrow({ where: { id: unverifiedUserId } }),
    unverifiedBefore,
  );
  assert.equal(await db.user.count({ where: { email: unverifiedEmail } }), 1);
  assert.equal(
    await db.verifiedEmail.count({ where: { userId: unverifiedUserId } }),
    0,
  );
  assert.equal(
    await db.clientTermsAcceptance.count({ where: { userId: unverifiedUserId } }),
    0,
  );
  assert.equal(
    await db.clientRelationship.count({ where: { userId: unverifiedUserId } }),
    0,
  );
  assert.equal(
    await db.session.count({ where: { userId: unverifiedUserId } }),
    0,
  );
  const unverifiedInvitationRow = await db.clientInvitation.findUniqueOrThrow({
    where: { id: unverifiedFixture.invitation.id },
  });
  assert.equal(unverifiedInvitationRow.state, "PENDING");
  assert.equal(unverifiedInvitationRow.acceptedAt, null);
  assert.equal(unverifiedInvitationRow.acceptedByUserId, null);
  assert.equal(unverifiedInvitationRow.acceptedEmailId, null);
  const unverifiedChallengeRow = await db.clientChallenge.findUniqueOrThrow({
    where: { id: unverifiedIssued.challenge.id },
  });
  assert.equal(unverifiedChallengeRow.state, "PENDING");
  assert.equal(unverifiedChallengeRow.attempts, 0);
  assert.equal(unverifiedChallengeRow.consumedAt, null);
  const unverifiedVerifyKeys = CLIENT_VERIFY_LIMIT_RULES.filter(
    (rule) => rule.subject === "email",
  ).map((rule) => limitKey(rule.scope, `email:${unverifiedEmail}`));
  assert.equal(
    await db.rateLimit.count({
      where: { key: { in: unverifiedVerifyKeys } },
    }),
    unverifiedVerifyKeys.length,
  );
  for (const key of unverifiedVerifyKeys) {
    const limitRow = await db.rateLimit.findUniqueOrThrow({ where: { key } });
    assert.equal(limitRow.count, 1);
  }

  stage =
    "concurrent acceptance of one challenge creates one identity, relationship and session";
  const singleUseFixture = await createInvitationFixture(
    "concurrent-single-use",
  );
  const singleUseBase = Date.now() + 5_000;
  const singleUseIssued = await issueChallenge(
    singleUseFixture,
    singleUseBase,
    3456,
  );
  const singleUseBody = acceptanceBody({
    token: singleUseFixture.token,
    email: singleUseFixture.email,
    challengeId: singleUseIssued.challenge.id,
    otp: singleUseIssued.otp,
  });
  const singleUseResults = await Promise.all([
    acceptClientInvitation(db, singleUseBody, {
      secret,
      ip: nextIp(),
      now: singleUseBase + 1_000,
    }),
    acceptClientInvitation(other, singleUseBody, {
      secret,
      ip: nextIp(),
      now: singleUseBase + 1_000,
    }),
  ]);
  const singleUseAccepted = singleUseResults.filter(
    (result) => result.accepted,
  );
  assert.equal(singleUseAccepted.length, 1);
  const singleUseRejected = singleUseResults.filter(
    (result) => !result.accepted,
  );
  assert.equal(singleUseRejected.length, 1);
  assert.deepEqual(singleUseRejected[0], {
    accepted: false,
    reason: "invalid",
  });
  const singleUseUser = await db.user.findUniqueOrThrow({
    where: { email: singleUseFixture.email },
  });
  userIds.add(singleUseUser.id);
  assert.equal(
    await db.user.count({ where: { email: singleUseFixture.email } }),
    1,
  );
  assert.equal(
    await db.verifiedEmail.count({
      where: { userId: singleUseUser.id, email: singleUseFixture.email },
    }),
    1,
  );
  assert.equal(
    await db.clientTermsAcceptance.count({ where: { userId: singleUseUser.id } }),
    1,
  );
  assert.equal(
    await db.clientRelationship.count({ where: { userId: singleUseUser.id } }),
    1,
  );
  assert.equal(
    await db.session.count({ where: { userId: singleUseUser.id } }),
    1,
  );
  const singleUseInvitationRow = await db.clientInvitation.findUniqueOrThrow({
    where: { id: singleUseFixture.invitation.id },
  });
  assert.equal(singleUseInvitationRow.state, "ACCEPTED");
  assert.equal(singleUseInvitationRow.acceptedByUserId, singleUseUser.id);
  const singleUseChallengeRow = await db.clientChallenge.findUniqueOrThrow({
    where: { id: singleUseIssued.challenge.id },
  });
  assert.equal(singleUseChallengeRow.state, "CONSUMED");
  assert.equal(singleUseChallengeRow.attempts, 0);

  stage =
    "concurrent verified tailor registration is reused without overwriting credentials or enrollment";
  const heldVerifiedFixture = await createInvitationFixture(
    "concurrent-verified-conflict",
  );
  const heldVerifiedEmail = heldVerifiedFixture.email;
  const heldVerifiedBase = Date.now() + 5_000;
  const heldVerifiedIssued = await issueChallenge(
    heldVerifiedFixture,
    heldVerifiedBase,
    4567,
  );
  const heldVerifiedBody = acceptanceBody({
    token: heldVerifiedFixture.token,
    email: heldVerifiedEmail,
    challengeId: heldVerifiedIssued.challenge.id,
    otp: heldVerifiedIssued.otp,
  });
  const heldVerifiedUserId = randomUUID();
  userIds.add(heldVerifiedUserId);
  let releaseVerifiedHold = () => {};
  const verifiedHoldDone = new Promise<void>((resolve) => {
    releaseVerifiedHold = resolve;
  });
  let markVerifiedInserted = () => {};
  const verifiedInserted = new Promise<void>((resolve) => {
    markVerifiedInserted = resolve;
  });
  const holdingVerified = other.$transaction(
    async (tx) => {
      const user = await tx.user.create({
        data: {
          id: heldVerifiedUserId,
          name: "Concurrent Verified Tailor",
          email: heldVerifiedEmail,
          emailVerified: true,
          termsVersion: "demo-2026-11-27",
          termsAcceptedAt: addMs(new Date(), -1_000),
        },
      });
      await tx.account.create({
        data: {
          id: randomUUID(),
          accountId: "credential-" + heldVerifiedUserId,
          providerId: "credential",
          userId: heldVerifiedUserId,
          password: "synthetic-concurrent-password-hash",
        },
      });
      await tx.tailorEnrollment.create({
        data: { userId: heldVerifiedUserId },
      });
      markVerifiedInserted();
      await verifiedHoldDone;
      return user;
    },
    { timeout: 15_000 },
  );
  let acceptedVerifiedHold:
    | Promise<Awaited<ReturnType<typeof acceptClientInvitation>>>
    | undefined;
  try {
    await verifiedInserted;
    acceptedVerifiedHold = acceptClientInvitation(db, heldVerifiedBody, {
      secret,
      ip: nextIp(),
      now: heldVerifiedBase + 1_000,
    });
    try {
      await waitForBlockedBackend();
    } finally {
      releaseVerifiedHold();
    }
    const [heldVerifiedUserRow, heldVerifiedAcceptance] = await Promise.all([
      holdingVerified,
      acceptedVerifiedHold,
    ]);
    assert.equal(heldVerifiedAcceptance.accepted, true);
    if (!heldVerifiedAcceptance.accepted) {
      throw new Error("Concurrent verified identity acceptance was rejected.");
    }
    assert.equal(heldVerifiedAcceptance.user.id, heldVerifiedUserId);
    assert.equal(heldVerifiedAcceptance.session.userId, heldVerifiedUserId);
    assert.equal(heldVerifiedAcceptance.session.capability, "CLIENT");
    assert.deepEqual(
      await db.user.findUniqueOrThrow({ where: { id: heldVerifiedUserId } }),
      heldVerifiedUserRow,
    );
    assert.equal(
      await db.user.count({ where: { email: heldVerifiedEmail } }),
      1,
    );
    assert.equal(
      await db.account.count({ where: { userId: heldVerifiedUserId } }),
      1,
    );
    assert.equal(
      await db.tailorEnrollment.count({ where: { userId: heldVerifiedUserId } }),
      1,
    );
    const heldVerifiedEmailRow = await db.verifiedEmail.findFirstOrThrow({
      where: { userId: heldVerifiedUserId, email: heldVerifiedEmail },
    });
    const heldTermsRow = await db.clientTermsAcceptance.findFirstOrThrow({
      where: {
        userId: heldVerifiedUserId,
        termsVersion: CLIENT_TERMS_VERSION,
      },
    });
    assert.equal(heldTermsRow.acceptedAt.getTime(), heldVerifiedBase + 1_000);
    const heldInvitationRow = await db.clientInvitation.findUniqueOrThrow({
      where: { id: heldVerifiedFixture.invitation.id },
    });
    assert.equal(heldInvitationRow.state, "ACCEPTED");
    assert.equal(heldInvitationRow.acceptedByUserId, heldVerifiedUserId);
    assert.equal(
      heldInvitationRow.acceptedEmailId,
      heldVerifiedEmailRow.id,
    );
    const heldRelationships = await db.clientRelationship.findMany({
      where: { userId: heldVerifiedUserId },
    });
    assert.equal(heldRelationships.length, 1);
    assert.equal(
      heldRelationships[0].invitationId,
      heldVerifiedFixture.invitation.id,
    );
    assert.equal(
      heldRelationships[0].verifiedEmailId,
      heldVerifiedEmailRow.id,
    );
    const heldSessions = await db.session.findMany({
      where: { userId: heldVerifiedUserId },
    });
    assert.equal(heldSessions.length, 1);
    assert.equal(heldSessions[0].capability, "CLIENT");
    const heldChallengeRow = await db.clientChallenge.findUniqueOrThrow({
      where: { id: heldVerifiedIssued.challenge.id },
    });
    assert.equal(heldChallengeRow.state, "CONSUMED");
    assert.equal(heldChallengeRow.attempts, 0);
  } catch (error) {
    releaseVerifiedHold();
    await holdingVerified.catch(() => {});
    await acceptedVerifiedHold?.catch(() => {});
    throw error;
  }

  stage =
    "concurrent unverified identity creation is preserved and acceptance never continues with it";
  const heldUnverifiedFixture = await createInvitationFixture(
    "concurrent-unverified-conflict",
  );
  const heldUnverifiedEmail = heldUnverifiedFixture.email;
  const heldUnverifiedBase = Date.now() + 5_000;
  const heldUnverifiedIssued = await issueChallenge(
    heldUnverifiedFixture,
    heldUnverifiedBase,
    5678,
  );
  const heldUnverifiedBody = acceptanceBody({
    token: heldUnverifiedFixture.token,
    email: heldUnverifiedEmail,
    challengeId: heldUnverifiedIssued.challenge.id,
    otp: heldUnverifiedIssued.otp,
  });
  const heldUnverifiedUserId = randomUUID();
  userIds.add(heldUnverifiedUserId);
  let releaseUnverifiedHold = () => {};
  const unverifiedHoldDone = new Promise<void>((resolve) => {
    releaseUnverifiedHold = resolve;
  });
  let markUnverifiedInserted = () => {};
  const unverifiedInserted = new Promise<void>((resolve) => {
    markUnverifiedInserted = resolve;
  });
  const holdingUnverified = other.$transaction(
    async (tx) => {
      const user = await tx.user.create({
        data: {
          id: heldUnverifiedUserId,
          name: "Concurrent Unverified Synthetic",
          email: heldUnverifiedEmail,
          emailVerified: false,
        },
      });
      markUnverifiedInserted();
      await unverifiedHoldDone;
      return user;
    },
    { timeout: 15_000 },
  );
  let rejectedUnverifiedHold:
    | Promise<Awaited<ReturnType<typeof acceptClientInvitation>>>
    | undefined;
  try {
    await unverifiedInserted;
    rejectedUnverifiedHold = acceptClientInvitation(db, heldUnverifiedBody, {
      secret,
      ip: nextIp(),
      now: heldUnverifiedBase + 1_000,
    });
    try {
      await waitForBlockedBackend();
    } finally {
      releaseUnverifiedHold();
    }
    const [heldUnverifiedUserRow, heldUnverifiedResult] = await Promise.all([
      holdingUnverified,
      rejectedUnverifiedHold,
    ]);
    assert.deepEqual(heldUnverifiedResult, {
      accepted: false,
      reason: "unverified_identity",
    });
    assert.deepEqual(
      await db.user.findUniqueOrThrow({ where: { id: heldUnverifiedUserId } }),
      heldUnverifiedUserRow,
    );
    assert.equal(
      await db.user.count({ where: { email: heldUnverifiedEmail } }),
      1,
    );
    assert.equal(
      await db.verifiedEmail.count({ where: { userId: heldUnverifiedUserId } }),
      0,
    );
    assert.equal(
      await db.clientTermsAcceptance.count({
        where: { userId: heldUnverifiedUserId },
      }),
      0,
    );
    assert.equal(
      await db.clientRelationship.count({
        where: { userId: heldUnverifiedUserId },
      }),
      0,
    );
    assert.equal(
      await db.session.count({ where: { userId: heldUnverifiedUserId } }),
      0,
    );
    const heldUnverifiedInvitationRow =
      await db.clientInvitation.findUniqueOrThrow({
        where: { id: heldUnverifiedFixture.invitation.id },
      });
    assert.equal(heldUnverifiedInvitationRow.state, "PENDING");
    assert.equal(heldUnverifiedInvitationRow.acceptedAt, null);
    assert.equal(heldUnverifiedInvitationRow.acceptedByUserId, null);
    assert.equal(heldUnverifiedInvitationRow.acceptedEmailId, null);
    const heldUnverifiedChallengeRow =
      await db.clientChallenge.findUniqueOrThrow({
        where: { id: heldUnverifiedIssued.challenge.id },
      });
    assert.equal(heldUnverifiedChallengeRow.state, "PENDING");
    assert.equal(heldUnverifiedChallengeRow.attempts, 0);
    assert.equal(heldUnverifiedChallengeRow.consumedAt, null);
  } catch (error) {
    releaseUnverifiedHold();
    await holdingUnverified.catch(() => {});
    await rejectedUnverifiedHold?.catch(() => {});
    throw error;
  }

  stage =
    "post-verification invitation conflict rolls back every write and supports reissue recovery";
  const rollbackFixture = await createInvitationFixture("post-verify-conflict");
  const rollbackBase = Date.now() + 5_000;
  const rollbackIssued = await issueChallenge(
    rollbackFixture,
    rollbackBase,
    6789,
  );
  const rollbackBody = acceptanceBody({
    token: rollbackFixture.token,
    email: rollbackFixture.email,
    challengeId: rollbackIssued.challenge.id,
    otp: rollbackIssued.otp,
  });
  let releaseInvitationHold = () => {};
  const invitationHoldDone = new Promise<void>((resolve) => {
    releaseInvitationHold = resolve;
  });
  let markInvitationUpdated = () => {};
  const invitationUpdated = new Promise<void>((resolve) => {
    markInvitationUpdated = resolve;
  });
  const holdingCancellation = other.$transaction(
    async (tx) => {
      const updated = await tx.clientInvitation.update({
        where: { id: rollbackFixture.invitation.id },
        data: { state: "CANCELLED", cancelledAt: new Date() },
      });
      markInvitationUpdated();
      await invitationHoldDone;
      return updated;
    },
    { timeout: 15_000 },
  );
  let rollbackAcceptance:
    | Promise<Awaited<ReturnType<typeof acceptClientInvitation>>>
    | undefined;
  try {
    await invitationUpdated;
    rollbackAcceptance = acceptClientInvitation(db, rollbackBody, {
      secret,
      ip: nextIp(),
      now: rollbackBase + 1_000,
    });
    try {
      await waitForBlockedBackend();
    } finally {
      releaseInvitationHold();
    }
    const [externallyCancelledRow, rollbackResult] = await Promise.all([
      holdingCancellation,
      rollbackAcceptance,
    ]);
    assert.deepEqual(rollbackResult, {
      accepted: false,
      reason: "conflict",
    });
    assert.equal(externallyCancelledRow.state, "CANCELLED");
    assert.equal(await db.user.count({ where: { email: rollbackFixture.email } }), 0);
    assert.equal(
      await db.verifiedEmail.count({
        where: { email: rollbackFixture.email },
      }),
      0,
    );
    assert.equal(
      await db.clientRelationship.count({
        where: { customerId: rollbackFixture.customer.id },
      }),
      0,
    );
    assert.equal(
      await db.session.count({
        where: {
          user: { email: rollbackFixture.email },
        },
      }),
      0,
    );
    const rollbackChallengeRow = await db.clientChallenge.findUniqueOrThrow({
      where: { id: rollbackIssued.challenge.id },
    });
    assert.equal(rollbackChallengeRow.state, "PENDING");
    assert.equal(rollbackChallengeRow.attempts, 0);
    assert.equal(rollbackChallengeRow.consumedAt, null);
    const rollbackInvitationRow = await db.clientInvitation.findUniqueOrThrow({
      where: { id: rollbackFixture.invitation.id },
    });
    assert.equal(rollbackInvitationRow.state, "CANCELLED");
    assert.equal(rollbackInvitationRow.acceptedAt, null);
    assert.equal(rollbackInvitationRow.acceptedByUserId, null);
    assert.equal(rollbackInvitationRow.acceptedEmailId, null);
    const rollbackVerifyKeys = CLIENT_VERIFY_LIMIT_RULES.flatMap((rule) => {
      if (rule.subject === "email") {
        return [limitKey(rule.scope, `email:${rollbackFixture.email}`)];
      }
      return [];
    });
    assert.equal(
      await db.rateLimit.count({
        where: { key: { in: rollbackVerifyKeys } },
      }),
      rollbackVerifyKeys.length,
    );
    for (const key of rollbackVerifyKeys) {
      const limitRow = await db.rateLimit.findUniqueOrThrow({ where: { key } });
      assert.equal(limitRow.count, 1);
    }

    const rollbackReissued = await reissueInvitation(
      db,
      identity(rollbackFixture.owner.id),
      rollbackFixture.customer.id,
    );
    assert.equal(rollbackReissued.invitation.state, "PENDING");
    assert.equal(rollbackReissued.invitation.email, rollbackFixture.email);
    const rollbackReissuedChallenge = await issueChallenge(
      { email: rollbackFixture.email, token: rollbackReissued.token },
      rollbackBase + 61_000,
      7890,
    );
    const rollbackAcceptedAt = rollbackBase + 62_000;
    const rollbackRecovered = expectAccepted(
      await acceptClientInvitation(
        db,
        acceptanceBody({
          token: rollbackReissued.token,
          email: rollbackFixture.email,
          challengeId: rollbackReissuedChallenge.challenge.id,
          otp: rollbackReissuedChallenge.otp,
        }),
        { secret, ip: nextIp(), now: rollbackAcceptedAt },
      ),
    );
    assert.equal(rollbackRecovered.user.email, rollbackFixture.email);
    assert.equal(
      await db.user.count({ where: { email: rollbackFixture.email } }),
      1,
    );
    const oldRollbackInvitation = await db.clientInvitation.findUniqueOrThrow({
      where: { id: rollbackFixture.invitation.id },
    });
    assert.equal(oldRollbackInvitation.state, "CANCELLED");
    assert.equal(oldRollbackInvitation.acceptedAt, null);
    const newRollbackInvitation = await db.clientInvitation.findUniqueOrThrow({
      where: { id: rollbackReissued.invitation.id },
    });
    assert.equal(newRollbackInvitation.state, "ACCEPTED");
    assert.equal(
      newRollbackInvitation.acceptedAt?.getTime(),
      rollbackAcceptedAt,
    );
    const oldRollbackChallenge = await db.clientChallenge.findUniqueOrThrow({
      where: { id: rollbackIssued.challenge.id },
    });
    assert.equal(oldRollbackChallenge.state, "SUPERSEDED");
    const newRollbackChallenge = await db.clientChallenge.findUniqueOrThrow({
      where: { id: rollbackReissuedChallenge.challenge.id },
    });
    assert.equal(newRollbackChallenge.state, "CONSUMED");
    assert.equal(
      await db.clientRelationship.count({
        where: { customerId: rollbackFixture.customer.id },
      }),
      1,
    );
    assert.equal(
      await db.session.count({
        where: { user: { email: rollbackFixture.email } },
      }),
      1,
    );
    for (const key of rollbackVerifyKeys) {
      const limitRow = await db.rateLimit.findUniqueOrThrow({ where: { key } });
      assert.equal(limitRow.count, 2);
    }
  } catch (error) {
    releaseInvitationHold();
    await holdingCancellation.catch(() => {});
    await rollbackAcceptance?.catch(() => {});
    throw error;
  }

  stage =
    "verification failures commit attempts and limits without creating entities";
  const attemptsFixture = await createInvitationFixture("verification-attempts");
  const attemptsBase = Date.now() + 5_000;
  const attemptsIssued = await issueChallenge(
    attemptsFixture,
    attemptsBase,
    9876,
  );
  const attemptsBody = acceptanceBody({
    token: attemptsFixture.token,
    email: attemptsFixture.email,
    challengeId: attemptsIssued.challenge.id,
    otp: attemptsIssued.otp,
  });
  const attemptsIp = nextIp();
  for (let attempt = 1; attempt <= 3; attempt++) {
    const wrongResult = await acceptClientInvitation(
      db,
      { ...attemptsBody, otp: "999999" },
      {
        secret,
        ip: attemptsIp,
        now: attemptsBase + attempt,
      },
    );
    assert.deepEqual(wrongResult, { accepted: false, reason: "invalid" });
    const attemptRow = await db.clientChallenge.findUniqueOrThrow({
      where: { id: attemptsIssued.challenge.id },
    });
    assert.equal(attemptRow.attempts, attempt);
    assert.equal(attemptRow.state, "PENDING");
    assert.equal(attemptRow.consumedAt, null);
  }
  const exhaustedResult = await acceptClientInvitation(
    db,
    attemptsBody,
    { secret, ip: attemptsIp, now: attemptsBase + 4 },
  );
  assert.deepEqual(exhaustedResult, { accepted: false, reason: "invalid" });
  const exhaustedChallengeRow = await db.clientChallenge.findUniqueOrThrow({
    where: { id: attemptsIssued.challenge.id },
  });
  assert.equal(exhaustedChallengeRow.attempts, 3);
  assert.equal(exhaustedChallengeRow.state, "PENDING");
  assert.equal(exhaustedChallengeRow.consumedAt, null);
  assert.equal(
    await db.user.count({ where: { email: attemptsFixture.email } }),
    0,
  );
  assert.equal(
    await db.clientRelationship.count({
      where: { customerId: attemptsFixture.customer.id },
    }),
    0,
  );
  assert.equal(
    await db.session.count({
      where: { user: { email: attemptsFixture.email } },
    }),
    0,
  );
  const attemptLimitRows = await db.rateLimit.findMany({
    where: { key: { in: rateLimitKeysForFixtures() } },
  });
  assert.ok(attemptLimitRows.length >= 1);
  for (const row of attemptLimitRows) {
    assert.equal(row.key.includes(attemptsFixture.email), false);
    assert.equal(row.key.includes(attemptsIp), false);
  }

  const limitedFixture = await createInvitationFixture("verification-limited");
  const limitedBase = Date.now() + 5_000;
  const limitedIssued = await issueChallenge(
    limitedFixture,
    limitedBase,
    8765,
  );
  const missingChallengeId = randomUUID();
  for (let attempt = 0; attempt < 10; attempt++) {
    const result = await acceptClientInvitation(
      db,
      acceptanceBody({
        token: limitedFixture.token,
        email: limitedFixture.email,
        challengeId: missingChallengeId,
        otp: limitedIssued.otp,
      }),
      {
        secret,
        ip: nextIp(),
        now: limitedBase + 1_000 + attempt,
      },
    );
    assert.deepEqual(result, { accepted: false, reason: "invalid" });
  }
  const limitedResult = await acceptClientInvitation(
    db,
    acceptanceBody({
      token: limitedFixture.token,
      email: limitedFixture.email,
      challengeId: missingChallengeId,
      otp: limitedIssued.otp,
    }),
    { secret, ip: nextIp(), now: limitedBase + 1_000 + 11 },
  );
  assert.deepEqual(limitedResult, {
    accepted: false,
    reason: "rate_limited",
  });
  const limitedChallengeRow = await db.clientChallenge.findUniqueOrThrow({
    where: { id: limitedIssued.challenge.id },
  });
  assert.equal(limitedChallengeRow.state, "PENDING");
  assert.equal(limitedChallengeRow.attempts, 0);
  assert.equal(limitedChallengeRow.consumedAt, null);
  const limitedInvitationRow = await db.clientInvitation.findUniqueOrThrow({
    where: { id: limitedFixture.invitation.id },
  });
  assert.equal(limitedInvitationRow.state, "PENDING");
  assert.equal(limitedInvitationRow.acceptedAt, null);
  assert.equal(
    await db.user.count({ where: { email: limitedFixture.email } }),
    0,
  );
  assert.equal(
    await db.clientRelationship.count({
      where: { customerId: limitedFixture.customer.id },
    }),
    0,
  );
  assert.equal(
    await db.session.count({
      where: { user: { email: limitedFixture.email } },
    }),
    0,
  );

  await assert.rejects(
    () =>
      acceptClientInvitation(
        db,
        { ...attemptsBody, termsVersion: "unapproved-demo-version" },
        { secret, ip: nextIp(), now: attemptsBase + 5 },
      ),
    (error: unknown) =>
      error instanceof RequestError && error.status === 400,
  );
  await assert.rejects(
    () =>
      acceptClientInvitation(
        db,
        { ...attemptsBody, termsAccepted: false },
        { secret, ip: nextIp(), now: attemptsBase + 6 },
      ),
    (error: unknown) =>
      error instanceof RequestError && error.status === 400,
  );
  const malformedChallengeRow = await db.clientChallenge.findUniqueOrThrow({
    where: { id: attemptsIssued.challenge.id },
  });
  assert.equal(malformedChallengeRow.attempts, 3);
  assert.equal(malformedChallengeRow.state, "PENDING");
  assert.equal(
    await db.user.count({ where: { email: attemptsFixture.email } }),
    0,
  );

  stage =
    "missing, mismatched, expired and active-relationship invitations reject without consuming a challenge";
  const missingTokenFixture = await createInvitationFixture("missing-token");
  const missingTokenBase = Date.now() + 5_000;
  const missingTokenIssued = await issueChallenge(
    missingTokenFixture,
    missingTokenBase,
    1122,
  );
  const missingTokenResult = await acceptClientInvitation(
    db,
    acceptanceBody({
      token: randomBytes(32).toString("base64url"),
      email: missingTokenFixture.email,
      challengeId: missingTokenIssued.challenge.id,
      otp: missingTokenIssued.otp,
    }),
    { secret, ip: nextIp(), now: missingTokenBase + 1_000 },
  );
  assert.deepEqual(missingTokenResult, {
    accepted: false,
    reason: "invalid",
  });
  const missingTokenChallengeRow = await db.clientChallenge.findUniqueOrThrow({
    where: { id: missingTokenIssued.challenge.id },
  });
  assert.equal(missingTokenChallengeRow.state, "PENDING");
  assert.equal(missingTokenChallengeRow.attempts, 0);
  assert.equal(missingTokenChallengeRow.consumedAt, null);
  assert.equal(
    await db.user.count({ where: { email: missingTokenFixture.email } }),
    0,
  );

  const mismatchedFixture = await createInvitationFixture(
    "mismatched-token-other",
  );
  const mismatchedResult = await acceptClientInvitation(
    db,
    acceptanceBody({
      token: mismatchedFixture.token,
      email: missingTokenFixture.email,
      challengeId: missingTokenIssued.challenge.id,
      otp: missingTokenIssued.otp,
    }),
    { secret, ip: nextIp(), now: missingTokenBase + 2_000 },
  );
  assert.deepEqual(mismatchedResult, {
    accepted: false,
    reason: "invalid",
  });
  assert.equal(
    (
      await db.clientChallenge.findUniqueOrThrow({
        where: { id: missingTokenIssued.challenge.id },
      })
    ).attempts,
    0,
  );
  assert.equal(
    (
      await db.clientChallenge.findUniqueOrThrow({
        where: { id: missingTokenIssued.challenge.id },
      })
    ).state,
    "PENDING",
  );

  const expiredFixture = await createInvitationFixture("expired-invitation");
  const expiredBase = Date.now() + 5_000;
  const expiredIssued = await issueChallenge(
    expiredFixture,
    expiredBase,
    2233,
  );
  const expiredResult = await acceptClientInvitation(
    db,
    acceptanceBody({
      token: expiredFixture.token,
      email: expiredFixture.email,
      challengeId: expiredIssued.challenge.id,
      otp: expiredIssued.otp,
    }),
    {
      secret,
      ip: nextIp(),
      now: expiredFixture.invitation.expiresAt.getTime(),
    },
  );
  assert.deepEqual(expiredResult, { accepted: false, reason: "invalid" });
  const expiredChallengeRow = await db.clientChallenge.findUniqueOrThrow({
    where: { id: expiredIssued.challenge.id },
  });
  assert.equal(expiredChallengeRow.state, "PENDING");
  assert.equal(expiredChallengeRow.attempts, 0);
  assert.equal(expiredChallengeRow.consumedAt, null);
  assert.equal(
    await db.user.count({ where: { email: expiredFixture.email } }),
    0,
  );

  const activeFixture = await createInvitationFixture("active-relationship");
  const activeBase = Date.now() + 5_000;
  const activeIssued = await issueChallenge(activeFixture, activeBase, 3344);
  const activeUser = await createUser("existing-active-client", activeFixture.email);
  const activeVerified = await createVerifiedEmail(activeUser.id, activeFixture.email);
  const activeAcceptedInvitation = await createAcceptedInvitation({
    businessId: activeFixture.business.id,
    customerId: activeFixture.customer.id,
    email: activeFixture.email,
    userId: activeUser.id,
    verifiedEmailId: activeVerified.id,
  });
  const activeRelationship = await createRelationship({
    businessId: activeFixture.business.id,
    customerId: activeFixture.customer.id,
    userId: activeUser.id,
    invitationId: activeAcceptedInvitation.id,
    verifiedEmailId: activeVerified.id,
    email: activeFixture.email,
  });
  const activeResult = await acceptClientInvitation(
    db,
    acceptanceBody({
      token: activeFixture.token,
      email: activeFixture.email,
      challengeId: activeIssued.challenge.id,
      otp: activeIssued.otp,
    }),
    { secret, ip: nextIp(), now: activeBase + 1_000 },
  );
  assert.deepEqual(activeResult, { accepted: false, reason: "invalid" });
  const activeChallengeRow = await db.clientChallenge.findUniqueOrThrow({
    where: { id: activeIssued.challenge.id },
  });
  assert.equal(activeChallengeRow.state, "PENDING");
  assert.equal(activeChallengeRow.attempts, 0);
  assert.equal(activeChallengeRow.consumedAt, null);
  const activeInvitationRow = await db.clientInvitation.findUniqueOrThrow({
    where: { id: activeFixture.invitation.id },
  });
  assert.equal(activeInvitationRow.state, "PENDING");
  assert.equal(activeInvitationRow.acceptedAt, null);
  assert.equal(
    await db.clientRelationship.count({
      where: { customerId: activeFixture.customer.id },
    }),
    1,
  );
  assert.equal(
    await db.clientRelationship.count({
      where: { id: activeRelationship.id },
    }),
    1,
  );
  assert.equal(
    await db.clientTermsAcceptance.count({ where: { userId: activeUser.id } }),
    0,
  );
  assert.equal(
    await db.session.count({ where: { userId: activeUser.id } }),
    0,
  );

  stage =
    "cancellation, reissue and customer email correction require fresh authorization";
  const cancelFixture = await createInvitationFixture("cancel-reissue");
  const cancelBase = Date.now() + 5_000;
  const cancelIssued = await issueChallenge(cancelFixture, cancelBase, 5566);
  const cancelBody = acceptanceBody({
    token: cancelFixture.token,
    email: cancelFixture.email,
    challengeId: cancelIssued.challenge.id,
    otp: cancelIssued.otp,
  });
  await cancelInvitation(
    db,
    identity(cancelFixture.owner.id),
    cancelFixture.customer.id,
    cancelFixture.invitation.id,
  );
  const cancelledAcceptance = await acceptClientInvitation(db, cancelBody, {
    secret,
    ip: nextIp(),
    now: cancelBase + 1_000,
  });
  assert.deepEqual(cancelledAcceptance, {
    accepted: false,
    reason: "invalid",
  });
  assert.equal(
    await db.user.count({ where: { email: cancelFixture.email } }),
    0,
  );
  const cancelledInvitationRow = await db.clientInvitation.findUniqueOrThrow({
    where: { id: cancelFixture.invitation.id },
  });
  assert.equal(cancelledInvitationRow.state, "CANCELLED");
  assert.equal(cancelledInvitationRow.acceptedAt, null);
  const cancelledChallengeRow = await db.clientChallenge.findUniqueOrThrow({
    where: { id: cancelIssued.challenge.id },
  });
  assert.equal(cancelledChallengeRow.state, "SUPERSEDED");
  assert.equal(cancelledChallengeRow.attempts, 0);

  const cancelReissued = await reissueInvitation(
    db,
    identity(cancelFixture.owner.id),
    cancelFixture.customer.id,
  );
  assert.equal(cancelReissued.invitation.state, "PENDING");
  assert.equal(cancelReissued.invitation.email, cancelFixture.email);
  const cancelReissuedChallenge = await issueChallenge(
    { email: cancelFixture.email, token: cancelReissued.token },
    cancelBase + 61_000,
    6677,
  );
  const cancelAcceptedAt = cancelBase + 62_000;
  const cancelRecovered = expectAccepted(
    await acceptClientInvitation(
      db,
      acceptanceBody({
        token: cancelReissued.token,
        email: cancelFixture.email,
        challengeId: cancelReissuedChallenge.challenge.id,
        otp: cancelReissuedChallenge.otp,
      }),
      { secret, ip: nextIp(), now: cancelAcceptedAt },
    ),
  );
  assert.equal(cancelRecovered.user.email, cancelFixture.email);
  assert.equal(
    await db.user.count({ where: { email: cancelFixture.email } }),
    1,
  );
  const oldCancelInvitationRow = await db.clientInvitation.findUniqueOrThrow({
    where: { id: cancelFixture.invitation.id },
  });
  assert.equal(oldCancelInvitationRow.state, "CANCELLED");
  assert.equal(oldCancelInvitationRow.acceptedAt, null);
  const newCancelInvitationRow = await db.clientInvitation.findUniqueOrThrow({
    where: { id: cancelReissued.invitation.id },
  });
  assert.equal(newCancelInvitationRow.state, "ACCEPTED");
  assert.equal(newCancelInvitationRow.acceptedAt?.getTime(), cancelAcceptedAt);
  assert.equal(
    (
      await db.clientChallenge.findUniqueOrThrow({
        where: { id: cancelIssued.challenge.id },
      })
    ).state,
    "SUPERSEDED",
  );
  assert.equal(
    (
      await db.clientChallenge.findUniqueOrThrow({
        where: { id: cancelReissuedChallenge.challenge.id },
      })
    ).state,
    "CONSUMED",
  );
  assert.equal(
    await db.clientRelationship.count({
      where: {
        customerId: cancelFixture.customer.id,
        invitationId: cancelReissued.invitation.id,
      },
    }),
    1,
  );

  const correctionFixture = await createInvitationFixture(
    "email-correction-old",
  );
  const correctedEmail = uniqueEmail("email-correction-new");
  const correctionBase = Date.now() + 5_000;
  const correctionIssued = await issueChallenge(
    correctionFixture,
    correctionBase,
    7788,
  );
  const oldCorrectionBody = acceptanceBody({
    token: correctionFixture.token,
    email: correctionFixture.email,
    challengeId: correctionIssued.challenge.id,
    otp: correctionIssued.otp,
  });
  await updateCustomer(
    db,
    identity(correctionFixture.owner.id),
    correctionFixture.customer.id,
    { email: correctedEmail },
  );
  assert.equal(
    (
      await db.customer.findUniqueOrThrow({
        where: { id: correctionFixture.customer.id },
      })
    ).email,
    correctedEmail,
  );
  const oldCorrectionInvitation = await db.clientInvitation.findUniqueOrThrow({
    where: { id: correctionFixture.invitation.id },
  });
  assert.equal(oldCorrectionInvitation.state, "CANCELLED");
  const oldCorrectionChallenge = await db.clientChallenge.findUniqueOrThrow({
    where: { id: correctionIssued.challenge.id },
  });
  assert.equal(oldCorrectionChallenge.state, "SUPERSEDED");
  const oldCorrectionResult = await acceptClientInvitation(
    db,
    oldCorrectionBody,
    { secret, ip: nextIp(), now: correctionBase + 1_000 },
  );
  assert.deepEqual(oldCorrectionResult, {
    accepted: false,
    reason: "invalid",
  });
  assert.equal(
    await db.user.count({ where: { email: correctionFixture.email } }),
    0,
  );
  const correctionReissued = await reissueInvitation(
    db,
    identity(correctionFixture.owner.id),
    correctionFixture.customer.id,
  );
  assert.equal(correctionReissued.invitation.state, "PENDING");
  assert.equal(correctionReissued.invitation.email, correctedEmail);
  const correctionNewChallenge = await issueChallenge(
    { email: correctedEmail, token: correctionReissued.token },
    correctionBase + 61_000,
    8899,
  );
  const correctionAcceptedAt = correctionBase + 62_000;
  const correctionRecovered = expectAccepted(
    await acceptClientInvitation(
      db,
      acceptanceBody({
        token: correctionReissued.token,
        email: correctedEmail,
        challengeId: correctionNewChallenge.challenge.id,
        otp: correctionNewChallenge.otp,
      }),
      { secret, ip: nextIp(), now: correctionAcceptedAt },
    ),
  );
  assert.equal(correctionRecovered.user.email, correctedEmail);
  assert.equal(
    await db.user.count({ where: { email: correctionFixture.email } }),
    0,
  );
  assert.equal(await db.user.count({ where: { email: correctedEmail } }), 1);
  assert.equal(
    (
      await db.clientInvitation.findUniqueOrThrow({
        where: { id: correctionFixture.invitation.id },
      })
    ).state,
    "CANCELLED",
  );
  const newCorrectionInvitation = await db.clientInvitation.findUniqueOrThrow({
    where: { id: correctionReissued.invitation.id },
  });
  assert.equal(newCorrectionInvitation.state, "ACCEPTED");
  assert.equal(newCorrectionInvitation.email, correctedEmail);
  assert.equal(
    newCorrectionInvitation.acceptedAt?.getTime(),
    correctionAcceptedAt,
  );
  assert.equal(
    await db.clientRelationship.count({
      where: {
        customerId: correctionFixture.customer.id,
        invitationId: correctionReissued.invitation.id,
        email: correctedEmail,
      },
    }),
    1,
  );
  assert.equal(
    await db.session.count({
      where: { user: { email: correctedEmail }, capability: "CLIENT" },
    }),
    1,
  );

  stage =
    "plugin acceptance forwards a hardened seven-day cookie and Better Auth retrieves, expires and revokes CLIENT sessions";
  let pluginClock = 0;
  const pluginAuth = createTestAuth({
    database: () => db,
    clock: () => pluginClock,
  });
  const pluginApi = authApi(pluginAuth);
  const pluginFixture = await createInvitationFixture("plugin-cookie");
  const pluginIssueNow = Date.now() + 5_000;
  const pluginIssued = await issueChallenge(pluginFixture, pluginIssueNow, 1357);
  pluginClock = pluginIssueNow + 1_000;
  const pluginBody = acceptanceBody({
    token: pluginFixture.token,
    email: pluginFixture.email,
    challengeId: pluginIssued.challenge.id,
    otp: pluginIssued.otp,
  });
  const pluginResult = (await pluginApi.acceptClientInvitation({
    body: pluginBody,
    headers: new Headers({ "user-agent": "Synthetic Integration Browser" }),
    returnHeaders: true,
  })) as { headers: Headers; response: unknown };
  assert.deepEqual(pluginResult.response, { success: true });
  assert.doesNotMatch(
    JSON.stringify(pluginResult.response),
    /session|token|@example|001357/i,
  );
  const pluginCookieHeader = pluginResult.headers
    .getSetCookie()
    .find((entry) => entry.startsWith("better-auth.session_token="));
  assert.ok(pluginCookieHeader);
  assert.match(pluginCookieHeader, /HttpOnly/i);
  assert.match(pluginCookieHeader, /SameSite=Lax/i);
  assert.match(pluginCookieHeader, /Path=\//i);
  assert.match(pluginCookieHeader, new RegExp(`Max-Age=${SESSION_SECONDS}`, "i"));
  assert.doesNotMatch(pluginCookieHeader, /;\s*Secure/i);
  const pluginCookie = pluginCookieHeader!.split(";", 1)[0];
  const pluginUser = await db.user.findUniqueOrThrow({
    where: { email: pluginFixture.email },
  });
  userIds.add(pluginUser.id);
  assert.equal(pluginUser.emailVerified, true);
  const pluginSessionRow = await db.session.findFirstOrThrow({
    where: { userId: pluginUser.id },
  });
  assert.equal(pluginSessionRow.capability, "CLIENT");
  assert.match(pluginSessionRow.token, /^[0-9a-f]{64}$/);
  assert.equal(pluginSessionRow.createdAt.getTime(), pluginClock);
  assert.equal(
    pluginSessionRow.expiresAt.getTime(),
    pluginClock + SESSION_SECONDS * 1000,
  );
  assert.equal(pluginSessionRow.userAgent, "Synthetic Integration Browser");
  if (pluginSessionRow.ipAddress) trackIp(pluginSessionRow.ipAddress);
  const pluginInvitationRow = await db.clientInvitation.findUniqueOrThrow({
    where: { id: pluginFixture.invitation.id },
  });
  assert.equal(pluginInvitationRow.state, "ACCEPTED");
  assert.equal(pluginInvitationRow.acceptedByUserId, pluginUser.id);
  assert.equal(
    await db.clientRelationship.count({
      where: { userId: pluginUser.id, invitationId: pluginFixture.invitation.id },
    }),
    1,
  );
  assert.equal(
    await db.verifiedEmail.count({
      where: { userId: pluginUser.id, email: pluginFixture.email },
    }),
    1,
  );
  assert.equal(
    await db.clientTermsAcceptance.count({
      where: {
        userId: pluginUser.id,
        termsVersion: CLIENT_TERMS_VERSION,
      },
    }),
    1,
  );
  const firstSession = await pluginAuth.api.getSession({
    headers: new Headers({ cookie: pluginCookie }),
  });
  assert.ok(firstSession);
  assert.equal(firstSession!.user.id, pluginUser.id);
  assert.equal(firstSession!.user.email, pluginFixture.email);
  assert.equal(firstSession!.user.emailVerified, true);
  assert.equal(firstSession!.session.capability, "CLIENT");
  assert.equal(
    firstSession!.session.expiresAt.getTime(),
    pluginSessionRow.expiresAt.getTime(),
  );
  assert.equal(requireClientCapability(firstSession), pluginUser.id);
  assert.throws(
    () => requireTailorCapability(firstSession),
    (error: unknown) =>
      error instanceof RequestError && error.status === 403,
  );
  const secondLookup = await pluginAuth.api.getSession({
    headers: new Headers({ cookie: pluginCookie }),
  });
  assert.ok(secondLookup);
  assert.equal(
    secondLookup!.session.expiresAt.getTime(),
    firstSession!.session.expiresAt.getTime(),
  );
  assert.equal(
    (
      await db.session.findUniqueOrThrow({
        where: { id: pluginSessionRow.id },
      })
    ).expiresAt.getTime(),
    pluginSessionRow.expiresAt.getTime(),
  );
  const signOutResult = await pluginAuth.api.signOut({
    headers: new Headers({ cookie: pluginCookie }),
  });
  assert.equal(signOutResult.success, true);
  assert.equal(
    await db.session.findUnique({ where: { id: pluginSessionRow.id } }),
    null,
  );
  assert.equal(
    await pluginAuth.api.getSession({
      headers: new Headers({ cookie: pluginCookie }),
    }),
    null,
  );

  const pluginExpiryFixture = await createInvitationFixture("plugin-expiry");
  const pluginExpiryIssueNow = pluginClock + 61_000;
  const pluginExpiryIssued = await issueChallenge(
    pluginExpiryFixture,
    pluginExpiryIssueNow,
    2468,
  );
  pluginClock = pluginExpiryIssueNow + 1_000;
  const pluginExpiryResult = (await pluginApi.acceptClientInvitation({
    body: acceptanceBody({
      token: pluginExpiryFixture.token,
      email: pluginExpiryFixture.email,
      challengeId: pluginExpiryIssued.challenge.id,
      otp: pluginExpiryIssued.otp,
    }),
    headers: new Headers(),
    returnHeaders: true,
  })) as { headers: Headers; response: unknown };
  assert.deepEqual(pluginExpiryResult.response, { success: true });
  const pluginExpiryHeader = pluginExpiryResult.headers
    .getSetCookie()
    .find((entry) => entry.startsWith("better-auth.session_token="));
  assert.ok(pluginExpiryHeader);
  const pluginExpiryCookie = pluginExpiryHeader!.split(";", 1)[0];
  const pluginExpiryUser = await db.user.findUniqueOrThrow({
    where: { email: pluginExpiryFixture.email },
  });
  userIds.add(pluginExpiryUser.id);
  const pluginExpirySessionRow = await db.session.findFirstOrThrow({
    where: { userId: pluginExpiryUser.id },
  });
  if (pluginExpirySessionRow.ipAddress) trackIp(pluginExpirySessionRow.ipAddress);
  assert.ok(
    await pluginAuth.api.getSession({
      headers: new Headers({ cookie: pluginExpiryCookie }),
    }),
  );
  await db.session.update({
    where: { id: pluginExpirySessionRow.id },
    data: { expiresAt: new Date(Date.now() - 1_000) },
  });
  assert.equal(
    await pluginAuth.api.getSession({
      headers: new Headers({ cookie: pluginExpiryCookie }),
    }),
    null,
  );

  stage =
    "cookie failure after commit stays generic and retry does not duplicate relationships";
  let failureClock = 0;
  const failureAuth = createTestAuth({
    database: () => db,
    clock: () => failureClock,
    writeSessionCookie: async () => {
      throw new Error(
        "synthetic-cookie-write-failure-private-detail-session-token",
      );
    },
  });
  const failureApi = authApi(failureAuth);
  const failureFixture = await createInvitationFixture("cookie-failure");
  const failureIssueNow = Date.now() + 5_000;
  const failureIssued = await issueChallenge(
    failureFixture,
    failureIssueNow,
    3579,
  );
  failureClock = failureIssueNow + 1_000;
  const failureBody = acceptanceBody({
    token: failureFixture.token,
    email: failureFixture.email,
    challengeId: failureIssued.challenge.id,
    otp: failureIssued.otp,
  });
  const failureError = await expectApiFailure(
    () =>
      failureApi.acceptClientInvitation({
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
    /synthetic-cookie-write-failure|private-detail|@example|003579|session_token/i,
  );
  const failureAcceptedAt = failureClock;
  const failureUser = await db.user.findUniqueOrThrow({
    where: { email: failureFixture.email },
  });
  userIds.add(failureUser.id);
  assert.equal(failureUser.emailVerified, true);
  const failureVerifiedRows = await db.verifiedEmail.findMany({
    where: { userId: failureUser.id, email: failureFixture.email },
  });
  assert.equal(failureVerifiedRows.length, 1);
  const failureVerified = failureVerifiedRows[0];
  const failureTermsRows = await db.clientTermsAcceptance.findMany({
    where: { userId: failureUser.id, termsVersion: CLIENT_TERMS_VERSION },
  });
  assert.equal(failureTermsRows.length, 1);
  assert.equal(failureTermsRows[0].acceptedAt.getTime(), failureAcceptedAt);
  const failureInvitationRow = await db.clientInvitation.findUniqueOrThrow({
    where: { id: failureFixture.invitation.id },
  });
  assert.equal(failureInvitationRow.state, "ACCEPTED");
  assert.equal(failureInvitationRow.acceptedAt?.getTime(), failureAcceptedAt);
  assert.equal(failureInvitationRow.acceptedByUserId, failureUser.id);
  assert.equal(failureInvitationRow.acceptedEmailId, failureVerified.id);
  const failureRelationships = await db.clientRelationship.findMany({
    where: { userId: failureUser.id },
  });
  assert.equal(failureRelationships.length, 1);
  assert.equal(
    failureRelationships[0].invitationId,
    failureFixture.invitation.id,
  );
  assert.equal(failureRelationships[0].state, "ACTIVE");
  assert.equal(failureRelationships[0].verifiedEmailId, failureVerified.id);
  const failureSessions = await db.session.findMany({
    where: { userId: failureUser.id },
  });
  assert.equal(failureSessions.length, 1);
  assert.equal(failureSessions[0].capability, "CLIENT");
  assert.match(failureSessions[0].token, /^[0-9a-f]{64}$/);
  if (failureSessions[0].ipAddress) trackIp(failureSessions[0].ipAddress);
  const failureChallengeRow = await db.clientChallenge.findUniqueOrThrow({
    where: { id: failureIssued.challenge.id },
  });
  assert.equal(failureChallengeRow.state, "CONSUMED");
  assert.equal(failureChallengeRow.attempts, 0);

  failureClock += 1_000;
  const retryError = await expectApiFailure(
    () =>
      failureApi.acceptClientInvitation({
        body: failureBody,
        headers: new Headers(),
      }),
    400,
    /Unable to accept this invitation/,
  );
  assert.doesNotMatch(
    JSON.stringify({ message: retryError.message, body: retryError.body }),
    /@example|003579|session_token/i,
  );
  assert.equal(
    await db.user.count({ where: { email: failureFixture.email } }),
    1,
  );
  assert.equal(
    await db.verifiedEmail.count({
      where: { userId: failureUser.id, email: failureFixture.email },
    }),
    1,
  );
  assert.equal(
    await db.clientTermsAcceptance.count({ where: { userId: failureUser.id } }),
    1,
  );
  assert.equal(
    await db.clientRelationship.count({ where: { userId: failureUser.id } }),
    1,
  );
  assert.equal(
    await db.session.count({ where: { userId: failureUser.id } }),
    1,
  );
  const failureInvitationAfterRetry =
    await db.clientInvitation.findUniqueOrThrow({
      where: { id: failureFixture.invitation.id },
    });
  assert.equal(failureInvitationAfterRetry.state, "ACCEPTED");
  assert.equal(
    failureInvitationAfterRetry.acceptedAt?.getTime(),
    failureAcceptedAt,
  );
  const failureChallengeAfterRetry =
    await db.clientChallenge.findUniqueOrThrow({
      where: { id: failureIssued.challenge.id },
    });
  assert.equal(failureChallengeAfterRetry.state, "CONSUMED");
  assert.equal(failureChallengeAfterRetry.attempts, 0);

  const returningAfterCookieFailure = await issueReturningLoginChallenge(
    db,
    { email: failureFixture.email },
    {
      secret,
      ip: nextIp(),
      now: failureIssueNow + 61_000,
      otpSource: () => 4680,
    },
  );
  assert.equal(returningAfterCookieFailure.issued, true);
  assert.equal(
    await db.clientRelationship.count({ where: { userId: failureUser.id } }),
    1,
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
            /client-auth-acceptance\.test\.ts:\d+:\d+/,
          )?.[0],
        }
      : { name: "UnknownError" };

  console.error(
    "Client invitation acceptance integration check failed at: " + stage,
  );
  console.error("Failure details:", details);
} finally {
  try {
    await second?.$disconnect();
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
      "Client invitation acceptance fixture cleanup failed; review this test's synthetic fixtures.",
    );
  }
  await db.$disconnect();
}

if (failed) process.exitCode = 1;
else {
  console.log(
    "Guarded client invitation acceptance integration passed: atomic verified identity creation/reuse, immutable VerifiedEmail/Terms evidence, multi-relationship reuse, unverified rejection, concurrent single-use and identity-creation serialization, post-verification rollback and recovery, committed attempt/rate-limit accounting, eligibility and lifecycle invalidation, hardened Better Auth cookie retrieval/expiry/revocation, and cookie-failure/lost-response retry without duplicate relationships. Only synthetic fixtures were used.",
  );
}
