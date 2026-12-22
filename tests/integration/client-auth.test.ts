import assert from "node:assert/strict";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import {
  approvedAuthTarget,
  openApprovedAuthDatabase,
} from "../helpers/approved-auth-database.ts";
import type { VerifiedSessionInput } from "../../src/modules/auth/identity.ts";

const target = (() => {
  try {
    return approvedAuthTarget(process.argv.slice(2));
  } catch {
    console.error(
      "Client auth database tests refused. Supply --allow-write --database APPROVED_NAME_test for the isolated local test database.",
    );
    process.exit(1);
  }
})();
const db = await openApprovedAuthDatabase(target).catch(() => {
  console.error("Client auth test database identity or isolation could not be verified.");
  process.exit(1);
});

const { issueInvitation, cancelInvitation, reissueInvitation } = await import(
  "../../src/modules/invitation/service.ts"
);
const { updateCustomer } = await import("../../src/modules/customer/service.ts");
const { RequestError } = await import("../../src/lib/request.ts");
const {
  CLIENT_CHALLENGE_LIFETIME_MS,
  CLIENT_ISSUE_LIMIT_RULES,
  CLIENT_VERIFY_LIMIT_RULES,
  UNRESOLVED_CLIENT_IP,
} = await import("../../src/modules/client-auth/policy.ts");
const {
  createClientChallengeHash,
} = await import("../../src/modules/client-auth/otp.ts");
const {
  consumeClientChallengeIssueLimits,
  consumeClientChallengeVerificationLimits,
  normalizeClientIpSubject,
} = await import("../../src/modules/client-auth/rate-limit.ts");
const {
  issueInvitationChallenge,
  issueReturningLoginChallenge,
} = await import("../../src/modules/client-auth/service.ts");
const { verifyClientChallenge } = await import(
  "../../src/modules/client-auth/verification.ts"
);

const INVITATION_LIFETIME_MS = 72 * 60 * 60 * 1000;
const secret = "client-auth-integration-" + randomUUID();

const userIds: string[] = [];
const businessIds: string[] = [];
const customerIds: string[] = [];
const emails: string[] = [];
const trackedIps = new Set<string>();
let ipCounter = 0;

const identity = (userId: string): VerifiedSessionInput => ({
  user: { id: userId, emailVerified: true },
  session: { expiresAt: new Date(Date.now() + 60_000), capability: "TAILOR" },
});
const status = (code: number) => (error: unknown) =>
  error instanceof RequestError && error.status === code;
const addMs = (date: Date, delta: number) => new Date(date.getTime() + delta);
const hex64 = () => (randomUUID() + randomUUID()).replaceAll("-", "");

function uniqueEmail(label: string) {
  const email = `client-auth-${label}-${randomUUID()}@example.invalid`.toLowerCase();
  emails.push(email);
  return email;
}

function nextIp() {
  ipCounter += 1;
  const ip = `192.0.2.${ipCounter}`;
  trackedIps.add(ip);
  return ip;
}

function trackIp(ip: string | null) {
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
    for (const rule of [...CLIENT_ISSUE_LIMIT_RULES, ...CLIENT_VERIFY_LIMIT_RULES]) {
      if (rule.subject === "email") keys.add(limitKey(rule.scope, `email:${email}`));
    }
  }
  for (const ip of trackedIps) {
    for (const rule of [...CLIENT_ISSUE_LIMIT_RULES, ...CLIENT_VERIFY_LIMIT_RULES]) {
      if (rule.subject === "ip") keys.add(limitKey(rule.scope, `ip:${ip}`));
    }
  }
  return [...keys];
}

async function createUser(label: string, email = uniqueEmail(label)) {
  const id = randomUUID();
  await db.user.create({
    data: {
      id,
      name: `Synthetic ${label}`,
      email,
      emailVerified: true,
    },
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
      contactEmail: uniqueEmail(`${label}-contact`),
      ownerId,
    },
  });
  businessIds.push(id);
  return { id, name: `Synthetic ${label}` };
}

