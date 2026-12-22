import assert from "node:assert/strict";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import {
  approvedAuthTarget,
  openApprovedAuthDatabase,
  resetSignInRateLimit,
  resetSignupRateLimit,
  resetVerifyEmailRateLimit,
  SIGN_IN_RATE_LIMIT_KEY,
  SIGNUP_RATE_LIMIT_KEY,
  VERIFY_EMAIL_RATE_LIMIT_KEY,
} from "../helpers/approved-auth-database.ts";
import type { AuthEmail } from "../../src/modules/auth/email.ts";
import type { VerifiedSessionInput } from "../../src/modules/auth/identity.ts";
import type { ClientChallengeAuthConfig } from "../../src/modules/auth/auth.ts";
import type {
  ClientAuthHttpDependencies,
} from "../../src/modules/client-auth/handler.ts";
import type { ClientAuthOperations } from "../../src/modules/client-auth/operations.ts";
import type { ClientTermsDatabase } from "../../src/modules/client-auth/terms-service.ts";

const target = (() => {
  try {
    return approvedAuthTarget(process.argv.slice(2));
  } catch {
    console.error(
      "Client auth HTTP database tests refused. Supply --allow-write --database APPROVED_NAME_test for the isolated local test database.",
    );
    process.exit(1);
  }
})();
const db = await openApprovedAuthDatabase(target).catch(() => {
  console.error(
    "Client auth HTTP test database identity or isolation could not be verified.",
  );
  process.exit(1);
});

const {
  handleClientRelationshipsRequest,
  handleClientSessionRequest,
  handleClientTermsRequest,
  handleInvitationAcceptanceRequest,
  handleInvitationChallengeRequest,
  handleReturningAuthenticationRequest,
  handleReturningLoginChallengeRequest,
} = await import("../../src/modules/client-auth/handler.ts");
const { createClientAuthOperations } = await import(
  "../../src/modules/client-auth/operations.ts"
);
const { RequestError } = await import("../../src/lib/request.ts");
const { issueInvitation } = await import(
  "../../src/modules/invitation/service.ts"
);
const { CLIENT_TERMS_VERSION } = await import(
  "../../src/modules/client-auth/terms.ts"
);
const {
  CLIENT_ISSUE_LIMIT_RULES,
  CLIENT_VERIFY_LIMIT_RULES,
} = await import("../../src/modules/client-auth/policy.ts");
const { normalizeClientIpSubject } = await import(
  "../../src/modules/client-auth/rate-limit.ts"
);
const { SESSION_SECONDS } = await import("../../src/modules/auth/policy.ts");
const { createAuth } = await import("../../src/modules/auth/auth.ts");
const { handleAuthRequest } = await import(
  "../../src/modules/auth/handler.ts"
);
const { prismaAdapter } = await import("better-auth/adapters/prisma");

const ORIGIN = "http://localhost:3000";
const secret = "client-auth-http-integration-" + randomUUID();
const PASSWORD = "Synthetic-http-integration-password-123";
const INVITATION_LIFETIME_MS = 72 * 60 * 60 * 1000;
const SESSION_COOKIE_PREFIX = "better-auth.session_token=";
const SIGN_OUT_RATE_LIMIT_KEY = "127.0.0.1|/sign-out";

const userIds = new Set<string>();
const businessIds = new Set<string>();
const customerIds = new Set<string>();
const emails = new Set<string>();
const trackedIps = new Set<string>();

const addMs = (date: Date, delta: number) => new Date(date.getTime() + delta);
const hex64 = () => (randomUUID() + randomUUID()).replaceAll("-", "");

function uniqueEmail(label: string) {
  const email =
    `http-${label}-${randomUUID()}@example.invalid`.toLowerCase();
  emails.add(email);
  return email;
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
  const keys = new Set<string>([
    SIGNUP_RATE_LIMIT_KEY,
    SIGN_IN_RATE_LIMIT_KEY,
    VERIFY_EMAIL_RATE_LIMIT_KEY,
    SIGN_OUT_RATE_LIMIT_KEY,
  ]);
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

const identity = (userId: string): VerifiedSessionInput => ({
  user: { id: userId, emailVerified: true },
  session: { expiresAt: new Date(Date.now() + 60_000), capability: "TAILOR" },
});

async function createInvitationForEmail(label: string, email: string) {
  const owner = await createUser(`${label}-owner`);
  const business = await createBusiness(owner.id, label);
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

async function createInvitationFixture(label: string) {
  return createInvitationForEmail(label, uniqueEmail(`${label}-client`));
}

async function createReturningIdentity(label: string) {
  const owner = await createUser(`${label}-owner`);
  const business = await createBusiness(owner.id, label);
  const email = uniqueEmail(label);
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
    email,
    invitation,
    client,
    verified,
    relationship,
  };
}

const messages: AuthEmail[] = [];
const tasks: (() => Promise<void>)[] = [];
let clockNow = Date.now();
let otpNumber = 1234;

function createTestAuth(overrides: Partial<ClientChallengeAuthConfig> = {}) {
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
    sendEmail: async (message) => {
      messages.push(message);
    },
    schedule: (task) => {
      tasks.push(task);
    },
    clientChallenges: {
      database: () => db,
      clock: () => clockNow,
      otpSource: () => otpNumber,
      deliveryDeadlineMs: 250,
      ...overrides,
    },
  });
}

const auth = createTestAuth();

async function sessionFor(
  headers: Headers,
): Promise<VerifiedSessionInput> {
  if (!headers.get("cookie")) return null;
  try {
    return (await auth.api.getSession({
      headers,
    })) as VerifiedSessionInput;
  } catch {
    throw new RequestError(
      503,
      "Authentication is temporarily unavailable.",
    );
  }
}

function dependenciesFor(
  operations: ClientAuthOperations,
): ClientAuthHttpDependencies {
  return {
    session: sessionFor,
    database: () => db as unknown as ClientTermsDatabase,
    operations,
    origin: ORIGIN,
  };
}

const dependencies = dependenciesFor(createClientAuthOperations(auth));

function jsonRequest(
  path: string,
  body: unknown,
  headers: Record<string, string> = {},
) {
  return new Request(ORIGIN + path, {
    method: "POST",
    headers: {
      origin: ORIGIN,
      "content-type": "application/json",
      ...headers,
    },
    body: JSON.stringify(body),
  });
}

function getRequest(path: string, cookie = "") {
  return new Request(ORIGIN + path, {
    method: "GET",
    headers: cookie ? { cookie } : {},
  });
}

function sessionCookieOf(response: Response) {
  const raw = response.headers
    .getSetCookie()
    .find((value) => value.startsWith(SESSION_COOKIE_PREFIX));
  assert.ok(raw, "Expected a Better Auth session cookie.");
  return raw.split(";", 1)[0];
}

async function postAuth(
  path: string,
  body: unknown,
  cookie = "",
) {
  const response = await handleAuthRequest(
    new Request(`${ORIGIN}/api/auth/${path}`, {
      method: "POST",
      headers: {
        origin: ORIGIN,
        "content-type": "application/json",
        ...(cookie ? { cookie } : {}),
      },
      body: JSON.stringify(body),
    }),
    () => auth,
    ORIGIN,
  );
  for (const task of tasks.splice(0)) await task();
  return response;
}

