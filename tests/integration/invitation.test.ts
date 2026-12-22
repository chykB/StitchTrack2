import assert from "node:assert/strict";
import { createHash, createHmac, randomUUID } from "node:crypto";
import { approvedAuthTarget, openApprovedAuthDatabase } from "../helpers/approved-auth-database.ts";
import type { AuthEmail } from "../../src/modules/auth/email.ts";
import type { VerifiedSessionInput } from "../../src/modules/auth/identity.ts";

const target = (() => {
  try {
    return approvedAuthTarget(process.argv.slice(2));
  } catch {
    console.error(
      "Invitation database tests refused. Supply --allow-write --database APPROVED_NAME_test for the isolated local test database.",
    );
    process.exit(1);
  }
})();
const db = await openApprovedAuthDatabase(target).catch(() => {
  console.error("Invitation test database identity or isolation could not be verified.");
  process.exit(1);
});

const { issueInvitation, reissueInvitation, cancelInvitation, listInvitations, INVITATION_METADATA_SELECT } = await import(
  "../../src/modules/invitation/service.ts"
);
const { deliverInvitation } = await import("../../src/modules/invitation/delivery.ts");
const {
  handleInvitationRequest,
  handleInvitationReissueRequest,
  handleInvitationCancelRequest,
} = await import("../../src/modules/invitation/handler.ts");
const { consumeInvitationLimit } = await import("../../src/modules/invitation/rate-limit.ts");
const { updateCustomer } = await import("../../src/modules/customer/service.ts");
const { RequestError } = await import("../../src/lib/request.ts");

const ORIGIN = "http://localhost:3000";
const INVITATION_LIFETIME_MS = 72 * 60 * 60 * 1000;
const CHALLENGE_LIFETIME_MS = 5 * 60 * 1000;
const secret = "invitation-integration-" + randomUUID();

const userIds: string[] = [];
const businessIds: string[] = [];
const customerIds: string[] = [];
const rateLimitKeys: string[] = [];
const messages: AuthEmail[] = [];

const identity = (userId: string): VerifiedSessionInput => ({
  user: { id: userId, emailVerified: true },
  session: { expiresAt: new Date(Date.now() + 60_000), capability: "TAILOR" },
});
const status = (code: number) => (error: unknown) =>
  error instanceof RequestError && error.status === code;
const uniqueEmail = (label: string) =>
  `invite-${label}-${randomUUID()}@example.invalid`.toLowerCase();
const hex64 = () => (randomUUID() + randomUUID()).replaceAll("-", "");
const addMs = (date: Date, delta: number) => new Date(date.getTime() + delta);

function rateLimitKey(userId: string, scope: string) {
  return (
    "email:" +
    createHmac("sha256", secret)
      .update(scope + ":" + userId.toLowerCase())
      .digest("hex")
  );
}

async function createUser(label: string) {
  const id = randomUUID();
  const email = uniqueEmail(label);
  await db.user.create({
    data: { id, name: `Synthetic ${label}`, email, emailVerified: true },
  });
  userIds.push(id);
  return { id, email };
}

async function createBusiness(ownerId: string, label: string) {
  const id = randomUUID();
  await db.business.create({
    data: { id, name: `Synthetic ${label}`, contactEmail: uniqueEmail(label), ownerId },
  });
  businessIds.push(id);
  return { id, name: `Synthetic ${label}` };
}

async function createCustomer(businessId: string, label: string, email: string | null) {
  const id = randomUUID();
  await db.customer.create({
    data: { id, businessId, fullName: `Synthetic ${label}`, email },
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

async function createChallenge(invitation: { id: string; email: string }) {
  const createdAt = new Date();
  const id = randomUUID();
  await db.clientChallenge.create({
    data: {
      id,
      purpose: "INVITATION",
      state: "PENDING",
      invitationId: invitation.id,
      email: invitation.email,
      codeHash: hex64(),
      attempts: 0,
      createdAt,
      expiresAt: addMs(createdAt, CHALLENGE_LIFETIME_MS),
    },
  });
  return { id };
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
      createdAt: addMs(new Date(), -1_000),
      authorizedAt: new Date(),
    },
  });
  return { id };
}

function invitationDependencies(ownerId: string, sendEmail: (message: AuthEmail) => Promise<void>) {
  return {
    session: async () => identity(ownerId),
    database: () => db,
    origin: ORIGIN,
    baseUrl: ORIGIN,
    secret,
    sendEmail: async (message: AuthEmail) => {
      messages.push(message);
      await sendEmail(message);
    },
    deliveryDeadlineMs: 40,
  };
}