async function createCustomer(businessId: string, label: string, email: string | null) {
  const id = randomUUID();
  await db.customer.create({
    data: {
      id,
      businessId,
      fullName: `Synthetic ${label}`,
      email,
    },
  });
  customerIds.push(id);
  return { id, email };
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
  const createdAt = addMs(new Date(), -120_000);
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
      acceptedAt: addMs(createdAt, 60_000),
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
      createdAt: timestamp,
      authorizedAt: timestamp,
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

async function createReturningIdentity(label: string, fixedEmail?: string) {
  const email = fixedEmail ?? uniqueEmail(`${label}-returning`);
  const owner = await createUser(`${label}-owner`);
  const business = await createBusiness(owner.id, label);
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
  return { owner, business, customer, client, verified, invitation, relationship, email };
}

function invitationInput(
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

function returningInput(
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

let stage = "fixture setup";
let failed = false;
let second: Awaited<ReturnType<typeof openApprovedAuthDatabase>> | undefined;

try {
  stage = "invitation OTP issuance stores only a bound hash";
  const invitationFixture = await createInvitationFixture("issue");
  const issueNow = Date.now();
  const issued = await issueInvitationChallenge(
    db,
    {
      email: invitationFixture.email.toUpperCase(),
      invitationToken: invitationFixture.token,
    },
    {
      secret,
      ip: nextIp(),
      now: issueNow,
      otpSource: () => 1234,
    },
  );
  assert.equal(issued.issued, true);
  if (!issued.issued) throw new Error("Invitation challenge was not issued.");
  assert.equal(issued.otp, "001234");
  assert.equal(issued.challenge.email, invitationFixture.email);
  assert.equal(issued.challenge.purpose, "INVITATION");
  assert.equal(issued.challenge.invitationId, invitationFixture.invitation.id);
  assert.equal(issued.challenge.createdAt.getTime(), issueNow);
  assert.equal(issued.challenge.expiresAt.getTime(), issueNow + CLIENT_CHALLENGE_LIFETIME_MS);
  const storedInvitationChallenge = await db.clientChallenge.findUniqueOrThrow({
    where: { id: issued.challenge.id },
  });
  assert.equal(storedInvitationChallenge.state, "PENDING");
  assert.equal(storedInvitationChallenge.attempts, 0);
  assert.match(storedInvitationChallenge.codeHash, /^[0-9a-f]{64}$/);
  assert.equal(
    storedInvitationChallenge.expiresAt.getTime() -
      storedInvitationChallenge.createdAt.getTime(),
    CLIENT_CHALLENGE_LIFETIME_MS,
  );
  assert.equal(
    storedInvitationChallenge.codeHash,
    createClientChallengeHash(
      {
        challengeId: storedInvitationChallenge.id,
        purpose: "INVITATION",
        email: invitationFixture.email,
        invitationId: invitationFixture.invitation.id,
        userId: null,
        verifiedEmailId: null,
      },
      "001234",
      secret,
    ),
  );
  assert.doesNotMatch(JSON.stringify(storedInvitationChallenge), /001234/);
  assert.doesNotMatch(JSON.stringify(issued.challenge), /001234|codeHash/);

  const wrongTokenEmail = uniqueEmail("wrong-token");
  assert.deepEqual(
    await issueInvitationChallenge(
      db,
      {
        email: wrongTokenEmail,
        invitationToken: randomBytes(32).toString("base64url"),
      },
      { secret, ip: nextIp(), now: Date.now(), otpSource: () => 1234 },
    ),
    { issued: false, reason: "ineligible" },
  );
  const wrongEmail = uniqueEmail("wrong-email");
  assert.deepEqual(
    await issueInvitationChallenge(
      db,
      {
        email: wrongEmail,
        invitationToken: invitationFixture.token,
      },
      { secret, ip: nextIp(), now: Date.now(), otpSource: () => 1234 },
    ),
    { issued: false, reason: "ineligible" },
  );

  const expiredFixture = await createInvitationFixture("expired");
  assert.deepEqual(
    await issueInvitationChallenge(
      db,
      {
        email: expiredFixture.email,
        invitationToken: expiredFixture.token,
      },
      {
        secret,
        ip: nextIp(),
        now: expiredFixture.invitation.expiresAt.getTime(),
        otpSource: () => 1234,
      },
    ),
    { issued: false, reason: "ineligible" },
  );

  const cancelledFixture = await createInvitationFixture("cancelled");
  await cancelInvitation(
    db,
    identity(cancelledFixture.owner.id),
    cancelledFixture.customer.id,
    cancelledFixture.invitation.id,
  );
  assert.deepEqual(
    await issueInvitationChallenge(
      db,
      {
        email: cancelledFixture.email,
        invitationToken: cancelledFixture.token,
      },
      { secret, ip: nextIp(), now: Date.now(), otpSource: () => 1234 },
    ),
    { issued: false, reason: "ineligible" },
  );

  stage = "returning-login issuance requires current verified identity and active relationship";
  const returningFixture = await createReturningIdentity("returning");
  const returningNow = Date.now();
  const returningIssued = await issueReturningLoginChallenge(
    db,
    { email: returningFixture.email.toUpperCase() },
    { secret, ip: nextIp(), now: returningNow, otpSource: () => 77 },
  );
  assert.equal(returningIssued.issued, true);
  if (!returningIssued.issued) throw new Error("Returning challenge was not issued.");
  assert.equal(returningIssued.otp, "000077");
  assert.equal(returningIssued.challenge.purpose, "RETURNING_LOGIN");
  assert.equal(returningIssued.challenge.invitationId, null);
  assert.equal(returningIssued.challenge.userId, returningFixture.client.id);
  assert.equal(
    returningIssued.challenge.verifiedEmailId,
    returningFixture.verified.id,
  );
  const storedReturningChallenge = await db.clientChallenge.findUniqueOrThrow({
    where: { id: returningIssued.challenge.id },
  });
  assert.equal(
    storedReturningChallenge.codeHash,
    createClientChallengeHash(
      {
        challengeId: storedReturningChallenge.id,
        purpose: "RETURNING_LOGIN",
        email: returningFixture.email,
        invitationId: null,
        userId: returningFixture.client.id,
        verifiedEmailId: returningFixture.verified.id,
      },
      "000077",
      secret,
    ),
  );
  assert.equal(
    storedReturningChallenge.expiresAt.getTime() -
      storedReturningChallenge.createdAt.getTime(),
    CLIENT_CHALLENGE_LIFETIME_MS,
  );
  assert.doesNotMatch(JSON.stringify(storedReturningChallenge), /000077/);

  assert.deepEqual(
    await issueReturningLoginChallenge(
      db,
      { email: uniqueEmail("unknown-returning") },
      { secret, ip: nextIp(), now: Date.now(), otpSource: () => 77 },
    ),
    { issued: false, reason: "ineligible" },
  );

  const unverifiedReturning = await createReturningIdentity("unverified");
  await db.user.update({
    where: { id: unverifiedReturning.client.id },
    data: { emailVerified: false },
  });
  assert.deepEqual(
    await issueReturningLoginChallenge(
      db,
      { email: unverifiedReturning.email },
      { secret, ip: nextIp(), now: Date.now(), otpSource: () => 77 },
    ),
    { issued: false, reason: "ineligible" },
  );

  const revokedReturning = await createReturningIdentity("revoked-issuance");
  await db.clientRelationship.update({
    where: { id: revokedReturning.relationship.id },
    data: {
      state: "REVOKED",
      revokedAt: addMs(revokedReturning.relationship.authorizedAt, 1),
    },
  });
  assert.deepEqual(
    await issueReturningLoginChallenge(
      db,
      { email: revokedReturning.email },
      { secret, ip: nextIp(), now: Date.now(), otpSource: () => 77 },
    ),
    { issued: false, reason: "ineligible" },
  );

  const historicalEmail = uniqueEmail("historical-old");
  const historical = await createReturningIdentity("historical", historicalEmail);
  const currentEmail = uniqueEmail("historical-current");
  await db.user.update({
    where: { id: historical.client.id },
    data: { email: currentEmail, emailVerified: true },
  });
  assert.deepEqual(
    await issueReturningLoginChallenge(
      db,
      { email: historicalEmail },
      { secret, ip: nextIp(), now: Date.now(), otpSource: () => 77 },
    ),
    { issued: false, reason: "ineligible" },
  );
  assert.deepEqual(
    await issueReturningLoginChallenge(
      db,
      { email: currentEmail },
      { secret, ip: nextIp(), now: Date.now(), otpSource: () => 77 },
    ),
    { issued: false, reason: "ineligible" },
  );

  stage = "supersession shares one pending slot per normalized email";
  const slotFixture = await createInvitationFixture("slot");
  const slotStart = Date.now();
  const firstSlot = await issueInvitationChallenge(
    db,
    { email: slotFixture.email, invitationToken: slotFixture.token },
    { secret, ip: nextIp(), now: slotStart, otpSource: () => 111_111 },
  );
  assert.equal(firstSlot.issued, true);
  if (!firstSlot.issued) throw new Error("First slot challenge was not issued.");
  const secondSlot = await issueInvitationChallenge(
    db,
    { email: slotFixture.email, invitationToken: slotFixture.token },
    {
      secret,
      ip: nextIp(),
      now: slotStart + 61_000,
      otpSource: () => 222_222,
    },
  );
  assert.equal(secondSlot.issued, true);
  if (!secondSlot.issued) throw new Error("Second slot challenge was not issued.");
  const firstSlotRow = await db.clientChallenge.findUniqueOrThrow({
    where: { id: firstSlot.challenge.id },
  });
  assert.equal(firstSlotRow.state, "SUPERSEDED");
  assert.ok(firstSlotRow.supersededAt);
  assert.ok(
    firstSlotRow.supersededAt!.getTime() >= firstSlotRow.createdAt.getTime(),
  );
  assert.equal(
    await db.clientChallenge.count({
      where: { email: slotFixture.email, state: "PENDING" },
    }),
    1,
  );
  const slotReturning = await createReturningIdentity("slot", slotFixture.email);
  const returningSlot = await issueReturningLoginChallenge(
    db,
    { email: slotFixture.email },
    {
      secret,
      ip: nextIp(),
      now: slotStart + 122_000,
      otpSource: () => 333_333,
    },
  );
  assert.equal(returningSlot.issued, true);
  if (!returningSlot.issued) throw new Error("Returning slot challenge was not issued.");
  const secondSlotRow = await db.clientChallenge.findUniqueOrThrow({
    where: { id: secondSlot.challenge.id },
  });
  assert.equal(secondSlotRow.state, "SUPERSEDED");
  assert.equal(returningSlot.challenge.userId, slotReturning.client.id);
  assert.equal(returningSlot.challenge.invitationId, null);
  assert.equal(
    await db.clientChallenge.count({
      where: { email: slotFixture.email, state: "PENDING" },
    }),
    1,
  );
  assert.equal(
    await db.clientChallenge.count({
      where: { email: slotFixture.email, state: "SUPERSEDED" },
    }),
    2,
  );

  stage = "verification exact binding, attempt accounting, consumption and expiry";
  const verifyFixture = await createInvitationFixture("verify");
  const verifyStart = Date.now();
  const verifyIssued = await issueInvitationChallenge(
    db,
    {
      email: verifyFixture.email,
      invitationToken: verifyFixture.token,
    },
    { secret, ip: nextIp(), now: verifyStart, otpSource: () => 246_810 },
  );
  assert.equal(verifyIssued.issued, true);
  if (!verifyIssued.issued) throw new Error("Verification challenge was not issued.");
  const verifyCorrect = invitationInput(
    verifyIssued.challenge.id,
    verifyFixture.email,
    verifyFixture.invitation.id,
    "246810",
  );
  const wrongChallengeId = await db.$transaction((tx) =>
    verifyClientChallenge(
      tx,
      { ...verifyCorrect, challengeId: randomUUID() },
      {
        secret,
        expectedPurpose: "INVITATION",
        ip: nextIp(),
        now: verifyStart + 1,
      },
    ),
  );
  assert.deepEqual(wrongChallengeId, { verified: false, reason: "invalid" });
  const wrongVerifyEmail = uniqueEmail("verify-wrong-email");
  const wrongEmailResult = await db.$transaction((tx) =>
    verifyClientChallenge(
      tx,
      { ...verifyCorrect, email: wrongVerifyEmail },
      {
        secret,
        expectedPurpose: "INVITATION",
        ip: nextIp(),
        now: verifyStart + 2,
      },
    ),
  );
  assert.deepEqual(wrongEmailResult, { verified: false, reason: "invalid" });
  const wrongInvitation = await db.$transaction((tx) =>
    verifyClientChallenge(
      tx,
      { ...verifyCorrect, invitationId: randomUUID() },
      {
        secret,
        expectedPurpose: "INVITATION",
        ip: nextIp(),
        now: verifyStart + 3,
      },
    ),
  );
  assert.deepEqual(wrongInvitation, { verified: false, reason: "invalid" });
  const wrongPurpose = await db.$transaction((tx) =>
    verifyClientChallenge(tx, verifyCorrect, {
      secret,
      expectedPurpose: "RETURNING_LOGIN",
      ip: nextIp(),
      now: verifyStart + 4,
    }),
  );
  assert.deepEqual(wrongPurpose, { verified: false, reason: "invalid" });
  let verifyRow = await db.clientChallenge.findUniqueOrThrow({
    where: { id: verifyIssued.challenge.id },
  });
  assert.equal(verifyRow.attempts, 0);
  assert.equal(verifyRow.state, "PENDING");

  const wrongOtp = await db.$transaction((tx) =>
    verifyClientChallenge(
      tx,
      { ...verifyCorrect, otp: "000000" },
      {
        secret,
        expectedPurpose: "INVITATION",
        ip: nextIp(),
        now: verifyStart + 5,
      },
    ),
  );
  assert.deepEqual(wrongOtp, { verified: false, reason: "invalid" });
  verifyRow = await db.clientChallenge.findUniqueOrThrow({
    where: { id: verifyIssued.challenge.id },
  });
  assert.equal(verifyRow.attempts, 1);
  assert.equal(verifyRow.state, "PENDING");

  const verified = await db.$transaction((tx) =>
    verifyClientChallenge(tx, verifyCorrect, {
      secret,
      expectedPurpose: "INVITATION",
      ip: nextIp(),
      now: verifyStart + 6,
    }),
  );
  assert.equal(verified.verified, true);
  if (!verified.verified) throw new Error("Verification did not succeed.");
  assert.equal(verified.challenge.id, verifyIssued.challenge.id);
  verifyRow = await db.clientChallenge.findUniqueOrThrow({
    where: { id: verifyIssued.challenge.id },
  });
  assert.equal(verifyRow.state, "CONSUMED");
  assert.equal(verifyRow.attempts, 1);
  assert.equal(verifyRow.consumedAt?.getTime(), verifyStart + 6);
  const reused = await db.$transaction((tx) =>
    verifyClientChallenge(tx, verifyCorrect, {
      secret,
      expectedPurpose: "INVITATION",
      ip: nextIp(),
      now: verifyStart + 7,
    }),
  );
  assert.deepEqual(reused, { verified: false, reason: "invalid" });
  verifyRow = await db.clientChallenge.findUniqueOrThrow({
    where: { id: verifyIssued.challenge.id },
  });
  assert.equal(verifyRow.state, "CONSUMED");
  assert.equal(verifyRow.attempts, 1);

  const expiryFixture = await createInvitationFixture("expiry");
  const expiryStart = Date.now();
  const expiryIssued = await issueInvitationChallenge(
    db,
    { email: expiryFixture.email, invitationToken: expiryFixture.token },
    { secret, ip: nextIp(), now: expiryStart, otpSource: () => 135_790 },
  );
  assert.equal(expiryIssued.issued, true);
  if (!expiryIssued.issued) throw new Error("Expiry challenge was not issued.");
  const expiryCorrect = invitationInput(
    expiryIssued.challenge.id,
    expiryFixture.email,
    expiryFixture.invitation.id,
    "135790",
  );
  const exactExpiry = await db.$transaction((tx) =>
    verifyClientChallenge(tx, expiryCorrect, {
      secret,
      expectedPurpose: "INVITATION",
      ip: nextIp(),
      now: expiryIssued.challenge.expiresAt.getTime(),
    }),
  );
  assert.deepEqual(exactExpiry, { verified: false, reason: "invalid" });
  let expiryRow = await db.clientChallenge.findUniqueOrThrow({
    where: { id: expiryIssued.challenge.id },
  });
  assert.equal(expiryRow.state, "PENDING");
  assert.equal(expiryRow.attempts, 0);
  const justBeforeExpiry = await db.$transaction((tx) =>
    verifyClientChallenge(
      tx,
      { ...expiryCorrect, otp: "000000" },
      {
        secret,
        expectedPurpose: "INVITATION",
        ip: nextIp(),
        now: expiryIssued.challenge.expiresAt.getTime() - 1,
      },
    ),
  );
  assert.deepEqual(justBeforeExpiry, { verified: false, reason: "invalid" });
  expiryRow = await db.clientChallenge.findUniqueOrThrow({
    where: { id: expiryIssued.challenge.id },
  });
  assert.equal(expiryRow.attempts, 1);

  const attemptsFixture = await createInvitationFixture("attempts");
  const attemptsStart = Date.now();
  const attemptsIssued = await issueInvitationChallenge(
    db,
    { email: attemptsFixture.email, invitationToken: attemptsFixture.token },
    { secret, ip: nextIp(), now: attemptsStart, otpSource: () => 112_233 },
  );
  assert.equal(attemptsIssued.issued, true);
  if (!attemptsIssued.issued) throw new Error("Attempts challenge was not issued.");
  const attemptsCorrect = invitationInput(
    attemptsIssued.challenge.id,
    attemptsFixture.email,
    attemptsFixture.invitation.id,
    "112233",
  );
  for (let attempt = 1; attempt <= 3; attempt++) {
    const result = await db.$transaction((tx) =>
      verifyClientChallenge(
        tx,
        { ...attemptsCorrect, otp: "999999" },
        {
          secret,
          expectedPurpose: "INVITATION",
          ip: nextIp(),
          now: attemptsStart + attempt,
        },
      ),
    );
    assert.deepEqual(result, { verified: false, reason: "invalid" });
    const attemptRow: { attempts: number; state: string } =
      await db.clientChallenge.findUniqueOrThrow({
        where: { id: attemptsIssued.challenge.id },
        select: { attempts: true, state: true },
      });
    assert.equal(attemptRow.attempts, attempt);
    assert.equal(attemptRow.state, "PENDING");
  }
  const exhausted = await db.$transaction((tx) =>
    verifyClientChallenge(tx, attemptsCorrect, {
      secret,
      expectedPurpose: "INVITATION",
      ip: nextIp(),
      now: attemptsStart + 4,
    }),
  );
  assert.deepEqual(exhausted, { verified: false, reason: "invalid" });
  const exhaustedRow = await db.clientChallenge.findUniqueOrThrow({
    where: { id: attemptsIssued.challenge.id },
  });
  assert.equal(exhaustedRow.attempts, 3);
  assert.equal(exhaustedRow.state, "PENDING");

  const returningVerifyFixture = await createReturningIdentity("verify-returning");
  const returningVerifyStart = Date.now();
  const returningVerifyIssued = await issueReturningLoginChallenge(
    db,
    { email: returningVerifyFixture.email },
    {
      secret,
      ip: nextIp(),
      now: returningVerifyStart,
      otpSource: () => 445_566,
    },
  );
  assert.equal(returningVerifyIssued.issued, true);
  if (!returningVerifyIssued.issued) {
    throw new Error("Returning verification challenge was not issued.");
  }
  const returningVerifyCorrect = returningInput(
    returningVerifyIssued.challenge.id,
    returningVerifyFixture.email,
    returningVerifyFixture.client.id,
    returningVerifyFixture.verified.id,
    "445566",
  );
  const wrongReturningBinding = await db.$transaction((tx) =>
    verifyClientChallenge(
      tx,
      { ...returningVerifyCorrect, userId: randomUUID() },
      {
        secret,
        expectedPurpose: "RETURNING_LOGIN",
        ip: nextIp(),
        now: returningVerifyStart + 1,
      },
    ),
  );
  assert.deepEqual(wrongReturningBinding, { verified: false, reason: "invalid" });
  const returningVerified = await db.$transaction((tx) =>
    verifyClientChallenge(tx, returningVerifyCorrect, {
      secret,
      expectedPurpose: "RETURNING_LOGIN",
      ip: nextIp(),
      now: returningVerifyStart + 2,
    }),
  );
  assert.equal(returningVerified.verified, true);
  const returningVerifyRow = await db.clientChallenge.findUniqueOrThrow({
    where: { id: returningVerifyIssued.challenge.id },
  });
  assert.equal(returningVerifyRow.state, "CONSUMED");
  assert.equal(returningVerifyRow.attempts, 0);
  assert.equal(
    returningVerifyRow.consumedAt?.getTime(),
    returningVerifyStart + 2,
  );

  const revokedVerifyFixture = await createReturningIdentity("verify-revoked");
  const revokedVerifyStart = Date.now();
  const revokedVerifyIssued = await issueReturningLoginChallenge(
    db,
    { email: revokedVerifyFixture.email },
    {
      secret,
      ip: nextIp(),
      now: revokedVerifyStart,
      otpSource: () => 556_677,
    },
  );
  assert.equal(revokedVerifyIssued.issued, true);
  if (!revokedVerifyIssued.issued) {
    throw new Error("Revoked verification challenge was not issued.");
  }
  await db.clientRelationship.update({
    where: { id: revokedVerifyFixture.relationship.id },
    data: {
      state: "REVOKED",
      revokedAt: addMs(revokedVerifyFixture.relationship.authorizedAt, 1),
    },
  });
  const revokedVerify = await db.$transaction((tx) =>
    verifyClientChallenge(
      tx,
      returningInput(
        revokedVerifyIssued.challenge.id,
        revokedVerifyFixture.email,
        revokedVerifyFixture.client.id,
        revokedVerifyFixture.verified.id,
        "556677",
      ),
      {
        secret,
        expectedPurpose: "RETURNING_LOGIN",
        ip: nextIp(),
        now: revokedVerifyStart + 1,
      },
    ),
  );
  assert.deepEqual(revokedVerify, { verified: false, reason: "invalid" });
  const revokedVerifyRow = await db.clientChallenge.findUniqueOrThrow({
    where: { id: revokedVerifyIssued.challenge.id },
  });
  assert.equal(revokedVerifyRow.state, "PENDING");
  assert.equal(revokedVerifyRow.attempts, 0);

  stage = "verification and failed attempts participate in caller transactions";
  const rollbackFixture = await createInvitationFixture("rollback");
  const rollbackStart = Date.now();
  const rollbackIssued = await issueInvitationChallenge(
    db,
    { email: rollbackFixture.email, invitationToken: rollbackFixture.token },
    { secret, ip: nextIp(), now: rollbackStart, otpSource: () => 102_030 },
  );
  assert.equal(rollbackIssued.issued, true);
  if (!rollbackIssued.issued) throw new Error("Rollback challenge was not issued.");
  const rollbackCorrect = invitationInput(
    rollbackIssued.challenge.id,
    rollbackFixture.email,
    rollbackFixture.invitation.id,
    "102030",
  );
  await assert.rejects(
    db.$transaction(async (tx) => {
      const result = await verifyClientChallenge(
        tx,
        { ...rollbackCorrect, otp: "000000" },
        {
          secret,
          expectedPurpose: "INVITATION",
          ip: nextIp(),
          now: rollbackStart + 1,
        },
      );
      assert.equal(result.verified, false);
      throw new Error("abort wrong attempt");
    }),
    /abort wrong attempt/,
  );
  let rollbackRow = await db.clientChallenge.findUniqueOrThrow({
    where: { id: rollbackIssued.challenge.id },
  });
  assert.equal(rollbackRow.attempts, 0);
  assert.equal(rollbackRow.state, "PENDING");

  await assert.rejects(
    db.$transaction(async (tx) => {
      const result = await verifyClientChallenge(tx, rollbackCorrect, {
        secret,
        expectedPurpose: "INVITATION",
        ip: nextIp(),
        now: rollbackStart + 2,
      });
      assert.equal(result.verified, true);
      throw new Error("abort finalization");
    }),
    /abort finalization/,
  );
  rollbackRow = await db.clientChallenge.findUniqueOrThrow({
    where: { id: rollbackIssued.challenge.id },
  });
  assert.equal(rollbackRow.state, "PENDING");
  assert.equal(rollbackRow.consumedAt, null);
  assert.equal(rollbackRow.attempts, 0);

  const committedWrong = await db.$transaction((tx) =>
    verifyClientChallenge(
      tx,
      { ...rollbackCorrect, otp: "000000" },
      {
        secret,
        expectedPurpose: "INVITATION",
        ip: nextIp(),
        now: rollbackStart + 3,
      },
    ),
  );
  assert.deepEqual(committedWrong, { verified: false, reason: "invalid" });
  rollbackRow = await db.clientChallenge.findUniqueOrThrow({
    where: { id: rollbackIssued.challenge.id },
  });
  assert.equal(rollbackRow.attempts, 1);
  assert.equal(rollbackRow.state, "PENDING");
  const committedCorrect = await db.$transaction((tx) =>
    verifyClientChallenge(tx, rollbackCorrect, {
      secret,
      expectedPurpose: "INVITATION",
      ip: nextIp(),
      now: rollbackStart + 4,
    }),
  );
  assert.equal(committedCorrect.verified, true);
  rollbackRow = await db.clientChallenge.findUniqueOrThrow({
    where: { id: rollbackIssued.challenge.id },
  });
  assert.equal(rollbackRow.state, "CONSUMED");
  assert.equal(rollbackRow.attempts, 1);

  stage = "concurrent issuance and verification preserve one attempt cap and one pending slot";
  second = await openApprovedAuthDatabase(target);

  const concurrentVerifyFixture = await createInvitationFixture("concurrent-verify");
  const concurrentVerifyStart = Date.now();
  const concurrentVerifyIssued = await issueInvitationChallenge(
    db,
    {
      email: concurrentVerifyFixture.email,
      invitationToken: concurrentVerifyFixture.token,
    },
    {
      secret,
      ip: nextIp(),
      now: concurrentVerifyStart,
      otpSource: () => 654_321,
    },
  );
  assert.equal(concurrentVerifyIssued.issued, true);
  if (!concurrentVerifyIssued.issued) {
    throw new Error("Concurrent verification challenge was not issued.");
  }
  const concurrentCorrect = invitationInput(
    concurrentVerifyIssued.challenge.id,
    concurrentVerifyFixture.email,
    concurrentVerifyFixture.invitation.id,
    "654321",
  );
  const concurrentCorrectWrong = await Promise.all([
    db.$transaction((tx) =>
      verifyClientChallenge(tx, concurrentCorrect, {
        secret,
        expectedPurpose: "INVITATION",
        ip: nextIp(),
        now: concurrentVerifyStart + 1,
      }),
    ),
    second.$transaction((tx) =>
      verifyClientChallenge(
        tx,
        { ...concurrentCorrect, otp: "000000" },
        {
          secret,
          expectedPurpose: "INVITATION",
          ip: nextIp(),
          now: concurrentVerifyStart + 1,
        },
      ),
    ),
  ]);
  assert.equal(
    concurrentCorrectWrong.filter((result) => result.verified).length,
    1,
  );
  const concurrentRow = await db.clientChallenge.findUniqueOrThrow({
    where: { id: concurrentVerifyIssued.challenge.id },
  });
  assert.equal(concurrentRow.state, "CONSUMED");
  assert.ok(concurrentRow.attempts <= 1);
  assert.ok(concurrentRow.consumedAt);

  const twoCorrectFixture = await createInvitationFixture("two-correct");
  const twoCorrectStart = Date.now();
  const twoCorrectIssued = await issueInvitationChallenge(
    db,
    { email: twoCorrectFixture.email, invitationToken: twoCorrectFixture.token },
    { secret, ip: nextIp(), now: twoCorrectStart, otpSource: () => 765_432 },
  );
  assert.equal(twoCorrectIssued.issued, true);
  if (!twoCorrectIssued.issued) throw new Error("Two-correct challenge was not issued.");
  const twoCorrectInput = invitationInput(
    twoCorrectIssued.challenge.id,
    twoCorrectFixture.email,
    twoCorrectFixture.invitation.id,
    "765432",
  );
  const twoCorrectResults = await Promise.all([
    db.$transaction((tx) =>
      verifyClientChallenge(tx, twoCorrectInput, {
        secret,
        expectedPurpose: "INVITATION",
        ip: nextIp(),
        now: twoCorrectStart + 1,
      }),
    ),
    second.$transaction((tx) =>
      verifyClientChallenge(tx, twoCorrectInput, {
        secret,
        expectedPurpose: "INVITATION",
        ip: nextIp(),
        now: twoCorrectStart + 1,
      }),
    ),
  ]);
  assert.equal(twoCorrectResults.filter((result) => result.verified).length, 1);
  const twoCorrectRow = await db.clientChallenge.findUniqueOrThrow({
    where: { id: twoCorrectIssued.challenge.id },
  });
  assert.equal(twoCorrectRow.state, "CONSUMED");
  assert.equal(twoCorrectRow.attempts, 0);

  const concurrentIssueFixture = await createInvitationFixture("concurrent-issue");
  const concurrentIssueStart = Date.now();
  const concurrentIssueResults = await Promise.allSettled([
    issueInvitationChallenge(
      db,
      {
        email: concurrentIssueFixture.email,
        invitationToken: concurrentIssueFixture.token,
      },
      {
        secret,
        ip: nextIp(),
        now: concurrentIssueStart,
        otpSource: () => 123_456,
      },
    ),
    second === undefined
      ? Promise.reject(new Error("Second database client missing."))
      : issueInvitationChallenge(
          second,
          {
            email: concurrentIssueFixture.email,
            invitationToken: concurrentIssueFixture.token,
          },
          {
            secret,
            ip: nextIp(),
            now: concurrentIssueStart,
            otpSource: () => 654_321,
          },
        ),
  ]);
  assert.equal(
    concurrentIssueResults.filter((result) => result.status === "fulfilled").length,
    1,
  );
  const concurrentIssueRejected = concurrentIssueResults.find(
    (result): result is PromiseRejectedResult => result.status === "rejected",
  );
  assert.ok(concurrentIssueRejected);
  assert.equal(status(429)(concurrentIssueRejected.reason), true);
  assert.equal(
    await db.clientChallenge.count({
      where: { email: concurrentIssueFixture.email, state: "PENDING" },
    }),
    1,
  );

  stage = "invitation cancellation, reissue and email correction supersede challenges";
  const cancelFixture = await createInvitationFixture("cancel-lifecycle");
  const cancelIssued = await issueInvitationChallenge(
    db,
    { email: cancelFixture.email, invitationToken: cancelFixture.token },
    { secret, ip: nextIp(), now: Date.now(), otpSource: () => 111_222 },
  );
  assert.equal(cancelIssued.issued, true);
  if (!cancelIssued.issued) throw new Error("Cancel challenge was not issued.");
  await cancelInvitation(
    db,
    identity(cancelFixture.owner.id),
    cancelFixture.customer.id,
    cancelFixture.invitation.id,
  );
  let cancelledChallengeRow = await db.clientChallenge.findUniqueOrThrow({
    where: { id: cancelIssued.challenge.id },
  });
  assert.equal(cancelledChallengeRow.state, "SUPERSEDED");
  const cancelledVerify = await db.$transaction((tx) =>
    verifyClientChallenge(
      tx,
      invitationInput(
        cancelIssued.challenge.id,
        cancelFixture.email,
        cancelFixture.invitation.id,
        "111222",
      ),
      {
        secret,
        expectedPurpose: "INVITATION",
        ip: nextIp(),
        now: Date.now(),
      },
    ),
  );
  assert.deepEqual(cancelledVerify, { verified: false, reason: "invalid" });
  cancelledChallengeRow = await db.clientChallenge.findUniqueOrThrow({
    where: { id: cancelIssued.challenge.id },
  });
  assert.equal(cancelledChallengeRow.attempts, 0);

  const reissueFixture = await createInvitationFixture("reissue-lifecycle");
  const reissueIssued = await issueInvitationChallenge(
    db,
    { email: reissueFixture.email, invitationToken: reissueFixture.token },
    { secret, ip: nextIp(), now: Date.now(), otpSource: () => 222_333 },
  );
  assert.equal(reissueIssued.issued, true);
  if (!reissueIssued.issued) throw new Error("Reissue challenge was not issued.");
  const reissued = await reissueInvitation(
    db,
    identity(reissueFixture.owner.id),
    reissueFixture.customer.id,
  );
  assert.equal(reissued.invitation.state, "PENDING");
  const reissuedChallengeRow = await db.clientChallenge.findUniqueOrThrow({
    where: { id: reissueIssued.challenge.id },
  });
  assert.equal(reissuedChallengeRow.state, "SUPERSEDED");
  const reissuedVerify = await db.$transaction((tx) =>
    verifyClientChallenge(
      tx,
      invitationInput(
        reissueIssued.challenge.id,
        reissueFixture.email,
        reissueFixture.invitation.id,
        "222333",
      ),
      {
        secret,
        expectedPurpose: "INVITATION",
        ip: nextIp(),
        now: Date.now(),
      },
    ),
  );
  assert.deepEqual(reissuedVerify, { verified: false, reason: "invalid" });

  const correctionFixture = await createInvitationFixture("correction-lifecycle");
  const correctionIssued = await issueInvitationChallenge(
    db,
    { email: correctionFixture.email, invitationToken: correctionFixture.token },
    { secret, ip: nextIp(), now: Date.now(), otpSource: () => 333_444 },
  );
  assert.equal(correctionIssued.issued, true);
  if (!correctionIssued.issued) throw new Error("Correction challenge was not issued.");
  const correctedEmail = uniqueEmail("correction-new");
  await updateCustomer(
    db,
    identity(correctionFixture.owner.id),
    correctionFixture.customer.id,
    { email: correctedEmail },
  );
  const correctedInvitation = await db.clientInvitation.findUniqueOrThrow({
    where: { id: correctionFixture.invitation.id },
  });
  assert.equal(correctedInvitation.state, "CANCELLED");
  const correctedChallengeRow = await db.clientChallenge.findUniqueOrThrow({
    where: { id: correctionIssued.challenge.id },
  });
  assert.equal(correctedChallengeRow.state, "SUPERSEDED");
  const correctedVerify = await db.$transaction((tx) =>
    verifyClientChallenge(
      tx,
      invitationInput(
        correctionIssued.challenge.id,
        correctionFixture.email,
        correctionFixture.invitation.id,
        "333444",
      ),
      {
        secret,
        expectedPurpose: "INVITATION",
        ip: nextIp(),
        now: Date.now(),
      },
    ),
  );
  assert.deepEqual(correctedVerify, { verified: false, reason: "invalid" });

  stage = "persistent hashed issue and verification rate limits";
  const issueLimitEmail = uniqueEmail("issue-limit");
  const issueLimitIp = nextIp();
  const issueLimitNow = Date.now();
  assert.equal(
    await consumeClientChallengeIssueLimits(
      db,
      secret,
      issueLimitEmail,
      issueLimitIp,
      issueLimitNow,
    ),
    true,
  );
  assert.equal(
    await consumeClientChallengeIssueLimits(
      second,
      secret,
      issueLimitEmail,
      issueLimitIp,
      issueLimitNow,
    ),
    false,
  );
  const issueCooldownRow = await db.rateLimit.findUniqueOrThrow({
    where: {
      key: limitKey(
        "client-challenge-issue-email-cooldown",
        `email:${issueLimitEmail}`,
      ),
    },
  });
  assert.equal(issueCooldownRow.count, 1);
  const issueHourRow = await db.rateLimit.findUniqueOrThrow({
    where: {
      key: limitKey("client-challenge-issue-email-hour", `email:${issueLimitEmail}`),
    },
  });
  assert.equal(issueHourRow.count, 2);
  assert.doesNotMatch(issueCooldownRow.key, /@example\.invalid/);
  assert.doesNotMatch(issueHourRow.key, new RegExp(issueLimitIp.replaceAll(".", "\\.")));
  assert.equal(
    await consumeClientChallengeIssueLimits(
      db,
      secret,
      issueLimitEmail,
      issueLimitIp,
      issueLimitNow + 61_000,
    ),
    true,
  );

  const verifyLimitEmail = uniqueEmail("verify-limit");
  const verifyLimitIp = nextIp();
  const verifyLimitNow = Date.now();
  for (let attempt = 0; attempt < 10; attempt++) {
    assert.equal(
      await consumeClientChallengeVerificationLimits(
        db,
        secret,
        verifyLimitEmail,
        verifyLimitIp,
        verifyLimitNow,
      ),
      true,
    );
  }
  assert.equal(
    await consumeClientChallengeVerificationLimits(
      db,
      secret,
      verifyLimitEmail,
      verifyLimitIp,
      verifyLimitNow,
    ),
    false,
  );
  const verifyEmailRow = await db.rateLimit.findUniqueOrThrow({
    where: {
      key: limitKey(
        "client-challenge-verify-email",
        `email:${verifyLimitEmail}`,
      ),
    },
  });
  assert.equal(verifyEmailRow.count, 10);
  assert.doesNotMatch(verifyEmailRow.key, /@example\.invalid/);

  const unresolvedNow = Date.now();
  trackIp(null);
  for (let index = 0; index < 20; index++) {
    assert.equal(
      await consumeClientChallengeVerificationLimits(
        db,
        secret,
        uniqueEmail(`unresolved-${index}`),
        null,
        unresolvedNow,
      ),
      true,
    );
  }
  assert.equal(
    await consumeClientChallengeVerificationLimits(
      db,
      secret,
      uniqueEmail("unresolved-last"),
      null,
      unresolvedNow,
    ),
    false,
  );
  const unresolvedRow = await db.rateLimit.findUniqueOrThrow({
    where: {
      key: limitKey(
        "client-challenge-verify-ip",
        `ip:${UNRESOLVED_CLIENT_IP}`,
      ),
    },
  });
  assert.equal(unresolvedRow.count, 20);
  assert.doesNotMatch(unresolvedRow.key, /no-trusted-ip/);

  const serviceLimitFixture = await createInvitationFixture("service-limit");
  const serviceLimitNow = Date.now();
  const serviceFirst = await issueInvitationChallenge(
    db,
    {
      email: serviceLimitFixture.email,
      invitationToken: serviceLimitFixture.token,
    },
    {
      secret,
      ip: nextIp(),
      now: serviceLimitNow,
      otpSource: () => 123_456,
    },
  );
  assert.equal(serviceFirst.issued, true);
  await assert.rejects(
    issueInvitationChallenge(
      db,
      {
        email: serviceLimitFixture.email,
        invitationToken: serviceLimitFixture.token,
      },
      {
        secret,
        ip: nextIp(),
        now: serviceLimitNow + 1,
        otpSource: () => 123_456,
      },
    ),
    status(429),
  );
  const serviceAfterCooldown = await issueInvitationChallenge(
    db,
    {
      email: serviceLimitFixture.email,
      invitationToken: serviceLimitFixture.token,
    },
    {
      secret,
      ip: nextIp(),
      now: serviceLimitNow + 61_000,
      otpSource: () => 123_456,
    },
  );
  assert.equal(serviceAfterCooldown.issued, true);

  const verificationLimitedEmail = uniqueEmail("verification-limited");
  const verificationLimitedIp = nextIp();
  const verificationLimitedNow = Date.now();
  for (let attempt = 0; attempt < 10; attempt++) {
    const result = await db.$transaction((tx) =>
      verifyClientChallenge(
        tx,
        invitationInput(
          randomUUID(),
          verificationLimitedEmail,
          randomUUID(),
          "123456",
        ),
        {
          secret,
          expectedPurpose: "INVITATION",
          ip: verificationLimitedIp,
          now: verificationLimitedNow,
        },
      ),
    );
    assert.deepEqual(result, { verified: false, reason: "invalid" });
  }
  const verificationLimitedResult = await db.$transaction((tx) =>
    verifyClientChallenge(
      tx,
      invitationInput(
        randomUUID(),
        verificationLimitedEmail,
        randomUUID(),
        "123456",
      ),
      {
        secret,
        expectedPurpose: "INVITATION",
        ip: verificationLimitedIp,
        now: verificationLimitedNow,
      },
    ),
  );
  assert.deepEqual(verificationLimitedResult, {
    verified: false,
    reason: "rate_limited",
  });
} catch (error) {
  failed = true;

  const details =
    error instanceof Error
      ? {
          name: error.name,
          code: "code" in error ? error.code : undefined,
          status: "status" in error ? error.status : undefined,
          location: error.stack?.match(/client-auth\.test\.ts:\d+:\d+/)?.[0],
        }
      : { name: "UnknownError" };

  console.error("Client auth integration check failed at: " + stage);
  console.error("Failure details:", details);
} finally {
  try {
    await second?.$disconnect();
    const rateLimitKeys = rateLimitKeysForFixtures();
    await db.clientRelationship.deleteMany({
      where: { customerId: { in: customerIds } },
    });
    await db.clientChallenge.deleteMany({
      where: { email: { in: emails } },
    });
    await db.clientInvitation.deleteMany({
      where: { customerId: { in: customerIds } },
    });
    await db.verifiedEmail.deleteMany({
      where: { userId: { in: userIds } },
    });
    await db.rateLimit.deleteMany({
      where: { key: { in: rateLimitKeys } },
    });
    await db.customer.deleteMany({ where: { id: { in: customerIds } } });
    await db.business.deleteMany({ where: { id: { in: businessIds } } });
    await db.user.deleteMany({ where: { id: { in: userIds } } });
  } catch {
    failed = true;
    console.error(
      "Client auth fixture cleanup failed; review this test's synthetic fixtures.",
    );
  }
  await db.$disconnect();
}
if (failed) process.exitCode = 1;
else {
  console.log(
    "Guarded client-auth integration passed: bound HMAC-only OTP persistence, invitation and returning eligibility, shared pending slot supersession, exact expiry and attempt caps, transaction rollback/commit boundaries, concurrent verification/issuance invariants, lifecycle invalidation, persistent hashed limits and cleanup. Only synthetic fixtures were used.",
  );
}
