import assert, { AssertionError } from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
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
      "Agreement amendments database tests refused. Supply --allow-write --database APPROVED_NAME_test for the isolated local test database.",
    );
    process.exit(1);
  }
})();
const db: ApprovedAuthDatabase = await openApprovedAuthDatabase(target).catch(() => {
  console.error("Agreement amendments test database identity or isolation could not be verified.");
  process.exit(1);
});

// Load the generated client and application services only after the guard accepts the target.
const { Prisma } = await import("../../src/generated/prisma/client.ts");
const {
  approveAgreementVersion,
  createClientAgreementChangeRequest,
  declineAgreementChangeRequest,
  getClientAgreementHistory,
  getClientRelationshipAgreementHistory,
  getItemAgreementHistory,
  rejectAgreementVersion,
  submitAgreementAmendment,
  submitAgreementVersion,
  withdrawAgreementVersion,
  withdrawClientAgreementChangeRequest,
} = await import("../../src/modules/agreement/service.ts");
const { updateClothingItem } = await import("../../src/modules/order/service.ts");
const { FakeImageProvider } = await import("../../src/modules/image/fake-provider.ts");
const { RequestError } = await import("../../src/lib/request.ts");
const { CLIENT_TERMS_VERSION } = await import("../../src/modules/client-auth/terms.ts");

const SESSION_LIFETIME_MS = 7 * 24 * 60 * 60 * 1000;
const INVITATION_LIFETIME_MS = 72 * 60 * 60 * 1000;
const addMs = (date: Date, delta: number) => new Date(date.getTime() + delta);
const hex64 = () => (randomUUID() + randomUUID()).replaceAll("-", "");
const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const status = (code: number) => (error: unknown) =>
  error instanceof RequestError && error.status === code;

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
const testCase = "fixture setup";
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
  return `amendments-${label}-${randomUUID()}@example.invalid`.toLowerCase();
}

function tailorSession(
  id: string,
  capability: "TAILOR" | "CLIENT" | "NONE" = "TAILOR",
  verified = true,
): VerifiedSessionInput {
  return {
    user: { id, emailVerified: verified },
    session: { expiresAt: new Date(Date.now() + 60_000), capability },
  };
}

function clientSession(args: {
  userId: string;
  sessionId: string;
  expiresAt: Date;
  capability?: "CLIENT" | "TAILOR" | "NONE";
  verified?: boolean;
}): VerifiedSessionInput {
  return {
    user: { id: args.userId, emailVerified: args.verified ?? true },
    session: {
      id: args.sessionId,
      expiresAt: args.expiresAt,
      capability: args.capability ?? "CLIENT",
    },
  } as VerifiedSessionInput;
}

async function createUser(label: string, email = uniqueEmail(label), emailVerified = true) {
  const id = randomUUID();
  const normalizedEmail = email.trim().toLowerCase();
  await db.user.create({
    data: { id, name: `Synthetic ${label}`, email: normalizedEmail, emailVerified },
  });
  userIds.add(id);
  return { id, email: normalizedEmail };
}

async function createBusiness(ownerId: string, label: string) {
  const id = randomUUID();
  await db.business.create({
    data: {
      id,
      name: `Synthetic amendment studio ${label}`,
      contactEmail: uniqueEmail(`${label}-contact`),
      ownerId,
    },
  });
  businessIds.add(id);
  return { id };
}

async function createCustomer(businessId: string, label: string, email: string | null) {
  const id = randomUUID();
  await db.customer.create({
    data: {
      id,
      businessId,
      fullName: `Synthetic amendment customer ${label}`,
      email,
    },
  });
  customerIds.add(id);
  return { id, businessId, email };
}