function invitationRequest(
  method: string,
  path: string,
  body: string | undefined = method === "GET" ? undefined : "{}",
) {
  return new Request(ORIGIN + path, {
    method,
    headers: { origin: ORIGIN, "content-type": "application/json" },
    ...(body === undefined ? {} : { body }),
  });
}

let stage = "fixture setup";
let failed = false;
let second: Awaited<ReturnType<typeof openApprovedAuthDatabase>> | undefined;

try {
  stage = "synthetic owner and customer fixtures";
  const ownerA = await createUser("owner-a");
  const ownerB = await createUser("owner-b");
  const businessA = await createBusiness(ownerA.id, "invitation-business-a");
  const businessB = await createBusiness(ownerB.id, "invitation-business-b");
  const customerA = await createCustomer(
    businessA.id,
    "customer-a",
    uniqueEmail("customer-a"),
  );
  const customerNoEmail = await createCustomer(businessA.id, "customer-no-email", null);
  const customerInvalidEmail = await createCustomer(
    businessA.id,
    "customer-invalid-email",
    "not-an-email",
  );
  const customerB = await createCustomer(
    businessB.id,
    "customer-b",
    uniqueEmail("customer-b"),
  );

  stage = "authorized invitation issuance and hash-only persistence";
  const issued = await issueInvitation(db, identity(ownerA.id), customerA.id);
  assert.match(issued.token, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(
    issued.invitation.tokenHash,
    createHash("sha256").update(issued.token).digest("hex"),
  );
  assert.equal(issued.invitation.email, customerA.email);
  assert.equal(issued.invitation.state, "PENDING");
  assert.equal(issued.invitation.deliveryState, "PENDING");
  assert.equal(
    issued.invitation.expiresAt.getTime() - issued.invitation.createdAt.getTime(),
    INVITATION_LIFETIME_MS,
  );
  const stored = await db.clientInvitation.findUniqueOrThrow({
    where: { id: issued.invitation.id },
  });
  assert.doesNotMatch(JSON.stringify(stored), new RegExp(issued.token));
  const history = await listInvitations(db, identity(ownerA.id), customerA.id);
  assert.equal(history.length, 1);
  assert.equal(history[0].id, issued.invitation.id);
  assert.doesNotMatch(JSON.stringify(history), /token/i);
  assert.deepEqual(
    Object.keys(history[0]).sort(),
    Object.keys(INVITATION_METADATA_SELECT).sort(),
  );
  for (const field of [
    "tokenHash",
    "smtpAcceptedAt",
    "acceptedByUserId",
    "acceptedEmailId",
    "businessId",
    "customerId",
  ]) {
    assert.equal(field in history[0], false, field + " must not be listed");
  }

  const historyResponse = await handleInvitationRequest(
    invitationRequest("GET", `/api/customers/${customerA.id}/invitations`),
    invitationDependencies(ownerA.id, async () => undefined),
    customerA.id,
  );
  assert.equal(historyResponse.status, 200);
  assert.equal(historyResponse.headers.get("cache-control"), "no-store");
  const historyBody = await historyResponse.json();
  assert.equal(historyBody.invitations.length, 1);
  assert.deepEqual(
    Object.keys(historyBody.invitations[0]).sort(),
    Object.keys(INVITATION_METADATA_SELECT).sort(),
  );
  assert.doesNotMatch(JSON.stringify(historyBody), /token/i);
  assert.doesNotMatch(JSON.stringify(historyBody), new RegExp(issued.invitation.tokenHash));

  stage = "missing and invalid customer email";
  for (const customer of [customerNoEmail, customerInvalidEmail]) {
    await assert.rejects(
      issueInvitation(db, identity(ownerA.id), customer.id),
      status(400),
    );
  }

  stage = "cross-business and cross-customer denial";
  await assert.rejects(
    issueInvitation(db, identity(ownerB.id), customerA.id),
    status(404),
  );
  await assert.rejects(
    issueInvitation(db, identity(ownerA.id), customerB.id),
    status(404),
  );
  await assert.rejects(
    listInvitations(db, identity(ownerB.id), customerA.id),
    status(404),
  );
  await assert.rejects(
    cancelInvitation(db, identity(ownerB.id), customerA.id, issued.invitation.id),
    status(404),
  );
  await assert.rejects(
    cancelInvitation(db, identity(ownerA.id), customerB.id, issued.invitation.id),
    status(404),
  );

  stage = "active relationship blocks issuance";
  const client = await createUser("client");
  const clientVerified = await createVerifiedEmail(client.id, client.email);
  const customerActive = await createCustomer(
    businessA.id,
    "customer-active",
    uniqueEmail("customer-active"),
  );
  const activeInvitation = await createAcceptedInvitation({
    businessId: businessA.id,
    customerId: customerActive.id,
    email: clientVerified.email,
    userId: client.id,
    verifiedEmailId: clientVerified.id,
  });
  await createRelationship({
    businessId: businessA.id,
    customerId: customerActive.id,
    userId: client.id,
    invitationId: activeInvitation.id,
    verifiedEmailId: clientVerified.id,
    email: clientVerified.email,
  });
  await assert.rejects(
    issueInvitation(db, identity(ownerA.id), customerActive.id),
    status(409),
  );
  await assert.rejects(
    reissueInvitation(db, identity(ownerA.id), customerActive.id),
    status(409),
  );

  stage = "cancellation and challenge invalidation";
  const customerCancel = await createCustomer(
    businessA.id,
    "customer-cancel",
    uniqueEmail("customer-cancel"),
  );
  const cancellable = await issueInvitation(db, identity(ownerA.id), customerCancel.id);
  const cancelledChallenge = await createChallenge(cancellable.invitation);
  const cancelled = await cancelInvitation(
    db,
    identity(ownerA.id),
    customerCancel.id,
    cancellable.invitation.id,
  );
  assert.equal(cancelled.state, "CANCELLED");
  assert.ok(cancelled.cancelledAt);
  assert.ok(cancelled.cancelledAt >= cancelled.createdAt);
  const challengeRow = await db.clientChallenge.findUniqueOrThrow({
    where: { id: cancelledChallenge.id },
  });
  assert.equal(challengeRow.state, "SUPERSEDED");
  assert.ok(challengeRow.supersededAt);
  await assert.rejects(
    cancelInvitation(db, identity(ownerA.id), customerCancel.id, cancellable.invitation.id),
    status(409),
  );
  await assert.rejects(
    cancelInvitation(db, identity(ownerA.id), customerActive.id, activeInvitation.id),
    status(409),
  );
  assert.equal(
    (
      await db.clientInvitation.findUniqueOrThrow({ where: { id: activeInvitation.id } })
    ).state,
    "ACCEPTED",
  );

  stage = "customer email correction and unchanged email";
  const customerCorrected = await createCustomer(
    businessA.id,
    "customer-corrected",
    "old-" + uniqueEmail("corrected"),
  );
  const beforeCorrection = await issueInvitation(
    db,
    identity(ownerA.id),
    customerCorrected.id,
  );
  const correctionChallenge = await createChallenge(beforeCorrection.invitation);
  const correctedEmail = uniqueEmail("corrected-new");
  await updateCustomer(db, identity(ownerA.id), customerCorrected.id, {
    email: correctedEmail,
  });
  const correctedInvitation = await db.clientInvitation.findUniqueOrThrow({
    where: { id: beforeCorrection.invitation.id },
  });
  assert.equal(correctedInvitation.state, "CANCELLED");
  assert.ok(correctedInvitation.cancelledAt);
  assert.equal(
    (
      await db.clientChallenge.findUniqueOrThrow({ where: { id: correctionChallenge.id } })
    ).state,
    "SUPERSEDED",
  );

  const afterCorrection = await issueInvitation(
    db,
    identity(ownerA.id),
    customerCorrected.id,
  );
  await updateCustomer(db, identity(ownerA.id), customerCorrected.id, {
    email: correctedEmail,
    fullName: "Renamed Synthetic Client",
  });
  assert.equal(
    (
      await db.clientInvitation.findUniqueOrThrow({
        where: { id: afterCorrection.invitation.id },
      })
    ).state,
    "PENDING",
  );

  stage = "established relationships survive customer contact correction";
  const relationshipBefore = await db.clientRelationship.findFirstOrThrow({
    where: { customerId: customerActive.id },
  });
  await updateCustomer(db, identity(ownerA.id), customerActive.id, {
    email: uniqueEmail("customer-active-new"),
  });
  const relationshipAfter = await db.clientRelationship.findFirstOrThrow({
    where: { customerId: customerActive.id },
  });
  assert.equal(relationshipAfter.state, "ACTIVE");
  assert.equal(relationshipAfter.id, relationshipBefore.id);
  assert.equal(
    (
      await db.clientInvitation.findUniqueOrThrow({ where: { id: activeInvitation.id } })
    ).state,
    "ACCEPTED",
  );

  stage = "concurrent issuance and reissue";
  second = await openApprovedAuthDatabase(target);
  const customerConcurrent = await createCustomer(
    businessA.id,
    "customer-concurrent",
    uniqueEmail("customer-concurrent"),
  );
  const concurrentIssue = await Promise.allSettled([
    issueInvitation(db, identity(ownerA.id), customerConcurrent.id),
    issueInvitation(second, identity(ownerA.id), customerConcurrent.id),
  ]);
  assert.equal(
    concurrentIssue.filter((result) => result.status === "fulfilled").length,
    1,
  );
  const rejectedIssue = concurrentIssue.find((result) => result.status === "rejected");
  assert.ok(rejectedIssue && rejectedIssue.status === "rejected" && status(409)(rejectedIssue.reason));
  assert.equal(
    await db.clientInvitation.count({
      where: { customerId: customerConcurrent.id, state: "PENDING" },
    }),
    1,
  );

  const concurrentReissue = await Promise.allSettled([
    reissueInvitation(db, identity(ownerA.id), customerConcurrent.id),
    reissueInvitation(second, identity(ownerA.id), customerConcurrent.id),
  ]);
  assert.equal(
    concurrentReissue.filter((result) => result.status === "fulfilled").length,
    2,
  );
  assert.equal(
    await db.clientInvitation.count({
      where: { customerId: customerConcurrent.id, state: "PENDING" },
    }),
    1,
  );
  assert.equal(
    await db.clientInvitation.count({
      where: { customerId: customerConcurrent.id, state: "CANCELLED" },
    }),
    2,
  );
  assert.equal(
    await db.clientInvitation.count({ where: { customerId: customerConcurrent.id } }),
    3,
  );

  stage = "SMTP acceptance, definitive failure and uncertainty";
  const customerDelivery = await createCustomer(
    businessA.id,
    "customer-delivery",
    uniqueEmail("customer-delivery"),
  );
  const acceptedDeps = invitationDependencies(ownerA.id, async () => undefined);
  rateLimitKeys.push(rateLimitKey(ownerA.id, "invitation-send"));
  const acceptedResponse = await handleInvitationRequest(
    invitationRequest("POST", `/api/customers/${customerDelivery.id}/invitations`),
    acceptedDeps,
    customerDelivery.id,
  );
  assert.equal(acceptedResponse.status, 201);
  const acceptedBody = await acceptedResponse.json();
  assert.equal(acceptedBody.invitation.deliveryState, "SENT");
  const acceptedInvitationRow = await db.clientInvitation.findFirstOrThrow({
    where: { customerId: customerDelivery.id, state: "PENDING" },
  });
  assert.equal(acceptedInvitationRow.deliveryState, "SENT");
  assert.ok(acceptedInvitationRow.deliveryAttemptedAt);
  assert.ok(acceptedInvitationRow.smtpAcceptedAt);
  assert.ok(
    acceptedInvitationRow.smtpAcceptedAt >= acceptedInvitationRow.deliveryAttemptedAt,
  );
  const deliveredMessage = messages.at(-1)!;
  const token = /#token=([A-Za-z0-9_-]+)/.exec(deliveredMessage.text)?.[1];
  assert.ok(token);
  assert.doesNotMatch(JSON.stringify(acceptedBody), new RegExp(token));
  assert.doesNotMatch(JSON.stringify(acceptedBody), new RegExp(acceptedInvitationRow.tokenHash));

  const customerFailure = await createCustomer(
    businessA.id,
    "customer-delivery-failure",
    uniqueEmail("customer-delivery-failure"),
  );
  const failedResponse = await handleInvitationRequest(
    invitationRequest("POST", `/api/customers/${customerFailure.id}/invitations`),
    invitationDependencies(ownerA.id, async () => {
      throw new Error("synthetic SMTP rejection");
    }),
    customerFailure.id,
  );
  assert.equal(failedResponse.status, 201);
  assert.equal((await failedResponse.json()).invitation.deliveryState, "FAILED");
  const failedInvitationRow = await db.clientInvitation.findFirstOrThrow({
    where: { customerId: customerFailure.id, state: "PENDING" },
  });
  assert.equal(failedInvitationRow.deliveryState, "FAILED");
  assert.ok(failedInvitationRow.deliveryAttemptedAt);
  assert.equal(failedInvitationRow.smtpAcceptedAt, null);

  const customerUncertain = await createCustomer(
    businessA.id,
    "customer-delivery-uncertain",
    uniqueEmail("customer-delivery-uncertain"),
  );
  const uncertainResponse = await handleInvitationRequest(
    invitationRequest("POST", `/api/customers/${customerUncertain.id}/invitations`),
    invitationDependencies(
      ownerA.id,
      () =>
        new Promise<void>((resolve) => {
          setTimeout(resolve, 250);
        }),
    ),
    customerUncertain.id,
  );
  assert.equal(uncertainResponse.status, 201);
  assert.equal((await uncertainResponse.json()).invitation.deliveryState, "UNCERTAIN");
  const uncertainInvitationRow = await db.clientInvitation.findFirstOrThrow({
    where: { customerId: customerUncertain.id, state: "PENDING" },
  });
  assert.equal(uncertainInvitationRow.deliveryState, "UNCERTAIN");
  assert.equal(uncertainInvitationRow.smtpAcceptedAt, null);

  stage = "delivery-state persistence failure and controlled reissue";
  const customerPersist = await createCustomer(
    businessA.id,
    "customer-persist-failure",
    uniqueEmail("customer-persist-failure"),
  );
  const persistInvitation = await issueInvitation(
    db,
    identity(ownerA.id),
    customerPersist.id,
  );
  const persistenceResult = await deliverInvitation(
    {
      database: {
        clientInvitation: {
          updateMany: async () => {
            throw new Error("synthetic persistence failure");
          },
        },
      } as unknown as Parameters<typeof deliverInvitation>[0]["database"],
      sendEmail: async () => undefined,
      baseUrl: ORIGIN,
      deadlineMs: 40,
    },
    {
      invitation: persistInvitation.invitation,
      token: persistInvitation.token,
      businessName: businessA.name,
    },
  );
  assert.equal(persistenceResult.deliveryState, "PENDING");
  assert.equal(
    (
      await db.clientInvitation.findUniqueOrThrow({
        where: { id: persistInvitation.invitation.id },
      })
    ).deliveryState,
    "PENDING",
  );
  const persistReplacement = await reissueInvitation(
    db,
    identity(ownerA.id),
    customerPersist.id,
  );
  assert.equal(persistReplacement.invitation.state, "PENDING");
  assert.equal(
    (
      await db.clientInvitation.findUniqueOrThrow({
        where: { id: persistInvitation.invitation.id },
      })
    ).state,
    "CANCELLED",
  );

  stage = "late SMTP completion after reissue";
  const customerLate = await createCustomer(
    businessA.id,
    "customer-late-delivery",
    uniqueEmail("customer-late-delivery"),
  );
  const lateFirst = await issueInvitation(db, identity(ownerA.id), customerLate.id);
  let complete: (() => void) | undefined;
  const pendingSend = new Promise<void>((resolve) => {
    complete = resolve;
  });
  const delivering = deliverInvitation(
    {
      database: db,
      sendEmail: () => pendingSend,
      baseUrl: ORIGIN,
      deadlineMs: 1_000,
    },
    {
      invitation: lateFirst.invitation,
      token: lateFirst.token,
      businessName: businessA.name,
    },
  );
  const lateReplacement = await reissueInvitation(
    db,
    identity(ownerA.id),
    customerLate.id,
  );
  complete!();
  const lateResult = await delivering;
  assert.equal(lateResult.deliveryState, "SENT");
  const lateFirstRow = await db.clientInvitation.findUniqueOrThrow({
    where: { id: lateFirst.invitation.id },
  });
  const lateReplacementRow = await db.clientInvitation.findUniqueOrThrow({
    where: { id: lateReplacement.invitation.id },
  });
  assert.equal(lateFirstRow.state, "CANCELLED");
  assert.equal(lateFirstRow.deliveryState, "SENT");
  assert.equal(lateReplacementRow.state, "PENDING");
  assert.equal(lateReplacementRow.tokenHash, lateReplacement.invitation.tokenHash);
  assert.equal(
    await db.clientInvitation.count({
      where: { customerId: customerLate.id, state: "PENDING" },
    }),
    1,
  );

  stage = "persistent invitation rate limits";
  const limitCustomer = await createCustomer(
    businessA.id,
    "customer-rate-limit",
    uniqueEmail("customer-rate-limit"),
  );
  const limitScope = "integration-invitation-limit-" + randomUUID();
  rateLimitKeys.push(rateLimitKey(ownerA.id, limitScope));
  assert.equal(
    await consumeInvitationLimit(db, secret, ownerA.id, limitScope, 60, 2),
    true,
  );
  assert.equal(
    await consumeInvitationLimit(second, secret, ownerA.id, limitScope, 60, 2),
    true,
  );
  assert.equal(
    await consumeInvitationLimit(db, secret, ownerA.id, limitScope, 60, 2),
    false,
  );
  const limitRow = await db.rateLimit.findUniqueOrThrow({
    where: { key: rateLimitKey(ownerA.id, limitScope) },
  });
  assert.equal(limitRow.count, 2);
  assert.doesNotMatch(limitRow.key, new RegExp(ownerA.id));

  stage = "API cancellation contract";
  const handlerDeps = invitationDependencies(ownerA.id, async () => undefined);
  rateLimitKeys.push(rateLimitKey(ownerA.id, "invitation-cancel"));
  const handlerIssue = await handleInvitationRequest(
    invitationRequest("POST", `/api/customers/${limitCustomer.id}/invitations`),
    handlerDeps,
    limitCustomer.id,
  );
  assert.equal(handlerIssue.status, 201);
  const handlerIssuedBody = await handlerIssue.json();
  const handlerCancel = await handleInvitationCancelRequest(
    invitationRequest(
      "POST",
      `/api/customers/${limitCustomer.id}/invitations/${handlerIssuedBody.invitation.id}/cancel`,
    ),
    handlerDeps,
    limitCustomer.id,
    handlerIssuedBody.invitation.id,
  );
  assert.equal(handlerCancel.status, 200);
  assert.equal((await handlerCancel.json()).invitation.state, "CANCELLED");
  assert.equal(
    (
      await handleInvitationReissueRequest(
        invitationRequest(
          "POST",
          `/api/customers/${limitCustomer.id}/invitations/reissue`,
        ),
        handlerDeps,
        limitCustomer.id,
      )
    ).status,
    201,
  );
} catch (error) {
  failed = true;

  const details =
    error instanceof Error
      ? {
          name: error.name,
          code: "code" in error ? error.code : undefined,
          status: "status" in error ? error.status : undefined,
          location: error.stack?.match(
            /invitation\.test\.ts:\d+:\d+/
          )?.[0],
        }
      : { name: "UnknownError" };

  console.error("Invitation integration check failed at: " + stage);
  console.error("Failure details:", details);
} finally {
  try {
    await second?.$disconnect();
    const customerInvitations = await db.clientInvitation.findMany({
      where: { customerId: { in: customerIds } },
      select: { id: true },
    });
    const invitationIds = customerInvitations.map((row) => row.id);
    await db.clientRelationship.deleteMany({
      where: { customerId: { in: customerIds } },
    });
    await db.clientChallenge.deleteMany({
      where: { invitationId: { in: invitationIds } },
    });
    await db.clientInvitation.deleteMany({
      where: { customerId: { in: customerIds } },
    });
    await db.verifiedEmail.deleteMany({ where: { userId: { in: userIds } } });
    await db.rateLimit.deleteMany({ where: { key: { in: rateLimitKeys } } });
    await db.customer.deleteMany({ where: { id: { in: customerIds } } });
    await db.business.deleteMany({ where: { id: { in: businessIds } } });
    await db.user.deleteMany({ where: { id: { in: userIds } } });
  } catch {
    failed = true;
    console.error("Invitation fixture cleanup failed; review this test's synthetic fixtures.");
  }
  await db.$disconnect();
}
if (failed) process.exitCode = 1;
else {
  console.log(
    "Guarded invitation integration passed: authorized issuance, denial boundaries, hash-only tokens, 72-hour expiry, active-relationship blocking, cancellation and challenge invalidation, email correction, established relationships, concurrent issuance/reissue, SMTP acceptance/failure/uncertainty, persistence failure, late completion after reissue, persistent rate limits and API cancellation. Only synthetic fixtures and mocked SMTP were used.",
  );
}
