import assert, { AssertionError } from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {
  approvedAuthTarget,
  openApprovedAuthDatabase,
  type ApprovedAuthDatabase,
} from "../helpers/approved-auth-database.ts";
import type { VerifiedSessionInput } from "../../src/modules/auth/identity.ts";
import type { AgreementVersionProfile } from "../../src/modules/agreement/types.ts";

const target = (() => {
  try {
    return approvedAuthTarget(process.argv.slice(2));
  } catch {
    console.error(
      "Agreement decision HTTP database tests refused. Supply --allow-write --database APPROVED_NAME_test for the isolated local test database.",
    );
    process.exit(1);
  }
})();
const db: ApprovedAuthDatabase = await openApprovedAuthDatabase(target).catch(() => {
  console.error(
    "Agreement decision HTTP test database identity or isolation could not be verified.",
  );
  process.exit(1);
});

// Load the generated client and application modules only after the guard
// accepts the target database.
const { Prisma } = await import("../../src/generated/prisma/client.ts");
const {
  handleClientAgreementDecisionRequest,
  handleItemAgreementWithdrawalRequest,
} = await import("../../src/modules/agreement/handler.ts");
const { CLIENT_TERMS_VERSION } = await import("../../src/modules/client-auth/terms.ts");

const ORIGIN = "http://localhost:3000";
const SESSION_LIFETIME_MS = 7 * 24 * 60 * 60 * 1000;
const INVITATION_LIFETIME_MS = 72 * 60 * 60 * 1000;
const PROVIDER_ENVIRONMENT = "fake:decision-http-integration";
const addMs = (date: Date, delta: number) => new Date(date.getTime() + delta);
const hex64 = () => (randomUUID() + randomUUID()).replaceAll("-", "");

class SanitizedTestFailure extends Error {}

let stage = "fixture creation";
let failed = false;

const userIds = new Set<string>();
const businessIds = new Set<string>();
const customerIds = new Set<string>();
const measurementIds = new Set<string>();
const orderIds = new Set<string>();
const itemIds = new Set<string>();
const assetIds = new Set<string>();
const sessionIds = new Set<string>();
const verifiedEmailIds = new Set<string>();
const invitationIds = new Set<string>();
const relationshipIds = new Set<string>();

function uniqueEmail(label: string) {
  return `agreement-decision-http-${label}-${randomUUID()}@example.invalid`.toLowerCase();
}

const futureSession = () => new Date(Date.now() + 60_000);

function tailorSession(id: string): VerifiedSessionInput {
  return {
    user: { id, emailVerified: true },
    session: { expiresAt: futureSession(), capability: "TAILOR" },
  };
}

function clientSession(args: {
  userId: string;
  sessionId: string;
  expiresAt?: Date;
}): VerifiedSessionInput {
  return {
    user: { id: args.userId, emailVerified: true },
    session: {
      id: args.sessionId,
      expiresAt: args.expiresAt ?? futureSession(),
      capability: "CLIENT",
    },
  } as VerifiedSessionInput;
}

async function createUser(label: string) {
  const id = randomUUID();
  const email = uniqueEmail(label);
  await db.user.create({
    data: { id, name: `Synthetic ${label}`, email, emailVerified: true },
  });
  userIds.add(id);
  return { id, email };
}

async function createBusiness(ownerId: string, label: string) {
  const id = randomUUID();
  await db.business.create({
    data: {
      id,
      name: `Synthetic decision HTTP ${label} studio`,
      contactEmail: uniqueEmail(`${label}-contact`),
      ownerId,
    },
  });
  businessIds.add(id);
  return { id };
}

async function createCustomer(businessId: string, label: string, email: string) {
  const id = randomUUID();
  await db.customer.create({
    data: {
      id,
      businessId,
      fullName: `Synthetic decision HTTP ${label} customer`,
      email,
    },
  });
  customerIds.add(id);
  return { id };
}

async function createMeasurement(
  businessId: string,
  customerId: string,
  version: number,
  entries: Array<{ name: string; value: string }>,
  note: string,
) {
  const measurement = await db.measurementVersion.create({
    data: {
      businessId,
      customerId,
      version,
      unit: "CENTIMETRES",
      note,
      entries: {
        create: entries.map((entry, position) => ({
          name: entry.name,
          value: new Prisma.Decimal(entry.value),
          position,
        })),
      },
    },
  });
  measurementIds.add(measurement.id);
  return measurement;
}

async function createOrder(businessId: string, customerId: string) {
  const order = await db.order.create({ data: { businessId, customerId } });
  orderIds.add(order.id);
  return order;
}

async function createItem(args: {
  orderId: string;
  customerId: string;
  description: string;
  price: string;
  deliveryDate: Date;
  measurementVersionId: string;
}) {
  const item = await db.clothingItem.create({
    data: {
      orderId: args.orderId,
      customerId: args.customerId,
      description: args.description,
      notes: `${args.description} notes.`,
      fabricNotes: `${args.description} fabric notes.`,
      styleNotes: `${args.description} style notes.`,
      price: new Prisma.Decimal(args.price),
      deliveryDate: args.deliveryDate,
      measurementVersionId: args.measurementVersionId,
    },
  });
  itemIds.add(item.id);
  return item;
}

