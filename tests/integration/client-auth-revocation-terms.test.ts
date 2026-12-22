import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import {
  approvedAuthTarget,
  openApprovedAuthDatabase,
  type ApprovedAuthDatabase,
} from "../helpers/approved-auth-database.ts";
import type { VerifiedSessionInput } from "../../src/modules/auth/identity.ts";

const target = (() => {
  try {
    return approvedAuthTarget(process.argv.slice(2));
  } catch {
    console.error(
      "Client terms and relationship revocation database tests refused. Supply --allow-write --database APPROVED_NAME_test for the isolated local test database.",
    );
    process.exit(1);
  }
})();
const db: ApprovedAuthDatabase = await openApprovedAuthDatabase(target).catch(
  () => {
    console.error(
      "Client terms and relationship revocation test database identity or isolation could not be verified.",
    );
    process.exit(1);
  },
);

const { RequestError } = await import("../../src/lib/request.ts");
const {
  CLIENT_ISSUE_LIMIT_RULES,
  CLIENT_VERIFY_LIMIT_RULES,
  RELATIONSHIP_REVOKE_LIMIT,
} = await import("../../src/modules/client-auth/policy.ts");
const {
  issueInvitationChallenge,
  issueReturningLoginChallenge,
  acceptClientInvitation,
  authenticateReturningClient,
} = await import("../../src/modules/client-auth/service.ts");
const { normalizeClientIpSubject } = await import(
  "../../src/modules/client-auth/rate-limit.ts"
);
const {
  requireClientContext,
  requireClientIdentity,
  requireClientRelationship,
  requireEligibleClientIdentity,
} = await import("../../src/modules/client-auth/authorization.ts");
const { listClientRelationships } = await import(
  "../../src/modules/client-auth/relationships.ts"
);
const { CLIENT_TERMS_VERSION, CLIENT_TERMS_DOCUMENT } = await import(
  "../../src/modules/client-auth/terms.ts"
);
const { getClientTerms, acceptClientTerms } = await import(
  "../../src/modules/client-auth/terms-service.ts"
);
const { revokeClientRelationship } = await import(
  "../../src/modules/client-auth/revocation.ts"
);
const { handleRelationshipRevokeRequest } = await import(
  "../../src/modules/client-auth/revocation-handler.ts"
);
const { issueInvitation } = await import(
  "../../src/modules/invitation/service.ts"
);
const { updateCustomer } = await import(
  "../../src/modules/customer/service.ts"
);

const ORIGIN = "http://localhost:3000";
const INVITATION_LIFETIME_MS = 72 * 60 * 60 * 1000;
const SESSION_LIFETIME_MS = 7 * 24 * 60 * 60 * 1000;
const secret = "client-terms-revocation-integration-" + randomUUID();

const userIds = new Set<string>();
const businessIds = new Set<string>();
const customerIds = new Set<string>();
const emails = new Set<string>();
const trackedIps = new Set<string>();
const revokeLimitOwners = new Set<string>();
let ipCounter = 0;

const addMs = (date: Date, delta: number) => new Date(date.getTime() + delta);
const hex64 = () => (randomUUID() + randomUUID()).replaceAll("-", "");

function uniqueEmail(label: string) {
  const email =
    `revocation-${label}-${randomUUID()}@example.invalid`.toLowerCase();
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
  for (const ownerId of revokeLimitOwners) {
    keys.add(limitKey("relationship-revoke", ownerId));
  }
  return [...keys];
}

const tailorIdentity = (userId: string): VerifiedSessionInput => ({
  user: { id: userId, emailVerified: true },
  session: { expiresAt: new Date(Date.now() + 60_000), capability: "TAILOR" },
});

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
  return { id, businessId, email, fullName };
}

async function createVerifiedEmail(userId: string, email: string) {
  const id = randomUUID();
  const verifiedAt = new Date();
  await db.verifiedEmail.create({
    data: { id, userId, email, verifiedAt },
  });
  return { id, userId, email, verifiedAt };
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
  return { id, businessId: args.businessId, customerId: args.customerId, email: args.email };
}

