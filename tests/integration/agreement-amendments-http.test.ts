import assert, { AssertionError } from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {
  approvedAuthTarget,
  openApprovedAuthDatabase,
  type ApprovedAuthDatabase,
} from "../helpers/approved-auth-database.ts";
import type { VerifiedSessionInput } from "../../src/modules/auth/identity.ts";
import type {
  AgreementAmendmentProfile,
  AgreementChangeRequestProfile,
  AgreementHistoryProfile,
  AgreementVersionProfile,
} from "../../src/modules/agreement/types.ts";

const target = (() => {
  try {
    return approvedAuthTarget(process.argv.slice(2));
  } catch {
    console.error(
      "Agreement amendments HTTP database tests refused. Supply --allow-write --database APPROVED_NAME_test for the isolated local test database.",
    );
    process.exit(1);
  }
})();
const db: ApprovedAuthDatabase = await openApprovedAuthDatabase(target).catch(() => {
  console.error(
    "Agreement amendments HTTP test database identity or isolation could not be verified.",
  );
  process.exit(1);
});

// Load the generated client and application modules only after the guard
// accepts the target database.
const { Prisma } = await import("../../src/generated/prisma/client.ts");
const {
  handleClientChangeRequestWithdrawalRequest,
  handleClientChangeRequestsRequest,
  handleItemAmendmentsRequest,
  handleItemChangeRequestDeclineRequest,
  handleItemChangeRequestsRequest,
} = await import("../../src/modules/agreement/handler.ts");
const {
  approveAgreementVersion,
  submitAgreementVersion,
} = await import("../../src/modules/agreement/service.ts");
const { updateClothingItem } = await import("../../src/modules/order/service.ts");
const { CLIENT_TERMS_VERSION } = await import("../../src/modules/client-auth/terms.ts");

const ORIGIN = "http://localhost:3000";
const SESSION_LIFETIME_MS = 7 * 24 * 60 * 60 * 1000;
const INVITATION_LIFETIME_MS = 72 * 60 * 60 * 1000;
const PROVIDER_ENVIRONMENT = "fake:amendment-http-integration-" + randomUUID();
const addMs = (date: Date, delta: number) => new Date(date.getTime() + delta);
const hex64 = () => (randomUUID() + randomUUID()).replaceAll("-", "");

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

let stage = "fixture creation";
let failed = false;

const userIds = new Set<string>();
const businessIds = new Set<string>();
const customerIds = new Set<string>();
const measurementIds = new Set<string>();
const orderIds = new Set<string>();
const itemIds = new Set<string>();
const assetIds = new Set<string>();
const pointerIds = new Set<string>();
const sessionIds = new Set<string>();
const verifiedEmailIds = new Set<string>();
const invitationIds = new Set<string>();
const relationshipIds = new Set<string>();

function uniqueEmail(label: string) {
  return `amendment-http-${label}-${randomUUID()}@example.invalid`.toLowerCase();
}

function tailorSession(id: string): VerifiedSessionInput {
  return {
    user: { id, emailVerified: true },
    session: { expiresAt: new Date(Date.now() + 60_000), capability: "TAILOR" },
  };
}

function clientSession(args: {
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
      name: `Synthetic amendment HTTP ${label} studio`,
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
      fullName: `Synthetic amendment HTTP ${label} customer`,
      email,
    },
  });
  customerIds.add(id);
  return { id };
}