async function createAsset(args: {
  businessId: string;
  orderId: string;
  clothingItemId: string;
  kind: "FABRIC" | "STYLE";
}) {
  const suffix = randomUUID();
  const asset = await db.imageAsset.create({
    data: {
      businessId: args.businessId,
      orderId: args.orderId,
      clothingItemId: args.clothingItemId,
      kind: args.kind,
      providerEnvironment: PROVIDER_ENVIRONMENT,
      originalProviderPublicId: `synthetic/decision-http/${suffix}/original`,
      originalProviderAssetId: `synthetic-decision-http-asset-${suffix}-original`,
      originalProviderVersion: 1,
      originalFormat: "jpeg",
      originalWidth: 40,
      originalHeight: 30,
      originalBytes: 1000,
      originalSha256: hex64(),
      previewProviderPublicId: `synthetic/decision-http/${suffix}/preview`,
      previewProviderAssetId: `synthetic-decision-http-asset-${suffix}-preview`,
      previewProviderVersion: 1,
      previewFormat: "webp",
      previewWidth: 20,
      previewHeight: 15,
      previewBytes: 500,
      previewSha256: hex64(),
    },
  });
  assetIds.add(asset.id);
  return asset;
}

async function seedAgreement(args: {
  businessId: string;
  customerId: string;
  orderId: string;
  clothingItemId: string;
  measurementVersionId: string;
  description: string;
  price: string;
  deliveryDate: Date;
}) {
  const id = randomUUID();
  const fabric = await createAsset({ ...args, kind: "FABRIC" });
  const style = await createAsset({ ...args, kind: "STYLE" });
  const idempotencyKey = "decision-http-submission-" + randomUUID();
  await db.agreementVersion.create({
    data: {
      id,
      businessId: args.businessId,
      customerId: args.customerId,
      orderId: args.orderId,
      clothingItemId: args.clothingItemId,
      version: 1,
      state: "SUBMITTED",
      description: args.description,
      notes: `${args.description} notes.`,
      fabricNotes: `${args.description} fabric notes.`,
      styleNotes: `${args.description} style notes.`,
      price: new Prisma.Decimal(args.price),
      deliveryDate: args.deliveryDate,
      measurementVersionId: args.measurementVersionId,
      sourceRevision: 0,
      idempotencyKey,
      requestFingerprint: hex64(),
      submittedAt: new Date("2026-12-20T10:00:00.000Z"),
      images: {
        create: [
          { kind: "FABRIC", assetId: fabric.id },
          { kind: "STYLE", assetId: style.id },
        ],
      },
    },
  });
  return { id, idempotencyKey, fabricAssetId: fabric.id, styleAssetId: style.id };
}

async function createVerifiedEmail(userId: string, email: string) {
  const id = randomUUID();
  await db.verifiedEmail.create({
    data: { id, userId, email, verifiedAt: new Date() },
  });
  verifiedEmailIds.add(id);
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
  invitationIds.add(id);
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
  const createdAt = addMs(new Date(), -30_000);
  const authorizedAt = addMs(createdAt, 5_000);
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
      authorizedAt,
      createdAt,
      updatedAt: authorizedAt,
    },
  });
  relationshipIds.add(id);
  return { id };
}

async function createClientSession(userId: string) {
  const id = randomUUID();
  const now = new Date();
  await db.session.create({
    data: {
      id,
      token: hex64(),
      userId,
      expiresAt: addMs(now, SESSION_LIFETIME_MS),
      createdAt: now,
      updatedAt: now,
      capability: "CLIENT",
    },
  });
  sessionIds.add(id);
  return { id };
}

async function provisionClient(args: {
  user: { id: string; email: string };
  businessId: string;
  customerId: string;
}) {
  const verified = await createVerifiedEmail(args.user.id, args.user.email);
  const invitation = await createAcceptedInvitation({
    businessId: args.businessId,
    customerId: args.customerId,
    email: args.user.email,
    userId: args.user.id,
    verifiedEmailId: verified.id,
  });
  const relationship = await createRelationship({
    businessId: args.businessId,
    customerId: args.customerId,
    userId: args.user.id,
    invitationId: invitation.id,
    verifiedEmailId: verified.id,
    email: args.user.email,
  });
  await db.clientTermsAcceptance.create({
    data: {
      userId: args.user.id,
      termsVersion: CLIENT_TERMS_VERSION,
      acceptedAt: new Date(),
    },
  });
  const persistedSession = await createClientSession(args.user.id);
  return { relationship, persistedSession };
}

const sessionByCookie = new Map<string, VerifiedSessionInput>();

function registerSession(name: string, session: VerifiedSessionInput) {
  const cookie = `agreement-decision-test=${name}`;
  sessionByCookie.set(cookie, session);
  return cookie;
}

const dependencies = {
  session: async (headers: Headers) =>
    sessionByCookie.get(headers.get("cookie") ?? "") ?? null,
  database: () => db as never,
  storage: () => ({}) as never,
  origin: ORIGIN,
};

function getRequest(path: string, cookie = "") {
  return new Request(ORIGIN + path, {
    method: "GET",
    headers: cookie ? { cookie } : {},
  });
}

function postRequest(
  path: string,
  body: string,
  cookie = "",
  headers: Record<string, string> = {},
) {
  return new Request(ORIGIN + path, {
    method: "POST",
    headers: {
      origin: ORIGIN,
      "content-type": "application/json",
      ...(cookie ? { cookie } : {}),
      ...headers,
    },
    body,
  });
}

function assertClientHeaders(response: Response) {
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(response.headers.get("referrer-policy"), "no-referrer");
}

function assertProfileAllowlist(profile: AgreementVersionProfile) {
  assert.deepEqual(Object.keys(profile).sort(), [
    "clothingItemId",
    "decision",
    "deliveryDate",
    "description",
    "effective",
    "fabricNotes",
    "id",
    "images",
    "measurement",
    "notes",
    "orderId",
    "price",
    "state",
    "styleNotes",
    "submittedAt",
    "version",
  ]);
  if (profile.decision) {
    assert.deepEqual(Object.keys(profile.decision).sort(), [
      "actorType",
      "decidedAt",
      "outcome",
      "reason",
    ]);
  }
}