async function createMeasurement(
  businessId: string,
  customerId: string,
  version: number,
) {
  const measurement = await db.measurementVersion.create({
    data: {
      businessId,
      customerId,
      version,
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

const providerEnvironment = "fake:amendment-integration-" + randomUUID();
const provider = new FakeImageProvider(providerEnvironment);

async function createAssetWithBytes(args: {
  businessId: string;
  orderId: string;
  clothingItemId: string;
  kind: "FABRIC" | "STYLE";
  label: string;
}) {
  const suffix = randomUUID();
  const originalBytes = new TextEncoder().encode(
    `synthetic-amendment-original-${args.label}-${suffix}`,
  );
  const previewBytes = new TextEncoder().encode(
    `synthetic-amendment-preview-${args.label}-${suffix}`,
  );
  const originalPublicId = `synthetic/amendments/${suffix}/original`;
  const previewPublicId = `synthetic/amendments/${suffix}/preview`;
  provider.seed({
    publicId: originalPublicId,
    bytes: originalBytes,
    format: "jpeg",
    width: 40,
    height: 30,
    contentType: "image/jpeg",
    version: 1,
  });
  provider.seed({
    publicId: previewPublicId,
    bytes: previewBytes,
    format: "webp",
    width: 20,
    height: 15,
    contentType: "image/webp",
    version: 1,
  });

  const asset = await db.imageAsset.create({
    data: {
      businessId: args.businessId,
      orderId: args.orderId,
      clothingItemId: args.clothingItemId,
      kind: args.kind,
      providerEnvironment,
      originalProviderPublicId: originalPublicId,
      originalProviderAssetId: `synthetic-amendment-provider-${suffix}-original`,
      originalProviderVersion: 1,
      originalFormat: "jpeg",
      originalWidth: 40,
      originalHeight: 30,
      originalBytes: originalBytes.length,
      originalSha256: sha256(originalBytes),
      previewProviderPublicId: previewPublicId,
      previewProviderAssetId: `synthetic-amendment-provider-${suffix}-preview`,
      previewProviderVersion: 1,
      previewFormat: "webp",
      previewWidth: 20,
      previewHeight: 15,
      previewBytes: previewBytes.length,
      previewSha256: sha256(previewBytes),
    },
  });
  assetIds.add(asset.id);
  return asset;
}

async function createPointer(
  businessId: string,
  orderId: string,
  clothingItemId: string,
  kind: "FABRIC" | "STYLE",
  assetId: string,
) {
  const pointer = await db.clothingItemImage.create({
    data: { businessId, orderId, clothingItemId, kind, assetId },
  });
  pointerIds.add(pointer.id);
  return pointer;
}

async function givePictures(
  businessId: string,
  orderId: string,
  clothingItemId: string,
  label: string,
) {
  const fabric = await createAssetWithBytes({
    businessId,
    orderId,
    clothingItemId,
    kind: "FABRIC",
    label: label + "-fabric",
  });
  const style = await createAssetWithBytes({
    businessId,
    orderId,
    clothingItemId,
    kind: "STYLE",
    label: label + "-style",
  });
  await createPointer(businessId, orderId, clothingItemId, "FABRIC", fabric.id);
  await createPointer(businessId, orderId, clothingItemId, "STYLE", style.id);
  return { fabric, style };
}

async function createVerifiedEmail(userId: string, email: string) {
  const id = randomUUID();
  await db.verifiedEmail.create({ data: { id, userId, email, verifiedAt: new Date() } });
  verifiedEmailIds.add(id);
  return { id, userId, email };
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
  return { id, authorizedAt, state: "ACTIVE" as const };
}

async function createTermsAcceptance(userId: string, termsVersion: string) {
  await db.clientTermsAcceptance.create({
    data: { id: randomUUID(), userId, termsVersion, acceptedAt: new Date() },
  });
}

async function createSession(userId: string) {
  const id = randomUUID();
  const token = hex64();
  const now = new Date();
  const expiresAt = addMs(now, SESSION_LIFETIME_MS);
  await db.session.create({
    data: { id, token, userId, expiresAt, createdAt: now, updatedAt: now, capability: "CLIENT" },
  });
  sessionIds.add(id);
  return { id, token, userId, expiresAt, capability: "CLIENT" as const };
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
  await createTermsAcceptance(args.user.id, CLIENT_TERMS_VERSION);
  const session = await createSession(args.user.id);
  return { verified, invitation, relationship, session };
}

function sessionForClient(
  user: { id: string },
  access: Awaited<ReturnType<typeof provisionClient>>,
) {
  return clientSession({
    userId: user.id,
    sessionId: access.session.id,
    expiresAt: access.session.expiresAt,
  });
}

function requestResultKeys() {
  return [
    "clothingItemId",
    "createdAt",
    "effectiveAgreementVersionId",
    "id",
    "message",
    "orderId",
  ];
}

function resolutionResultKeys() {
  return [
    "clothingItemId",
    "id",
    "orderId",
    "resolutionReason",
    "resolvedAt",
    "state",
  ];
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
  const clientASession = sessionForClient(clientA, accessA);
  const clientBSession = sessionForClient(clientB, accessB);
  const tailorASession = tailorSession(tailorA.id);
  const tailorBSession = tailorSession(tailorB.id);

  const measurementA = await createMeasurement(businessA.id, customerA.id, 1);
  const orderA = await createOrder(businessA.id, customerA.id);
  const itemMain = await createItem({
    orderId: orderA.id,
    customerId: customerA.id,
    description: "Original garment description",
    measurementVersionId: measurementA.id,
  });
  const itemNoop = await createItem({
    orderId: orderA.id,
    customerId: customerA.id,
    description: "No-op garment description",
    measurementVersionId: measurementA.id,
  });
  const picturesMain = await givePictures(
    businessA.id,
    orderA.id,
    itemMain.id,
    "main",
  );
  const picturesNoop = await givePictures(
    businessA.id,
    orderA.id,
    itemNoop.id,
    "noop",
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
  assert.equal(
    (await db.clothingItem.findUniqueOrThrow({ where: { id: itemMain.id } }))
      .effectiveAgreementVersionId,
    initialMain.id,
  );

  stage = "client change-request creation, authorization, withdrawal and decline";
  const linkedInput = {
    message: "  Shorten the sleeves.  ",
    idempotencyKey: "request-linked-" + randomUUID(),
  };
  const linkedRequest = await createClientAgreementChangeRequest(
    db,
    clientASession,
    accessA.relationship.id,
    orderA.id,
    itemMain.id,
    linkedInput,
  );
  assert.deepEqual(Object.keys(linkedRequest).sort(), requestResultKeys());
  assert.equal(linkedRequest.effectiveAgreementVersionId, initialMain.id);
  assert.equal(linkedRequest.message, "Shorten the sleeves.");
  assert.equal(linkedRequest.orderId, orderA.id);
  assert.equal(linkedRequest.clothingItemId, itemMain.id);
  const storedLinked = await db.agreementChangeRequest.findUniqueOrThrow({
    where: { id: linkedRequest.id },
  });
  assert.equal(storedLinked.state, "OPEN");
  assert.equal(storedLinked.submittedByUserId, clientA.id);
  assert.equal(storedLinked.clientRelationshipId, accessA.relationship.id);
  assert.equal(storedLinked.effectiveAgreementVersionId, initialMain.id);
  const linkedRetry = await createClientAgreementChangeRequest(
    db,
    clientASession,
    accessA.relationship.id,
    orderA.id,
    itemMain.id,
    { ...linkedInput, message: "Shorten the sleeves." },
  );
  assert.deepEqual(linkedRetry, linkedRequest);
  assert.equal(
    await db.agreementChangeRequest.count({
      where: { clothingItemId: itemMain.id, idempotencyKey: linkedInput.idempotencyKey },
    }),
    1,
  );
  await assert.rejects(
    createClientAgreementChangeRequest(
      db,
      clientASession,
      accessA.relationship.id,
      orderA.id,
      itemMain.id,
      { ...linkedInput, message: "A conflicting request message." },
    ),
    status(409),
  );

  const otherOpen = await createClientAgreementChangeRequest(
    db,
    clientASession,
    accessA.relationship.id,
    orderA.id,
    itemMain.id,
    {
      message: "Change the collar.",
      idempotencyKey: "request-other-" + randomUUID(),
    },
  );

  await assert.rejects(
    createClientAgreementChangeRequest(
      db,
      tailorASession,
      accessA.relationship.id,
      orderA.id,
      itemMain.id,
      { message: "Not a client.", idempotencyKey: "request-tailor-" + randomUUID() },
    ),
    status(403),
  );
  await assert.rejects(
    createClientAgreementChangeRequest(
      db,
      clientBSession,
      accessB.relationship.id,
      orderA.id,
      itemMain.id,
      { message: "Foreign scope.", idempotencyKey: "request-foreign-" + randomUUID() },
    ),
    status(404),
  );
  await assert.rejects(
    createClientAgreementChangeRequest(
      db,
      clientASession,
      accessA.relationship.id,
      orderA.id,
      randomUUID(),
      { message: "Missing item.", idempotencyKey: "request-missing-" + randomUUID() },
    ),
    status(404),
  );

  const withdrawable = await createClientAgreementChangeRequest(
    db,
    clientASession,
    accessA.relationship.id,
    orderA.id,
    itemMain.id,
    {
      message: "Withdraw this request.",
      idempotencyKey: "request-withdraw-" + randomUUID(),
    },
  );
  const withdrawn = await withdrawClientAgreementChangeRequest(
    db,
    clientASession,
    accessA.relationship.id,
    withdrawable.id,
    {},
  );
  assert.deepEqual(Object.keys(withdrawn).sort(), resolutionResultKeys());
  assert.equal(withdrawn.state, "WITHDRAWN");
  assert.equal(withdrawn.resolutionReason, null);
  const withdrawnRetry = await withdrawClientAgreementChangeRequest(
    db,
    clientASession,
    accessA.relationship.id,
    withdrawable.id,
    {},
  );
  assert.deepEqual(withdrawnRetry, withdrawn);
  await assert.rejects(
    declineAgreementChangeRequest(
      db,
      tailorASession,
      orderA.id,
      itemMain.id,
      withdrawable.id,
      {},
    ),
    status(409),
  );

  const declinable = await createClientAgreementChangeRequest(
    db,
    clientASession,
    accessA.relationship.id,
    orderA.id,
    itemMain.id,
    {
      message: "Decline this request.",
      idempotencyKey: "request-decline-" + randomUUID(),
    },
  );
  const declined = await declineAgreementChangeRequest(
    db,
    tailorASession,
    orderA.id,
    itemMain.id,
    declinable.id,
    { reason: "  Cannot make that change.  " },
  );
  assert.equal(declined.state, "DECLINED");
  assert.equal(declined.resolutionReason, "Cannot make that change.");
  const declinedRetry = await declineAgreementChangeRequest(
    db,
    tailorASession,
    orderA.id,
    itemMain.id,
    declinable.id,
    { reason: "Cannot make that change." },
  );
  assert.deepEqual(declinedRetry, declined);
  await assert.rejects(
    declineAgreementChangeRequest(
      db,
      tailorASession,
      orderA.id,
      itemMain.id,
      declinable.id,
      { reason: "A conflicting decline reason." },
    ),
    status(409),
  );
  await assert.rejects(
    withdrawClientAgreementChangeRequest(
      db,
      clientASession,
      accessA.relationship.id,
      declinable.id,
      {},
    ),
    status(409),
  );

  stage = "no-op, stale tokens and amendment submission";
  await assert.rejects(
    submitAgreementAmendment(
      db,
      tailorASession,
      orderA.id,
      itemNoop.id,
      {
        expectedRevision: itemNoop.revision,
        expectedFabricAssetId: picturesNoop.fabric.id,
        expectedStyleAssetId: picturesNoop.style.id,
        expectedEffectiveAgreementVersionId: initialNoop.id,
        reason: "No terms changed.",
        changeRequestId: null,
        idempotencyKey: "amendment-noop-" + randomUUID(),
      },
    ),
    status(409),
  );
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

  const amendmentKey = "amendment-main-" + randomUUID();
  const amendmentInput = {
    expectedRevision: editedMain.revision,
    expectedFabricAssetId: picturesMain.fabric.id,
    expectedStyleAssetId: picturesMain.style.id,
    expectedEffectiveAgreementVersionId: initialMain.id,
    reason: "  Sleeves shortened.  ",
    changeRequestId: linkedRequest.id,
    idempotencyKey: amendmentKey,
  };
  await assert.rejects(
    submitAgreementAmendment(
      db,
      tailorASession,
      orderA.id,
      itemMain.id,
      { ...amendmentInput, expectedRevision: itemMain.revision },
    ),
    status(409),
  );
  await assert.rejects(
    submitAgreementAmendment(
      db,
      tailorASession,
      orderA.id,
      itemMain.id,
      { ...amendmentInput, expectedEffectiveAgreementVersionId: initialNoop.id },
    ),
    status(409),
  );
  assert.equal(
    await db.agreementVersion.count({ where: { clothingItemId: itemMain.id } }),
    1,
  );

  const firstAmendment = await submitAgreementAmendment(
    db,
    tailorASession,
    orderA.id,
    itemMain.id,
    amendmentInput,
  );
  assert.equal(firstAmendment.state, "SUBMITTED");
  assert.equal(firstAmendment.version, 2);
  assert.equal(firstAmendment.sourceRevision, editedMain.revision);
  assert.equal(firstAmendment.description, "Amended garment description");
  const storedFirstAmendment = await db.agreementAmendment.findFirstOrThrow({
    where: { agreementVersionId: firstAmendment.id },
  });
  assert.equal(storedFirstAmendment.businessId, businessA.id);
  assert.equal(storedFirstAmendment.customerId, customerA.id);
  assert.equal(storedFirstAmendment.orderId, orderA.id);
  assert.equal(storedFirstAmendment.clothingItemId, itemMain.id);
  assert.equal(storedFirstAmendment.baseAgreementVersionId, initialMain.id);
  assert.equal(storedFirstAmendment.changeRequestId, linkedRequest.id);
  assert.equal(storedFirstAmendment.reason, "Sleeves shortened.");
  assert.equal(storedFirstAmendment.recordedByUserId, tailorA.id);
  assert.equal(
    await db.agreementVersionImage.count({ where: { agreementVersionId: firstAmendment.id } }),
    2,
  );
  assert.equal(
    (await db.agreementChangeRequest.findUniqueOrThrow({ where: { id: linkedRequest.id } }))
      .state,
    "OPEN",
  );

  const firstRetry = await submitAgreementAmendment(
    db,
    tailorASession,
    orderA.id,
    itemMain.id,
    { ...amendmentInput, reason: "Sleeves shortened." },
  );
  assert.deepEqual(firstRetry, firstAmendment);
  await assert.rejects(
    submitAgreementAmendment(
      db,
      tailorASession,
      orderA.id,
      itemMain.id,
      { ...amendmentInput, reason: "A conflicting amendment reason." },
    ),
    status(409),
  );

  await assert.rejects(
    withdrawClientAgreementChangeRequest(
      db,
      clientASession,
      accessA.relationship.id,
      linkedRequest.id,
      {},
    ),
    status(409),
  );
  await assert.rejects(
    declineAgreementChangeRequest(
      db,
      tailorASession,
      orderA.id,
      itemMain.id,
      linkedRequest.id,
      {},
    ),
    status(409),
  );

  stage = "amendment rejection, withdrawal, retry and approval lifecycle";
  const rejected = await rejectAgreementVersion(
    db,
    clientASession,
    accessA.relationship.id,
    firstAmendment.id,
    { reason: "  Adjust the fit again.  " },
  );
  assert.equal(rejected.outcome, "REJECTED");
  assert.equal(rejected.reason, "Adjust the fit again.");
  assert.equal(
    (await db.clothingItem.findUniqueOrThrow({ where: { id: itemMain.id } }))
      .effectiveAgreementVersionId,
    initialMain.id,
  );
  assert.equal(
    (await db.agreementChangeRequest.findUniqueOrThrow({ where: { id: linkedRequest.id } }))
      .state,
    "OPEN",
  );

  const secondAmendment = await submitAgreementAmendment(
    db,
    tailorASession,
    orderA.id,
    itemMain.id,
    {
      ...amendmentInput,
      reason: "Second attempt after rejection.",
      idempotencyKey: "amendment-second-" + randomUUID(),
    },
  );
  assert.equal(secondAmendment.state, "SUBMITTED");
  assert.equal(secondAmendment.version, 3);
  const withdrawnAmendment = await withdrawAgreementVersion(
    db,
    tailorASession,
    orderA.id,
    itemMain.id,
    secondAmendment.id,
    { reason: "  Withdrawing to adjust further.  " },
  );
  assert.equal(withdrawnAmendment.outcome, "WITHDRAWN");
  assert.equal(withdrawnAmendment.reason, "Withdrawing to adjust further.");
  assert.equal(
    (await db.clothingItem.findUniqueOrThrow({ where: { id: itemMain.id } }))
      .effectiveAgreementVersionId,
    initialMain.id,
  );
  assert.equal(
    (await db.agreementChangeRequest.findUniqueOrThrow({ where: { id: linkedRequest.id } }))
      .state,
    "OPEN",
  );

  const thirdAmendment = await submitAgreementAmendment(
    db,
    tailorASession,
    orderA.id,
    itemMain.id,
    {
      ...amendmentInput,
      reason: "Third attempt after withdrawal.",
      idempotencyKey: "amendment-third-" + randomUUID(),
    },
  );
  assert.equal(thirdAmendment.state, "SUBMITTED");
  assert.equal(thirdAmendment.version, 4);
  const approvedAmendment = await approveAgreementVersion(
    db,
    clientASession,
    accessA.relationship.id,
    thirdAmendment.id,
    {},
  );
  assert.equal(approvedAmendment.outcome, "APPROVED");
  assert.equal(
    (await db.clothingItem.findUniqueOrThrow({ where: { id: itemMain.id } }))
      .effectiveAgreementVersionId,
    thirdAmendment.id,
  );
  assert.equal(
    (await db.agreementChangeRequest.findUniqueOrThrow({ where: { id: linkedRequest.id } }))
      .state,
    "OPEN",
  );
  assert.equal(
    (await db.agreementChangeRequest.findUniqueOrThrow({ where: { id: otherOpen.id } }))
      .state,
    "OPEN",
  );

  const reviewedLater = await updateClothingItem(
    db,
    tailorASession,
    orderA.id,
    itemMain.id,
    {
      revision: editedMain.revision,
      description: "Further amended garment description",
    },
  );
  await assert.rejects(
    submitAgreementAmendment(
      db,
      tailorASession,
      orderA.id,
      itemMain.id,
      {
        expectedRevision: reviewedLater.revision,
        expectedFabricAssetId: picturesMain.fabric.id,
        expectedStyleAssetId: picturesMain.style.id,
        expectedEffectiveAgreementVersionId: initialMain.id,
        reason: "Stale effective agreement.",
        changeRequestId: null,
        idempotencyKey: "amendment-stale-effective-" + randomUUID(),
      },
    ),
    status(409),
  );

  stage = "allowlisted history and derived statuses";
  const itemHistory = await getItemAgreementHistory(
    db,
    tailorASession,
    orderA.id,
    itemMain.id,
  );
  assert.equal(itemHistory.versions.length, 4);
  assert.equal(
    itemHistory.versions.find((version) => version.id === thirdAmendment.id)?.effective,
    true,
  );
  assert.equal(
    itemHistory.versions.find((version) => version.id === initialMain.id)?.effective,
    false,
  );
  const requestStatuses = Object.fromEntries(
    itemHistory.changeRequests.map((request) => [request.id, request.status]),
  );
  assert.equal(requestStatuses[linkedRequest.id], "RESOLVED");
  assert.equal(requestStatuses[otherOpen.id], "OPEN");
  assert.equal(requestStatuses[declinable.id], "DECLINED");
  assert.equal(requestStatuses[withdrawable.id], "WITHDRAWN");
  const amendmentStatuses = Object.fromEntries(
    itemHistory.amendments.map((amendment) => [amendment.agreementVersionId, amendment.status]),
  );
  assert.equal(amendmentStatuses[firstAmendment.id], "REJECTED");
  assert.equal(amendmentStatuses[secondAmendment.id], "WITHDRAWN");
  assert.equal(amendmentStatuses[thirdAmendment.id], "EFFECTIVE");
  assert.equal(
    itemHistory.amendments.find(
      (amendment) => amendment.agreementVersionId === thirdAmendment.id,
    )?.effective,
    true,
  );
  const serialized = JSON.stringify(itemHistory);
  for (const forbidden of [
    "submittedByUserId",
    "clientRelationshipId",
    "resolvedByUserId",
    "recordedByUserId",
    "idempotencyKey",
    "requestFingerprint",
    tailorA.id,
    clientA.id,
    accessA.relationship.id,
  ]) {
    assert.equal(serialized.includes(forbidden), false, forbidden);
  }

  const clientItemHistory = await getClientAgreementHistory(
    db,
    clientASession,
    accessA.relationship.id,
    orderA.id,
    itemMain.id,
  );
  assert.deepEqual(clientItemHistory, itemHistory);
  const clientRelationshipHistory = await getClientRelationshipAgreementHistory(
    db,
    clientASession,
    accessA.relationship.id,
  );
  assert.equal(
    clientRelationshipHistory.versions.some((version) => version.id === initialNoop.id),
    true,
  );
  assert.deepEqual(
    clientRelationshipHistory.changeRequests
      .filter((request) => request.clothingItemId === itemMain.id)
      .map((request) => [request.id, request.status])
      .sort(),
    itemHistory.changeRequests.map((request) => [request.id, request.status]).sort(),
  );
  assert.deepEqual(
    clientRelationshipHistory.amendments
      .filter((amendment) => amendment.clothingItemId === itemMain.id)
      .map((amendment) => [amendment.agreementVersionId, amendment.status])
      .sort(),
    itemHistory.amendments.map((amendment) => [amendment.agreementVersionId, amendment.status]).sort(),
  );

  await assert.rejects(
    getItemAgreementHistory(db, tailorBSession, orderA.id, itemMain.id),
    status(404),
  );
  await assert.rejects(
    getClientAgreementHistory(
      db,
      clientBSession,
      accessB.relationship.id,
      orderA.id,
      itemMain.id,
    ),
    status(404),
  );

  // Identical change-request retries remain idempotent after later approval.
  const lateRetry = await createClientAgreementChangeRequest(
    db,
    clientASession,
    accessA.relationship.id,
    orderA.id,
    itemMain.id,
    { ...linkedInput, message: "Shorten the sleeves." },
  );
  assert.deepEqual(lateRetry, linkedRequest);
} catch (error) {
  failed = true;
  const detail =
    error instanceof SanitizedTestFailure
      ? error.message
      : sanitizedDiagnostic(testCase, error) +
        (error instanceof AssertionError
          ? " assertion=" + JSON.stringify(error.message.split(/\n+Caught error:/)[0])
          : "");
  console.error("Agreement amendments integration check failed: " + detail);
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
      "Agreement amendments fixture cleanup failed; review this test's synthetic fixtures. " +
        sanitizedDiagnostic("fixture cleanup", error),
    );
  }
  await db.$disconnect();
}
if (failed) process.exitCode = 1;
else {
  console.log(
    "Guarded agreement-amendments integration passed: change-request creation/withdrawal/decline, amendment submission/retry/conflict, no-op and stale-token rejection, rejection/withdrawal/approval lifecycle, effective-pointer preservation and selection, derived statuses, allowlisted history and ownership/scope boundaries. Only synthetic fixtures were used.",
  );
}