let tailorEmail: string | null = null;
let stage = "fixture setup";
let failed = false;

try {
  trackIp(null);
  trackIp("127.0.0.1");
  trackIp("::1");

  stage =
    "HTTP invitation issuance/acceptance proves non-enumeration, strict boundaries, committed cookie handling, Terms review and logout";
  const invitationFixture = await createInvitationFixture("http-invite");
  const invitationEmail = invitationFixture.email;
  const invitationChallengesBefore = await db.clientChallenge.count({
    where: { email: invitationEmail },
  });
  const messagesBeforeInvitation = messages.length;

  const crossOrigin = await handleInvitationChallengeRequest(
    new Request(`${ORIGIN}/api/client/invitations/challenge`, {
      method: "POST",
      headers: {
        origin: "http://evil.invalid",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        email: invitationEmail,
        invitationToken: invitationFixture.token,
      }),
    }),
    dependencies,
  );
  assert.equal(crossOrigin.status, 403);
  assert.equal(crossOrigin.headers.get("set-cookie"), null);
  const queryRejected = await handleInvitationChallengeRequest(
    new Request(
      `${ORIGIN}/api/client/invitations/challenge?invitationToken=querySecret&otp=123456`,
      {
        method: "POST",
        headers: {
          origin: ORIGIN,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          email: invitationEmail,
          invitationToken: invitationFixture.token,
        }),
      },
    ),
    dependencies,
  );
  assert.equal(queryRejected.status, 400);
  const queryRejectedText = await queryRejected.text();
  assert.doesNotMatch(queryRejectedText, /querySecret|123456/);
  const extraFieldRejected = await handleInvitationChallengeRequest(
    jsonRequest("/api/client/invitations/challenge", {
      email: invitationEmail,
      invitationToken: invitationFixture.token,
      extra: true,
    }),
    dependencies,
  );
  assert.equal(extraFieldRejected.status, 400);
  assert.equal(
    await db.clientChallenge.count({
      where: { email: invitationEmail },
    }),
    invitationChallengesBefore,
  );
  assert.equal(messages.length, messagesBeforeInvitation);

  const challengeResponse = await handleInvitationChallengeRequest(
    jsonRequest("/api/client/invitations/challenge", {
      email: invitationEmail,
      invitationToken: invitationFixture.token,
    }),
    dependencies,
  );
  assert.equal(challengeResponse.status, 200);
  assert.equal(challengeResponse.headers.get("cache-control"), "no-store");
  assert.equal(challengeResponse.headers.get("referrer-policy"), "no-referrer");
  assert.equal(challengeResponse.headers.get("set-cookie"), null);
  const challengeText = await challengeResponse.text();
  const challengeBody = JSON.parse(challengeText) as Record<string, unknown>;
  assert.deepEqual(Object.keys(challengeBody), ["challengeId"]);
  assert.match(
    challengeBody.challengeId as string,
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
  );
  const pendingInvitation = await db.clientChallenge.findFirstOrThrow({
    where: { email: invitationEmail, state: "PENDING" },
  });
  assert.equal(challengeBody.challengeId, pendingInvitation.id);
  assert.equal(pendingInvitation.purpose, "INVITATION");
  assert.equal(pendingInvitation.attempts, 0);
  assert.equal(messages.length, messagesBeforeInvitation + 1);
  assert.equal(messages.at(-1)!.to, invitationEmail);
  assert.match(messages.at(-1)!.text, /001234/);
  assert.doesNotMatch(challengeText, /001234|@example|invitationToken/i);

  const ineligibleEmail = uniqueEmail("http-invite-ineligible");
  const ineligibleResponse = await handleInvitationChallengeRequest(
    jsonRequest("/api/client/invitations/challenge", {
      email: ineligibleEmail,
      invitationToken: randomBytes(32).toString("base64url"),
    }),
    dependencies,
  );
  assert.equal(ineligibleResponse.status, 200);
  assert.equal(ineligibleResponse.headers.get("set-cookie"), null);
  const ineligibleText = await ineligibleResponse.text();
  const ineligibleBody = JSON.parse(ineligibleText) as Record<string, unknown>;
  assert.deepEqual(Object.keys(ineligibleBody), ["challengeId"]);
  assert.match(
    ineligibleBody.challengeId as string,
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
  );
  assert.ok(ineligibleBody.challengeId !== challengeBody.challengeId);
  assert.equal(
    await db.clientChallenge.count({
      where: { id: ineligibleBody.challengeId as string },
    }),
    0,
  );
  assert.equal(messages.length, messagesBeforeInvitation + 1);
  assert.doesNotMatch(ineligibleText, /wrong|not found|invitation/i);

  const acceptanceBody = {
    invitationToken: invitationFixture.token,
    email: invitationEmail,
    challengeId: pendingInvitation.id,
    otp: "001234",
    termsVersion: CLIENT_TERMS_VERSION,
    termsAccepted: true,
  };
  const wrongOtp = await handleInvitationAcceptanceRequest(
    jsonRequest("/api/client/invitations/accept", {
      ...acceptanceBody,
      otp: "999999",
    }),
    dependencies,
  );
  assert.equal(wrongOtp.status, 400);
  assert.equal(wrongOtp.headers.get("set-cookie"), null);
  const wrongOtpText = await wrongOtp.text();
  assert.deepEqual(JSON.parse(wrongOtpText), {
    error: "Unable to accept this invitation.",
  });
  assert.doesNotMatch(
    wrongOtpText,
    new RegExp(`${pendingInvitation.id}|999999|${invitationEmail}`),
  );
  assert.equal(
    (
      await db.clientChallenge.findUniqueOrThrow({
        where: { id: pendingInvitation.id },
      })
    ).attempts,
    1,
  );
  assert.equal(
    await db.session.count({ where: { user: { email: invitationEmail } } }),
    0,
  );
  assert.equal(
    await db.clientRelationship.count({ where: { email: invitationEmail } }),
    0,
  );
  assert.equal(
    await db.clientTermsAcceptance.count({
      where: { user: { email: invitationEmail } },
    }),
    0,
  );

  const wrongChallenge = await handleInvitationAcceptanceRequest(
    jsonRequest("/api/client/invitations/accept", {
      ...acceptanceBody,
      challengeId: randomUUID(),
    }),
    dependencies,
  );
  assert.equal(wrongChallenge.status, 400);
  assert.equal(wrongChallenge.headers.get("set-cookie"), null);
  assert.equal(
    (
      await db.clientChallenge.findUniqueOrThrow({
        where: { id: pendingInvitation.id },
      })
    ).attempts,
    1,
  );

  const acceptResponse = await handleInvitationAcceptanceRequest(
    jsonRequest("/api/client/invitations/accept", acceptanceBody),
    dependencies,
  );
  assert.equal(acceptResponse.status, 200);
  assert.equal(acceptResponse.headers.get("cache-control"), "no-store");
  assert.equal(acceptResponse.headers.get("referrer-policy"), "no-referrer");
  const acceptText = await acceptResponse.text();
  assert.deepEqual(JSON.parse(acceptText), { success: true });
  assert.doesNotMatch(acceptText, /001234|001357|@example|session_token/i);
  const acceptCookie = acceptResponse.headers
    .getSetCookie()
    .find((value) => value.startsWith(SESSION_COOKIE_PREFIX));
  assert.ok(acceptCookie);
  assert.match(acceptCookie, /HttpOnly/i);
  assert.match(acceptCookie, /SameSite=Lax/i);
  assert.match(acceptCookie, /Path=\//i);
  assert.match(acceptCookie, new RegExp(`Max-Age=${SESSION_SECONDS}`, "i"));
  assert.doesNotMatch(acceptCookie, /;\s*Secure/i);
  const clientCookie = sessionCookieOf(acceptResponse);

  const acceptedUser = await db.user.findUniqueOrThrow({
    where: { email: invitationEmail },
  });
  const clientSession = await db.session.findFirstOrThrow({
    where: { userId: acceptedUser.id },
  });
  assert.equal(clientSession.capability, "CLIENT");
  const acceptedInvitation = await db.clientInvitation.findUniqueOrThrow({
    where: { id: invitationFixture.invitation.id },
  });
  assert.equal(acceptedInvitation.state, "ACCEPTED");
  // Acceptance is timestamped no earlier than invitation creation, so the
  // seven-day session starts from the persisted acceptance time.
  const acceptedAt = acceptedInvitation.acceptedAt;
  assert.ok(acceptedAt);
  assert.equal(
    clientSession.expiresAt.getTime(),
    acceptedAt.getTime() + SESSION_SECONDS * 1000,
  );
  const acceptedRelationship = await db.clientRelationship.findFirstOrThrow({
    where: { email: invitationEmail },
  });
  assert.equal(acceptedRelationship.state, "ACTIVE");
  const acceptedTerms = await db.clientTermsAcceptance.findFirstOrThrow({
    where: { userId: acceptedUser.id },
  });
  assert.equal(acceptedTerms.termsVersion, CLIENT_TERMS_VERSION);

  const sessionResponse = await handleClientSessionRequest(
    getRequest("/api/client/session", clientCookie),
    dependencies,
  );
  assert.equal(sessionResponse.status, 200);
  assert.equal(sessionResponse.headers.get("cache-control"), "no-store");
  const sessionText = await sessionResponse.text();
  assert.deepEqual(JSON.parse(sessionText), {
    user: { id: acceptedUser.id, email: invitationEmail },
    session: {
      capability: "CLIENT",
      expiresAt: clientSession.expiresAt.toISOString(),
    },
  });
  assert.doesNotMatch(sessionText, new RegExp(clientSession.token));

  const relationshipsResponse = await handleClientRelationshipsRequest(
    getRequest("/api/client/relationships", clientCookie),
    dependencies,
  );
  assert.equal(relationshipsResponse.status, 200);
  const relationshipsText = await relationshipsResponse.text();
  const relationshipsBody = JSON.parse(relationshipsText) as {
    relationships: Array<Record<string, unknown>>;
  };
  assert.equal(relationshipsBody.relationships.length, 1);
  assert.deepEqual(
    Object.keys(relationshipsBody.relationships[0]).sort(),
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
    relationshipsBody.relationships[0].relationshipId,
    acceptedRelationship.id,
  );
  assert.equal(
    relationshipsBody.relationships[0].authorizedAt,
    acceptedRelationship.authorizedAt.toISOString(),
  );
  assert.doesNotMatch(
    relationshipsText,
    new RegExp(`${clientSession.token}|${invitationEmail}`),
  );

  const termsResponse = await handleClientTermsRequest(
    getRequest("/api/client/terms", clientCookie),
    dependencies,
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
  assert.equal(termsBody.acceptedAt, acceptedTerms.acceptedAt.toISOString());

  const repeatTerms = await handleClientTermsRequest(
    jsonRequest(
      "/api/client/terms",
      { termsVersion: CLIENT_TERMS_VERSION, termsAccepted: true },
      { cookie: clientCookie },
    ),
    dependencies,
  );
  assert.equal(repeatTerms.status, 200);
  assert.deepEqual(await repeatTerms.json(), {
    termsVersion: CLIENT_TERMS_VERSION,
    acceptedAt: acceptedTerms.acceptedAt.toISOString(),
  });
  assert.equal(
    await db.clientTermsAcceptance.count({
      where: { userId: acceptedUser.id },
    }),
    1,
  );

  const logout = await postAuth("sign-out", {}, clientCookie);
  assert.equal(logout.status, 200);
  assert.equal(
    await db.session.count({ where: { id: clientSession.id } }),
    0,
  );
  for (const response of [
    await handleClientSessionRequest(
      getRequest("/api/client/session", clientCookie),
      dependencies,
    ),
    await handleClientRelationshipsRequest(
      getRequest("/api/client/relationships", clientCookie),
      dependencies,
    ),
    await handleClientTermsRequest(
      jsonRequest(
        "/api/client/terms",
        { termsVersion: CLIENT_TERMS_VERSION, termsAccepted: true },
        { cookie: clientCookie },
      ),
      dependencies,
    ),
  ]) {
    assert.equal(response.status, 401);
    assert.equal(response.headers.get("set-cookie"), null);
    assert.deepEqual(await response.json(), { error: "Sign in to continue." });
  }

  const directInternal = await handleAuthRequest(
    new Request(`${ORIGIN}/api/auth/issueInvitationChallenge`, {
      method: "POST",
      headers: {
        origin: ORIGIN,
        "content-type": "application/json",
      },
      body: JSON.stringify({}),
    }),
    () => auth,
    ORIGIN,
  );
  assert.equal(directInternal.status, 404);
  assert.equal(directInternal.headers.get("set-cookie"), null);

  clockNow += 6 * 60 * 1000;
  otpNumber = 2468;
  stage =
    "HTTP returning login proves Terms gating, conflict refusal without session replacement, tailor rejection and revocation revalidation";
  const returning = await createReturningIdentity("http-returning");
  const returningEmail = returning.email;
  const messagesBeforeReturning = messages.length;
  const returningChallengeResponse = await handleReturningLoginChallengeRequest(
    jsonRequest("/api/client/returning-login/challenge", {
      email: returningEmail,
    }),
    dependencies,
  );
  assert.equal(returningChallengeResponse.status, 200);
  assert.equal(returningChallengeResponse.headers.get("set-cookie"), null);
  const returningChallengeText = await returningChallengeResponse.text();
  const returningChallengeBody = JSON.parse(returningChallengeText) as Record<
    string,
    unknown
  >;
  assert.deepEqual(Object.keys(returningChallengeBody), ["challengeId"]);
  const returningPending = await db.clientChallenge.findFirstOrThrow({
    where: {
      email: returningEmail,
      purpose: "RETURNING_LOGIN",
      state: "PENDING",
    },
  });
  assert.equal(returningChallengeBody.challengeId, returningPending.id);
  assert.equal(returningPending.userId, returning.client.id);
  assert.equal(returningPending.verifiedEmailId, returning.verified.id);
  assert.equal(messages.length, messagesBeforeReturning + 1);
  assert.equal(messages.at(-1)!.to, returningEmail);
  assert.match(messages.at(-1)!.text, /002468/);
  assert.doesNotMatch(
    returningChallengeText,
    /002468|@example|returningEmail/i,
  );

  const missingReturningEmail = uniqueEmail("http-returning-missing");
  const missingReturning = await handleReturningLoginChallengeRequest(
    jsonRequest("/api/client/returning-login/challenge", {
      email: missingReturningEmail,
    }),
    dependencies,
  );
  assert.equal(missingReturning.status, 200);
  assert.equal(missingReturning.headers.get("set-cookie"), null);
  const missingText = await missingReturning.text();
  const missingBody = JSON.parse(missingText) as Record<string, unknown>;
  assert.deepEqual(Object.keys(missingBody), ["challengeId"]);
  assert.ok(missingBody.challengeId !== returningChallengeBody.challengeId);
  assert.equal(
    await db.clientChallenge.count({
      where: { id: missingBody.challengeId as string },
    }),
    0,
  );
  assert.equal(messages.length, messagesBeforeReturning + 1);

  const returningAuthBody = {
    email: returningEmail,
    challengeId: returningPending.id,
    otp: "002468",
  };
  const wrongReturningOtp = await handleReturningAuthenticationRequest(
    jsonRequest("/api/client/returning-login/authenticate", {
      ...returningAuthBody,
      otp: "000000",
    }),
    dependencies,
  );
  assert.equal(wrongReturningOtp.status, 400);
  assert.equal(wrongReturningOtp.headers.get("set-cookie"), null);
  assert.deepEqual(await wrongReturningOtp.json(), {
    error: "Unable to sign in.",
  });
  assert.equal(
    (
      await db.clientChallenge.findUniqueOrThrow({
        where: { id: returningPending.id },
      })
    ).attempts,
    1,
  );
  assert.equal(
    await db.session.count({ where: { userId: returning.client.id } }),
    0,
  );

  const returningAuthResponse = await handleReturningAuthenticationRequest(
    jsonRequest("/api/client/returning-login/authenticate", returningAuthBody),
    dependencies,
  );
  assert.equal(returningAuthResponse.status, 200);
  const returningAuthText = await returningAuthResponse.text();
  assert.deepEqual(JSON.parse(returningAuthText), { success: true });
  assert.equal(returningAuthResponse.headers.get("set-cookie") !== null, true);
  const returningCookie = sessionCookieOf(returningAuthResponse);
  const returningSession = await db.session.findFirstOrThrow({
    where: { userId: returning.client.id },
  });
  assert.equal(returningSession.capability, "CLIENT");
  assert.doesNotMatch(
    returningAuthText,
    new RegExp(`${returningSession.token}|002468|@example`),
  );
  assert.equal(
    await db.clientTermsAcceptance.count({
      where: { userId: returning.client.id },
    }),
    0,
  );

  const returningSessionResponse = await handleClientSessionRequest(
    getRequest("/api/client/session", returningCookie),
    dependencies,
  );
  assert.equal(returningSessionResponse.status, 200);
  assert.deepEqual(await returningSessionResponse.json(), {
    user: { id: returning.client.id, email: returningEmail },
    session: {
      capability: "CLIENT",
      expiresAt: returningSession.expiresAt.toISOString(),
    },
  });
  const preAcceptanceTerms = await handleClientTermsRequest(
    getRequest("/api/client/terms", returningCookie),
    dependencies,
  );
  assert.equal(preAcceptanceTerms.status, 200);
  const preAcceptanceTermsBody = (await preAcceptanceTerms.json()) as Record<
    string,
    unknown
  >;
  assert.equal(preAcceptanceTermsBody.version, CLIENT_TERMS_VERSION);
  assert.equal(preAcceptanceTermsBody.accepted, false);
  assert.equal(preAcceptanceTermsBody.acceptedAt, null);
  const blockedRelationships = await handleClientRelationshipsRequest(
    getRequest("/api/client/relationships", returningCookie),
    dependencies,
  );
  assert.equal(blockedRelationships.status, 403);
  assert.deepEqual(await blockedRelationships.json(), {
    error: "Accept the current client terms to continue.",
  });

  const wrongTermsOrigin = await handleClientTermsRequest(
    new Request(`${ORIGIN}/api/client/terms`, {
      method: "POST",
      headers: {
        origin: "http://evil.invalid",
        "content-type": "application/json",
        cookie: returningCookie,
      },
      body: JSON.stringify({
        termsVersion: CLIENT_TERMS_VERSION,
        termsAccepted: true,
      }),
    }),
    dependencies,
  );
  assert.equal(wrongTermsOrigin.status, 403);
  assert.equal(
    await db.clientTermsAcceptance.count({
      where: { userId: returning.client.id },
    }),
    0,
  );

  const returningTermsAccepted = await handleClientTermsRequest(
    jsonRequest(
      "/api/client/terms",
      { termsVersion: CLIENT_TERMS_VERSION, termsAccepted: true },
      { cookie: returningCookie },
    ),
    dependencies,
  );
  assert.equal(returningTermsAccepted.status, 200);
  const returningTermsBody = (await returningTermsAccepted.json()) as {
    termsVersion: string;
    acceptedAt: string;
  };
  assert.equal(returningTermsBody.termsVersion, CLIENT_TERMS_VERSION);
  const termsRow = await db.clientTermsAcceptance.findFirstOrThrow({
    where: { userId: returning.client.id },
  });
  assert.equal(returningTermsBody.acceptedAt, termsRow.acceptedAt.toISOString());

  const relationshipsAfterTerms = await handleClientRelationshipsRequest(
    getRequest("/api/client/relationships", returningCookie),
    dependencies,
  );
  assert.equal(relationshipsAfterTerms.status, 200);
  const relationshipsAfterTermsBody =
    (await relationshipsAfterTerms.json()) as {
      relationships: Array<{ relationshipId: string }>;
    };
  assert.deepEqual(
    relationshipsAfterTermsBody.relationships.map((row) => row.relationshipId),
    [returning.relationship.id],
  );

  const otherIdentity = await createReturningIdentity("http-returning-other");
  const otherChallengeResponse = await handleReturningLoginChallengeRequest(
    jsonRequest("/api/client/returning-login/challenge", {
      email: otherIdentity.email,
    }),
    dependencies,
  );
  assert.equal(otherChallengeResponse.status, 200);
  const otherChallengeBody = (await otherChallengeResponse.json()) as {
    challengeId: string;
  };
  const conflictClient = await handleReturningAuthenticationRequest(
    jsonRequest(
      "/api/client/returning-login/authenticate",
      {
        email: otherIdentity.email,
        challengeId: otherChallengeBody.challengeId,
        otp: "002468",
      },
      { cookie: returningCookie },
    ),
    dependencies,
  );
  assert.equal(conflictClient.status, 403);
  assert.equal(conflictClient.headers.get("set-cookie"), null);
  assert.deepEqual(await conflictClient.json(), {
    error: "Sign out before signing in with a different account or capability.",
  });
  const otherPending = await db.clientChallenge.findUniqueOrThrow({
    where: { id: otherChallengeBody.challengeId },
  });
  assert.equal(otherPending.state, "PENDING");
  assert.equal(otherPending.attempts, 0);
  assert.equal(
    await db.session.count({ where: { userId: otherIdentity.client.id } }),
    0,
  );
  assert.equal(
    await db.session.count({ where: { userId: returning.client.id } }),
    1,
  );

  await resetSignupRateLimit(db);
  await resetSignInRateLimit(db);
  await resetVerifyEmailRateLimit(db);
  tailorEmail = uniqueEmail("http-tailor");
  const signup = await postAuth("sign-up/email", {
    name: "Synthetic HTTP tailor",
    email: tailorEmail,
    password: PASSWORD,
    termsAccepted: true,
  });
  assert.equal(signup.status, 200);
  const tailorUser = await db.user.findUniqueOrThrow({
    where: { email: tailorEmail },
  });
  userIds.add(tailorUser.id);
  const verificationMessage = messages
    .filter((message) => message.to === tailorEmail)
    .at(-1);
  assert.ok(verificationMessage);
  const verificationCode = verificationMessage.text.match(/\b(\d{6})\b/)![1];
  const verification = await postAuth("email-otp/verify-email", {
    email: tailorEmail,
    otp: verificationCode,
  });
  assert.equal(verification.status, 200);
  const login = await postAuth("sign-in/email", {
    email: tailorEmail,
    password: PASSWORD,
  });
  assert.equal(login.status, 200);
  const tailorCookie = sessionCookieOf(login);
  const verifiedTailorSession = await auth.api.getSession({
    headers: new Headers({ cookie: tailorCookie }),
  });
  assert.ok(verifiedTailorSession);
  assert.equal(verifiedTailorSession.session.capability, "TAILOR");

  const tailorClientEndpoint = await handleClientSessionRequest(
    getRequest("/api/client/session", tailorCookie),
    dependencies,
  );
  assert.equal(tailorClientEndpoint.status, 403);
  assert.deepEqual(await tailorClientEndpoint.json(), {
    error: "Client access required.",
  });
  const tailorConflict = await handleReturningAuthenticationRequest(
    jsonRequest(
      "/api/client/returning-login/authenticate",
      {
        email: otherIdentity.email,
        challengeId: otherChallengeBody.challengeId,
        otp: "002468",
      },
      { cookie: tailorCookie },
    ),
    dependencies,
  );
  assert.equal(tailorConflict.status, 403);
  assert.equal(tailorConflict.headers.get("set-cookie"), null);
  assert.deepEqual(await tailorConflict.json(), {
    error: "Sign out before signing in with a different account or capability.",
  });
  const invitationConflict = await handleInvitationAcceptanceRequest(
    jsonRequest(
      "/api/client/invitations/accept",
      {
        invitationToken: "A".repeat(43),
        email: otherIdentity.email,
        challengeId: randomUUID(),
        otp: "001234",
        termsVersion: CLIENT_TERMS_VERSION,
        termsAccepted: true,
      },
      { cookie: returningCookie },
    ),
    dependencies,
  );
  assert.equal(invitationConflict.status, 403);
  assert.equal(invitationConflict.headers.get("set-cookie"), null);
  assert.deepEqual(await invitationConflict.json(), {
    error: "Sign out before signing in with a different account or capability.",
  });
  const afterTailorConflict = await auth.api.getSession({
    headers: new Headers({ cookie: tailorCookie }),
  });
  assert.ok(afterTailorConflict);
  assert.equal(afterTailorConflict.session.capability, "TAILOR");

  await db.clientRelationship.update({
    where: { id: returning.relationship.id },
    data: { state: "REVOKED", revokedAt: new Date() },
  });
  for (const response of [
    await handleClientSessionRequest(
      getRequest("/api/client/session", returningCookie),
      dependencies,
    ),
    await handleClientTermsRequest(
      getRequest("/api/client/terms", returningCookie),
      dependencies,
    ),
    await handleClientTermsRequest(
      jsonRequest(
        "/api/client/terms",
        { termsVersion: CLIENT_TERMS_VERSION, termsAccepted: true },
        { cookie: returningCookie },
      ),
      dependencies,
    ),
  ]) {
    assert.equal(response.status, 403);
    assert.equal(response.headers.get("set-cookie"), null);
    assert.deepEqual(await response.json(), {
      error: "Client access requires an active client relationship.",
    });
  }
  const revokedDiscovery = await handleClientRelationshipsRequest(
    getRequest("/api/client/relationships", returningCookie),
    dependencies,
  );
  assert.equal(revokedDiscovery.status, 200);
  assert.deepEqual(await revokedDiscovery.json(), { relationships: [] });

  clockNow += 6 * 60 * 1000;
  otpNumber = 1357;
  stage =
    "HTTP post-commit cookie failure returns a sanitized 503 without a cookie or duplicate writes";
  const failureFixture = await createInvitationFixture("http-cookie-failure");
  const failingAuth = createTestAuth({
    writeSessionCookie: async () => {
      throw new Error(
        `synthetic-private-cookie-secret-${failureFixture.email}-001357`,
      );
    },
  });
  const failingDependencies = dependenciesFor(
    createClientAuthOperations(failingAuth),
  );
  const capturedLogs: unknown[][] = [];
  const originalConsoleError = console.error;
  console.error = (...args: unknown[]) => {
    capturedLogs.push(args);
  };
  let failureChallengeId = "";
  let failedAcceptance: Response | undefined;
  let failedAcceptanceText = "";
  try {
    const failureChallenge = await handleInvitationChallengeRequest(
      jsonRequest("/api/client/invitations/challenge", {
        email: failureFixture.email,
        invitationToken: failureFixture.token,
      }),
      failingDependencies,
    );
    assert.equal(failureChallenge.status, 200);
    failureChallengeId = ((await failureChallenge.json()) as {
      challengeId: string;
    }).challengeId;
    failedAcceptance = await handleInvitationAcceptanceRequest(
      jsonRequest("/api/client/invitations/accept", {
        invitationToken: failureFixture.token,
        email: failureFixture.email,
        challengeId: failureChallengeId,
        otp: "001357",
        termsVersion: CLIENT_TERMS_VERSION,
        termsAccepted: true,
      }),
      failingDependencies,
    );
    failedAcceptanceText = await failedAcceptance.text();
  } finally {
    console.error = originalConsoleError;
  }
  assert.ok(failedAcceptance);
  assert.equal(failedAcceptance.status, 503);
  assert.equal(failedAcceptance.headers.get("set-cookie"), null);
  assert.equal(failedAcceptance.headers.get("cache-control"), "no-store");
  assert.deepEqual(JSON.parse(failedAcceptanceText), {
    error: "Unable to complete this request.",
  });
  assert.doesNotMatch(
    failedAcceptanceText,
    /synthetic-private|001357|@example|session_token/i,
  );
  assert.ok(
    capturedLogs.some((entry) => entry[0] === "client_invitation_cookie_failed"),
  );
  assert.ok(
    capturedLogs.some((entry) => entry[0] === "client_auth_operation_failed"),
  );
  assert.equal(
    capturedLogs.some((entry) =>
      entry.some((value) =>
        /synthetic-private|001357|@example|session_token/i.test(
          String(value),
        ),
      ),
    ),
    false,
  );
  const failureUser = await db.user.findUniqueOrThrow({
    where: { email: failureFixture.email },
  });
  const failureInvitation = await db.clientInvitation.findUniqueOrThrow({
    where: { id: failureFixture.invitation.id },
  });
  assert.equal(failureInvitation.state, "ACCEPTED");
  assert.equal(
    await db.clientRelationship.count({
      where: { email: failureFixture.email },
    }),
    1,
  );
  assert.equal(
    await db.session.count({ where: { userId: failureUser.id } }),
    1,
  );
  assert.equal(
    await db.clientTermsAcceptance.count({
      where: { userId: failureUser.id },
    }),
    1,
  );
  const retryAfterCookieFailure = await handleInvitationAcceptanceRequest(
    jsonRequest("/api/client/invitations/accept", {
      invitationToken: failureFixture.token,
      email: failureFixture.email,
      challengeId: failureChallengeId,
      otp: "001357",
      termsVersion: CLIENT_TERMS_VERSION,
      termsAccepted: true,
    }),
    failingDependencies,
  );
  assert.equal(retryAfterCookieFailure.status, 400);
  assert.equal(retryAfterCookieFailure.headers.get("set-cookie"), null);
  assert.deepEqual(await retryAfterCookieFailure.json(), {
    error: "Unable to accept this invitation.",
  });
  assert.equal(
    await db.clientRelationship.count({
      where: { email: failureFixture.email },
    }),
    1,
  );
  assert.equal(
    await db.session.count({ where: { userId: failureUser.id } }),
    1,
  );
  assert.equal(
    await db.clientTermsAcceptance.count({
      where: { userId: failureUser.id },
    }),
    1,
  );

  clockNow += 6 * 60 * 1000;
  otpNumber = 3579;
  stage =
    "active sessions require explicit logout for identity/capability switching, rejected client mutations leave OTPs and invitations untouched, and expired sessions allow normal authentication";
  await resetSignInRateLimit(db);

  const switchClient = await createReturningIdentity("http-switch-client");
  const switchClientChallenge = await handleReturningLoginChallengeRequest(
    jsonRequest("/api/client/returning-login/challenge", {
      email: switchClient.email,
    }),
    dependencies,
  );
  assert.equal(switchClientChallenge.status, 200);
  const { challengeId: switchClientChallengeId } = (await switchClientChallenge.json()) as {
    challengeId: string;
  };
  const switchClientAuth = await handleReturningAuthenticationRequest(
    jsonRequest("/api/client/returning-login/authenticate", {
      email: switchClient.email,
      challengeId: switchClientChallengeId,
      otp: "003579",
    }),
    dependencies,
  );
  assert.equal(switchClientAuth.status, 200);
  const switchClientCookie = sessionCookieOf(switchClientAuth);

  const sessionsBeforeSwitchRefusals = await db.session.count({
    where: { userId: { in: [switchClient.client.id, tailorUser.id] } },
  });
  for (const email of [switchClient.email, tailorEmail!]) {
    const refused = await postAuth(
      "sign-in/email",
      { email, password: PASSWORD },
      switchClientCookie,
    );
    assert.equal(refused.status, 403);
    assert.equal(refused.headers.get("set-cookie"), null);
    assert.equal(refused.headers.get("cache-control"), "no-store");
    assert.deepEqual(await refused.json(), {
      error: "Sign out before signing in with a different account or capability.",
    });
  }
  assert.equal(
    await db.session.count({
      where: { userId: { in: [switchClient.client.id, tailorUser.id] } },
    }),
    sessionsBeforeSwitchRefusals,
  );
  const stillClient = await auth.api.getSession({
    headers: new Headers({ cookie: switchClientCookie }),
  });
  assert.ok(stillClient);
  assert.equal(stillClient.user.id, switchClient.client.id);
  assert.equal(stillClient.session.capability, "CLIENT");

  const switchLogout = await postAuth("sign-out", {}, switchClientCookie);
  assert.equal(switchLogout.status, 200);
  const tailorAfterLogout = await postAuth(
    "sign-in/email",
    { email: tailorEmail!, password: PASSWORD },
    switchClientCookie,
  );
  assert.equal(tailorAfterLogout.status, 200);
  const tailorAfterLogoutSession = await auth.api.getSession({
    headers: new Headers({ cookie: sessionCookieOf(tailorAfterLogout) }),
  });
  assert.equal(tailorAfterLogoutSession?.session.capability, "TAILOR");

  const switchInvite = await createInvitationFixture("http-switch-invite");
  const switchInviteChallenge = await handleInvitationChallengeRequest(
    jsonRequest("/api/client/invitations/challenge", {
      email: switchInvite.email,
      invitationToken: switchInvite.token,
    }),
    dependencies,
  );
  assert.equal(switchInviteChallenge.status, 200);
  const { challengeId: switchInviteChallengeId } = (await switchInviteChallenge.json()) as {
    challengeId: string;
  };
  const switchAcceptanceBody = {
    invitationToken: switchInvite.token,
    email: switchInvite.email,
    challengeId: switchInviteChallengeId,
    otp: "003579",
    termsVersion: CLIENT_TERMS_VERSION,
    termsAccepted: true,
  };
  const refusedInvitation = await handleInvitationAcceptanceRequest(
    jsonRequest(
      "/api/client/invitations/accept",
      switchAcceptanceBody,
      { cookie: tailorCookie },
    ),
    dependencies,
  );
  assert.equal(refusedInvitation.status, 403);
  assert.equal(refusedInvitation.headers.get("set-cookie"), null);
  assert.deepEqual(await refusedInvitation.json(), {
    error: "Sign out before signing in with a different account or capability.",
  });
  const untouchedChallenge = await db.clientChallenge.findUniqueOrThrow({
    where: { id: switchInviteChallengeId },
  });
  assert.equal(untouchedChallenge.state, "PENDING");
  assert.equal(untouchedChallenge.attempts, 0);
  const untouchedInvitation = await db.clientInvitation.findUniqueOrThrow({
    where: { id: switchInvite.invitation.id },
  });
  assert.equal(untouchedInvitation.state, "PENDING");
  assert.equal(untouchedInvitation.acceptedAt, null);
  assert.equal(await db.user.count({ where: { email: switchInvite.email } }), 0);
  assert.equal(
    await db.clientRelationship.count({ where: { email: switchInvite.email } }),
    0,
  );
  assert.equal(
    await db.clientTermsAcceptance.count({
      where: { user: { email: switchInvite.email } },
    }),
    0,
  );

  assert.equal((await postAuth("sign-out", {}, tailorCookie)).status, 200);
  const acceptedAfterLogout = await handleInvitationAcceptanceRequest(
    jsonRequest("/api/client/invitations/accept", switchAcceptanceBody),
    dependencies,
  );
  assert.equal(acceptedAfterLogout.status, 200);
  const acceptedCookie = sessionCookieOf(acceptedAfterLogout);
  const acceptedSwitchUser = await db.user.findUniqueOrThrow({
    where: { email: switchInvite.email },
  });
  userIds.add(acceptedSwitchUser.id);
  const acceptedSwitchSession = await db.session.findFirstOrThrow({
    where: { userId: acceptedSwitchUser.id, capability: "CLIENT" },
  });

  // Better Auth validates session expiry against the real clock, not the
  // injected client-auth fixture clock, so expire this row relative to now.
  await db.session.update({
    where: { id: acceptedSwitchSession.id },
    data: { expiresAt: new Date(Date.now() - 1) },
  });
  const tailorAfterExpired = await postAuth(
    "sign-in/email",
    { email: tailorEmail!, password: PASSWORD },
    acceptedCookie,
  );
  assert.equal(tailorAfterExpired.status, 200);
  const expiredSessionReplacement = await auth.api.getSession({
    headers: new Headers({ cookie: sessionCookieOf(tailorAfterExpired) }),
  });
  assert.ok(expiredSessionReplacement);
  assert.equal(expiredSessionReplacement.session.capability, "TAILOR");
  assert.equal(
    expiredSessionReplacement.user.email,
    tailorEmail,
  );

  clockNow += 6 * 60 * 1000;
  otpNumber = 4680;
  stage =
    "an authenticated CLIENT accepts additional same-email invitations at another business and after revocation without signing out, while a different email remains refused";
  const additionalFirst = await createInvitationFixture("http-additional-first");
  const additionalEmail = additionalFirst.email;
  const firstAdditionalChallenge = await handleInvitationChallengeRequest(
    jsonRequest("/api/client/invitations/challenge", {
      email: additionalEmail,
      invitationToken: additionalFirst.token,
    }),
    dependencies,
  );
  assert.equal(firstAdditionalChallenge.status, 200);
  const firstAdditionalPending = await db.clientChallenge.findFirstOrThrow({
    where: {
      email: additionalEmail,
      invitationId: additionalFirst.invitation.id,
      purpose: "INVITATION",
      state: "PENDING",
    },
  });
  const firstAdditionalAcceptance = await handleInvitationAcceptanceRequest(
    jsonRequest("/api/client/invitations/accept", {
      invitationToken: additionalFirst.token,
      email: additionalEmail,
      challengeId: firstAdditionalPending.id,
      otp: "004680",
      termsVersion: CLIENT_TERMS_VERSION,
      termsAccepted: true,
    }),
    dependencies,
  );
  assert.equal(firstAdditionalAcceptance.status, 200);
  const firstAdditionalCookie = sessionCookieOf(firstAdditionalAcceptance);
  const additionalUser = await db.user.findUniqueOrThrow({
    where: { email: additionalEmail },
  });
  const additionalVerified = await db.verifiedEmail.findFirstOrThrow({
    where: { userId: additionalUser.id, email: additionalEmail },
  });
  const additionalTerms = await db.clientTermsAcceptance.findFirstOrThrow({
    where: { userId: additionalUser.id, termsVersion: CLIENT_TERMS_VERSION },
  });
  const firstAdditionalRelationship =
    await db.clientRelationship.findFirstOrThrow({
      where: {
        userId: additionalUser.id,
        invitationId: additionalFirst.invitation.id,
        state: "ACTIVE",
      },
    });
  const firstAdditionalSession = await db.session.findFirstOrThrow({
    where: { userId: additionalUser.id },
  });
  assert.equal(firstAdditionalSession.capability, "CLIENT");

  clockNow += 6 * 60 * 1000;
  otpNumber = 5791;
  const additionalSecond = await createInvitationForEmail(
    "http-additional-second",
    additionalEmail,
  );
  const secondAdditionalChallenge = await handleInvitationChallengeRequest(
    jsonRequest(
      "/api/client/invitations/challenge",
      {
        email: additionalEmail,
        invitationToken: additionalSecond.token,
      },
      { cookie: firstAdditionalCookie },
    ),
    dependencies,
  );
  assert.equal(secondAdditionalChallenge.status, 200);
  const secondAdditionalPending = await db.clientChallenge.findFirstOrThrow({
    where: {
      email: additionalEmail,
      invitationId: additionalSecond.invitation.id,
      purpose: "INVITATION",
      state: "PENDING",
    },
  });
  const secondAdditionalAcceptance = await handleInvitationAcceptanceRequest(
    jsonRequest(
      "/api/client/invitations/accept",
      {
        invitationToken: additionalSecond.token,
        email: additionalEmail,
        challengeId: secondAdditionalPending.id,
        otp: "005791",
        termsVersion: CLIENT_TERMS_VERSION,
        termsAccepted: true,
      },
      { cookie: firstAdditionalCookie },
    ),
    dependencies,
  );
  assert.equal(secondAdditionalAcceptance.status, 200);
  const secondAdditionalCookie = sessionCookieOf(secondAdditionalAcceptance);
  assert.notEqual(secondAdditionalCookie, firstAdditionalCookie);

  const additionalUsers = await db.user.findMany({
    where: { email: additionalEmail },
  });
  assert.equal(additionalUsers.length, 1);
  assert.equal(additionalUsers[0].id, additionalUser.id);
  assert.equal(additionalUsers[0].emailVerified, true);
  assert.equal(
    await db.account.count({ where: { userId: additionalUser.id } }),
    0,
  );
  assert.equal(
    await db.tailorEnrollment.count({ where: { userId: additionalUser.id } }),
    0,
  );
  const additionalVerifiedEmails = await db.verifiedEmail.findMany({
    where: { userId: additionalUser.id, email: additionalEmail },
  });
  assert.equal(additionalVerifiedEmails.length, 1);
  assert.equal(additionalVerifiedEmails[0].id, additionalVerified.id);
  const additionalTermsRows = await db.clientTermsAcceptance.findMany({
    where: { userId: additionalUser.id },
  });
  assert.equal(additionalTermsRows.length, 1);
  assert.equal(additionalTermsRows[0].id, additionalTerms.id);
  assert.equal(additionalTermsRows[0].termsVersion, CLIENT_TERMS_VERSION);
  const preservedFirstRelationship =
    await db.clientRelationship.findUniqueOrThrow({
      where: { id: firstAdditionalRelationship.id },
    });
  assert.equal(preservedFirstRelationship.state, "ACTIVE");
  const activeAdditionalRelationships = await db.clientRelationship.findMany({
    where: { userId: additionalUser.id, state: "ACTIVE" },
  });
  assert.equal(activeAdditionalRelationships.length, 2);
  assert.deepEqual(
    new Set(activeAdditionalRelationships.map((row) => row.businessId)),
    new Set([additionalFirst.business.id, additionalSecond.business.id]),
  );
  const additionalSessions = await db.session.findMany({
    where: { userId: additionalUser.id },
  });
  assert.equal(additionalSessions.length, 2);
  assert.ok(
    additionalSessions.some((row) => row.id === firstAdditionalSession.id),
  );
  const secondAdditionalSession = additionalSessions.find(
    (row) => row.id !== firstAdditionalSession.id,
  );
  assert.ok(secondAdditionalSession);
  assert.equal(secondAdditionalSession!.capability, "CLIENT");

  const additionalSessionResponse = await handleClientSessionRequest(
    getRequest("/api/client/session", secondAdditionalCookie),
    dependencies,
  );
  assert.equal(additionalSessionResponse.status, 200);
  assert.deepEqual(await additionalSessionResponse.json(), {
    user: { id: additionalUser.id, email: additionalEmail },
    session: {
      capability: "CLIENT",
      expiresAt: secondAdditionalSession!.expiresAt.toISOString(),
    },
  });
  const additionalRelationshipsResponse =
    await handleClientRelationshipsRequest(
      getRequest("/api/client/relationships", secondAdditionalCookie),
      dependencies,
    );
  assert.equal(additionalRelationshipsResponse.status, 200);
  const additionalRelationshipsBody =
    (await additionalRelationshipsResponse.json()) as {
      relationships: Array<{ relationshipId: string; businessId: string }>;
    };
  assert.equal(additionalRelationshipsBody.relationships.length, 2);
  assert.deepEqual(
    new Set(
      additionalRelationshipsBody.relationships.map((row) => row.businessId),
    ),
    new Set([additionalFirst.business.id, additionalSecond.business.id]),
  );

  clockNow += 6 * 60 * 1000;
  otpNumber = 6802;
  const differentEmailInvitation = await createInvitationFixture(
    "http-additional-other-email",
  );
  const differentEmailChallenge = await handleInvitationChallengeRequest(
    jsonRequest("/api/client/invitations/challenge", {
      email: differentEmailInvitation.email,
      invitationToken: differentEmailInvitation.token,
    }),
    dependencies,
  );
  assert.equal(differentEmailChallenge.status, 200);
  const differentEmailPending = await db.clientChallenge.findFirstOrThrow({
    where: {
      email: differentEmailInvitation.email,
      invitationId: differentEmailInvitation.invitation.id,
      purpose: "INVITATION",
      state: "PENDING",
    },
  });
  const differentEmailRefusal = await handleInvitationAcceptanceRequest(
    jsonRequest(
      "/api/client/invitations/accept",
      {
        invitationToken: differentEmailInvitation.token,
        email: differentEmailInvitation.email,
        challengeId: differentEmailPending.id,
        otp: "006802",
        termsVersion: CLIENT_TERMS_VERSION,
        termsAccepted: true,
      },
      { cookie: secondAdditionalCookie },
    ),
    dependencies,
  );
  assert.equal(differentEmailRefusal.status, 403);
  assert.equal(differentEmailRefusal.headers.get("set-cookie"), null);
  assert.deepEqual(await differentEmailRefusal.json(), {
    error: "Sign out before signing in with a different account or capability.",
  });
  const untouchedDifferentEmailChallenge =
    await db.clientChallenge.findUniqueOrThrow({
      where: { id: differentEmailPending.id },
    });
  assert.equal(untouchedDifferentEmailChallenge.state, "PENDING");
  assert.equal(untouchedDifferentEmailChallenge.attempts, 0);
  const untouchedDifferentEmailInvitation =
    await db.clientInvitation.findUniqueOrThrow({
      where: { id: differentEmailInvitation.invitation.id },
    });
  assert.equal(untouchedDifferentEmailInvitation.state, "PENDING");
  assert.equal(untouchedDifferentEmailInvitation.acceptedAt, null);
  assert.equal(
    await db.user.count({ where: { email: differentEmailInvitation.email } }),
    0,
  );
  assert.equal(
    await db.clientRelationship.count({
      where: { email: differentEmailInvitation.email },
    }),
    0,
  );

  await db.clientRelationship.updateMany({
    where: { userId: additionalUser.id, state: "ACTIVE" },
    // Acceptances above used the test's injected clock, so the direct fixture
    // revocation must use that same timeline to satisfy revokedAt >= authorizedAt.
    data: { state: "REVOKED", revokedAt: new Date(clockNow) },
  });
  clockNow += 6 * 60 * 1000;
  otpNumber = 7913;
  const additionalAfterRevocation = await createInvitationForEmail(
    "http-additional-after-revocation",
    additionalEmail,
  );
  const afterRevocationChallenge = await handleInvitationChallengeRequest(
    jsonRequest(
      "/api/client/invitations/challenge",
      {
        email: additionalEmail,
        invitationToken: additionalAfterRevocation.token,
      },
      { cookie: secondAdditionalCookie },
    ),
    dependencies,
  );
  assert.equal(afterRevocationChallenge.status, 200);
  const afterRevocationPending = await db.clientChallenge.findFirstOrThrow({
    where: {
      email: additionalEmail,
      invitationId: additionalAfterRevocation.invitation.id,
      purpose: "INVITATION",
      state: "PENDING",
    },
  });
  const afterRevocationAcceptance = await handleInvitationAcceptanceRequest(
    jsonRequest(
      "/api/client/invitations/accept",
      {
        invitationToken: additionalAfterRevocation.token,
        email: additionalEmail,
        challengeId: afterRevocationPending.id,
        otp: "007913",
        termsVersion: CLIENT_TERMS_VERSION,
        termsAccepted: true,
      },
      { cookie: secondAdditionalCookie },
    ),
    dependencies,
  );
  assert.equal(afterRevocationAcceptance.status, 200);
  const afterRevocationCookie = sessionCookieOf(afterRevocationAcceptance);
  assert.notEqual(afterRevocationCookie, secondAdditionalCookie);

  const finalAdditionalRelationships = await db.clientRelationship.findMany({
    where: { userId: additionalUser.id },
  });
  assert.equal(finalAdditionalRelationships.length, 3);
  assert.equal(
    finalAdditionalRelationships.filter((row) => row.state === "REVOKED").length,
    2,
  );
  const finalActiveRelationship = finalAdditionalRelationships.find(
    (row) => row.state === "ACTIVE",
  );
  assert.ok(finalActiveRelationship);
  assert.equal(
    finalActiveRelationship!.invitationId,
    additionalAfterRevocation.invitation.id,
  );
  assert.equal(
    finalActiveRelationship!.businessId,
    additionalAfterRevocation.business.id,
  );
  assert.equal(
    await db.user.count({ where: { email: additionalEmail } }),
    1,
  );
  assert.equal(
    await db.verifiedEmail.count({
      where: { userId: additionalUser.id, email: additionalEmail },
    }),
    1,
  );
  assert.equal(
    await db.clientTermsAcceptance.count({
      where: { userId: additionalUser.id },
    }),
    1,
  );
  assert.equal(
    await db.session.count({ where: { userId: additionalUser.id } }),
    3,
  );
  const afterRevocationRelationshipsResponse =
    await handleClientRelationshipsRequest(
      getRequest("/api/client/relationships", afterRevocationCookie),
      dependencies,
    );
  assert.equal(afterRevocationRelationshipsResponse.status, 200);
  const afterRevocationRelationshipsBody =
    (await afterRevocationRelationshipsResponse.json()) as {
      relationships: Array<{ relationshipId: string }>;
    };
  assert.deepEqual(
    afterRevocationRelationshipsBody.relationships.map(
      (row) => row.relationshipId,
    ),
    [finalActiveRelationship!.id],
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
            /client-auth-http\.test\.ts:\d+:\d+/,
          )?.[0],
        }
      : { name: "UnknownError" };

  console.error(
    "Client auth HTTP integration check failed at: " + stage,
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
    if (tailorEmail) {
      const context = await auth.$context;
      await context.internalAdapter.deleteVerificationByIdentifier(
        "email-verification-otp-" + tailorEmail,
      );
    }
    await db.verification.deleteMany({
      where: { value: { in: userIdList } },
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
      "Client auth HTTP fixture cleanup failed; review this test's synthetic fixtures.",
    );
  }
  await db.$disconnect();
}

if (failed) process.exitCode = 1;
else {
  console.log(
    "Guarded client auth HTTP integration passed: non-enumerating challenge issuance, strict request boundaries, committed CLIENT session cookies with allowlisted session/relationship/Terms responses, Terms gating before discovery, same-email active-CLIENT acceptance of additional invitations across businesses and after revocation without identity or Terms duplication, different-email refusal without replacement or OTP/invitation side effects, session-switching refusal in both directions, expired-session authentication, logout revocation, persisted relationship revocation revalidation, direct internal-operation denial and sanitized post-commit cookie-failure retry without duplicate writes. Only synthetic fixtures were used.",
  );
}