try {
  stage = "fixture creation";
  const tailorA = await createUser("tailor-a");
  const tailorB = await createUser("tailor-b");
  const clientA1 = await createUser("client-a1");
  const clientA2 = await createUser("client-a2");
  const clientB1 = await createUser("client-b1");

  const businessA = await createBusiness(tailorA.id, "A");
  const businessB = await createBusiness(tailorB.id, "B");
  const customerA1 = await createCustomer(businessA.id, "A1", clientA1.email);
  const customerA2 = await createCustomer(businessA.id, "A2", clientA2.email);
  const customerB1 = await createCustomer(businessB.id, "B1", clientB1.email);

  const measurementA1 = await createMeasurement(
    businessA.id,
    customerA1.id,
    1,
    [
      { name: "Chest", value: "98.50" },
      { name: "Waist", value: "84.25" },
    ],
    "Historical measurement note A1.",
  );
  const measurementA2 = await createMeasurement(
    businessA.id,
    customerA2.id,
    1,
    [{ name: "Hips", value: "90.00" }],
    "Historical measurement note A2.",
  );
  const measurementB1 = await createMeasurement(
    businessB.id,
    customerB1.id,
    1,
    [{ name: "Inseam", value: "80.00" }],
    "Historical measurement note B1.",
  );

  const orderA1 = await createOrder(businessA.id, customerA1.id);
  const orderA2 = await createOrder(businessA.id, customerA2.id);
  const orderB1 = await createOrder(businessB.id, customerB1.id);

  const itemApprove = await createItem({
    orderId: orderA1.id,
    customerId: customerA1.id,
    description: "Decision approval terms",
    price: "1234.50",
    deliveryDate: new Date("2030-01-15T00:00:00.000Z"),
    measurementVersionId: measurementA1.id,
  });
  const itemReject = await createItem({
    orderId: orderA1.id,
    customerId: customerA1.id,
    description: "Decision rejection terms",
    price: "200.00",
    deliveryDate: new Date("2030-02-01T00:00:00.000Z"),
    measurementVersionId: measurementA1.id,
  });
  const itemRejectPlain = await createItem({
    orderId: orderA1.id,
    customerId: customerA1.id,
    description: "Decision plain rejection terms",
    price: "210.00",
    deliveryDate: new Date("2030-02-05T00:00:00.000Z"),
    measurementVersionId: measurementA1.id,
  });
  const itemWithdraw = await createItem({
    orderId: orderA1.id,
    customerId: customerA1.id,
    description: "Decision withdrawal terms",
    price: "300.00",
    deliveryDate: new Date("2030-03-01T00:00:00.000Z"),
    measurementVersionId: measurementA1.id,
  });
  const itemRevoked = await createItem({
    orderId: orderA1.id,
    customerId: customerA1.id,
    description: "Decision revoked terms",
    price: "350.00",
    deliveryDate: new Date("2030-03-15T00:00:00.000Z"),
    measurementVersionId: measurementA1.id,
  });
  const itemOtherA2 = await createItem({
    orderId: orderA2.id,
    customerId: customerA2.id,
    description: "Decision other customer terms",
    price: "400.00",
    deliveryDate: new Date("2030-04-01T00:00:00.000Z"),
    measurementVersionId: measurementA2.id,
  });
  const itemB1 = await createItem({
    orderId: orderB1.id,
    customerId: customerB1.id,
    description: "Decision other business terms",
    price: "500.00",
    deliveryDate: new Date("2030-05-01T00:00:00.000Z"),
    measurementVersionId: measurementB1.id,
  });

  const agreementApprove = await seedAgreement({
    businessId: businessA.id,
    customerId: customerA1.id,
    orderId: orderA1.id,
    clothingItemId: itemApprove.id,
    measurementVersionId: measurementA1.id,
    description: itemApprove.description,
    price: "1234.50",
    deliveryDate: new Date("2030-01-15T00:00:00.000Z"),
  });
  const agreementReject = await seedAgreement({
    businessId: businessA.id,
    customerId: customerA1.id,
    orderId: orderA1.id,
    clothingItemId: itemReject.id,
    measurementVersionId: measurementA1.id,
    description: itemReject.description,
    price: "200.00",
    deliveryDate: new Date("2030-02-01T00:00:00.000Z"),
  });
  const agreementRejectPlain = await seedAgreement({
    businessId: businessA.id,
    customerId: customerA1.id,
    orderId: orderA1.id,
    clothingItemId: itemRejectPlain.id,
    measurementVersionId: measurementA1.id,
    description: itemRejectPlain.description,
    price: "210.00",
    deliveryDate: new Date("2030-02-05T00:00:00.000Z"),
  });
  const agreementWithdraw = await seedAgreement({
    businessId: businessA.id,
    customerId: customerA1.id,
    orderId: orderA1.id,
    clothingItemId: itemWithdraw.id,
    measurementVersionId: measurementA1.id,
    description: itemWithdraw.description,
    price: "300.00",
    deliveryDate: new Date("2030-03-01T00:00:00.000Z"),
  });
  const agreementRevoked = await seedAgreement({
    businessId: businessA.id,
    customerId: customerA1.id,
    orderId: orderA1.id,
    clothingItemId: itemRevoked.id,
    measurementVersionId: measurementA1.id,
    description: itemRevoked.description,
    price: "350.00",
    deliveryDate: new Date("2030-03-15T00:00:00.000Z"),
  });
  const agreementOtherA2 = await seedAgreement({
    businessId: businessA.id,
    customerId: customerA2.id,
    orderId: orderA2.id,
    clothingItemId: itemOtherA2.id,
    measurementVersionId: measurementA2.id,
    description: itemOtherA2.description,
    price: "400.00",
    deliveryDate: new Date("2030-04-01T00:00:00.000Z"),
  });
  const agreementB1 = await seedAgreement({
    businessId: businessB.id,
    customerId: customerB1.id,
    orderId: orderB1.id,
    clothingItemId: itemB1.id,
    measurementVersionId: measurementB1.id,
    description: itemB1.description,
    price: "500.00",
    deliveryDate: new Date("2030-05-01T00:00:00.000Z"),
  });

  const accessA1 = await provisionClient({
    user: clientA1,
    businessId: businessA.id,
    customerId: customerA1.id,
  });
  const accessA2 = await provisionClient({
    user: clientA2,
    businessId: businessA.id,
    customerId: customerA2.id,
  });
  const accessB1 = await provisionClient({
    user: clientB1,
    businessId: businessB.id,
    customerId: customerB1.id,
  });

  const tailorACookie = registerSession("tailor-a", tailorSession(tailorA.id));
  const tailorBCookie = registerSession("tailor-b", tailorSession(tailorB.id));
  const clientA1Cookie = registerSession(
    "client-a1",
    clientSession({
      userId: clientA1.id,
      sessionId: accessA1.persistedSession.id,
    }),
  );
  const clientA2Cookie = registerSession(
    "client-a2",
    clientSession({
      userId: clientA2.id,
      sessionId: accessA2.persistedSession.id,
    }),
  );
  const clientB1Cookie = registerSession(
    "client-b1",
    clientSession({
      userId: clientB1.id,
      sessionId: accessB1.persistedSession.id,
    }),
  );

  const clientDecisionPath = (relationshipId: string, agreementId: string) =>
    `/api/client/relationships/${relationshipId}/agreements/${agreementId}/decision`;
  const withdrawalPath = (orderId: string, itemId: string, agreementId: string) =>
    `/api/orders/${orderId}/items/${itemId}/agreements/${agreementId}/withdraw`;

  const approvePath = clientDecisionPath(accessA1.relationship.id, agreementApprove.id);
  const rejectPath = clientDecisionPath(accessA1.relationship.id, agreementReject.id);
  const withdrawPath = withdrawalPath(orderA1.id, itemWithdraw.id, agreementWithdraw.id);

  const assertStillSubmitted = async (
    agreementId: string,
    label: string,
  ) => {
    const version = await db.agreementVersion.findUniqueOrThrow({
      where: { id: agreementId },
      include: { decision: true },
    });
    assert.equal(version.state, "SUBMITTED", label);
    assert.equal(version.decision, null, label);
  };

  stage = "request guards and strict validation";
  let sessionCalls = 0;
  const countingDependencies = {
    ...dependencies,
    session: async (headers: Headers) => {
      sessionCalls += 1;
      return dependencies.session(headers);
    },
  };

  const crossOrigin = await handleClientAgreementDecisionRequest(
    postRequest(approvePath, JSON.stringify({ decision: "APPROVED" }), clientA1Cookie, {
      origin: "https://evil.example",
    }),
    countingDependencies,
    accessA1.relationship.id,
    agreementApprove.id,
  );
  assert.equal(crossOrigin.status, 403);
  assertClientHeaders(crossOrigin);
  assert.deepEqual(await crossOrigin.json(), {
    error: "Request origin is not permitted.",
  });
  assert.equal(sessionCalls, 0);

  const wrongMethod = await handleClientAgreementDecisionRequest(
    getRequest(approvePath, clientA1Cookie),
    dependencies,
    accessA1.relationship.id,
    agreementApprove.id,
  );
  assert.equal(wrongMethod.status, 405);
  assertClientHeaders(wrongMethod);

  const queryRejected = await handleClientAgreementDecisionRequest(
    postRequest(
      approvePath + "?decision=APPROVED",
      JSON.stringify({ decision: "APPROVED" }),
      clientA1Cookie,
    ),
    dependencies,
    accessA1.relationship.id,
    agreementApprove.id,
  );
  assert.equal(queryRejected.status, 400);
  assert.deepEqual(await queryRejected.json(), {
    error: "Unexpected query parameters.",
  });

  const malformed = await handleClientAgreementDecisionRequest(
    postRequest(approvePath, "{not-json", clientA1Cookie),
    dependencies,
    accessA1.relationship.id,
    agreementApprove.id,
  );
  assert.equal(malformed.status, 400);
  assert.deepEqual(await malformed.json(), {
    error: "Send a valid JSON agreement request.",
  });

  const wrongContentType = await handleClientAgreementDecisionRequest(
    postRequest(approvePath, JSON.stringify({ decision: "APPROVED" }), clientA1Cookie, {
      "content-type": "text/plain",
    }),
    dependencies,
    accessA1.relationship.id,
    agreementApprove.id,
  );
  assert.equal(wrongContentType.status, 400);

  const oversized = await handleClientAgreementDecisionRequest(
    postRequest(
      approvePath,
      JSON.stringify({ decision: "REJECTED", reason: "a".repeat(9000) }),
      clientA1Cookie,
    ),
    dependencies,
    accessA1.relationship.id,
    agreementApprove.id,
  );
  assert.equal(oversized.status, 400);

  for (const body of [
    {},
    { outcome: "APPROVED" },
    { decision: "APPROVED", outcome: "APPROVED" },
    { decision: "REJECTED", outcome: "REJECTED", reason: "Valid reason." },
    { decision: "APPROVED", reason: "Not accepted." },
    { decision: "APPROVED", extra: true },
    { decision: "REJECTED", reason: "   " },
    { decision: "REJECTED", reason: "a".repeat(501) },
    { decision: "REJECTED", reason: "Bad\u0000reason" },
    { decision: "WITHDRAWN", reason: "Wrong endpoint." },
  ]) {
    const response = await handleClientAgreementDecisionRequest(
      postRequest(approvePath, JSON.stringify(body), clientA1Cookie),
      dependencies,
      accessA1.relationship.id,
      agreementApprove.id,
    );
    assert.equal(response.status, 400, JSON.stringify(body));
    assertClientHeaders(response);
  }
  await assertStillSubmitted(agreementApprove.id, "client validation");

  const withdrawalCrossOrigin = await handleItemAgreementWithdrawalRequest(
    postRequest(withdrawPath, JSON.stringify({ reason: "Valid." }), tailorACookie, {
      origin: "https://evil.example",
    }),
    countingDependencies,
    orderA1.id,
    itemWithdraw.id,
    agreementWithdraw.id,
  );
  assert.equal(withdrawalCrossOrigin.status, 403);
  assert.equal(sessionCalls, 0);

  const withdrawalWrongMethod = await handleItemAgreementWithdrawalRequest(
    getRequest(withdrawPath, tailorACookie),
    dependencies,
    orderA1.id,
    itemWithdraw.id,
    agreementWithdraw.id,
  );
  assert.equal(withdrawalWrongMethod.status, 405);
  assert.equal(withdrawalWrongMethod.headers.get("cache-control"), "no-store");

  const withdrawalQuery = await handleItemAgreementWithdrawalRequest(
    postRequest(
      withdrawPath + "?reason=no",
      JSON.stringify({ reason: "Valid." }),
      tailorACookie,
    ),
    dependencies,
    orderA1.id,
    itemWithdraw.id,
    agreementWithdraw.id,
  );
  assert.equal(withdrawalQuery.status, 400);

  const withdrawalMalformed = await handleItemAgreementWithdrawalRequest(
    postRequest(withdrawPath, "{not-json", tailorACookie),
    dependencies,
    orderA1.id,
    itemWithdraw.id,
    agreementWithdraw.id,
  );
  assert.equal(withdrawalMalformed.status, 400);

  for (const body of [
    {},
    { reason: null },
    { reason: "   " },
    { reason: "a".repeat(501) },
    { reason: "Bad\u0001reason" },
    { reason: "Valid", outcome: "WITHDRAWN" },
  ]) {
    const response = await handleItemAgreementWithdrawalRequest(
      postRequest(withdrawPath, JSON.stringify(body), tailorACookie),
      dependencies,
      orderA1.id,
      itemWithdraw.id,
      agreementWithdraw.id,
    );
    assert.equal(response.status, 400, JSON.stringify(body));
    assert.equal(response.headers.get("cache-control"), "no-store");
  }
  await assertStillSubmitted(agreementWithdraw.id, "withdrawal validation");

  stage = "authorization and exact scope";
  const unauthenticated = await handleClientAgreementDecisionRequest(
    postRequest(approvePath, JSON.stringify({ decision: "APPROVED" })),
    dependencies,
    accessA1.relationship.id,
    agreementApprove.id,
  );
  assert.equal(unauthenticated.status, 401);
  assert.deepEqual(await unauthenticated.json(), { error: "Sign in to continue." });

  const tailorOnClient = await handleClientAgreementDecisionRequest(
    postRequest(approvePath, JSON.stringify({ decision: "APPROVED" }), tailorACookie),
    dependencies,
    accessA1.relationship.id,
    agreementApprove.id,
  );
  assert.equal(tailorOnClient.status, 403);
  assert.deepEqual(await tailorOnClient.json(), {
    error: "Client access required.",
  });

  const foreignRelationship = await handleClientAgreementDecisionRequest(
    postRequest(
      clientDecisionPath(accessB1.relationship.id, agreementB1.id),
      JSON.stringify({ decision: "APPROVED" }),
      clientA1Cookie,
    ),
    dependencies,
    accessB1.relationship.id,
    agreementB1.id,
  );
  assert.equal(foreignRelationship.status, 404);
  assert.deepEqual(await foreignRelationship.json(), {
    error: "Relationship not found.",
  });

  const foreignClientRelationship = await handleClientAgreementDecisionRequest(
    postRequest(
      clientDecisionPath(accessA1.relationship.id, agreementApprove.id),
      JSON.stringify({ decision: "APPROVED" }),
      clientB1Cookie,
    ),
    dependencies,
    accessA1.relationship.id,
    agreementApprove.id,
  );
  assert.equal(foreignClientRelationship.status, 404);
  assert.deepEqual(await foreignClientRelationship.json(), {
    error: "Relationship not found.",
  });

  const foreignCustomer = await handleClientAgreementDecisionRequest(
    postRequest(
      clientDecisionPath(accessA1.relationship.id, agreementOtherA2.id),
      JSON.stringify({ decision: "APPROVED" }),
      clientA1Cookie,
    ),
    dependencies,
    accessA1.relationship.id,
    agreementOtherA2.id,
  );
  assert.equal(foreignCustomer.status, 404);
  assert.deepEqual(await foreignCustomer.json(), {
    error: "Agreement version not found.",
  });

  const foreignBusiness = await handleClientAgreementDecisionRequest(
    postRequest(
      clientDecisionPath(accessA1.relationship.id, agreementB1.id),
      JSON.stringify({ decision: "APPROVED" }),
      clientA1Cookie,
    ),
    dependencies,
    accessA1.relationship.id,
    agreementB1.id,
  );
  assert.equal(foreignBusiness.status, 404);
  assert.deepEqual(await foreignBusiness.json(), {
    error: "Agreement version not found.",
  });

  const missingVersion = await handleClientAgreementDecisionRequest(
    postRequest(
      clientDecisionPath(accessA1.relationship.id, "missing-version"),
      JSON.stringify({ decision: "APPROVED" }),
      clientA1Cookie,
    ),
    dependencies,
    accessA1.relationship.id,
    "missing-version",
  );
  assert.equal(missingVersion.status, 404);
  assert.deepEqual(await missingVersion.json(), {
    error: "Agreement version not found.",
  });

  const withdrawalUnauthenticated = await handleItemAgreementWithdrawalRequest(
    postRequest(withdrawPath, JSON.stringify({ reason: "Valid." })),
    dependencies,
    orderA1.id,
    itemWithdraw.id,
    agreementWithdraw.id,
  );
  assert.equal(withdrawalUnauthenticated.status, 401);

  const clientOnWithdrawal = await handleItemAgreementWithdrawalRequest(
    postRequest(withdrawPath, JSON.stringify({ reason: "Valid." }), clientA1Cookie),
    dependencies,
    orderA1.id,
    itemWithdraw.id,
    agreementWithdraw.id,
  );
  assert.equal(clientOnWithdrawal.status, 403);
  assert.deepEqual(await clientOnWithdrawal.json(), {
    error: "Tailor access required.",
  });

  const foreignTailor = await handleItemAgreementWithdrawalRequest(
    postRequest(withdrawPath, JSON.stringify({ reason: "Valid." }), tailorBCookie),
    dependencies,
    orderA1.id,
    itemWithdraw.id,
    agreementWithdraw.id,
  );
  assert.equal(foreignTailor.status, 404);
  assert.deepEqual(await foreignTailor.json(), { error: "Order not found." });

  const wrongItem = await handleItemAgreementWithdrawalRequest(
    postRequest(
      withdrawalPath(orderA1.id, itemApprove.id, agreementWithdraw.id),
      JSON.stringify({ reason: "Valid." }),
      tailorACookie,
    ),
    dependencies,
    orderA1.id,
    itemApprove.id,
    agreementWithdraw.id,
  );
  assert.equal(wrongItem.status, 404);

  await assertStillSubmitted(agreementApprove.id, "authorization");
  await assertStillSubmitted(agreementWithdraw.id, "authorization");

  stage = "approval success, retry and conflicts";
  const approvalResponse = await handleClientAgreementDecisionRequest(
    postRequest(approvePath, JSON.stringify({ decision: "APPROVED" }), clientA1Cookie),
    dependencies,
    accessA1.relationship.id,
    agreementApprove.id,
  );
  assert.equal(approvalResponse.status, 200);
  assertClientHeaders(approvalResponse);
  const approvalBody = (await approvalResponse.json()) as {
    agreement: AgreementVersionProfile;
  };
  assertProfileAllowlist(approvalBody.agreement);
  assert.equal(approvalBody.agreement.id, agreementApprove.id);
  assert.equal(approvalBody.agreement.state, "APPROVED");
  assert.equal(approvalBody.agreement.effective, true);
  assert.equal(approvalBody.agreement.decision?.outcome, "APPROVED");
  assert.equal(approvalBody.agreement.decision?.actorType, "CLIENT");
  assert.equal(approvalBody.agreement.decision?.reason, null);
  assert.equal(approvalBody.agreement.description, itemApprove.description);
  const serializedApproval = JSON.stringify(approvalBody);
  for (const forbidden of [
    "actorUserId",
    "clientRelationshipId",
    accessA1.relationship.id,
    businessA.id,
    customerA1.id,
    clientA1.id,
    tailorA.id,
    agreementApprove.idempotencyKey,
    "requestFingerprint",
    "sourceRevision",
    agreementApprove.fabricAssetId,
    agreementApprove.styleAssetId,
    PROVIDER_ENVIRONMENT,
    "businessId",
    "customerId",
  ]) {
    assert.equal(serializedApproval.includes(forbidden), false, forbidden);
  }

  const storedApproval = await db.agreementDecision.findUniqueOrThrow({
    where: { agreementVersionId: agreementApprove.id },
  });
  assert.equal(storedApproval.outcome, "APPROVED");
  assert.equal(storedApproval.actorType, "CLIENT");
  assert.equal(storedApproval.actorUserId, clientA1.id);
  assert.equal(storedApproval.clientRelationshipId, accessA1.relationship.id);
  assert.equal(storedApproval.reason, null);
  const approvedItem = await db.clothingItem.findUniqueOrThrow({
    where: { id: itemApprove.id },
  });
  assert.equal(approvedItem.effectiveAgreementVersionId, agreementApprove.id);

  const approvalRetry = await handleClientAgreementDecisionRequest(
    postRequest(approvePath, JSON.stringify({ decision: "APPROVED" }), clientA1Cookie),
    dependencies,
    accessA1.relationship.id,
    agreementApprove.id,
  );
  assert.equal(approvalRetry.status, 200);
  assert.deepEqual(await approvalRetry.json(), approvalBody);
  assert.equal(
    await db.agreementDecision.count({
      where: { agreementVersionId: agreementApprove.id },
    }),
    1,
  );

  const rejectionConflict = await handleClientAgreementDecisionRequest(
    postRequest(
      approvePath,
      JSON.stringify({ decision: "REJECTED", reason: "Changed mind." }),
      clientA1Cookie,
    ),
    dependencies,
    accessA1.relationship.id,
    agreementApprove.id,
  );
  assert.equal(rejectionConflict.status, 409);
  assert.deepEqual(await rejectionConflict.json(), {
    error: "This agreement version has already been decided.",
  });

  const withdrawalAfterApproval = await handleItemAgreementWithdrawalRequest(
    postRequest(
      withdrawalPath(orderA1.id, itemApprove.id, agreementApprove.id),
      JSON.stringify({ reason: "Cannot withdraw approved terms." }),
      tailorACookie,
    ),
    dependencies,
    orderA1.id,
    itemApprove.id,
    agreementApprove.id,
  );
  assert.equal(withdrawalAfterApproval.status, 409);
  assert.deepEqual(await withdrawalAfterApproval.json(), {
    error: "This agreement version has already been decided.",
  });
  const approvalStillEffective = await db.clothingItem.findUniqueOrThrow({
    where: { id: itemApprove.id },
  });
  assert.equal(
    approvalStillEffective.effectiveAgreementVersionId,
    agreementApprove.id,
  );

  stage = "rejection success, optional reason and retry";
  const rejectionResponse = await handleClientAgreementDecisionRequest(
    postRequest(
      rejectPath,
      JSON.stringify({
        decision: "REJECTED",
        reason: "  Please shorten the sleeves.  ",
      }),
      clientA1Cookie,
    ),
    dependencies,
    accessA1.relationship.id,
    agreementReject.id,
  );
  assert.equal(rejectionResponse.status, 200);
  assertClientHeaders(rejectionResponse);
  const rejectionBody = (await rejectionResponse.json()) as {
    agreement: AgreementVersionProfile;
  };
  assertProfileAllowlist(rejectionBody.agreement);
  assert.equal(rejectionBody.agreement.state, "REJECTED");
  assert.equal(rejectionBody.agreement.effective, false);
  assert.deepEqual(rejectionBody.agreement.decision, {
    outcome: "REJECTED",
    actorType: "CLIENT",
    reason: "Please shorten the sleeves.",
    decidedAt: rejectionBody.agreement.decision?.decidedAt,
  });

  const storedRejection = await db.agreementDecision.findUniqueOrThrow({
    where: { agreementVersionId: agreementReject.id },
  });
  assert.equal(storedRejection.reason, "Please shorten the sleeves.");
  assert.equal(storedRejection.clientRelationshipId, accessA1.relationship.id);
  const rejectedItem = await db.clothingItem.findUniqueOrThrow({
    where: { id: itemReject.id },
  });
  assert.equal(rejectedItem.effectiveAgreementVersionId, null);

  const rejectionRetry = await handleClientAgreementDecisionRequest(
    postRequest(
      rejectPath,
      JSON.stringify({
        decision: "REJECTED",
        reason: " Please shorten the sleeves. ",
      }),
      clientA1Cookie,
    ),
    dependencies,
    accessA1.relationship.id,
    agreementReject.id,
  );
  assert.equal(rejectionRetry.status, 200);
  assert.deepEqual(await rejectionRetry.json(), rejectionBody);
  assert.equal(
    await db.agreementDecision.count({
      where: { agreementVersionId: agreementReject.id },
    }),
    1,
  );

  const changedReasonConflict = await handleClientAgreementDecisionRequest(
    postRequest(
      rejectPath,
      JSON.stringify({ decision: "REJECTED", reason: "Different reason." }),
      clientA1Cookie,
    ),
    dependencies,
    accessA1.relationship.id,
    agreementReject.id,
  );
  assert.equal(changedReasonConflict.status, 409);

  const plainRejection = await handleClientAgreementDecisionRequest(
    postRequest(
      clientDecisionPath(accessA1.relationship.id, agreementRejectPlain.id),
      JSON.stringify({ decision: "REJECTED" }),
      clientA1Cookie,
    ),
    dependencies,
    accessA1.relationship.id,
    agreementRejectPlain.id,
  );
  assert.equal(plainRejection.status, 200);
  const plainRejectionBody = (await plainRejection.json()) as {
    agreement: AgreementVersionProfile;
  };
  assert.equal(plainRejectionBody.agreement.decision?.reason, null);

  stage = "withdrawal success, retry and conflicts";
  const withdrawalResponse = await handleItemAgreementWithdrawalRequest(
    postRequest(
      withdrawPath,
      JSON.stringify({ reason: "  Supplier discontinued the fabric.  " }),
      tailorACookie,
    ),
    dependencies,
    orderA1.id,
    itemWithdraw.id,
    agreementWithdraw.id,
  );
  assert.equal(withdrawalResponse.status, 200);
  assert.equal(withdrawalResponse.headers.get("cache-control"), "no-store");
  const withdrawalBody = (await withdrawalResponse.json()) as {
    agreement: AgreementVersionProfile;
  };
  assertProfileAllowlist(withdrawalBody.agreement);
  assert.equal(withdrawalBody.agreement.state, "WITHDRAWN");
  assert.equal(withdrawalBody.agreement.effective, false);
  assert.equal(withdrawalBody.agreement.decision?.outcome, "WITHDRAWN");
  assert.equal(withdrawalBody.agreement.decision?.actorType, "TAILOR");
  assert.equal(
    withdrawalBody.agreement.decision?.reason,
    "Supplier discontinued the fabric.",
  );
  const serializedWithdrawal = JSON.stringify(withdrawalBody);
  for (const forbidden of [
    "actorUserId",
    "clientRelationshipId",
    accessA1.relationship.id,
    tailorA.id,
    businessA.id,
    customerA1.id,
  ]) {
    assert.equal(serializedWithdrawal.includes(forbidden), false, forbidden);
  }

  const storedWithdrawal = await db.agreementDecision.findUniqueOrThrow({
    where: { agreementVersionId: agreementWithdraw.id },
  });
  assert.equal(storedWithdrawal.outcome, "WITHDRAWN");
  assert.equal(storedWithdrawal.actorType, "TAILOR");
  assert.equal(storedWithdrawal.actorUserId, tailorA.id);
  assert.equal(storedWithdrawal.clientRelationshipId, null);
  assert.equal(storedWithdrawal.reason, "Supplier discontinued the fabric.");
  const withdrawnItem = await db.clothingItem.findUniqueOrThrow({
    where: { id: itemWithdraw.id },
  });
  assert.equal(withdrawnItem.effectiveAgreementVersionId, null);

  const withdrawalRetry = await handleItemAgreementWithdrawalRequest(
    postRequest(
      withdrawPath,
      JSON.stringify({ reason: " Supplier discontinued the fabric. " }),
      tailorACookie,
    ),
    dependencies,
    orderA1.id,
    itemWithdraw.id,
    agreementWithdraw.id,
  );
  assert.equal(withdrawalRetry.status, 200);
  assert.deepEqual(await withdrawalRetry.json(), withdrawalBody);
  assert.equal(
    await db.agreementDecision.count({
      where: { agreementVersionId: agreementWithdraw.id },
    }),
    1,
  );

  const withdrawalConflict = await handleItemAgreementWithdrawalRequest(
    postRequest(
      withdrawPath,
      JSON.stringify({ reason: "A different withdrawal reason." }),
      tailorACookie,
    ),
    dependencies,
    orderA1.id,
    itemWithdraw.id,
    agreementWithdraw.id,
  );
  assert.equal(withdrawalConflict.status, 409);

  const clientAfterWithdrawal = await handleClientAgreementDecisionRequest(
    postRequest(
      clientDecisionPath(accessA1.relationship.id, agreementWithdraw.id),
      JSON.stringify({ decision: "APPROVED" }),
      clientA1Cookie,
    ),
    dependencies,
    accessA1.relationship.id,
    agreementWithdraw.id,
  );
  assert.equal(clientAfterWithdrawal.status, 409);

  stage = "revocation revokes decision access without affecting other relationships";
  await db.clientRelationship.update({
    where: { id: accessA1.relationship.id },
    data: { state: "REVOKED", revokedAt: new Date() },
  });
  const revokedDecision = await handleClientAgreementDecisionRequest(
    postRequest(
      clientDecisionPath(accessA1.relationship.id, agreementRevoked.id),
      JSON.stringify({ decision: "APPROVED" }),
      clientA1Cookie,
    ),
    dependencies,
    accessA1.relationship.id,
    agreementRevoked.id,
  );
  assert.equal(revokedDecision.status, 404);
  assertClientHeaders(revokedDecision);
  assert.deepEqual(await revokedDecision.json(), {
    error: "Relationship not found.",
  });
  await assertStillSubmitted(agreementRevoked.id, "revoked relationship");

  const unaffectedRelationship = await handleClientAgreementDecisionRequest(
    postRequest(
      clientDecisionPath(accessA2.relationship.id, agreementOtherA2.id),
      JSON.stringify({ decision: "APPROVED" }),
      clientA2Cookie,
    ),
    dependencies,
    accessA2.relationship.id,
    agreementOtherA2.id,
  );
  assert.equal(unaffectedRelationship.status, 200);
  const unaffectedBody = (await unaffectedRelationship.json()) as {
    agreement: AgreementVersionProfile;
  };
  assert.equal(unaffectedBody.agreement.state, "APPROVED");
  assert.equal(unaffectedBody.agreement.effective, true);

  const untouchedB1 = await db.agreementVersion.findUniqueOrThrow({
    where: { id: agreementB1.id },
    include: { decision: true },
  });
  assert.equal(untouchedB1.state, "SUBMITTED");
  assert.equal(untouchedB1.decision, null);
} catch (error) {
  failed = true;
  const detail =
    error instanceof SanitizedTestFailure
      ? error.message
      : error instanceof AssertionError
        ? `stage="${stage}" assertion="${error.message.split(/\n+Caught error:/)[0]}"`
        : `stage="${stage}" error="${error instanceof Error ? error.name : "UnknownError"}"`;
  console.error("Agreement decision HTTP integration check failed: " + detail);
} finally {
  try {
    const itemIdList = [...itemIds];
    if (itemIdList.length) {
      await db.clothingItem.updateMany({
        where: { id: { in: itemIdList } },
        data: { effectiveAgreementVersionId: null },
      });
    }
    const storedAgreements = itemIdList.length
      ? await db.agreementVersion.findMany({
          where: { clothingItemId: { in: itemIdList } },
          select: { id: true },
        })
      : [];
    const agreementIds = storedAgreements.map((row) => row.id);
    if (agreementIds.length) {
      await db.agreementDecision.deleteMany({
        where: { agreementVersionId: { in: agreementIds } },
      });
      await db.agreementVersionImage.deleteMany({
        where: { agreementVersionId: { in: agreementIds } },
      });
      await db.agreementVersion.deleteMany({
        where: { id: { in: agreementIds } },
      });
    }
    await db.imageAsset.deleteMany({ where: { id: { in: [...assetIds] } } });
    await db.clothingItem.deleteMany({ where: { id: { in: itemIdList } } });
    await db.order.deleteMany({ where: { id: { in: [...orderIds] } } });
    await db.measurementEntry.deleteMany({
      where: { versionId: { in: [...measurementIds] } },
    });
    await db.measurementVersion.deleteMany({
      where: { id: { in: [...measurementIds] } },
    });
    await db.clientRelationship.deleteMany({
      where: { id: { in: [...relationshipIds] } },
    });
    await db.clientTermsAcceptance.deleteMany({
      where: { userId: { in: [...userIds] } },
    });
    await db.clientInvitation.deleteMany({
      where: { id: { in: [...invitationIds] } },
    });
    await db.verifiedEmail.deleteMany({
      where: { id: { in: [...verifiedEmailIds] } },
    });
    await db.session.deleteMany({ where: { id: { in: [...sessionIds] } } });
    await db.customer.deleteMany({ where: { id: { in: [...customerIds] } } });
    await db.business.deleteMany({ where: { id: { in: [...businessIds] } } });
    await db.user.deleteMany({ where: { id: { in: [...userIds] } } });
  } catch {
    failed = true;
    console.error(
      "Agreement decision HTTP fixture cleanup failed; review this test's synthetic fixtures.",
    );
  }
  await db.$disconnect();
}

if (failed) process.exitCode = 1;
else
  console.log(
    "Guarded agreement decision HTTP integration passed: same-origin, method, query, strict JSON and size guards; client approval and optional-reason rejection; mandatory-reason tailor withdrawal; refreshed allowlisted profiles; idempotent retries; conflicting decision refusal; capability, relationship, business, customer, order and item scope denial; revocation; and unaffected other relationships. Only synthetic fixtures were used.",
  );