async function createRelationship(args: {
  businessId: string;
  customerId: string;
  userId: string;
  invitationId: string;
  verifiedEmailId: string;
  email: string;
  authorizedAt?: Date;
}) {
  const id = randomUUID();
  const timestamp = args.authorizedAt ?? new Date();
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

async function addRelationshipForExistingClient(args: {
  businessId: string;
  clientId: string;
  verifiedEmailId: string;
  email: string;
  label: string;
}) {
  const customer = await createCustomer(args.businessId, args.label, args.email);
  const invitation = await createAcceptedInvitation({
    businessId: args.businessId,
    customerId: customer.id,
    email: args.email,
    userId: args.clientId,
    verifiedEmailId: args.verifiedEmailId,
  });
  const relationship = await createRelationship({
    businessId: args.businessId,
    customerId: customer.id,
    userId: args.clientId,
    invitationId: invitation.id,
    verifiedEmailId: args.verifiedEmailId,
    email: args.email,
  });
  return { customer, invitation, relationship };
}

async function createClientRelationshipFixture(label: string) {
  const owner = await createUser(`${label}-owner`);
  const business = await createBusiness(owner.id, label);
  const email = uniqueEmail(`${label}-client`);
  const customer = await createCustomer(business.id, `${label}-customer`, email);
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

async function createInvitationFixture(label: string) {
  const owner = await createUser(`${label}-owner`);
  const business = await createBusiness(owner.id, label);
  const email = uniqueEmail(`${label}-client`);
  const customer = await createCustomer(business.id, label, email);
  const issued = await issueInvitation(
    db,
    tailorIdentity(owner.id),
    customer.id,
  );
  return {
    owner,
    business,
    customer,
    email,
    invitation: issued.invitation,
    token: issued.token,
  };
}

async function createClientSession(userId: string) {
  const id = randomUUID();
  const token = hex64();
  const now = new Date();
  const expiresAt = addMs(now, SESSION_LIFETIME_MS);
  await db.session.create({
    data: {
      id,
      token,
      userId,
      expiresAt,
      createdAt: now,
      updatedAt: now,
      capability: "CLIENT",
    },
  });
  return { id, token, userId, expiresAt, capability: "CLIENT" as const };
}

async function createTermsAcceptance(
  userId: string,
  termsVersion: string,
  acceptedAt: Date,
) {
  const id = randomUUID();
  await db.clientTermsAcceptance.create({
    data: { id, userId, termsVersion, acceptedAt },
  });
  return { id, userId, termsVersion, acceptedAt };
}

async function issueReturningChallenge(
  email: string,
  now: number,
  otpNumber: number,
  ip = nextIp(),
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

async function issueChallengeForInvitation(
  token: string,
  email: string,
  now: number,
  otpNumber: number,
  ip = nextIp(),
) {
  const issued = await issueInvitationChallenge(
    db,
    { email, invitationToken: token },
    { secret, ip, now, otpSource: () => otpNumber },
  );
  assert.equal(issued.issued, true);
  if (!issued.issued) {
    throw new Error("Invitation challenge was not issued.");
  }
  return issued;
}

function acceptanceBody(args: {
  token: string;
  email: string;
  challengeId: string;
  otp: string;
}) {
  return {
    invitationToken: args.token,
    email: args.email,
    challengeId: args.challengeId,
    otp: args.otp,
    termsVersion: CLIENT_TERMS_VERSION,
    termsAccepted: true,
  };
}

function returningBody(email: string, challengeId: string, otp: string) {
  return { email, challengeId, otp };
}

function expectAccepted(
  result: Awaited<ReturnType<typeof acceptClientInvitation>>,
) {
  if (!result.accepted) {
    assert.fail(`Expected acceptance, received ${result.reason}.`);
  }
  return result;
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

function revokeRequest(
  ownerId: string,
  customerId: string,
  relationshipId: string,
  session: VerifiedSessionInput = tailorIdentity(ownerId),
) {
  revokeLimitOwners.add(ownerId);
  const url = `${ORIGIN}/api/customers/${customerId}/relationships/${relationshipId}/revoke`;
  return handleRelationshipRevokeRequest(
    new Request(url, {
      method: "POST",
      headers: { origin: ORIGIN, "content-type": "application/json" },
      body: "{}",
    }),
    {
      session: async () => session,
      database: () => db,
      origin: ORIGIN,
      secret,
    },
    customerId,
    relationshipId,
  );
}

async function snapshotUserState(userId: string) {
  const [
    user,
    verifiedEmails,
    sessions,
    relationships,
    terms,
    accounts,
    tailorEnrollments,
  ] = await Promise.all([
    db.user.findUniqueOrThrow({ where: { id: userId } }),
    db.verifiedEmail.findMany({
      where: { userId },
      orderBy: { id: "asc" },
    }),
    db.session.findMany({ where: { userId }, orderBy: { id: "asc" } }),
    db.clientRelationship.findMany({
      where: { userId },
      orderBy: { id: "asc" },
    }),
    db.clientTermsAcceptance.findMany({
      where: { userId },
      orderBy: { id: "asc" },
    }),
    db.account.findMany({ where: { userId }, orderBy: { id: "asc" } }),
    db.tailorEnrollment.findMany({
      where: { userId },
      orderBy: { id: "asc" },
    }),
  ]);
  return {
    user,
    verifiedEmails,
    sessions,
    relationships,
    terms,
    accounts,
    tailorEnrollments,
  };
}

// Wraps the approved test database so a single write inside an interactive
// transaction throws after earlier transaction writes have executed. The real
// PostgreSQL transaction must roll back every partial write.
function databaseWithFailingTransactionWrite(
  database: ApprovedAuthDatabase,
  delegateName: string,
  methodName: string,
  message: string,
) {
  const wrapTransactionClient = (transaction: object) =>
    new Proxy(transaction, {
      get(target, property, receiver) {
        if (property === delegateName) {
          const delegate = Reflect.get(target, property, receiver) as object;
          return new Proxy(delegate, {
            get(delegateTarget, delegateProperty, delegateReceiver) {
              if (delegateProperty === methodName) {
                return async () => {
                  throw new Error(message);
                };
              }
              const value = Reflect.get(
                delegateTarget,
                delegateProperty,
                delegateReceiver,
              );
              return typeof value === "function"
                ? value.bind(delegateTarget)
                : value;
            },
          });
        }
        const value = Reflect.get(target, property, receiver);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });

  return new Proxy(database, {
    get(target, property, receiver) {
      if (property === "$transaction") {
        const runTransaction = database.$transaction.bind(database) as unknown as (
          callback: (transaction: object) => Promise<unknown>,
          options?: unknown,
        ) => Promise<unknown>;
        return (
          callback: (transaction: object) => Promise<unknown>,
          options?: unknown,
        ) => runTransaction((transaction) => callback(wrapTransactionClient(transaction)), options);
      }
      const value = Reflect.get(target, property, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  }) as unknown as ApprovedAuthDatabase;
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

let second: ApprovedAuthDatabase | undefined;
let stage = "fixture setup";
let failed = false;

try {
  trackIp(null);
  trackIp("127.0.0.1");
  trackIp("::1");
  second = await openApprovedAuthDatabase(target);

  stage =
    "owner-authorized API revocation transitions only the exact relationship while preserving other access and evidence";
  const primary = await createClientRelationshipFixture("revoke-core");
  const sameBusinessCustomer = await createCustomer(
    primary.business.id,
    "revoke-core-same-business",
    primary.email,
  );
  const sameBusinessInvitation = await createAcceptedInvitation({
    businessId: primary.business.id,
    customerId: sameBusinessCustomer.id,
    email: primary.email,
    userId: primary.client.id,
    verifiedEmailId: primary.verified.id,
  });
  const sameBusinessRelationship = await createRelationship({
    businessId: primary.business.id,
    customerId: sameBusinessCustomer.id,
    userId: primary.client.id,
    invitationId: sameBusinessInvitation.id,
    verifiedEmailId: primary.verified.id,
    email: primary.email,
  });
  const otherBusinessOwner = await createUser("revoke-core-other-owner");
  const otherBusiness = await createBusiness(
    otherBusinessOwner.id,
    "revoke-core-other-business",
  );
  const otherBusinessAccess = await addRelationshipForExistingClient({
    businessId: otherBusiness.id,
    clientId: primary.client.id,
    verifiedEmailId: primary.verified.id,
    email: primary.email,
    label: "revoke-core-other-customer",
  });
  const unrelatedOwner = await createUser("revoke-core-unrelated-owner");
  const unrelatedBusiness = await createBusiness(
    unrelatedOwner.id,
    "revoke-core-unrelated-business",
  );
  const unrelatedClient = await createUser("revoke-core-unrelated-client");
  const unrelatedVerified = await createVerifiedEmail(
    unrelatedClient.id,
    unrelatedClient.email,
  );
  const unrelatedAccess = await addRelationshipForExistingClient({
    businessId: unrelatedBusiness.id,
    clientId: unrelatedClient.id,
    verifiedEmailId: unrelatedVerified.id,
    email: unrelatedClient.email,
    label: "revoke-core-unrelated-customer",
  });
  const primarySession = await createClientSession(primary.client.id);
  const primaryTerms = await createTermsAcceptance(
    primary.client.id,
    CLIENT_TERMS_VERSION,
    new Date(Date.now() - 1_000),
  );
  const primaryReturningBase = Date.now() + 5_000;
  const pendingReturning = await issueReturningChallenge(
    primary.email,
    primaryReturningBase,
    2468,
  );
  const primaryUserBefore = await snapshotUserState(primary.client.id);
  const primaryInvitationBefore = await db.clientInvitation.findUniqueOrThrow({
    where: { id: primary.invitation.id },
  });
  const sameRelationshipBefore = await db.clientRelationship.findUniqueOrThrow({
    where: { id: sameBusinessRelationship.id },
  });
  const otherRelationshipBefore = await db.clientRelationship.findUniqueOrThrow(
    { where: { id: otherBusinessAccess.relationship.id } },
  );
  const unrelatedRelationshipBefore =
    await db.clientRelationship.findUniqueOrThrow({
      where: { id: unrelatedAccess.relationship.id },
    });
  const primaryRelationshipBefore =
    await db.clientRelationship.findUniqueOrThrow({
      where: { id: primary.relationship.id },
    });

  const revokeResponse = await revokeRequest(
    primary.owner.id,
    primary.customer.id,
    primary.relationship.id,
  );
  assert.equal(revokeResponse.status, 200);
  assert.equal(revokeResponse.headers.get("cache-control"), "no-store");
  const revokeBody = (await revokeResponse.json()) as {
    relationship: Record<string, unknown>;
  };
  assert.deepEqual(Object.keys(revokeBody), ["relationship"]);
  assert.deepEqual(Object.keys(revokeBody.relationship).sort(), [
    "authorizedAt",
    "businessId",
    "customerId",
    "id",
    "revokedAt",
    "state",
  ]);
  assert.equal(revokeBody.relationship.id, primary.relationship.id);
  assert.equal(revokeBody.relationship.businessId, primary.business.id);
  assert.equal(revokeBody.relationship.customerId, primary.customer.id);
  assert.equal(revokeBody.relationship.state, "REVOKED");
  assert.equal(
    revokeBody.relationship.authorizedAt,
    primaryRelationshipBefore.authorizedAt.toISOString(),
  );
  assert.equal(typeof revokeBody.relationship.revokedAt, "string");
  const responseRevokedAt = new Date(
    String(revokeBody.relationship.revokedAt),
  );
  assert.equal(Number.isNaN(responseRevokedAt.getTime()), false);
  assert.ok(
    responseRevokedAt.getTime() >=
      primaryRelationshipBefore.authorizedAt.getTime(),
  );
  const serializedRevokeBody = JSON.stringify(revokeBody);
  for (const privateValue of [
    primary.client.id,
    primary.verified.id,
    primary.invitation.id,
    primary.email,
    "userId",
    "verifiedEmailId",
    "invitationId",
    "tokenHash",
  ]) {
    assert.equal(
      serializedRevokeBody.includes(privateValue),
      false,
      `Response must not expose ${privateValue}`,
    );
  }

  const revokedPrimaryRow = await db.clientRelationship.findUniqueOrThrow({
    where: { id: primary.relationship.id },
  });
  assert.equal(revokedPrimaryRow.state, "REVOKED");
  assert.equal(revokedPrimaryRow.revokedAt?.getTime(), responseRevokedAt.getTime());
  assert.equal(revokedPrimaryRow.businessId, primaryRelationshipBefore.businessId);
  assert.equal(revokedPrimaryRow.customerId, primaryRelationshipBefore.customerId);
  assert.equal(revokedPrimaryRow.userId, primaryRelationshipBefore.userId);
  assert.equal(revokedPrimaryRow.invitationId, primaryRelationshipBefore.invitationId);
  assert.equal(
    revokedPrimaryRow.verifiedEmailId,
    primaryRelationshipBefore.verifiedEmailId,
  );
  assert.equal(revokedPrimaryRow.email, primaryRelationshipBefore.email);
  assert.equal(
    revokedPrimaryRow.authorizedAt.getTime(),
    primaryRelationshipBefore.authorizedAt.getTime(),
  );
  assert.deepEqual(
    await db.clientRelationship.findUniqueOrThrow({
      where: { id: sameBusinessRelationship.id },
    }),
    sameRelationshipBefore,
  );
  assert.deepEqual(
    await db.clientRelationship.findUniqueOrThrow({
      where: { id: otherBusinessAccess.relationship.id },
    }),
    otherRelationshipBefore,
  );
  assert.deepEqual(
    await db.clientRelationship.findUniqueOrThrow({
      where: { id: unrelatedAccess.relationship.id },
    }),
    unrelatedRelationshipBefore,
  );
  assert.deepEqual(
    await db.clientInvitation.findUniqueOrThrow({
      where: { id: primary.invitation.id },
    }),
    primaryInvitationBefore,
  );
  const primaryStateAfterRevoke = await snapshotUserState(primary.client.id);
  assert.deepEqual(
    primaryStateAfterRevoke.user,
    primaryUserBefore.user,
  );
  assert.deepEqual(
    primaryStateAfterRevoke.verifiedEmails,
    primaryUserBefore.verifiedEmails,
  );
  assert.deepEqual(primaryStateAfterRevoke.sessions, primaryUserBefore.sessions);
  assert.deepEqual(primaryStateAfterRevoke.terms, primaryUserBefore.terms);
  assert.deepEqual(primaryStateAfterRevoke.accounts, primaryUserBefore.accounts);
  assert.deepEqual(
    primaryStateAfterRevoke.relationships.filter(
      (row) => row.id !== primary.relationship.id,
    ),
    primaryUserBefore.relationships.filter(
      (row) => row.id !== primary.relationship.id,
    ),
  );
  assert.equal(
    primaryStateAfterRevoke.relationships.find(
      (row) => row.id === primary.relationship.id,
    )?.state,
    "REVOKED",
  );
  assert.equal(
    (await db.clientChallenge.findUniqueOrThrow({
      where: { id: pendingReturning.challenge.id },
    })).state,
    "PENDING",
  );
  assert.equal(
    primarySession.capability,
    "CLIENT",
  );
  assert.equal(primaryTerms.termsVersion, CLIENT_TERMS_VERSION);

  const primaryClientInput = clientSessionInput({
    userId: primary.client.id,
    sessionId: primarySession.id,
    expiresAt: primarySession.expiresAt,
  });
  assert.equal(
    (await requireClientContext(db, primaryClientInput)).userId,
    primary.client.id,
  );
  await expectRequestFailure(
    () =>
      requireClientRelationship(db, primaryClientInput, primary.relationship.id),
    404,
    /Relationship not found\./,
  );
  assert.deepEqual(
    (await listClientRelationships(db, primaryClientInput))
      .map((row) => row.relationshipId)
      .sort(),
    [sameBusinessRelationship.id, otherBusinessAccess.relationship.id].sort(),
  );
  assert.equal(
    (
      await requireClientRelationship(
        db,
        primaryClientInput,
        sameBusinessRelationship.id,
      )
    ).relationship.id,
    sameBusinessRelationship.id,
  );
  const primaryRoleAuth = await authenticateReturningClient(
    db,
    returningBody(
      primary.email,
      pendingReturning.challenge.id,
      pendingReturning.otp,
    ),
    { secret, ip: nextIp(), now: primaryReturningBase + 1_000 },
  );
  assert.equal(primaryRoleAuth.authenticated, true);
  if (!primaryRoleAuth.authenticated) {
    throw new Error("Expected returning authentication with a remaining relationship.");
  }
  assert.equal(primaryRoleAuth.session.capability, "CLIENT");
  const consumedRemainingChallenge = await db.clientChallenge.findUniqueOrThrow(
    { where: { id: pendingReturning.challenge.id } },
  );
  assert.equal(consumedRemainingChallenge.state, "CONSUMED");
  assert.equal(consumedRemainingChallenge.attempts, 0);
  assert.equal(
    consumedRemainingChallenge.consumedAt?.getTime(),
    primaryReturningBase + 1_000,
  );
  assert.equal(
    await db.clientTermsAcceptance.count({
      where: { userId: primary.client.id },
    }),
    primaryUserBefore.terms.length,
  );

  stage =
    "last-relationship revocation supersedes only affected returning challenges and re-invitation creates a new relationship";
  const last = await createClientRelationshipFixture("revoke-last");
  const lastSession = await createClientSession(last.client.id);
  const lastTerms = await createTermsAcceptance(
    last.client.id,
    CLIENT_TERMS_VERSION,
    new Date(Date.now() - 1_000),
  );
  const lastBase = Date.now() + 5_000;
  const lastPendingReturning = await issueReturningChallenge(
    last.email,
    lastBase,
    1357,
  );
  const unrelatedReturningFixture =
    await createClientRelationshipFixture("revoke-unrelated-returning");
  const unrelatedPendingReturning = await issueReturningChallenge(
    unrelatedReturningFixture.email,
    lastBase + 1_000,
    3579,
  );
  const unrelatedInvitationFixture = await createInvitationFixture(
    "revoke-unrelated-invitation",
  );
  const unrelatedPendingInvitation = await issueChallengeForInvitation(
    unrelatedInvitationFixture.token,
    unrelatedInvitationFixture.email,
    lastBase + 2_000,
    8642,
  );
  const lastStateBefore = await snapshotUserState(last.client.id);
  const unrelatedReturningStateBefore = await snapshotUserState(
    unrelatedReturningFixture.client.id,
  );
  const lastInvitationBefore = await db.clientInvitation.findUniqueOrThrow({
    where: { id: last.invitation.id },
  });
  const lastRevokeResponse = await revokeRequest(
    last.owner.id,
    last.customer.id,
    last.relationship.id,
  );
  assert.equal(lastRevokeResponse.status, 200);
  assert.equal(lastRevokeResponse.headers.get("cache-control"), "no-store");
  const lastRevokeBody = (await lastRevokeResponse.json()) as {
    relationship: {
      id: string;
      businessId: string;
      customerId: string;
      state: string;
      authorizedAt: string;
      revokedAt: string;
    };
  };
  assert.equal(lastRevokeBody.relationship.id, last.relationship.id);
  assert.equal(lastRevokeBody.relationship.state, "REVOKED");
  assert.equal(typeof lastRevokeBody.relationship.revokedAt, "string");
  const lastRevokedAt = new Date(lastRevokeBody.relationship.revokedAt);
  assert.equal(Number.isNaN(lastRevokedAt.getTime()), false);
  const supersededReturning = await db.clientChallenge.findUniqueOrThrow({
    where: { id: lastPendingReturning.challenge.id },
  });
  assert.equal(supersededReturning.state, "SUPERSEDED");
  assert.equal(supersededReturning.attempts, 0);
  assert.equal(supersededReturning.consumedAt, null);
  assert.ok(supersededReturning.supersededAt);
  assert.ok(
    supersededReturning.supersededAt.getTime() >=
      lastPendingReturning.challenge.createdAt.getTime(),
  );
  assert.equal(
    (await db.clientChallenge.findUniqueOrThrow({
      where: { id: unrelatedPendingReturning.challenge.id },
    })).state,
    "PENDING",
  );
  assert.equal(
    (await db.clientChallenge.findUniqueOrThrow({
      where: { id: unrelatedPendingInvitation.challenge.id },
    })).state,
    "PENDING",
  );
  const unrelatedAfterLastRevoke = await snapshotUserState(
    unrelatedReturningFixture.client.id,
  );
  assert.deepEqual(unrelatedAfterLastRevoke, unrelatedReturningStateBefore);
  const lastStateAfterRevoke = await snapshotUserState(last.client.id);
  assert.deepEqual(lastStateAfterRevoke.user, lastStateBefore.user);
  assert.deepEqual(lastStateAfterRevoke.verifiedEmails, lastStateBefore.verifiedEmails);
  assert.deepEqual(lastStateAfterRevoke.sessions, lastStateBefore.sessions);
  assert.deepEqual(lastStateAfterRevoke.terms, lastStateBefore.terms);
  assert.equal(lastStateAfterRevoke.relationships.length, 1);
  assert.equal(lastStateAfterRevoke.relationships[0].state, "REVOKED");
  const lastClientInput = clientSessionInput({
    userId: last.client.id,
    sessionId: lastSession.id,
    expiresAt: lastSession.expiresAt,
  });
  assert.deepEqual(await listClientRelationships(db, lastClientInput), []);
  await expectRequestFailure(
    () => requireClientRelationship(db, lastClientInput, last.relationship.id),
    404,
    /Relationship not found\./,
  );
  await expectRequestFailure(
    () => requireEligibleClientIdentity(db, lastClientInput),
    403,
    /Client access requires an active client relationship\./,
  );
  await expectRequestFailure(
    () => getClientTerms(db, lastClientInput),
    403,
    /Client access requires an active client relationship\./,
  );
  await expectRequestFailure(
    () =>
      acceptClientTerms(
        db,
        lastClientInput,
        { termsVersion: CLIENT_TERMS_VERSION, termsAccepted: true },
        { now: Date.now() + 2_000 },
      ),
    403,
    /Client access requires an active client relationship\./,
  );
  const returningAfterLastRevoke = await authenticateReturningClient(
    db,
    returningBody(
      last.email,
      lastPendingReturning.challenge.id,
      lastPendingReturning.otp,
    ),
    { secret, ip: nextIp(), now: lastBase + 1_000 },
  );
  assert.deepEqual(returningAfterLastRevoke, {
    authenticated: false,
    reason: "invalid",
  });
  const returningIssueAfterRevoke = await issueReturningLoginChallenge(
    db,
    { email: last.email },
    {
      secret,
      ip: nextIp(),
      now: lastBase + 70_000,
      otpSource: () => 2468,
    },
  );
  assert.deepEqual(returningIssueAfterRevoke, {
    issued: false,
    reason: "ineligible",
  });
  assert.equal(
    await db.clientChallenge.count({ where: { email: last.email } }),
    1,
  );
  assert.equal(lastTerms.termsVersion, CLIENT_TERMS_VERSION);

  const reissuedInvitation = await issueInvitation(
    db,
    tailorIdentity(last.owner.id),
    last.customer.id,
  );
  assert.equal(reissuedInvitation.invitation.state, "PENDING");
  assert.equal(reissuedInvitation.invitation.email, last.email);
  assert.notEqual(reissuedInvitation.invitation.id, last.invitation.id);
  // The ineligible returning-login attempt above consumed the shared 60-second
  // email challenge-issuance cooldown at lastBase + 70_000. Advance the
  // synthetic clock beyond that production limit before requesting a new
  // challenge for the same email; do not bypass rate limiting.
  const reissueBase = lastBase + 140_000;
  const reissuedChallenge = await issueChallengeForInvitation(
    reissuedInvitation.token,
    last.email,
    reissueBase,
    4321,
  );
  const reacceptedAt = reissueBase + 1_000;
  const reaccepted = expectAccepted(
    await acceptClientInvitation(
      db,
      acceptanceBody({
        token: reissuedInvitation.token,
        email: last.email,
        challengeId: reissuedChallenge.challenge.id,
        otp: reissuedChallenge.otp,
      }),
      { secret, ip: nextIp(), now: reacceptedAt },
    ),
  );
  assert.equal(reaccepted.user.id, last.client.id);
  assert.equal(reaccepted.session.capability, "CLIENT");
  assert.equal(reaccepted.session.userId, last.client.id);
  const relationshipsAfterReacceptance = await db.clientRelationship.findMany({
    where: { businessId: last.business.id, customerId: last.customer.id },
    orderBy: { id: "asc" },
  });
  assert.equal(relationshipsAfterReacceptance.length, 2);
  const preservedRevokedRelationship = relationshipsAfterReacceptance.find(
    (row) => row.id === last.relationship.id,
  );
  assert.ok(preservedRevokedRelationship);
  assert.equal(preservedRevokedRelationship.state, "REVOKED");
  assert.equal(
    preservedRevokedRelationship.revokedAt?.getTime(),
    lastRevokedAt.getTime(),
  );
  const reestablishedRelationship = relationshipsAfterReacceptance.find(
    (row) => row.id !== last.relationship.id,
  );
  assert.ok(reestablishedRelationship);
  assert.equal(reestablishedRelationship.state, "ACTIVE");
  assert.equal(reestablishedRelationship.revokedAt, null);
  assert.equal(reestablishedRelationship.invitationId, reissuedInvitation.invitation.id);
  assert.equal(reestablishedRelationship.userId, last.client.id);
  assert.equal(reestablishedRelationship.verifiedEmailId, last.verified.id);
  assert.equal(reestablishedRelationship.email, last.email);
  assert.equal(reestablishedRelationship.authorizedAt.getTime(), reacceptedAt);
  assert.deepEqual(
    await db.clientInvitation.findUniqueOrThrow({
      where: { id: last.invitation.id },
    }),
    lastInvitationBefore,
  );
  const newInvitationRow = await db.clientInvitation.findUniqueOrThrow({
    where: { id: reissuedInvitation.invitation.id },
  });
  assert.equal(newInvitationRow.state, "ACCEPTED");
  assert.equal(newInvitationRow.acceptedAt?.getTime(), reacceptedAt);
  assert.equal(newInvitationRow.acceptedByUserId, last.client.id);
  assert.equal(newInvitationRow.acceptedEmailId, last.verified.id);
  assert.equal(
    await db.verifiedEmail.count({ where: { userId: last.client.id } }),
    1,
  );
  assert.equal(
    await db.user.count({ where: { email: last.email } }),
    1,
  );
  assert.equal(
    await db.account.count({ where: { userId: last.client.id } }),
    0,
  );
  assert.equal(
    await db.clientTermsAcceptance.count({ where: { userId: last.client.id } }),
    1,
  );
  assert.deepEqual((await snapshotUserState(last.client.id)).terms, lastStateBefore.terms);
  const reacquiredClientInput = clientSessionInput({
    userId: last.client.id,
    sessionId: reaccepted.session.id,
    expiresAt: reaccepted.session.expiresAt,
  });
  assert.deepEqual(
    (await listClientRelationships(db, reacquiredClientInput)).map(
      (row) => row.relationshipId,
    ),
    [reestablishedRelationship.id],
  );
  assert.equal(
    (
      await requireClientRelationship(
        db,
        reacquiredClientInput,
        reestablishedRelationship.id,
      )
    ).relationship.id,
    reestablishedRelationship.id,
  );
  await expectRequestFailure(
    () =>
      requireClientRelationship(
        db,
        reacquiredClientInput,
        last.relationship.id,
      ),
    404,
    /Relationship not found\./,
  );
  const replay = await acceptClientInvitation(
    db,
    acceptanceBody({
      token: reissuedInvitation.token,
      email: last.email,
      challengeId: reissuedChallenge.challenge.id,
      otp: reissuedChallenge.otp,
    }),
    { secret, ip: nextIp(), now: reacceptedAt + 1_000 },
  );
  assert.equal(replay.accepted, false);
  assert.equal(relationshipsAfterReacceptance.length, 2);
  assert.equal(
    await db.clientRelationship.count({
      where: { businessId: last.business.id, customerId: last.customer.id },
    }),
    2,
  );

  stage =
    "client Terms review and acceptance work before acceptance, preserve history and grant only boundary access";
  const termsFixture = await createClientRelationshipFixture("terms-core");
  const termsSession = await createClientSession(termsFixture.client.id);
  const historicalTermsAt = new Date(Date.now() - 86_400_000);
  const historicalTerms = await createTermsAcceptance(
    termsFixture.client.id,
    "client-demo-2026-12-13",
    historicalTermsAt,
  );
  const termsInput = clientSessionInput({
    userId: termsFixture.client.id,
    sessionId: termsSession.id,
    expiresAt: termsSession.expiresAt,
  });
  const termsStateBeforeReview = await snapshotUserState(termsFixture.client.id);
  assert.deepEqual(await requireClientIdentity(db, termsInput), {
    userId: termsFixture.client.id,
    email: termsFixture.email,
    verifiedEmailId: termsFixture.verified.id,
  });
  assert.deepEqual(await requireEligibleClientIdentity(db, termsInput), {
    userId: termsFixture.client.id,
    email: termsFixture.email,
    verifiedEmailId: termsFixture.verified.id,
  });
  const review = await getClientTerms(db, termsInput);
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
  assert.deepEqual(
    await snapshotUserState(termsFixture.client.id),
    termsStateBeforeReview,
  );
  await expectRequestFailure(
    () => requireClientContext(db, termsInput),
    403,
    /Accept the current client terms to continue\./,
  );
  await expectRequestFailure(
    () =>
      requireClientRelationship(db, termsInput, termsFixture.relationship.id),
    403,
    /Accept the current client terms to continue\./,
  );
  await expectRequestFailure(
    () => listClientRelationships(db, termsInput),
    403,
    /Accept the current client terms to continue\./,
  );
  await expectRequestFailure(
    () =>
      acceptClientTerms(
        db,
        termsInput,
        { termsVersion: CLIENT_TERMS_VERSION, termsAccepted: false },
        { now: Date.now() + 1_000 },
      ),
    400,
    /Invalid client terms acceptance request\./,
  );
  await expectRequestFailure(
    () =>
      acceptClientTerms(
        db,
        termsInput,
        { termsVersion: "client-demo-2026-12-15", termsAccepted: true },
        { now: Date.now() + 1_000 },
      ),
    400,
    /Invalid client terms acceptance request\./,
  );
  await expectRequestFailure(
    () =>
      acceptClientTerms(
        db,
        termsInput,
        {
          termsVersion: CLIENT_TERMS_VERSION,
          termsAccepted: true,
          acceptedAt: new Date().toISOString(),
        },
        { now: Date.now() + 1_000 },
      ),
    400,
    /Invalid client terms acceptance request\./,
  );
  assert.deepEqual(
    await snapshotUserState(termsFixture.client.id),
    termsStateBeforeReview,
  );
  const termsAcceptedAt = Date.now() + 5_000;
  const acceptedTerms = await acceptClientTerms(
    db,
    termsInput,
    { termsVersion: CLIENT_TERMS_VERSION, termsAccepted: true },
    { now: termsAcceptedAt },
  );
  assert.deepEqual(acceptedTerms, {
    termsVersion: CLIENT_TERMS_VERSION,
    acceptedAt: new Date(termsAcceptedAt),
  });
  const termsStateAfterAccept = await snapshotUserState(termsFixture.client.id);
  assert.deepEqual(termsStateAfterAccept.user, termsStateBeforeReview.user);
  assert.equal(termsStateAfterAccept.user.termsVersion, null);
  assert.equal(termsStateAfterAccept.user.termsAcceptedAt, null);
  assert.deepEqual(
    termsStateAfterAccept.verifiedEmails,
    termsStateBeforeReview.verifiedEmails,
  );
  assert.deepEqual(termsStateAfterAccept.sessions, termsStateBeforeReview.sessions);
  assert.deepEqual(
    termsStateAfterAccept.relationships,
    termsStateBeforeReview.relationships,
  );
  assert.deepEqual(termsStateAfterAccept.accounts, termsStateBeforeReview.accounts);
  assert.equal(termsStateAfterAccept.terms.length, 2);
  assert.deepEqual(
    termsStateAfterAccept.terms.find((row) => row.id === historicalTerms.id),
    historicalTerms,
  );
  const currentTermsRow = termsStateAfterAccept.terms.find(
    (row) => row.termsVersion === CLIENT_TERMS_VERSION,
  );
  assert.ok(currentTermsRow);
  assert.equal(currentTermsRow.userId, termsFixture.client.id);
  assert.equal(currentTermsRow.acceptedAt.getTime(), termsAcceptedAt);
  const reviewAfter = await getClientTerms(db, termsInput);
  assert.equal(reviewAfter.accepted, true);
  assert.equal(reviewAfter.acceptedAt?.getTime(), termsAcceptedAt);
  assert.deepEqual(Object.keys(reviewAfter).sort(), Object.keys(review).sort());
  assert.equal(
    (await requireClientContext(db, termsInput)).userId,
    termsFixture.client.id,
  );
  assert.equal(
    (
      await requireClientRelationship(
        db,
        termsInput,
        termsFixture.relationship.id,
      )
    ).relationship.id,
    termsFixture.relationship.id,
  );
  assert.deepEqual(
    (await listClientRelationships(db, termsInput)).map(
      (row) => row.relationshipId,
    ),
    [termsFixture.relationship.id],
  );
  const repeatedTerms = await acceptClientTerms(
    db,
    termsInput,
    { termsVersion: CLIENT_TERMS_VERSION, termsAccepted: true },
    { now: termsAcceptedAt + 60_000 },
  );
  assert.deepEqual(repeatedTerms, acceptedTerms);
  assert.equal(
    await db.clientTermsAcceptance.count({
      where: { userId: termsFixture.client.id },
    }),
    2,
  );

  stage = "concurrent client Terms acceptance is idempotent and preserves one server timestamp";
  const concurrentTermsFixture =
    await createClientRelationshipFixture("terms-concurrent");
  const concurrentTermsSession = await createClientSession(
    concurrentTermsFixture.client.id,
  );
  const concurrentTermsInput = clientSessionInput({
    userId: concurrentTermsFixture.client.id,
    sessionId: concurrentTermsSession.id,
    expiresAt: concurrentTermsSession.expiresAt,
  });
  const concurrentTermsBase = Date.now() + 5_000;
  const [firstConcurrentTerms, secondConcurrentTerms] = await Promise.all([
    acceptClientTerms(
      db,
      concurrentTermsInput,
      { termsVersion: CLIENT_TERMS_VERSION, termsAccepted: true },
      { now: concurrentTermsBase },
    ),
    acceptClientTerms(
      db,
      concurrentTermsInput,
      { termsVersion: CLIENT_TERMS_VERSION, termsAccepted: true },
      { now: concurrentTermsBase + 1_000 },
    ),
  ]);
  assert.equal(firstConcurrentTerms.termsVersion, CLIENT_TERMS_VERSION);
  assert.equal(secondConcurrentTerms.termsVersion, CLIENT_TERMS_VERSION);
  assert.equal(
    firstConcurrentTerms.acceptedAt.getTime(),
    secondConcurrentTerms.acceptedAt.getTime(),
  );
  const concurrentTermsRows = await db.clientTermsAcceptance.findMany({
    where: { userId: concurrentTermsFixture.client.id },
  });
  assert.equal(concurrentTermsRows.length, 1);
  assert.equal(
    concurrentTermsRows[0].acceptedAt.getTime(),
    firstConcurrentTerms.acceptedAt.getTime(),
  );
  assert.equal(
    concurrentTermsRows[0].termsVersion,
    CLIENT_TERMS_VERSION,
  );
  const concurrentTermsUser = await db.user.findUniqueOrThrow({
    where: { id: concurrentTermsFixture.client.id },
  });
  assert.equal(concurrentTermsUser.termsVersion, null);
  assert.equal(concurrentTermsUser.termsAcceptedAt, null);

  stage = "client Terms acceptance failures roll back and leave no current acceptance until retry";
  const rollbackTermsFixture =
    await createClientRelationshipFixture("terms-rollback");
  const rollbackTermsSession = await createClientSession(
    rollbackTermsFixture.client.id,
  );
  const rollbackTermsHistorical = await createTermsAcceptance(
    rollbackTermsFixture.client.id,
    "client-demo-2026-12-12",
    new Date(Date.now() - 172_800_000),
  );
  const rollbackTermsInput = clientSessionInput({
    userId: rollbackTermsFixture.client.id,
    sessionId: rollbackTermsSession.id,
    expiresAt: rollbackTermsSession.expiresAt,
  });
  const failingTermsDatabase = databaseWithFailingTransactionWrite(
    db,
    "clientTermsAcceptance",
    "create",
    "synthetic integration terms rollback",
  );
  const rollbackTermsNow = Date.now() + 5_000;
  await assert.rejects(
    () =>
      acceptClientTerms(
        failingTermsDatabase,
        rollbackTermsInput,
        { termsVersion: CLIENT_TERMS_VERSION, termsAccepted: true },
        { now: rollbackTermsNow },
      ),
    /synthetic integration terms rollback/,
  );
  const termsAfterRollback = await db.clientTermsAcceptance.findMany({
    where: { userId: rollbackTermsFixture.client.id },
  });
  assert.equal(termsAfterRollback.length, 1);
  assert.deepEqual(termsAfterRollback[0], rollbackTermsHistorical);
  await expectRequestFailure(
    () => requireClientContext(db, rollbackTermsInput),
    403,
    /Accept the current client terms to continue\./,
  );
  const termsRecovered = await acceptClientTerms(
    db,
    rollbackTermsInput,
    { termsVersion: CLIENT_TERMS_VERSION, termsAccepted: true },
    { now: rollbackTermsNow + 1_000 },
  );
  assert.equal(termsRecovered.termsVersion, CLIENT_TERMS_VERSION);
  assert.equal(termsRecovered.acceptedAt.getTime(), rollbackTermsNow + 1_000);
  assert.equal(
    await db.clientTermsAcceptance.count({
      where: { userId: rollbackTermsFixture.client.id },
    }),
    2,
  );

  stage =
    "relationship revocation denies missing, non-tailor, foreign and wrong-scope callers without writes and enforces persistent rate limits";
  const deniedFixture = await createClientRelationshipFixture("revoke-denied");
  const deniedSession = await createClientSession(deniedFixture.client.id);
  await createTermsAcceptance(
    deniedFixture.client.id,
    CLIENT_TERMS_VERSION,
    new Date(Date.now() - 1_000),
  );
  const deniedRelationshipBefore = await db.clientRelationship.findUniqueOrThrow(
    { where: { id: deniedFixture.relationship.id } },
  );
  const deniedStateBefore = await snapshotUserState(deniedFixture.client.id);
  const deniedClientInput = clientSessionInput({
    userId: deniedFixture.client.id,
    sessionId: deniedSession.id,
    expiresAt: deniedSession.expiresAt,
  });
  const missingSessionResponse = await revokeRequest(
    deniedFixture.owner.id,
    deniedFixture.customer.id,
    deniedFixture.relationship.id,
    null as unknown as VerifiedSessionInput,
  );
  assert.equal(missingSessionResponse.status, 401);
  assert.equal(missingSessionResponse.headers.get("cache-control"), "no-store");
  assert.deepEqual(await missingSessionResponse.json(), {
    error: "Sign in to continue.",
  });
  const clientSessionResponse = await revokeRequest(
    deniedFixture.owner.id,
    deniedFixture.customer.id,
    deniedFixture.relationship.id,
    deniedClientInput,
  );
  assert.equal(clientSessionResponse.status, 403);
  assert.deepEqual(await clientSessionResponse.json(), {
    error: "Tailor access required.",
  });
  const foreignOwner = await createUser("revoke-denied-foreign-owner");
  await createBusiness(foreignOwner.id, "revoke-denied-foreign-business");
  const foreignResponse = await revokeRequest(
    foreignOwner.id,
    deniedFixture.customer.id,
    deniedFixture.relationship.id,
  );
  assert.equal(foreignResponse.status, 404);
  assert.deepEqual(await foreignResponse.json(), {
    error: "Relationship not found.",
  });
  const wrongCustomer = await createCustomer(
    deniedFixture.business.id,
    "revoke-denied-other-customer",
    null,
  );
  const wrongCustomerResponse = await revokeRequest(
    deniedFixture.owner.id,
    wrongCustomer.id,
    deniedFixture.relationship.id,
  );
  assert.equal(wrongCustomerResponse.status, 404);
  assert.deepEqual(await wrongCustomerResponse.json(), {
    error: "Relationship not found.",
  });
  const malformedRelationshipResponse = await revokeRequest(
    deniedFixture.owner.id,
    deniedFixture.customer.id,
    "bad relationship id",
  );
  assert.equal(malformedRelationshipResponse.status, 404);
  assert.deepEqual(await malformedRelationshipResponse.json(), {
    error: "Relationship not found.",
  });
  assert.deepEqual(
    await db.clientRelationship.findUniqueOrThrow({
      where: { id: deniedFixture.relationship.id },
    }),
    deniedRelationshipBefore,
  );
  assert.deepEqual(
    await snapshotUserState(deniedFixture.client.id),
    deniedStateBefore,
  );
  const denialLimitKey = limitKey("relationship-revoke", deniedFixture.owner.id);
  assert.equal(denialLimitKey.includes(deniedFixture.owner.id), false);
  const denialLimitRow = await db.rateLimit.findUniqueOrThrow({
    where: { key: denialLimitKey },
  });
  assert.equal(denialLimitRow.count, 2);

  const limitedFixture =
    await createClientRelationshipFixture("revoke-limited");
  revokeLimitOwners.add(limitedFixture.owner.id);
  const limitedKey = limitKey("relationship-revoke", limitedFixture.owner.id);
  await db.rateLimit.create({
    data: {
      id: randomUUID(),
      key: limitedKey,
      count: RELATIONSHIP_REVOKE_LIMIT.max,
      lastRequest: BigInt(Date.now()),
    },
  });
  const limitedResponse = await revokeRequest(
    limitedFixture.owner.id,
    limitedFixture.customer.id,
    limitedFixture.relationship.id,
  );
  assert.equal(limitedResponse.status, 429);
  assert.equal(limitedResponse.headers.get("cache-control"), "no-store");
  assert.deepEqual(await limitedResponse.json(), {
    error: "Too many relationship revocation requests. Please wait and try again.",
  });
  assert.equal(
    (await db.clientRelationship.findUniqueOrThrow({
      where: { id: limitedFixture.relationship.id },
    })).state,
    "ACTIVE",
  );
  assert.equal(
    (await db.rateLimit.findUniqueOrThrow({ where: { key: limitedKey } })).count,
    RELATIONSHIP_REVOKE_LIMIT.max,
  );

  stage =
    "relationship revocation waits on the client User row lock and commits after release";
  const lockFixture = await createClientRelationshipFixture("revoke-lock-wait");
  let releaseUserHold = () => {};
  const userHoldDone = new Promise<void>((resolve) => {
    releaseUserHold = resolve;
  });
  let markUserLocked = () => {};
  const userLocked = new Promise<void>((resolve) => {
    markUserLocked = resolve;
  });
  const holdingUser = second.$transaction(
    async (transaction) => {
      const rows = await transaction.$queryRaw<Array<{ id: string }>>`
        SELECT "id" FROM "User"
        WHERE "id" = ${lockFixture.client.id}
        FOR UPDATE`;
      assert.equal(rows[0]?.id, lockFixture.client.id);
      markUserLocked();
      await userHoldDone;
      return "released";
    },
    { timeout: 15_000 },
  );
  let revokeWaiting:
    | ReturnType<typeof revokeClientRelationship>
    | undefined;
  try {
    await userLocked;
    revokeWaiting = revokeClientRelationship(
      db,
      tailorIdentity(lockFixture.owner.id),
      lockFixture.customer.id,
      lockFixture.relationship.id,
    );
    await waitForBlockedBackend();
  } catch (error) {
    releaseUserHold();
    await holdingUser.catch(() => {});
    await revokeWaiting?.catch(() => {});
    throw error;
  }
  releaseUserHold();
  const [holdResult, revokedAfterLock] = await Promise.all([
    holdingUser,
    revokeWaiting,
  ]);
  assert.equal(holdResult, "released");
  assert.equal(revokedAfterLock.state, "REVOKED");
  const lockFixtureRow = await db.clientRelationship.findUniqueOrThrow({
    where: { id: lockFixture.relationship.id },
  });
  assert.equal(lockFixtureRow.state, "REVOKED");
  assert.ok(lockFixtureRow.revokedAt);

  stage =
    "revocation transaction rollback preserves ACTIVE relationship and pending challenge for a clean retry";
  const rollbackRevokeFixture =
    await createClientRelationshipFixture("revoke-rollback");
  const rollbackRevokeBase = Date.now() + 5_000;
  const rollbackRevokeChallenge = await issueReturningChallenge(
    rollbackRevokeFixture.email,
    rollbackRevokeBase,
    2468,
  );
  const failingRevocationDatabase = databaseWithFailingTransactionWrite(
    db,
    "clientChallenge",
    "updateMany",
    "synthetic integration revocation rollback",
  );
  await assert.rejects(
    () =>
      revokeClientRelationship(
        failingRevocationDatabase,
        tailorIdentity(rollbackRevokeFixture.owner.id),
        rollbackRevokeFixture.customer.id,
        rollbackRevokeFixture.relationship.id,
        { now: rollbackRevokeBase + 1_000 },
      ),
    /synthetic integration revocation rollback/,
  );
  const relationshipAfterRollback =
    await db.clientRelationship.findUniqueOrThrow({
      where: { id: rollbackRevokeFixture.relationship.id },
    });
  assert.equal(relationshipAfterRollback.state, "ACTIVE");
  assert.equal(relationshipAfterRollback.revokedAt, null);
  const challengeAfterRollback = await db.clientChallenge.findUniqueOrThrow({
    where: { id: rollbackRevokeChallenge.challenge.id },
  });
  assert.equal(challengeAfterRollback.state, "PENDING");
  assert.equal(challengeAfterRollback.supersededAt, null);
  assert.equal(challengeAfterRollback.attempts, 0);
  const rollbackRecovered = await revokeClientRelationship(
    db,
    tailorIdentity(rollbackRevokeFixture.owner.id),
    rollbackRevokeFixture.customer.id,
    rollbackRevokeFixture.relationship.id,
    { now: rollbackRevokeBase + 2_000 },
  );
  assert.equal(rollbackRecovered.state, "REVOKED");
  assert.equal(
    (await db.clientRelationship.findUniqueOrThrow({
      where: { id: rollbackRevokeFixture.relationship.id },
    })).state,
    "REVOKED",
  );
  assert.equal(
    (await db.clientChallenge.findUniqueOrThrow({
      where: { id: rollbackRevokeChallenge.challenge.id },
    })).state,
    "SUPERSEDED",
  );

  stage =
    "revocation and returning authentication racing on the client User lock never leave unauthorized access";
  const raceReturningFixture =
    await createClientRelationshipFixture("race-returning");
  await createTermsAcceptance(
    raceReturningFixture.client.id,
    CLIENT_TERMS_VERSION,
    new Date(Date.now() - 1_000),
  );
  const raceReturningBase = Date.now() + 5_000;
  const raceReturningChallenge = await issueReturningChallenge(
    raceReturningFixture.email,
    raceReturningBase,
    3579,
  );
  const [raceReturningRevoked, raceReturningAuth] = await Promise.all([
    revokeClientRelationship(
      db,
      tailorIdentity(raceReturningFixture.owner.id),
      raceReturningFixture.customer.id,
      raceReturningFixture.relationship.id,
      { now: raceReturningBase + 500 },
    ),
    authenticateReturningClient(
      db,
      returningBody(
        raceReturningFixture.email,
        raceReturningChallenge.challenge.id,
        raceReturningChallenge.otp,
      ),
      { secret, ip: nextIp(), now: raceReturningBase + 1_000 },
    ),
  ]);
  assert.equal(raceReturningRevoked.state, "REVOKED");
  assert.ok(raceReturningRevoked.revokedAt);
  const raceRelationship =
    await db.clientRelationship.findUniqueOrThrow({
      where: { id: raceReturningFixture.relationship.id },
    });
  assert.equal(raceRelationship.state, "REVOKED");
  assert.ok(raceRelationship.revokedAt);
  assert.equal(
    await db.clientRelationship.count({
      where: {
        businessId: raceReturningFixture.business.id,
        customerId: raceReturningFixture.customer.id,
        state: "ACTIVE",
      },
    }),
    0,
  );
  const raceChallenge = await db.clientChallenge.findUniqueOrThrow({
    where: { id: raceReturningChallenge.challenge.id },
  });
  if (raceReturningAuth.authenticated) {
    assert.equal(raceChallenge.state, "CONSUMED");
    assert.equal(raceChallenge.attempts, 0);
    assert.equal(
      await db.session.count({ where: { userId: raceReturningFixture.client.id } }),
      1,
    );
    const raceClientInput = clientSessionInput({
      userId: raceReturningFixture.client.id,
      sessionId: raceReturningAuth.session.id,
      expiresAt: raceReturningAuth.session.expiresAt,
    });
    assert.deepEqual(await listClientRelationships(db, raceClientInput), []);
    await expectRequestFailure(
      () =>
        requireClientRelationship(
          db,
          raceClientInput,
          raceReturningFixture.relationship.id,
        ),
      404,
      /Relationship not found\./,
    );
  } else {
    assert.deepEqual(raceReturningAuth, {
      authenticated: false,
      reason: "invalid",
    });
    assert.equal(raceChallenge.state, "SUPERSEDED");
    assert.ok(raceChallenge.supersededAt);
    assert.equal(
      await db.session.count({ where: { userId: raceReturningFixture.client.id } }),
      0,
    );
  }
  assert.equal(
    await db.user.count({ where: { email: raceReturningFixture.email } }),
    1,
  );
  assert.equal(
    await db.clientTermsAcceptance.count({
      where: { userId: raceReturningFixture.client.id },
    }),
    1,
  );

  stage =
    "revocation and invitation acceptance racing on the same existing client identity preserve scope";
  const raceAcceptanceFixture =
    await createClientRelationshipFixture("race-acceptance");
  const raceAcceptanceOwner = await createUser("race-acceptance-second-owner");
  const raceAcceptanceBusiness = await createBusiness(
    raceAcceptanceOwner.id,
    "race-acceptance-second-business",
  );
  const raceAcceptanceCustomer = await createCustomer(
    raceAcceptanceBusiness.id,
    "race-acceptance-second-customer",
    raceAcceptanceFixture.email,
  );
  const raceAcceptanceInvitation = await issueInvitation(
    db,
    tailorIdentity(raceAcceptanceOwner.id),
    raceAcceptanceCustomer.id,
  );
  const raceAcceptanceBase = Date.now() + 5_000;
  const raceAcceptanceChallenge = await issueChallengeForInvitation(
    raceAcceptanceInvitation.token,
    raceAcceptanceFixture.email,
    raceAcceptanceBase,
    4321,
  );
  const [raceAcceptanceRevoked, raceAcceptanceResult] = await Promise.all([
    revokeClientRelationship(
      db,
      tailorIdentity(raceAcceptanceFixture.owner.id),
      raceAcceptanceFixture.customer.id,
      raceAcceptanceFixture.relationship.id,
      { now: raceAcceptanceBase + 500 },
    ),
    acceptClientInvitation(
      db,
      acceptanceBody({
        token: raceAcceptanceInvitation.token,
        email: raceAcceptanceFixture.email,
        challengeId: raceAcceptanceChallenge.challenge.id,
        otp: raceAcceptanceChallenge.otp,
      }),
      { secret, ip: nextIp(), now: raceAcceptanceBase + 1_000 },
    ),
  ]);
  assert.equal(raceAcceptanceRevoked.state, "REVOKED");
  const raceAcceptanceAccepted = expectAccepted(raceAcceptanceResult);
  assert.equal(
    raceAcceptanceAccepted.user.id,
    raceAcceptanceFixture.client.id,
  );
  assert.equal(raceAcceptanceAccepted.session.capability, "CLIENT");
  const raceAcceptanceRelationships = await db.clientRelationship.findMany({
    where: { userId: raceAcceptanceFixture.client.id },
    orderBy: { id: "asc" },
  });
  assert.equal(raceAcceptanceRelationships.length, 2);
  assert.equal(
    raceAcceptanceRelationships.find(
      (row) => row.id === raceAcceptanceFixture.relationship.id,
    )?.state,
    "REVOKED",
  );
  const raceNewRelationship = raceAcceptanceRelationships.find(
    (row) => row.id !== raceAcceptanceFixture.relationship.id,
  );
  assert.ok(raceNewRelationship);
  assert.equal(raceNewRelationship.state, "ACTIVE");
  assert.equal(raceNewRelationship.revokedAt, null);
  assert.equal(
    raceNewRelationship.invitationId,
    raceAcceptanceInvitation.invitation.id,
  );
  assert.equal(raceNewRelationship.businessId, raceAcceptanceBusiness.id);
  assert.equal(raceNewRelationship.customerId, raceAcceptanceCustomer.id);
  assert.equal(raceNewRelationship.userId, raceAcceptanceFixture.client.id);
  assert.equal(
    raceNewRelationship.verifiedEmailId,
    raceAcceptanceFixture.verified.id,
  );
  assert.equal(raceNewRelationship.email, raceAcceptanceFixture.email);
  assert.equal(
    raceNewRelationship.authorizedAt.getTime(),
    raceAcceptanceBase + 1_000,
  );
  const raceNewInvitationRow = await db.clientInvitation.findUniqueOrThrow({
    where: { id: raceAcceptanceInvitation.invitation.id },
  });
  assert.equal(raceNewInvitationRow.state, "ACCEPTED");
  assert.equal(
    raceNewInvitationRow.acceptedAt?.getTime(),
    raceAcceptanceBase + 1_000,
  );
  assert.equal(
    raceNewInvitationRow.acceptedByUserId,
    raceAcceptanceFixture.client.id,
  );
  assert.equal(
    raceNewInvitationRow.acceptedEmailId,
    raceAcceptanceFixture.verified.id,
  );
  assert.equal(
    await db.clientTermsAcceptance.count({
      where: { userId: raceAcceptanceFixture.client.id },
    }),
    1,
  );
  const raceAcceptanceClientInput = clientSessionInput({
    userId: raceAcceptanceFixture.client.id,
    sessionId: raceAcceptanceAccepted.session.id,
    expiresAt: raceAcceptanceAccepted.session.expiresAt,
  });
  assert.deepEqual(
    (await listClientRelationships(db, raceAcceptanceClientInput)).map(
      (row) => row.relationshipId,
    ),
    [raceNewRelationship.id],
  );
  assert.equal(
    (
      await requireClientRelationship(
        db,
        raceAcceptanceClientInput,
        raceNewRelationship.id,
      )
    ).relationship.id,
    raceNewRelationship.id,
  );
  await expectRequestFailure(
    () =>
      requireClientRelationship(
        db,
        raceAcceptanceClientInput,
        raceAcceptanceFixture.relationship.id,
      ),
    404,
    /Relationship not found\./,
  );

  stage =
    "revocation and customer email correction racing do not create unauthorized access or merge identities";
  const raceEmailFixture =
    await createClientRelationshipFixture("race-email");
  const raceEmailSession = await createClientSession(raceEmailFixture.client.id);
  await createTermsAcceptance(
    raceEmailFixture.client.id,
    CLIENT_TERMS_VERSION,
    new Date(Date.now() - 1_000),
  );
  const correctedEmail = uniqueEmail("race-email-corrected");
  const raceEmailBase = Date.now() + 5_000;
  const [raceEmailRevoked, correctedCustomer] = await Promise.all([
    revokeClientRelationship(
      db,
      tailorIdentity(raceEmailFixture.owner.id),
      raceEmailFixture.customer.id,
      raceEmailFixture.relationship.id,
      { now: raceEmailBase + 500 },
    ),
    updateCustomer(
      db,
      tailorIdentity(raceEmailFixture.owner.id),
      raceEmailFixture.customer.id,
      { email: correctedEmail },
    ),
  ]);
  assert.equal(raceEmailRevoked.state, "REVOKED");
  assert.equal(correctedCustomer.email, correctedEmail);
  const raceEmailCustomer = await db.customer.findUniqueOrThrow({
    where: { id: raceEmailFixture.customer.id },
  });
  assert.equal(raceEmailCustomer.email, correctedEmail);
  const raceEmailRelationship = await db.clientRelationship.findUniqueOrThrow({
    where: { id: raceEmailFixture.relationship.id },
  });
  assert.equal(raceEmailRelationship.state, "REVOKED");
  assert.ok(raceEmailRelationship.revokedAt);
  assert.equal(raceEmailRelationship.email, raceEmailFixture.email);
  assert.equal(raceEmailRelationship.userId, raceEmailFixture.client.id);
  assert.equal(
    raceEmailRelationship.verifiedEmailId,
    raceEmailFixture.verified.id,
  );
  assert.equal(
    await db.user.count({ where: { email: correctedEmail } }),
    0,
  );
  const raceEmailUser = await db.user.findUniqueOrThrow({
    where: { id: raceEmailFixture.client.id },
  });
  assert.equal(raceEmailUser.email, raceEmailFixture.email);
  assert.equal(
    await db.clientRelationship.count({
      where: {
        OR: [
          { userId: raceEmailFixture.client.id },
          { email: correctedEmail },
        ],
        state: "ACTIVE",
      },
    }),
    0,
  );
  const raceEmailClientInput = clientSessionInput({
    userId: raceEmailFixture.client.id,
    sessionId: raceEmailSession.id,
    expiresAt: raceEmailSession.expiresAt,
  });
  assert.deepEqual(await listClientRelationships(db, raceEmailClientInput), []);
  await expectRequestFailure(
    () =>
      requireClientRelationship(
        db,
        raceEmailClientInput,
        raceEmailFixture.relationship.id,
      ),
    404,
    /Relationship not found\./,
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
            /client-auth-revocation-terms\.test\.ts:\d+:\d+/,
          )?.[0],
        }
      : { name: "UnknownError" };
  console.error(
    "Client terms and relationship revocation integration check failed at: " +
      stage,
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
      "Client terms and relationship revocation fixture cleanup failed; review this test's synthetic fixtures.",
    );
  }
  await db.$disconnect();
}

if (failed) process.exitCode = 1;
else {
  console.log(
    "Guarded client terms and relationship revocation integration passed: owner-authorized exact relationship revocation with allowlisted metadata, preserved other access/evidence, last-relationship returning challenge supersession with unrelated challenge isolation, new-invitation re-establishment, pre-acceptance Terms review and acceptance with protected access boundary, concurrent idempotent Terms evidence, rollback recovery, denied/rate-limited requests, real User lock waiting, and races with returning authentication, invitation acceptance and customer email correction. Only synthetic fixtures were used.",
  );
}