async function createMeasurement(businessId: string, customerId: string) {
  const measurement = await db.measurementVersion.create({
    data: {
      businessId,
      customerId,
      version: 1,
      unit: "CENTIMETRES",
      entries: {
        create: [
          { name: "Chest", value: new Prisma.Decimal("98.50"), position: 0 },
          { name: "Waist", value: new Prisma.Decimal("84.25"), position: 1 },
        ],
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
      price: new Prisma.Decimal("100.00"),
      deliveryDate: new Date("2030-01-15T00:00:00.000Z"),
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
      originalProviderPublicId: `synthetic/amendment-http/${suffix}/original`,
      originalProviderAssetId: `synthetic-amendment-http-asset-${suffix}-original`,
      originalProviderVersion: 1,
      originalFormat: "jpeg",
      originalWidth: 40,
      originalHeight: 30,
      originalBytes: 1000,
      originalSha256: hex64(),
      previewProviderPublicId: `synthetic/amendment-http/${suffix}/preview`,
      previewProviderAssetId: `synthetic-amendment-http-asset-${suffix}-preview`,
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

async function givePictures(
  businessId: string,
  orderId: string,
  clothingItemId: string,
) {
  const fabric = await createAsset({
    businessId,
    orderId,
    clothingItemId,
    kind: "FABRIC",
  });
  const style = await createAsset({
    businessId,
    orderId,
    clothingItemId,
    kind: "STYLE",
  });
  for (const [kind, assetId] of [
    ["FABRIC", fabric.id],
    ["STYLE", style.id],
  ] as const) {
    const pointer = await db.clothingItemImage.create({
      data: { businessId, orderId, clothingItemId, kind, assetId },
    });
    pointerIds.add(pointer.id);
  }
  return { fabric, style };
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
  const expiresAt = addMs(now, SESSION_LIFETIME_MS);
  await db.session.create({
    data: {
      id,
      token: hex64(),
      userId,
      expiresAt,
      createdAt: now,
      updatedAt: now,
      capability: "CLIENT",
    },
  });
  sessionIds.add(id);
  return { id, expiresAt };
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
  const cookie = `agreement-amendment-http-test=${name}`;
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

function mutationRequest(
  path: string,
  method: string,
  body: string,
  cookie = "",
  headers: Record<string, string> = {},
) {
  return new Request(ORIGIN + path, {
    method,
    headers: {
      origin: ORIGIN,
      "content-type": "application/json",
      ...(cookie ? { cookie } : {}),
      ...headers,
    },
    body,
  });
}

function postRequest(
  path: string,
  body: string,
  cookie = "",
  headers: Record<string, string> = {},
) {
  return mutationRequest(path, "POST", body, cookie, headers);
}

function assertClientHeaders(response: Response) {
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(response.headers.get("referrer-policy"), "no-referrer");
}

function assertChangeRequestAllowlist(profile: AgreementChangeRequestProfile) {
  assert.deepEqual(Object.keys(profile).sort(), [
    "clothingItemId",
    "createdAt",
    "effectiveAgreementVersionId",
    "id",
    "message",
    "orderId",
    "resolutionReason",
    "resolvedAt",
    "state",
    "status",
  ]);
}

function assertAmendmentAllowlist(profile: AgreementAmendmentProfile) {
  assert.deepEqual(Object.keys(profile).sort(), [
    "agreementVersionId",
    "baseAgreementVersionId",
    "baseVersion",
    "changeRequestId",
    "clothingItemId",
    "createdAt",
    "effective",
    "id",
    "orderId",
    "reason",
    "status",
    "version",
  ]);
}

function assertVersionAllowlist(profile: AgreementVersionProfile) {
  const expected = [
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
  ];
  if (profile.amendment) expected.push("amendment");
  assert.deepEqual(Object.keys(profile).sort(), expected.sort());
  if (profile.decision) {
    assert.deepEqual(Object.keys(profile.decision).sort(), [
      "actorType",
      "decidedAt",
      "outcome",
      "reason",
    ]);
  }
}

function assertHistoryAllowlist(history: AgreementHistoryProfile) {
  assert.deepEqual(Object.keys(history).sort(), [
    "amendments",
    "changeRequests",
    "versions",
  ]);
  for (const version of history.versions) assertVersionAllowlist(version);
  for (const request of history.changeRequests) assertChangeRequestAllowlist(request);
  for (const amendment of history.amendments) assertAmendmentAllowlist(amendment);
}

function assertNoInternalFields(
  value: unknown,
  forbiddenIds: string[],
) {
  const serialized = JSON.stringify(value);
  for (const forbidden of [
    "businessId",
    "customerId",
    "submittedByUserId",
    "clientRelationshipId",
    "resolvedByUserId",
    "recordedByUserId",
    "actorUserId",
    "idempotencyKey",
    "requestFingerprint",
    "sourceRevision",
    ...forbiddenIds,
  ]) {
    assert.equal(serialized.includes(forbidden), false, forbidden);
  }
}

try {
  stage = "fixture creation";
  const tailorA = await createUser("tailor-a");
  const tailorB = await createUser("tailor-b");
  const clientA = await createUser("client-a");
  const clientB = await createUser("client-b");
  const businessA = await createBusiness(tailorA.id, "A");
  const businessB = await createBusiness(tailorB.id, "B");
  const customerA = await createCustomer(businessA.id, "A", clientA.email);
  const customerB = await createCustomer(businessB.id, "B", clientB.email);
  const accessA = await provisionClient({
    user: clientA,
    businessId: businessA.id,
    customerId: customerA.id,
  });
  const accessB = await provisionClient({
    user: clientB,
    businessId: businessB.id,
    customerId: customerB.id,
  });
  const tailorASession = tailorSession(tailorA.id);
  const tailorBSession = tailorSession(tailorB.id);
  const clientASession = clientSession({
    userId: clientA.id,
    sessionId: accessA.persistedSession.id,
    expiresAt: accessA.persistedSession.expiresAt,
  });
  const clientBSession = clientSession({
    userId: clientB.id,
    sessionId: accessB.persistedSession.id,
    expiresAt: accessB.persistedSession.expiresAt,
  });
  const measurementA = await createMeasurement(businessA.id, customerA.id);
  const orderA = await createOrder(businessA.id, customerA.id);
  const itemMain = await createItem({
    orderId: orderA.id,
    customerId: customerA.id,
    description: "Original main garment",
    measurementVersionId: measurementA.id,
  });
  const itemNoop = await createItem({
    orderId: orderA.id,
    customerId: customerA.id,
    description: "No-op garment",
    measurementVersionId: measurementA.id,
  });
  const picturesMain = await givePictures(
    businessA.id,
    orderA.id,
    itemMain.id,
  );
  const picturesNoop = await givePictures(
    businessA.id,
    orderA.id,
    itemNoop.id,
  );

  stage = "initial approved agreements";
  const initialMain = await submitAgreementVersion(
    db,
    tailorASession,
    orderA.id,
    itemMain.id,
    {
      expectedRevision: itemMain.revision,
      expectedFabricAssetId: picturesMain.fabric.id,
      expectedStyleAssetId: picturesMain.style.id,
      idempotencyKey: "initial-main-" + randomUUID(),
    },
  );
  await approveAgreementVersion(
    db,
    clientASession,
    accessA.relationship.id,
    initialMain.id,
    {},
  );
  const initialNoop = await submitAgreementVersion(
    db,
    tailorASession,
    orderA.id,
    itemNoop.id,
    {
      expectedRevision: itemNoop.revision,
      expectedFabricAssetId: picturesNoop.fabric.id,
      expectedStyleAssetId: picturesNoop.style.id,
      idempotencyKey: "initial-noop-" + randomUUID(),
    },
  );
  await approveAgreementVersion(
    db,
    clientASession,
    accessA.relationship.id,
    initialNoop.id,
    {},
  );

  const tailorACookie = registerSession("tailor-a", tailorASession);
  const tailorBCookie = registerSession("tailor-b", tailorBSession);
  const clientACookie = registerSession("client-a", clientASession);
  const clientBCookie = registerSession("client-b", clientBSession);

  const itemChangeRequestsPath = (orderId: string, itemId: string) =>
    `/api/orders/${orderId}/items/${itemId}/change-requests`;
  const itemDeclinePath = (orderId: string, itemId: string, requestId: string) =>
    `/api/orders/${orderId}/items/${itemId}/change-requests/${requestId}/decline`;
  const itemAmendmentsPath = (orderId: string, itemId: string) =>
    `/api/orders/${orderId}/items/${itemId}/amendments`;
  const clientChangeRequestsPath = (relationshipId: string) =>
    `/api/client/relationships/${relationshipId}/change-requests`;
  const clientWithdrawPath = (relationshipId: string, requestId: string) =>
    `/api/client/relationships/${relationshipId}/change-requests/${requestId}/withdraw`;

  const mainChangeRequestsPath = itemChangeRequestsPath(orderA.id, itemMain.id);
  const mainAmendmentsPath = itemAmendmentsPath(orderA.id, itemMain.id);
  const noopAmendmentsPath = itemAmendmentsPath(orderA.id, itemNoop.id);
  const clientAChangeRequestsPath = clientChangeRequestsPath(accessA.relationship.id);
  const forbiddenIds = [
    businessA.id,
    customerA.id,
    tailorA.id,
    clientA.id,
    accessA.relationship.id,
  ];

  stage = "HTTP authentication, capability, method, query, origin and validation guards";
  const unauthenticated = await handleItemChangeRequestsRequest(
    getRequest(mainChangeRequestsPath),
    dependencies,
    orderA.id,
    itemMain.id,
  );
  assert.equal(unauthenticated.status, 401);
  assert.equal(unauthenticated.headers.get("cache-control"), "no-store");
  assert.deepEqual(await unauthenticated.json(), { error: "Sign in to continue." });

  const tailorOnClient = await handleClientChangeRequestsRequest(
    getRequest(clientAChangeRequestsPath, tailorACookie),
    dependencies,
    accessA.relationship.id,
  );
  assert.equal(tailorOnClient.status, 403);
  assertClientHeaders(tailorOnClient);
  assert.deepEqual(await tailorOnClient.json(), { error: "Client access required." });

  const clientOnTailor = await handleItemChangeRequestsRequest(
    getRequest(mainChangeRequestsPath, clientACookie),
    dependencies,
    orderA.id,
    itemMain.id,
  );
  assert.equal(clientOnTailor.status, 403);
  assert.equal(clientOnTailor.headers.get("cache-control"), "no-store");
  assert.deepEqual(await clientOnTailor.json(), { error: "Tailor access required." });

  const queryRejected = await handleClientChangeRequestsRequest(
    getRequest(clientAChangeRequestsPath + "?state=OPEN", clientACookie),
    dependencies,
    accessA.relationship.id,
  );
  assert.equal(queryRejected.status, 400);
  assertClientHeaders(queryRejected);
  assert.deepEqual(await queryRejected.json(), { error: "Unexpected query parameters." });

  const methodRejected = await handleItemAmendmentsRequest(
    getRequest(mainAmendmentsPath, tailorACookie),
    dependencies,
    orderA.id,
    itemMain.id,
  );
  assert.equal(methodRejected.status, 405);
  assert.equal(methodRejected.headers.get("cache-control"), "no-store");

  const crossOrigin = await handleClientChangeRequestsRequest(
    postRequest(
      clientAChangeRequestsPath,
      JSON.stringify({
        orderId: orderA.id,
        itemId: itemMain.id,
        message: "Cross origin request.",
        idempotencyKey: "http-cross-origin-" + randomUUID(),
      }),
      clientACookie,
      { origin: "https://evil.example" },
    ),
    dependencies,
    accessA.relationship.id,
  );
  assert.equal(crossOrigin.status, 403);
  assertClientHeaders(crossOrigin);
  assert.deepEqual(await crossOrigin.json(), {
    error: "Request origin is not permitted.",
  });

  const malformed = await handleClientChangeRequestsRequest(
    postRequest(clientAChangeRequestsPath, "{not-json", clientACookie),
    dependencies,
    accessA.relationship.id,
  );
  assert.equal(malformed.status, 400);
  assertClientHeaders(malformed);
  assert.deepEqual(await malformed.json(), {
    error: "Send a valid JSON agreement request.",
  });

  const wrongContentType = await handleItemAmendmentsRequest(
    postRequest(mainAmendmentsPath, "{}", tailorACookie, {
      "content-type": "text/plain",
    }),
    dependencies,
    orderA.id,
    itemMain.id,
  );
  assert.equal(wrongContentType.status, 400);
  assert.equal(wrongContentType.headers.get("cache-control"), "no-store");

  const oversized = await handleClientChangeRequestWithdrawalRequest(
    postRequest(
      clientWithdrawPath(accessA.relationship.id, randomUUID()),
      JSON.stringify({ padding: "a".repeat(9000) }),
      clientACookie,
    ),
    dependencies,
    accessA.relationship.id,
    randomUUID(),
  );
  assert.equal(oversized.status, 400);
  assertClientHeaders(oversized);

  const invalidDecline = await handleItemChangeRequestDeclineRequest(
    postRequest(
      itemDeclinePath(orderA.id, itemMain.id, randomUUID()),
      JSON.stringify({ reason: "a".repeat(501) }),
      tailorACookie,
    ),
    dependencies,
    orderA.id,
    itemMain.id,
    randomUUID(),
  );
  assert.equal(invalidDecline.status, 400);

  const invalidWithdrawal = await handleClientChangeRequestWithdrawalRequest(
    postRequest(
      clientWithdrawPath(accessA.relationship.id, randomUUID()),
      JSON.stringify({ reason: "No." }),
      clientACookie,
    ),
    dependencies,
    accessA.relationship.id,
    randomUUID(),
  );
  assert.equal(invalidWithdrawal.status, 400);
  assertClientHeaders(invalidWithdrawal);

  const invalidAmendment = await handleItemAmendmentsRequest(
    postRequest(
      mainAmendmentsPath,
      JSON.stringify({
        expectedRevision: itemMain.revision,
        expectedFabricAssetId: picturesMain.fabric.id,
        expectedStyleAssetId: picturesMain.style.id,
        expectedEffectiveAgreementVersionId: initialMain.id,
        reason: "Too many extra fields.",
        idempotencyKey: "http-invalid-amendment-" + randomUUID(),
        extra: true,
      }),
      tailorACookie,
    ),
    dependencies,
    orderA.id,
    itemMain.id,
  );
  assert.equal(invalidAmendment.status, 400);
  assert.equal(
    await db.agreementChangeRequest.count({ where: { clothingItemId: itemMain.id } }),
    0,
  );
  assert.equal(
    await db.agreementAmendment.count({ where: { clothingItemId: itemMain.id } }),
    0,
  );

  stage = "client change-request HTTP creation, retry, conflicts and scope denial";
  const linkedKey = "http-request-linked-" + randomUUID();
  const linkedPayload = {
    orderId: orderA.id,
    itemId: itemMain.id,
    message: "  Please shorten the sleeves.  ",
    idempotencyKey: linkedKey,
  };
  const created = await handleClientChangeRequestsRequest(
    postRequest(clientAChangeRequestsPath, JSON.stringify(linkedPayload), clientACookie),
    dependencies,
    accessA.relationship.id,
  );
  assert.equal(created.status, 201);
  assertClientHeaders(created);
  const createdBody = (await created.json()) as {
    changeRequest: AgreementChangeRequestProfile;
  };
  assertChangeRequestAllowlist(createdBody.changeRequest);
  assert.equal(createdBody.changeRequest.message, "Please shorten the sleeves.");
  assert.equal(createdBody.changeRequest.orderId, orderA.id);
  assert.equal(createdBody.changeRequest.clothingItemId, itemMain.id);
  assert.equal(createdBody.changeRequest.effectiveAgreementVersionId, initialMain.id);
  assert.equal(createdBody.changeRequest.state, "OPEN");
  assert.equal(createdBody.changeRequest.status, "OPEN");
  assert.equal(createdBody.changeRequest.resolutionReason, null);
  assert.equal(createdBody.changeRequest.resolvedAt, null);
  assertNoInternalFields(createdBody, forbiddenIds);
  const linkedRequest = createdBody.changeRequest;

  const storedLinked = await db.agreementChangeRequest.findUniqueOrThrow({
    where: { id: linkedRequest.id },
  });
  assert.equal(storedLinked.submittedByUserId, clientA.id);
  assert.equal(storedLinked.clientRelationshipId, accessA.relationship.id);
  assert.equal(storedLinked.effectiveAgreementVersionId, initialMain.id);
  assert.equal(storedLinked.idempotencyKey, linkedKey);

  const createdRetry = await handleClientChangeRequestsRequest(
    postRequest(
      clientAChangeRequestsPath,
      JSON.stringify({ ...linkedPayload, message: "Please shorten the sleeves." }),
      clientACookie,
    ),
    dependencies,
    accessA.relationship.id,
  );
  assert.equal(createdRetry.status, 201);
  assert.deepEqual(await createdRetry.json(), createdBody);
  assert.equal(
    await db.agreementChangeRequest.count({
      where: { clothingItemId: itemMain.id, idempotencyKey: linkedKey },
    }),
    1,
  );

  const createConflict = await handleClientChangeRequestsRequest(
    postRequest(
      clientAChangeRequestsPath,
      JSON.stringify({ ...linkedPayload, message: "A different request message." }),
      clientACookie,
    ),
    dependencies,
    accessA.relationship.id,
  );
  assert.equal(createConflict.status, 409);

  const foreignScope = await handleClientChangeRequestsRequest(
    postRequest(
      clientAChangeRequestsPath,
      JSON.stringify({
        orderId: orderA.id,
        itemId: randomUUID(),
        message: "Foreign item.",
        idempotencyKey: "http-request-foreign-" + randomUUID(),
      }),
      clientACookie,
    ),
    dependencies,
    accessA.relationship.id,
  );
  assert.equal(foreignScope.status, 404);

  const foreignRelationship = await handleClientChangeRequestsRequest(
    postRequest(
      clientChangeRequestsPath(accessB.relationship.id),
      JSON.stringify({
        orderId: orderA.id,
        itemId: itemMain.id,
        message: "Foreign relationship.",
        idempotencyKey: "http-request-other-relationship-" + randomUUID(),
      }),
      clientBCookie,
    ),
    dependencies,
    accessB.relationship.id,
  );
  assert.equal(foreignRelationship.status, 404);

  const createAsTailor = await handleClientChangeRequestsRequest(
    postRequest(
      clientAChangeRequestsPath,
      JSON.stringify({
        orderId: orderA.id,
        itemId: itemMain.id,
        message: "Tailor cannot create client requests.",
        idempotencyKey: "http-request-tailor-" + randomUUID(),
      }),
      tailorACookie,
    ),
    dependencies,
    accessA.relationship.id,
  );
  assert.equal(createAsTailor.status, 403);
  assertClientHeaders(createAsTailor);

  const createMore = async (label: string, message: string) => {
    const response = await handleClientChangeRequestsRequest(
      postRequest(
        clientAChangeRequestsPath,
        JSON.stringify({
          orderId: orderA.id,
          itemId: itemMain.id,
          message,
          idempotencyKey: `http-request-${label}-` + randomUUID(),
        }),
        clientACookie,
      ),
      dependencies,
      accessA.relationship.id,
    );
    assert.equal(response.status, 201);
    const body = (await response.json()) as {
      changeRequest: AgreementChangeRequestProfile;
    };
    assertChangeRequestAllowlist(body.changeRequest);
    return body.changeRequest;
  };
  const declinable = await createMore("declinable", "Change the collar.");
  const withdrawable = await createMore("withdrawable", "Withdraw this request.");
  assert.equal(
    await db.agreementChangeRequest.count({ where: { clothingItemId: itemMain.id } }),
    3,
  );

  stage = "client withdrawal and tailor decline HTTP success, retries and conflicts";
  const withdrawPath = clientWithdrawPath(accessA.relationship.id, withdrawable.id);
  const withdrawn = await handleClientChangeRequestWithdrawalRequest(
    postRequest(withdrawPath, JSON.stringify({}), clientACookie),
    dependencies,
    accessA.relationship.id,
    withdrawable.id,
  );
  assert.equal(withdrawn.status, 200);
  assertClientHeaders(withdrawn);
  const withdrawnBody = (await withdrawn.json()) as {
    changeRequest: AgreementChangeRequestProfile;
  };
  assertChangeRequestAllowlist(withdrawnBody.changeRequest);
  assert.equal(withdrawnBody.changeRequest.id, withdrawable.id);
  assert.equal(withdrawnBody.changeRequest.state, "WITHDRAWN");
  assert.equal(withdrawnBody.changeRequest.status, "WITHDRAWN");
  assert.equal(withdrawnBody.changeRequest.resolutionReason, null);
  assert.equal(typeof withdrawnBody.changeRequest.resolvedAt, "string");
  assertNoInternalFields(withdrawnBody, forbiddenIds);
  const storedWithdrawn = await db.agreementChangeRequest.findUniqueOrThrow({
    where: { id: withdrawable.id },
  });
  assert.equal(storedWithdrawn.state, "WITHDRAWN");
  assert.equal(storedWithdrawn.resolvedByUserId, clientA.id);
  assert.equal(storedWithdrawn.resolutionReason, null);

  const withdrawnRetry = await handleClientChangeRequestWithdrawalRequest(
    postRequest(withdrawPath, JSON.stringify({}), clientACookie),
    dependencies,
    accessA.relationship.id,
    withdrawable.id,
  );
  assert.equal(withdrawnRetry.status, 200);
  assert.deepEqual(await withdrawnRetry.json(), withdrawnBody);

  const declinePath = itemDeclinePath(orderA.id, itemMain.id, declinable.id);
  const declined = await handleItemChangeRequestDeclineRequest(
    postRequest(
      declinePath,
      JSON.stringify({ reason: "  Cannot make that change.  " }),
      tailorACookie,
    ),
    dependencies,
    orderA.id,
    itemMain.id,
    declinable.id,
  );
  assert.equal(declined.status, 200);
  assert.equal(declined.headers.get("cache-control"), "no-store");
  const declinedBody = (await declined.json()) as {
    changeRequest: AgreementChangeRequestProfile;
  };
  assertChangeRequestAllowlist(declinedBody.changeRequest);
  assert.equal(declinedBody.changeRequest.id, declinable.id);
  assert.equal(declinedBody.changeRequest.state, "DECLINED");
  assert.equal(declinedBody.changeRequest.status, "DECLINED");
  assert.equal(
    declinedBody.changeRequest.resolutionReason,
    "Cannot make that change.",
  );
  assert.equal(typeof declinedBody.changeRequest.resolvedAt, "string");
  assertNoInternalFields(declinedBody, forbiddenIds);
  const storedDeclined = await db.agreementChangeRequest.findUniqueOrThrow({
    where: { id: declinable.id },
  });
  assert.equal(storedDeclined.state, "DECLINED");
  assert.equal(storedDeclined.resolvedByUserId, tailorA.id);
  assert.equal(storedDeclined.resolutionReason, "Cannot make that change.");

  const declinedRetry = await handleItemChangeRequestDeclineRequest(
    postRequest(
      declinePath,
      JSON.stringify({ reason: "Cannot make that change." }),
      tailorACookie,
    ),
    dependencies,
    orderA.id,
    itemMain.id,
    declinable.id,
  );
  assert.equal(declinedRetry.status, 200);
  assert.deepEqual(await declinedRetry.json(), declinedBody);

  const declineConflict = await handleItemChangeRequestDeclineRequest(
    postRequest(
      declinePath,
      JSON.stringify({ reason: "A different decline reason." }),
      tailorACookie,
    ),
    dependencies,
    orderA.id,
    itemMain.id,
    declinable.id,
  );
  assert.equal(declineConflict.status, 409);

  const declineWithdrawn = await handleItemChangeRequestDeclineRequest(
    postRequest(
      itemDeclinePath(orderA.id, itemMain.id, withdrawable.id),
      JSON.stringify({}),
      tailorACookie,
    ),
    dependencies,
    orderA.id,
    itemMain.id,
    withdrawable.id,
  );
  assert.equal(declineWithdrawn.status, 409);

  const foreignTailorDecline = await handleItemChangeRequestDeclineRequest(
    postRequest(
      itemDeclinePath(orderA.id, itemMain.id, linkedRequest.id),
      JSON.stringify({}),
      tailorBCookie,
    ),
    dependencies,
    orderA.id,
    itemMain.id,
    linkedRequest.id,
  );
  assert.equal(foreignTailorDecline.status, 404);
  assert.equal(
    (await db.agreementChangeRequest.findUniqueOrThrow({ where: { id: linkedRequest.id } }))
      .state,
    "OPEN",
  );

  stage = "amendment no-op, stale revision, closed request and HTTP submission";
  const noopResponse = await handleItemAmendmentsRequest(
    postRequest(
      noopAmendmentsPath,
      JSON.stringify({
        expectedRevision: itemNoop.revision,
        expectedFabricAssetId: picturesNoop.fabric.id,
        expectedStyleAssetId: picturesNoop.style.id,
        expectedEffectiveAgreementVersionId: initialNoop.id,
        reason: "No terms changed.",
        changeRequestId: null,
        idempotencyKey: "http-amendment-noop-" + randomUUID(),
      }),
      tailorACookie,
    ),
    dependencies,
    orderA.id,
    itemNoop.id,
  );
  assert.equal(noopResponse.status, 409);
  assert.equal(noopResponse.headers.get("cache-control"), "no-store");
  assert.deepEqual(await noopResponse.json(), {
    error: "The proposed amendment does not change any agreement terms.",
  });
  assert.equal(
    await db.agreementVersion.count({ where: { clothingItemId: itemNoop.id } }),
    1,
  );
  assert.equal(
    await db.agreementAmendment.count({ where: { clothingItemId: itemNoop.id } }),
    0,
  );

  const editedMain = await updateClothingItem(
    db,
    tailorASession,
    orderA.id,
    itemMain.id,
    {
      revision: itemMain.revision,
      description: "Amended garment description",
      price: "140.00",
    },
  );
  assert.equal(editedMain.revision, itemMain.revision + 1);

  const staleRevision = await handleItemAmendmentsRequest(
    postRequest(
      mainAmendmentsPath,
      JSON.stringify({
        expectedRevision: itemMain.revision,
        expectedFabricAssetId: picturesMain.fabric.id,
        expectedStyleAssetId: picturesMain.style.id,
        expectedEffectiveAgreementVersionId: initialMain.id,
        reason: "Stale revision.",
        changeRequestId: null,
        idempotencyKey: "http-amendment-stale-" + randomUUID(),
      }),
      tailorACookie,
    ),
    dependencies,
    orderA.id,
    itemMain.id,
  );
  assert.equal(staleRevision.status, 409);

  const closedRequest = await handleItemAmendmentsRequest(
    postRequest(
      mainAmendmentsPath,
      JSON.stringify({
        expectedRevision: editedMain.revision,
        expectedFabricAssetId: picturesMain.fabric.id,
        expectedStyleAssetId: picturesMain.style.id,
        expectedEffectiveAgreementVersionId: initialMain.id,
        reason: "Closed request link.",
        changeRequestId: declinable.id,
        idempotencyKey: "http-amendment-closed-request-" + randomUUID(),
      }),
      tailorACookie,
    ),
    dependencies,
    orderA.id,
    itemMain.id,
  );
  assert.equal(closedRequest.status, 409);
  assert.deepEqual(await closedRequest.json(), {
    error: "This change request is no longer open.",
  });
  assert.equal(
    await db.agreementVersion.count({ where: { clothingItemId: itemMain.id } }),
    1,
  );

  const amendmentKey = "http-amendment-main-" + randomUUID();
  const amendmentPayload = {
    expectedRevision: editedMain.revision,
    expectedFabricAssetId: picturesMain.fabric.id,
    expectedStyleAssetId: picturesMain.style.id,
    expectedEffectiveAgreementVersionId: initialMain.id,
    reason: "  Sleeves shortened.  ",
    changeRequestId: linkedRequest.id,
    idempotencyKey: amendmentKey,
  };
  const submitted = await handleItemAmendmentsRequest(
    postRequest(mainAmendmentsPath, JSON.stringify(amendmentPayload), tailorACookie),
    dependencies,
    orderA.id,
    itemMain.id,
  );
  assert.equal(submitted.status, 201);
  assert.equal(submitted.headers.get("cache-control"), "no-store");
  const submittedBody = (await submitted.json()) as {
    agreement: AgreementVersionProfile;
    amendment: AgreementAmendmentProfile;
  };
  assert.deepEqual(Object.keys(submittedBody).sort(), ["agreement", "amendment"]);
  assertVersionAllowlist(submittedBody.agreement);
  assertAmendmentAllowlist(submittedBody.amendment);
  assert.equal(submittedBody.agreement.version, 2);
  assert.equal(submittedBody.agreement.state, "SUBMITTED");
  assert.equal(submittedBody.agreement.effective, false);
  assert.equal(submittedBody.agreement.description, "Amended garment description");
  assert.equal(submittedBody.agreement.price, "140.00");
  assert.equal(submittedBody.amendment.version, 2);
  assert.equal(submittedBody.amendment.baseVersion, 1);
  assert.equal(submittedBody.amendment.baseAgreementVersionId, initialMain.id);
  assert.equal(submittedBody.amendment.changeRequestId, linkedRequest.id);
  assert.equal(submittedBody.amendment.reason, "Sleeves shortened.");
  assert.equal(submittedBody.amendment.status, "PROPOSED");
  assert.equal(submittedBody.amendment.effective, false);
  assertNoInternalFields(submittedBody, forbiddenIds);

  const storedAmendment = await db.agreementAmendment.findFirstOrThrow({
    where: { agreementVersionId: submittedBody.agreement.id },
  });
  assert.equal(storedAmendment.businessId, businessA.id);
  assert.equal(storedAmendment.customerId, customerA.id);
  assert.equal(storedAmendment.orderId, orderA.id);
  assert.equal(storedAmendment.clothingItemId, itemMain.id);
  assert.equal(storedAmendment.baseAgreementVersionId, initialMain.id);
  assert.equal(storedAmendment.changeRequestId, linkedRequest.id);
  assert.equal(storedAmendment.reason, "Sleeves shortened.");
  assert.equal(storedAmendment.recordedByUserId, tailorA.id);
  assert.equal(
    await db.agreementVersion.count({ where: { clothingItemId: itemMain.id } }),
    2,
  );
  assert.equal(
    await db.agreementAmendment.count({ where: { clothingItemId: itemMain.id } }),
    1,
  );

  const submittedRetry = await handleItemAmendmentsRequest(
    postRequest(
      mainAmendmentsPath,
      JSON.stringify({ ...amendmentPayload, reason: "Sleeves shortened." }),
      tailorACookie,
    ),
    dependencies,
    orderA.id,
    itemMain.id,
  );
  assert.equal(submittedRetry.status, 201);
  assert.deepEqual(await submittedRetry.json(), submittedBody);
  assert.equal(
    await db.agreementVersion.count({ where: { clothingItemId: itemMain.id } }),
    2,
  );

  const amendmentConflict = await handleItemAmendmentsRequest(
    postRequest(
      mainAmendmentsPath,
      JSON.stringify({ ...amendmentPayload, reason: "A conflicting amendment reason." }),
      tailorACookie,
    ),
    dependencies,
    orderA.id,
    itemMain.id,
  );
  assert.equal(amendmentConflict.status, 409);

  const withdrawLinked = await handleClientChangeRequestWithdrawalRequest(
    postRequest(
      clientWithdrawPath(accessA.relationship.id, linkedRequest.id),
      JSON.stringify({}),
      clientACookie,
    ),
    dependencies,
    accessA.relationship.id,
    linkedRequest.id,
  );
  assert.equal(withdrawLinked.status, 409);
  assert.deepEqual(await withdrawLinked.json(), {
    error:
      "This change request cannot be withdrawn while a linked amendment is pending or approved.",
  });

  const declineLinked = await handleItemChangeRequestDeclineRequest(
    postRequest(
      itemDeclinePath(orderA.id, itemMain.id, linkedRequest.id),
      JSON.stringify({}),
      tailorACookie,
    ),
    dependencies,
    orderA.id,
    itemMain.id,
    linkedRequest.id,
  );
  assert.equal(declineLinked.status, 409);
  assert.deepEqual(await declineLinked.json(), {
    error:
      "This change request cannot be declined while a linked amendment is pending or approved.",
  });
  assert.equal(
    (await db.agreementChangeRequest.findUniqueOrThrow({ where: { id: linkedRequest.id } }))
      .state,
    "OPEN",
  );

  stage = "allowlisted tailor and client history, authorization and revocation";
  const tailorHistoryResponse = await handleItemChangeRequestsRequest(
    getRequest(mainChangeRequestsPath, tailorACookie),
    dependencies,
    orderA.id,
    itemMain.id,
  );
  assert.equal(tailorHistoryResponse.status, 200);
  assert.equal(tailorHistoryResponse.headers.get("cache-control"), "no-store");
  const tailorHistoryBody = (await tailorHistoryResponse.json()) as {
    history: AgreementHistoryProfile;
  };
  assertHistoryAllowlist(tailorHistoryBody.history);
  assert.equal(tailorHistoryBody.history.versions.length, 2);
  assert.equal(tailorHistoryBody.history.changeRequests.length, 3);
  assert.equal(tailorHistoryBody.history.amendments.length, 1);
  assert.equal(
    tailorHistoryBody.history.changeRequests.find((row) => row.id === linkedRequest.id)
      ?.status,
    "PROPOSED",
  );
  assert.equal(
    tailorHistoryBody.history.changeRequests.find((row) => row.id === declinable.id)
      ?.status,
    "DECLINED",
  );
  assert.equal(
    tailorHistoryBody.history.changeRequests.find((row) => row.id === withdrawable.id)
      ?.status,
    "WITHDRAWN",
  );
  assert.equal(tailorHistoryBody.history.amendments[0].status, "PROPOSED");
  assertNoInternalFields(tailorHistoryBody, forbiddenIds);

  const clientHistoryResponse = await handleClientChangeRequestsRequest(
    getRequest(clientAChangeRequestsPath, clientACookie),
    dependencies,
    accessA.relationship.id,
  );
  assert.equal(clientHistoryResponse.status, 200);
  assertClientHeaders(clientHistoryResponse);
  const clientHistoryBody = (await clientHistoryResponse.json()) as {
    history: AgreementHistoryProfile;
  };
  assertHistoryAllowlist(clientHistoryBody.history);
  assert.equal(clientHistoryBody.history.versions.length, 3);
  assert.equal(clientHistoryBody.history.changeRequests.length, 3);
  assert.equal(clientHistoryBody.history.amendments.length, 1);
  assert.equal(
    clientHistoryBody.history.changeRequests.find((row) => row.id === linkedRequest.id)
      ?.status,
    "PROPOSED",
  );
  assertNoInternalFields(clientHistoryBody, forbiddenIds);

  const foreignTailorHistory = await handleItemChangeRequestsRequest(
    getRequest(mainChangeRequestsPath, tailorBCookie),
    dependencies,
    orderA.id,
    itemMain.id,
  );
  assert.equal(foreignTailorHistory.status, 404);

  const foreignClientHistory = await handleClientChangeRequestsRequest(
    getRequest(clientAChangeRequestsPath, clientBCookie),
    dependencies,
    accessA.relationship.id,
  );
  assert.equal(foreignClientHistory.status, 404);
  assertClientHeaders(foreignClientHistory);

  await db.clientRelationship.update({
    where: { id: accessA.relationship.id },
    data: { state: "REVOKED", revokedAt: new Date() },
  });
  const revokedHistory = await handleClientChangeRequestsRequest(
    getRequest(clientAChangeRequestsPath, clientACookie),
    dependencies,
    accessA.relationship.id,
  );
  assert.equal(revokedHistory.status, 404);
  assertClientHeaders(revokedHistory);
  assert.deepEqual(await revokedHistory.json(), {
    error: "Relationship not found.",
  });
} catch (error) {
  failed = true;
  const detail =
    error instanceof SanitizedTestFailure
      ? error.message
      : sanitizedDiagnostic("agreement amendments HTTP test", error) +
        (error instanceof AssertionError
          ? " assertion=" + JSON.stringify(error.message.split(/\n+Caught error:/)[0])
          : "");
  console.error("Agreement amendments HTTP integration check failed: " + detail);
} finally {
  try {
    const itemIdList = [...itemIds];
    await db.agreementAmendment.deleteMany({
      where: { clothingItemId: { in: itemIdList } },
    });
    await db.agreementChangeRequest.deleteMany({
      where: { clothingItemId: { in: itemIdList } },
    });
    await db.agreementDecision.deleteMany({
      where: { clothingItemId: { in: itemIdList } },
    });
    const storedAgreements = itemIdList.length
      ? await db.agreementVersion.findMany({
          where: { clothingItemId: { in: itemIdList } },
          select: { id: true },
        })
      : [];
    const agreementIds = storedAgreements.map((row) => row.id);
    if (agreementIds.length) {
      await db.clothingItem.updateMany({
        where: { id: { in: itemIdList } },
        data: { effectiveAgreementVersionId: null },
      });
      await db.agreementVersionImage.deleteMany({
        where: { agreementVersionId: { in: agreementIds } },
      });
      await db.agreementVersion.deleteMany({ where: { id: { in: agreementIds } } });
    }
    await db.clothingItemImage.deleteMany({ where: { id: { in: [...pointerIds] } } });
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
  } catch (error) {
    failed = true;
    console.error(
      "Agreement amendments HTTP fixture cleanup failed; review this test's synthetic fixtures. " +
        sanitizedDiagnostic("fixture cleanup", error),
    );
  }
  await db.$disconnect();
}

if (failed) process.exitCode = 1;
else {
  console.log(
    "Guarded agreement-amendments HTTP integration passed: change-request create/get/withdraw/decline, amendment submission and no-op rejection, retries and conflicts, capability/scope/ownership/revocation boundaries, strict origin/query/method/JSON/validation guards, allowlisted history and no internal-field leakage. Only synthetic fixtures were used.",
  );
}
