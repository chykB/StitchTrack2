import assert, { AssertionError } from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import {
  approvedAuthTarget,
  openApprovedAuthDatabase,
  type ApprovedAuthDatabase,
} from "../helpers/approved-auth-database.ts";
import type { VerifiedSessionInput } from "../../src/modules/auth/identity.ts";
import type { AgreementVersionProfile } from "../../src/modules/agreement/types.ts";
import type { ImageStorage } from "../../src/modules/image/service.ts";

const target = (() => {
  try {
    return approvedAuthTarget(process.argv.slice(2));
  } catch {
    console.error(
      "Agreement HTTP database tests refused. Supply --allow-write --database APPROVED_NAME_test for the isolated local test database.",
    );
    process.exit(1);
  }
})();
const db: ApprovedAuthDatabase = await openApprovedAuthDatabase(target).catch(() => {
  console.error(
    "Agreement HTTP test database identity or isolation could not be verified.",
  );
  process.exit(1);
});

// Load the generated client and application modules only after the guard
// accepts the target database.
const { Prisma } = await import("../../src/generated/prisma/client.ts");
const {
  handleClientAgreementImageRequest,
  handleClientAgreementRequest,
  handleClientAgreementsRequest,
  handleItemAgreementImageRequest,
  handleItemAgreementReadinessRequest,
  handleItemAgreementRequest,
  handleItemAgreementsRequest,
} = await import("../../src/modules/agreement/handler.ts");
const { FakeImageProvider } = await import("../../src/modules/image/fake-provider.ts");
const { CLIENT_TERMS_VERSION } = await import("../../src/modules/client-auth/terms.ts");

const ORIGIN = "http://localhost:3000";
const SESSION_LIFETIME_MS = 7 * 24 * 60 * 60 * 1000;
const INVITATION_LIFETIME_MS = 72 * 60 * 60 * 1000;
const addMs = (date: Date, delta: number) => new Date(date.getTime() + delta);
const hex64 = () => (randomUUID() + randomUUID()).replaceAll("-", "");
const sha256 = (bytes: Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex");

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
  return `agreement-http-${label}-${randomUUID()}@example.invalid`.toLowerCase();
}

const providerEnvironment = "fake:http-integration";
const provider = new FakeImageProvider(providerEnvironment);
const storage: ImageStorage = { provider, environment: "test" };

function futureSession() {
  return new Date(Date.now() + 60_000);
}

function tailorSession(
  id: string,
  capability: "TAILOR" | "CLIENT" | "NONE" = "TAILOR",
): VerifiedSessionInput {
  return {
    user: { id, emailVerified: true },
    session: { expiresAt: futureSession(), capability },
  };
}

function clientSession(args: {
  userId: string;
  sessionId: string;
  capability?: "CLIENT" | "TAILOR" | "NONE";
  verified?: boolean;
}): VerifiedSessionInput {
  return {
    user: { id: args.userId, emailVerified: args.verified ?? true },
    session: {
      id: args.sessionId,
      expiresAt: futureSession(),
      capability: args.capability ?? "CLIENT",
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
      name: `Synthetic ${label} studio`,
      contactEmail: uniqueEmail(`${label}-contact`),
      ownerId,
    },
  });
  businessIds.add(id);
  return { id, name: `Synthetic ${label} studio` };
}

async function createCustomer(
  businessId: string,
  label: string,
  email: string,
) {
  const id = randomUUID();
  const fullName = `Synthetic ${label} customer`;
  await db.customer.create({
    data: { id, businessId, fullName, email },
  });
  customerIds.add(id);
  return { id, fullName, email };
}

async function createMeasurement(
  businessId: string,
  customerId: string,
  version: number,
  entries: Array<{ name: string; value: string }>,
  note: string | null = null,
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
  notes?: string | null;
  fabricNotes?: string | null;
  styleNotes?: string | null;
  price: string | null;
  deliveryDate: Date | null;
  measurementVersionId: string | null;
  revision?: number;
}) {
  const item = await db.clothingItem.create({
    data: {
      orderId: args.orderId,
      customerId: args.customerId,
      description: args.description,
      notes: args.notes ?? null,
      fabricNotes: args.fabricNotes ?? null,
      styleNotes: args.styleNotes ?? null,
      price: args.price === null ? null : new Prisma.Decimal(args.price),
      deliveryDate: args.deliveryDate,
      measurementVersionId: args.measurementVersionId,
      revision: args.revision ?? 0,
    },
  });
  itemIds.add(item.id);
  return item;
}

async function createAssetWithBytes(args: {
  businessId: string;
  orderId: string;
  clothingItemId: string;
  kind: "FABRIC" | "STYLE";
  label: string;
  originalWidth?: number;
  originalHeight?: number;
  previewWidth?: number;
  previewHeight?: number;
}) {
  const suffix = randomUUID();
  const originalWidth = args.originalWidth ?? 40;
  const originalHeight = args.originalHeight ?? 30;
  const previewWidth = args.previewWidth ?? 20;
  const previewHeight = args.previewHeight ?? 15;
  const originalBytes = new TextEncoder().encode(
    `synthetic-http-original-${args.label}-${suffix}`,
  );
  const previewBytes = new TextEncoder().encode(
    `synthetic-http-preview-${args.label}-${suffix}`,
  );
  const originalPublicId = `synthetic/http/${suffix}/original`;
  const previewPublicId = `synthetic/http/${suffix}/preview`;
  provider.seed({
    publicId: originalPublicId,
    bytes: originalBytes,
    format: "jpeg",
    width: originalWidth,
    height: originalHeight,
    contentType: "image/jpeg",
    version: 1,
  });
  provider.seed({
    publicId: previewPublicId,
    bytes: previewBytes,
    format: "webp",
    width: previewWidth,
    height: previewHeight,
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
      originalProviderAssetId: `synthetic-http-asset-${suffix}-original`,
      originalProviderVersion: 1,
      originalFormat: "jpeg",
      originalWidth,
      originalHeight,
      originalBytes: originalBytes.length,
      originalSha256: sha256(originalBytes),
      previewProviderPublicId: previewPublicId,
      previewProviderAssetId: `synthetic-http-asset-${suffix}-preview`,
      previewProviderVersion: 1,
      previewFormat: "webp",
      previewWidth,
      previewHeight,
      previewBytes: previewBytes.length,
      previewSha256: sha256(previewBytes),
    },
  });
  assetIds.add(asset.id);
  return {
    asset,
    original: {
      bytes: originalBytes,
      contentType: "image/jpeg",
      width: originalWidth,
      height: originalHeight,
    },
    preview: {
      bytes: previewBytes,
      contentType: "image/webp",
      width: previewWidth,
      height: previewHeight,
    },
  };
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
  await createPointer(businessId, orderId, clothingItemId, "FABRIC", fabric.asset.id);
  await createPointer(businessId, orderId, clothingItemId, "STYLE", style.asset.id);
  return { fabric, style };
}

async function createVerifiedEmail(userId: string, email: string) {
  const id = randomUUID();
  await db.verifiedEmail.create({
    data: { id, userId, email, verifiedAt: new Date() },
  });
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
  return { id, authorizedAt };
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
  return { id, userId };
}

async function createTermsAcceptance(userId: string) {
  const id = randomUUID();
  await db.clientTermsAcceptance.create({
    data: { id, userId, termsVersion: CLIENT_TERMS_VERSION, acceptedAt: new Date() },
  });
  return id;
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
  await createTermsAcceptance(args.user.id);
  const persistedSession = await createClientSession(args.user.id);
  return { verified, invitation, relationship, persistedSession };
}

const sessionByCookie = new Map<string, VerifiedSessionInput>();

function registerSession(name: string, session: VerifiedSessionInput) {
  const cookie = `agreement-test=${name}`;
  sessionByCookie.set(cookie, session);
  return cookie;
}

const dependencies = {
  session: async (headers: Headers) =>
    sessionByCookie.get(headers.get("cookie") ?? "") ?? null,
  database: () => db as never,
  storage: () => storage,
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

function submissionBody(
  expectedRevision: number,
  expectedFabricAssetId: string,
  expectedStyleAssetId: string,
  idempotencyKey = "http-submission-" + randomUUID(),
) {
  return {
    expectedRevision,
    expectedFabricAssetId,
    expectedStyleAssetId,
    idempotencyKey,
  };
}

function assertPrivateImageHeaders(response: Response, contentType: string) {
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), contentType);
  assert.equal(
    response.headers.get("cache-control"),
    "private, no-store, max-age=0",
  );
  assert.equal(response.headers.get("cdn-cache-control"), "no-store");
  assert.equal(
    response.headers.get("cross-origin-resource-policy"),
    "same-origin",
  );
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
  assert.equal(response.headers.get("referrer-policy"), "no-referrer");
  assert.match(
    response.headers.get("content-security-policy") ?? "",
    /default-src 'none'/,
  );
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
  const measurementA1Edited = await createMeasurement(
    businessA.id,
    customerA1.id,
    2,
    [{ name: "Hips", value: "77.00" }],
    "Edited draft measurement.",
  );
  const measurementA2 = await createMeasurement(
    businessA.id,
    customerA2.id,
    1,
    [{ name: "Hips", value: "90.00" }],
  );
  const measurementB1 = await createMeasurement(
    businessB.id,
    customerB1.id,
    1,
    [{ name: "Inseam", value: "80.00" }],
  );

  const orderA1 = await createOrder(businessA.id, customerA1.id);
  const orderA2 = await createOrder(businessA.id, customerA2.id);
  const orderB1 = await createOrder(businessB.id, customerB1.id);

  const itemReady = await createItem({
    orderId: orderA1.id,
    customerId: customerA1.id,
    description: "Submitted HTTP terms A1",
    notes: "Submitted general note A1.",
    fabricNotes: "Submitted fabric note A1.",
    styleNotes: "Submitted style note A1.",
    price: "1234.50",
    deliveryDate: new Date("2030-01-15T00:00:00.000Z"),
    measurementVersionId: measurementA1.id,
    revision: 3,
  });
  const itemIncomplete = await createItem({
    orderId: orderA1.id,
    customerId: customerA1.id,
    description: "",
    price: null,
    deliveryDate: null,
    measurementVersionId: measurementA1.id,
    revision: 0,
  });
  const itemA2 = await createItem({
    orderId: orderA2.id,
    customerId: customerA2.id,
    description: "Submitted HTTP terms A2",
    notes: "Submitted general note A2.",
    fabricNotes: "Submitted fabric note A2.",
    styleNotes: "Submitted style note A2.",
    price: "200.00",
    deliveryDate: new Date("2030-02-01T00:00:00.000Z"),
    measurementVersionId: measurementA2.id,
    revision: 0,
  });
  const itemB1 = await createItem({
    orderId: orderB1.id,
    customerId: customerB1.id,
    description: "Submitted HTTP terms B1",
    notes: "Submitted general note B1.",
    fabricNotes: "Submitted fabric note B1.",
    styleNotes: "Submitted style note B1.",
    price: "350.75",
    deliveryDate: new Date("2030-04-01T00:00:00.000Z"),
    measurementVersionId: measurementB1.id,
    revision: 0,
  });

  const readyPictures = await givePictures(
    businessA.id,
    orderA1.id,
    itemReady.id,
    "a1",
  );
  const replacementFabric = await createAssetWithBytes({
    businessId: businessA.id,
    orderId: orderA1.id,
    clothingItemId: itemReady.id,
    kind: "FABRIC",
    label: "a1-replacement-fabric",
    originalWidth: 55,
    originalHeight: 45,
    previewWidth: 25,
    previewHeight: 18,
  });
  const replacementStyle = await createAssetWithBytes({
    businessId: businessA.id,
    orderId: orderA1.id,
    clothingItemId: itemReady.id,
    kind: "STYLE",
    label: "a1-replacement-style",
    originalWidth: 55,
    originalHeight: 45,
    previewWidth: 25,
    previewHeight: 18,
  });
  const a2Pictures = await givePictures(
    businessA.id,
    orderA2.id,
    itemA2.id,
    "a2",
  );
  const b1Pictures = await givePictures(
    businessB.id,
    orderB1.id,
    itemB1.id,
    "b1",
  );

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
  const clientA1Session = clientSession({
    userId: clientA1.id,
    sessionId: accessA1.persistedSession.id,
  });
  const clientA2Session = clientSession({
    userId: clientA2.id,
    sessionId: accessA2.persistedSession.id,
  });
  const clientB1Session = clientSession({
    userId: clientB1.id,
    sessionId: accessB1.persistedSession.id,
  });
  const clientA1Cookie = registerSession("client-a1", clientA1Session);
  const clientA2Cookie = registerSession("client-a2", clientA2Session);
  const clientB1Cookie = registerSession("client-b1", clientB1Session);

  const itemBasePath =
    "/api/orders/" + orderA1.id + "/items/" + itemReady.id;

  stage = "tailor readiness and incomplete rejection";
  const readinessResponse = await handleItemAgreementReadinessRequest(
    getRequest(itemBasePath + "/agreement/readiness", tailorACookie),
    dependencies,
    orderA1.id,
    itemReady.id,
  );
  assert.equal(readinessResponse.status, 200);
  assert.equal(readinessResponse.headers.get("cache-control"), "no-store");
  const readinessBody = (await readinessResponse.json()) as {
    readiness: {
      revision: number;
      ready: boolean;
      fabricAssetId: string;
      styleAssetId: string;
      requirements: Record<string, string>;
    };
  };
  assert.equal(readinessBody.readiness.revision, 3);
  assert.equal(readinessBody.readiness.ready, true);
  assert.equal(readinessBody.readiness.fabricAssetId, readyPictures.fabric.asset.id);
  assert.equal(readinessBody.readiness.styleAssetId, readyPictures.style.asset.id);
  assert.deepEqual(readinessBody.readiness.requirements, {
    description: "SATISFIED",
    measurementVersion: "SATISFIED",
    fabricImage: "SATISFIED",
    styleImage: "SATISFIED",
    price: "SATISFIED",
    deliveryDate: "SATISFIED",
  });

  const incompleteReadiness = await handleItemAgreementReadinessRequest(
    getRequest(
      "/api/orders/" +
        orderA1.id +
        "/items/" +
        itemIncomplete.id +
        "/agreement/readiness",
      tailorACookie,
    ),
    dependencies,
    orderA1.id,
    itemIncomplete.id,
  );
  assert.equal(incompleteReadiness.status, 200);
  const incompleteBody = (await incompleteReadiness.json()) as {
    readiness: {
      ready: boolean;
      requirements: Record<string, string>;
    };
  };
  assert.equal(incompleteBody.readiness.ready, false);
  assert.equal(incompleteBody.readiness.requirements.description, "INVALID");
  assert.equal(incompleteBody.readiness.requirements.measurementVersion, "SATISFIED");
  assert.equal(incompleteBody.readiness.requirements.fabricImage, "MISSING");
  assert.equal(incompleteBody.readiness.requirements.styleImage, "MISSING");
  assert.equal(incompleteBody.readiness.requirements.price, "MISSING");
  assert.equal(incompleteBody.readiness.requirements.deliveryDate, "MISSING");

  const incompleteSubmit = await handleItemAgreementsRequest(
    postRequest(
      "/api/orders/" +
        orderA1.id +
        "/items/" +
        itemIncomplete.id +
        "/agreements",
      JSON.stringify(
        submissionBody(
          itemIncomplete.revision,
          "missing-fabric",
          "missing-style",
        ),
      ),
      tailorACookie,
    ),
    dependencies,
    orderA1.id,
    itemIncomplete.id,
  );
  assert.equal(incompleteSubmit.status, 409);
  assert.equal(incompleteSubmit.headers.get("cache-control"), "no-store");
  assert.match((await incompleteSubmit.json()).error, /pictures changed|not both ready/);
  assert.equal(
    await db.agreementVersion.count({ where: { clothingItemId: itemIncomplete.id } }),
    0,
  );

  stage = "tailor HTTP request and conflict boundaries";
  let sessionsBeforeRequest = 0;
  const countingDependencies = {
    ...dependencies,
    session: async (headers: Headers) => {
      sessionsBeforeRequest += 1;
      return dependencies.session(headers);
    },
  };
  const crossOrigin = await handleItemAgreementsRequest(
    postRequest(
      itemBasePath + "/agreements",
      JSON.stringify(
        submissionBody(
          itemReady.revision,
          readyPictures.fabric.asset.id,
          readyPictures.style.asset.id,
        ),
      ),
      tailorACookie,
      { origin: "https://evil.example" },
    ),
    countingDependencies,
    orderA1.id,
    itemReady.id,
  );
  assert.equal(crossOrigin.status, 403);
  assert.deepEqual(await crossOrigin.json(), {
    error: "Request origin is not permitted.",
  });
  assert.equal(sessionsBeforeRequest, 0);

  const malformed = await handleItemAgreementsRequest(
    postRequest(itemBasePath + "/agreements", "{not-json", tailorACookie),
    dependencies,
    orderA1.id,
    itemReady.id,
  );
  assert.equal(malformed.status, 400);
  assert.deepEqual(await malformed.json(), {
    error: "Send a valid JSON agreement request.",
  });

  const extraField = await handleItemAgreementsRequest(
    postRequest(
      itemBasePath + "/agreements",
      JSON.stringify({
        ...submissionBody(
          itemReady.revision,
          readyPictures.fabric.asset.id,
          readyPictures.style.asset.id,
        ),
        description: "Unreviewed replacement terms",
      }),
      tailorACookie,
    ),
    dependencies,
    orderA1.id,
    itemReady.id,
  );
  assert.equal(extraField.status, 400);
  assert.equal(
    await db.agreementVersion.count({ where: { clothingItemId: itemReady.id } }),
    0,
  );

  const queryRejected = await handleItemAgreementsRequest(
    getRequest(itemBasePath + "/agreements?state=DRAFT", tailorACookie),
    dependencies,
    orderA1.id,
    itemReady.id,
  );
  assert.equal(queryRejected.status, 400);
  assert.deepEqual(await queryRejected.json(), {
    error: "Unexpected query parameters.",
  });

  const unauthenticated = await handleItemAgreementsRequest(
    getRequest(itemBasePath + "/agreements"),
    dependencies,
    orderA1.id,
    itemReady.id,
  );
  assert.equal(unauthenticated.status, 401);
  assert.deepEqual(await unauthenticated.json(), {
    error: "Sign in to continue.",
  });

  const clientOnTailorEndpoint = await handleItemAgreementsRequest(
    getRequest(itemBasePath + "/agreements", clientA1Cookie),
    dependencies,
    orderA1.id,
    itemReady.id,
  );
  assert.equal(clientOnTailorEndpoint.status, 403);
  assert.deepEqual(await clientOnTailorEndpoint.json(), {
    error: "Tailor access required.",
  });

  const wrongMethod = await handleItemAgreementReadinessRequest(
    postRequest(
      itemBasePath + "/agreement/readiness",
      JSON.stringify({}),
      tailorACookie,
    ),
    dependencies,
    orderA1.id,
    itemReady.id,
  );
  assert.equal(wrongMethod.status, 405);
  assert.equal(wrongMethod.headers.get("cache-control"), "no-store");

  const foreignTailor = await handleItemAgreementReadinessRequest(
    getRequest(itemBasePath + "/agreement/readiness", tailorBCookie),
    dependencies,
    orderA1.id,
    itemReady.id,
  );
  assert.equal(foreignTailor.status, 404);
  assert.deepEqual(await foreignTailor.json(), { error: "Order not found." });

  const staleRevision = await handleItemAgreementsRequest(
    postRequest(
      itemBasePath + "/agreements",
      JSON.stringify(
        submissionBody(
          itemReady.revision - 1,
          readyPictures.fabric.asset.id,
          readyPictures.style.asset.id,
        ),
      ),
      tailorACookie,
    ),
    dependencies,
    orderA1.id,
    itemReady.id,
  );
  assert.equal(staleRevision.status, 409);
  assert.deepEqual(await staleRevision.json(), {
    error:
      "This clothing item changed while you were preparing the agreement. Reload and try again.",
  });

  const stalePicture = await handleItemAgreementsRequest(
    postRequest(
      itemBasePath + "/agreements",
      JSON.stringify(
        submissionBody(
          itemReady.revision,
          replacementFabric.asset.id,
          readyPictures.style.asset.id,
        ),
      ),
      tailorACookie,
    ),
    dependencies,
    orderA1.id,
    itemReady.id,
  );
  assert.equal(stalePicture.status, 409);
  assert.deepEqual(await stalePicture.json(), {
    error:
      "The clothing item pictures changed or are not both ready for submission. Reload the clothing item and try again.",
  });
  assert.equal(
    await db.agreementVersion.count({ where: { clothingItemId: itemReady.id } }),
    0,
  );

  stage = "tailor full submission, idempotent retry and immutable history";
  const submissionKey = "http-ready-submission-key-1234";
  const originalRequest = submissionBody(
    itemReady.revision,
    readyPictures.fabric.asset.id,
    readyPictures.style.asset.id,
    submissionKey,
  );
  const submittedResponse = await handleItemAgreementsRequest(
    postRequest(itemBasePath + "/agreements", JSON.stringify(originalRequest), tailorACookie),
    dependencies,
    orderA1.id,
    itemReady.id,
  );
  assert.equal(submittedResponse.status, 201);
  assert.equal(submittedResponse.headers.get("cache-control"), "no-store");
  const submittedBody = (await submittedResponse.json()) as {
    agreement: AgreementVersionProfile;
  };
  const originalProfile = submittedBody.agreement;
  assertProfileAllowlist(originalProfile);
  assert.equal(originalProfile.orderId, orderA1.id);
  assert.equal(originalProfile.clothingItemId, itemReady.id);
  assert.equal(originalProfile.version, 1);
  assert.equal(originalProfile.state, "SUBMITTED");
  assert.equal(originalProfile.description, "Submitted HTTP terms A1");
  assert.equal(originalProfile.notes, "Submitted general note A1.");
  assert.equal(originalProfile.fabricNotes, "Submitted fabric note A1.");
  assert.equal(originalProfile.styleNotes, "Submitted style note A1.");
  assert.equal(originalProfile.price, "1234.50");
  assert.equal(originalProfile.deliveryDate, "2030-01-15");
  assert.deepEqual(originalProfile.measurement, {
    id: measurementA1.id,
    version: 1,
    unit: "CENTIMETRES",
    note: "Historical measurement note A1.",
    recordedAt: measurementA1.recordedAt.toISOString(),
    entries: [
      { name: "Chest", value: "98.50" },
      { name: "Waist", value: "84.25" },
    ],
  });
  assert.deepEqual(Object.keys(originalProfile.images.fabric).sort(), [
    "kind",
    "original",
    "preview",
  ]);
  assert.equal(originalProfile.images.fabric.kind, "FABRIC");
  assert.equal(originalProfile.images.style.kind, "STYLE");
  const serializedSubmitted = JSON.stringify(submittedBody);
  for (const forbidden of [
    submissionKey,
    "idempotencyKey",
    "requestFingerprint",
    "sourceRevision",
    "providerEnvironment",
    "originalProviderPublicId",
    "previewProviderPublicId",
    "assetId",
    "measurementVersionId",
    "businessId",
    "customerId",
  ]) {
    assert.equal(serializedSubmitted.includes(forbidden), false, forbidden);
  }

  const storedAgreement = await db.agreementVersion.findUniqueOrThrow({
    where: { id: originalProfile.id },
  });
  assert.equal(storedAgreement.sourceRevision, 3);
  assert.equal(storedAgreement.idempotencyKey, submissionKey);
  assert.equal(
    await db.agreementVersion.count({ where: { clothingItemId: itemReady.id } }),
    1,
  );
  const storedImages = await db.agreementVersionImage.findMany({
    where: { agreementVersionId: originalProfile.id },
    orderBy: { kind: "asc" },
  });
  assert.deepEqual(
    storedImages.map((image) => ({ kind: image.kind, assetId: image.assetId })),
    [
      { kind: "FABRIC", assetId: readyPictures.fabric.asset.id },
      { kind: "STYLE", assetId: readyPictures.style.asset.id },
    ],
  );

  // Draft edits and picture replacement after submission must not change the
  // submitted version or prevent an identical retry from returning it.
  await db.clothingItem.update({
    where: { id: itemReady.id },
    data: {
      description: "Edited draft after submission",
      notes: "Edited draft notes",
      fabricNotes: "Edited draft fabric notes",
      styleNotes: "Edited draft style notes",
      price: new Prisma.Decimal("999.99"),
      deliveryDate: new Date("2031-02-01T00:00:00.000Z"),
      measurementVersionId: measurementA1Edited.id,
      revision: 4,
    },
  });
  await db.clothingItemImage.update({
    where: { clothingItemId_kind: { clothingItemId: itemReady.id, kind: "FABRIC" } },
    data: { assetId: replacementFabric.asset.id },
  });
  await db.clothingItemImage.update({
    where: { clothingItemId_kind: { clothingItemId: itemReady.id, kind: "STYLE" } },
    data: { assetId: replacementStyle.asset.id },
  });

  const retryResponse = await handleItemAgreementsRequest(
    postRequest(itemBasePath + "/agreements", JSON.stringify(originalRequest), tailorACookie),
    dependencies,
    orderA1.id,
    itemReady.id,
  );
  assert.equal(retryResponse.status, 201);
  const retryBody = (await retryResponse.json()) as {
    agreement: AgreementVersionProfile;
  };
  assert.deepEqual(retryBody.agreement, originalProfile);
  assert.equal(
    await db.agreementVersion.count({ where: { clothingItemId: itemReady.id } }),
    1,
  );

  const keyConflict = await handleItemAgreementsRequest(
    postRequest(
      itemBasePath + "/agreements",
      JSON.stringify({
        ...originalRequest,
        expectedRevision: 4,
      }),
      tailorACookie,
    ),
    dependencies,
    orderA1.id,
    itemReady.id,
  );
  assert.equal(keyConflict.status, 409);
  assert.deepEqual(await keyConflict.json(), {
    error:
      "This submission request identifier was already used for a different agreement submission.",
  });

  const duplicateSubmission = await handleItemAgreementsRequest(
    postRequest(
      itemBasePath + "/agreements",
      JSON.stringify(
        submissionBody(
          4,
          replacementFabric.asset.id,
          replacementStyle.asset.id,
        ),
      ),
      tailorACookie,
    ),
    dependencies,
    orderA1.id,
    itemReady.id,
  );
  assert.equal(duplicateSubmission.status, 409);
  assert.deepEqual(await duplicateSubmission.json(), {
    error:
      "This clothing item already has a submitted agreement awaiting a decision.",
  });

  const versionList = await handleItemAgreementsRequest(
    getRequest(itemBasePath + "/agreements", tailorACookie),
    dependencies,
    orderA1.id,
    itemReady.id,
  );
  assert.equal(versionList.status, 200);
  const versionListBody = (await versionList.json()) as {
    agreements: AgreementVersionProfile[];
  };
  assert.deepEqual(versionListBody.agreements, [originalProfile]);
  const versionDetail = await handleItemAgreementRequest(
    getRequest(itemBasePath + "/agreements/" + originalProfile.id, tailorACookie),
    dependencies,
    orderA1.id,
    itemReady.id,
    originalProfile.id,
  );
  assert.equal(versionDetail.status, 200);
  assert.deepEqual(await versionDetail.json(), { agreement: originalProfile });

  const missingVersion = await handleItemAgreementRequest(
    getRequest(itemBasePath + "/agreements/missing-version", tailorACookie),
    dependencies,
    orderA1.id,
    itemReady.id,
    "missing-version",
  );
  assert.equal(missingVersion.status, 404);
  assert.deepEqual(await missingVersion.json(), {
    error: "Agreement version not found.",
  });

  const editedDraftReadiness = await handleItemAgreementReadinessRequest(
    getRequest(itemBasePath + "/agreement/readiness", tailorACookie),
    dependencies,
    orderA1.id,
    itemReady.id,
  );
  assert.equal(editedDraftReadiness.status, 200);
  const editedReadinessBody = (await editedDraftReadiness.json()) as {
    readiness: { revision: number; ready: boolean; fabricAssetId: string; styleAssetId: string };
  };
  assert.equal(editedReadinessBody.readiness.revision, 4);
  assert.equal(editedReadinessBody.readiness.ready, true);
  assert.equal(editedReadinessBody.readiness.fabricAssetId, replacementFabric.asset.id);
  assert.equal(editedReadinessBody.readiness.styleAssetId, replacementStyle.asset.id);

  stage = "historical image delivery remains private and references the submitted assets";
  const tailorPreview = await handleItemAgreementImageRequest(
    getRequest(
      itemBasePath +
        "/agreements/" +
        originalProfile.id +
        "/images/fabric/preview",
      tailorACookie,
    ),
    dependencies,
    orderA1.id,
    itemReady.id,
    originalProfile.id,
    "fabric",
    "preview",
  );
  assertPrivateImageHeaders(tailorPreview, "image/webp");
  const tailorPreviewBytes = new Uint8Array(await tailorPreview.arrayBuffer());
  assert.equal(
    sha256(tailorPreviewBytes),
    sha256(readyPictures.fabric.preview.bytes),
  );
  assert.notEqual(
    sha256(tailorPreviewBytes),
    sha256(replacementFabric.preview.bytes),
  );

  const tailorOriginal = await handleItemAgreementImageRequest(
    getRequest(
      itemBasePath +
        "/agreements/" +
        originalProfile.id +
        "/images/style/original",
      tailorACookie,
    ),
    dependencies,
    orderA1.id,
    itemReady.id,
    originalProfile.id,
    "style",
    "original",
  );
  assertPrivateImageHeaders(tailorOriginal, "image/jpeg");
  assert.equal(
    sha256(new Uint8Array(await tailorOriginal.arrayBuffer())),
    sha256(readyPictures.style.original.bytes),
  );

  const tailorUnauthenticatedImage = await handleItemAgreementImageRequest(
    getRequest(
      itemBasePath +
        "/agreements/" +
        originalProfile.id +
        "/images/fabric/original",
    ),
    dependencies,
    orderA1.id,
    itemReady.id,
    originalProfile.id,
    "fabric",
    "original",
  );
  assert.equal(tailorUnauthenticatedImage.status, 401);
  assert.equal(tailorUnauthenticatedImage.headers.get("cache-control"), "no-store");

  const tailorForeignImage = await handleItemAgreementImageRequest(
    getRequest(
      itemBasePath +
        "/agreements/" +
        originalProfile.id +
        "/images/fabric/original",
      tailorBCookie,
    ),
    dependencies,
    orderA1.id,
    itemReady.id,
    originalProfile.id,
    "fabric",
    "original",
  );
  assert.equal(tailorForeignImage.status, 404);
  assert.deepEqual(await tailorForeignImage.json(), { error: "Order not found." });

  const invalidImageKind = await handleItemAgreementImageRequest(
    getRequest(
      itemBasePath +
        "/agreements/" +
        originalProfile.id +
        "/images/other/original",
      tailorACookie,
    ),
    dependencies,
    orderA1.id,
    itemReady.id,
    originalProfile.id,
    "other",
    "original",
  );
  assert.equal(invalidImageKind.status, 404);
  assert.deepEqual(await invalidImageKind.json(), { error: "Picture not found." });

  stage = "submitted agreements for unrelated customer and business scopes";
  const a2Submit = await handleItemAgreementsRequest(
    postRequest(
      "/api/orders/" + orderA2.id + "/items/" + itemA2.id + "/agreements",
      JSON.stringify(
        submissionBody(
          itemA2.revision,
          a2Pictures.fabric.asset.id,
          a2Pictures.style.asset.id,
        ),
      ),
      tailorACookie,
    ),
    dependencies,
    orderA2.id,
    itemA2.id,
  );
  assert.equal(a2Submit.status, 201);
  const a2Profile = ((await a2Submit.json()) as { agreement: AgreementVersionProfile })
    .agreement;
  assert.equal(a2Profile.description, "Submitted HTTP terms A2");

  const b1Submit = await handleItemAgreementsRequest(
    postRequest(
      "/api/orders/" + orderB1.id + "/items/" + itemB1.id + "/agreements",
      JSON.stringify(
        submissionBody(
          itemB1.revision,
          b1Pictures.fabric.asset.id,
          b1Pictures.style.asset.id,
        ),
      ),
      tailorBCookie,
    ),
    dependencies,
    orderB1.id,
    itemB1.id,
  );
  assert.equal(b1Submit.status, 201);
  const b1Profile = ((await b1Submit.json()) as { agreement: AgreementVersionProfile })
    .agreement;
  assert.equal(b1Profile.description, "Submitted HTTP terms B1");

  stage = "client relationship discovery and immutable agreement review";
  const clientList = await handleClientAgreementsRequest(
    getRequest(
      "/api/client/relationships/" + accessA1.relationship.id + "/agreements",
      clientA1Cookie,
    ),
    dependencies,
    accessA1.relationship.id,
  );
  assert.equal(clientList.status, 200);
  assert.equal(clientList.headers.get("cache-control"), "no-store");
  assert.equal(clientList.headers.get("referrer-policy"), "no-referrer");
  const clientListBody = (await clientList.json()) as {
    agreements: AgreementVersionProfile[];
  };
  assert.deepEqual(clientListBody.agreements, [originalProfile]);
  const serializedClientList = JSON.stringify(clientListBody);
  for (const forbidden of [
    "Edited draft after submission",
    "999.99",
    "2031-02-01",
    "Hips",
    "77.00",
    "Submitted HTTP terms A2",
    "Submitted HTTP terms B1",
    "idempotencyKey",
    "requestFingerprint",
    "sourceRevision",
    "providerEnvironment",
    "originalProviderPublicId",
    "previewProviderPublicId",
    "assetId",
  ]) {
    assert.equal(serializedClientList.includes(forbidden), false, forbidden);
  }

  const clientDetail = await handleClientAgreementRequest(
    getRequest(
      "/api/client/relationships/" +
        accessA1.relationship.id +
        "/agreements/" +
        originalProfile.id,
      clientA1Cookie,
    ),
    dependencies,
    accessA1.relationship.id,
    originalProfile.id,
  );
  assert.equal(clientDetail.status, 200);
  assert.equal(clientDetail.headers.get("referrer-policy"), "no-referrer");
  assert.deepEqual(await clientDetail.json(), { agreement: originalProfile });

  const clientA2List = await handleClientAgreementsRequest(
    getRequest(
      "/api/client/relationships/" + accessA2.relationship.id + "/agreements",
      clientA2Cookie,
    ),
    dependencies,
    accessA2.relationship.id,
  );
  assert.equal(clientA2List.status, 200);
  assert.deepEqual(await clientA2List.json(), { agreements: [a2Profile] });

  const clientB1List = await handleClientAgreementsRequest(
    getRequest(
      "/api/client/relationships/" + accessB1.relationship.id + "/agreements",
      clientB1Cookie,
    ),
    dependencies,
    accessB1.relationship.id,
  );
  assert.equal(clientB1List.status, 200);
  assert.deepEqual(await clientB1List.json(), { agreements: [b1Profile] });

  const foreignRelationship = await handleClientAgreementsRequest(
    getRequest(
      "/api/client/relationships/" + accessB1.relationship.id + "/agreements",
      clientA1Cookie,
    ),
    dependencies,
    accessB1.relationship.id,
  );
  assert.equal(foreignRelationship.status, 404);
  assert.deepEqual(await foreignRelationship.json(), {
    error: "Relationship not found.",
  });

  const foreignCustomerAgreement = await handleClientAgreementRequest(
    getRequest(
      "/api/client/relationships/" +
        accessA1.relationship.id +
        "/agreements/" +
        a2Profile.id,
      clientA1Cookie,
    ),
    dependencies,
    accessA1.relationship.id,
    a2Profile.id,
  );
  assert.equal(foreignCustomerAgreement.status, 404);
  assert.deepEqual(await foreignCustomerAgreement.json(), {
    error: "Agreement version not found.",
  });

  const foreignBusinessAgreement = await handleClientAgreementRequest(
    getRequest(
      "/api/client/relationships/" +
        accessA1.relationship.id +
        "/agreements/" +
        b1Profile.id,
      clientA1Cookie,
    ),
    dependencies,
    accessA1.relationship.id,
    b1Profile.id,
  );
  assert.equal(foreignBusinessAgreement.status, 404);
  assert.deepEqual(await foreignBusinessAgreement.json(), {
    error: "Agreement version not found.",
  });

  const clientQueryRejected = await handleClientAgreementsRequest(
    getRequest(
      "/api/client/relationships/" +
        accessA1.relationship.id +
        "/agreements?includeDrafts=true",
      clientA1Cookie,
    ),
    dependencies,
    accessA1.relationship.id,
  );
  assert.equal(clientQueryRejected.status, 400);
  assert.equal(clientQueryRejected.headers.get("referrer-policy"), "no-referrer");
  assert.deepEqual(await clientQueryRejected.json(), {
    error: "Unexpected query parameters.",
  });

  const clientWrongMethod = await handleClientAgreementRequest(
    postRequest(
      "/api/client/relationships/" +
        accessA1.relationship.id +
        "/agreements/" +
        originalProfile.id,
      JSON.stringify({}),
      clientA1Cookie,
    ),
    dependencies,
    accessA1.relationship.id,
    originalProfile.id,
  );
  assert.equal(clientWrongMethod.status, 405);
  assert.equal(clientWrongMethod.headers.get("cache-control"), "no-store");
  assert.equal(clientWrongMethod.headers.get("referrer-policy"), "no-referrer");

  const tailorOnClientEndpoint = await handleClientAgreementsRequest(
    getRequest(
      "/api/client/relationships/" + accessA1.relationship.id + "/agreements",
      tailorACookie,
    ),
    dependencies,
    accessA1.relationship.id,
  );
  assert.equal(tailorOnClientEndpoint.status, 403);
  assert.deepEqual(await tailorOnClientEndpoint.json(), {
    error: "Client access required.",
  });

  const clientUnauthenticated = await handleClientAgreementRequest(
    getRequest(
      "/api/client/relationships/" +
        accessA1.relationship.id +
        "/agreements/" +
        originalProfile.id,
    ),
    dependencies,
    accessA1.relationship.id,
    originalProfile.id,
  );
  assert.equal(clientUnauthenticated.status, 401);
  assert.deepEqual(await clientUnauthenticated.json(), {
    error: "Sign in to continue.",
  });

  stage = "client private historical pictures and authorization revalidation";
  const clientImage = await handleClientAgreementImageRequest(
    getRequest(
      "/api/client/relationships/" +
        accessA1.relationship.id +
        "/agreements/" +
        originalProfile.id +
        "/images/fabric/original",
      clientA1Cookie,
    ),
    dependencies,
    accessA1.relationship.id,
    originalProfile.id,
    "fabric",
    "original",
  );
  assertPrivateImageHeaders(clientImage, "image/jpeg");
  assert.equal(
    sha256(new Uint8Array(await clientImage.arrayBuffer())),
    sha256(readyPictures.fabric.original.bytes),
  );

  const clientPreview = await handleClientAgreementImageRequest(
    getRequest(
      "/api/client/relationships/" +
        accessA1.relationship.id +
        "/agreements/" +
        originalProfile.id +
        "/images/style/preview",
      clientA1Cookie,
    ),
    dependencies,
    accessA1.relationship.id,
    originalProfile.id,
    "style",
    "preview",
  );
  assertPrivateImageHeaders(clientPreview, "image/webp");
  assert.equal(
    sha256(new Uint8Array(await clientPreview.arrayBuffer())),
    sha256(readyPictures.style.preview.bytes),
  );

  const clientForeignAgreementImage = await handleClientAgreementImageRequest(
    getRequest(
      "/api/client/relationships/" +
        accessA1.relationship.id +
        "/agreements/" +
        b1Profile.id +
        "/images/fabric/original",
      clientA1Cookie,
    ),
    dependencies,
    accessA1.relationship.id,
    b1Profile.id,
    "fabric",
    "original",
  );
  assert.equal(clientForeignAgreementImage.status, 404);
  assert.deepEqual(await clientForeignAgreementImage.json(), {
    error: "Picture not found.",
  });

  const clientForeignRelationshipImage = await handleClientAgreementImageRequest(
    getRequest(
      "/api/client/relationships/" +
        accessB1.relationship.id +
        "/agreements/" +
        b1Profile.id +
        "/images/fabric/original",
      clientA1Cookie,
    ),
    dependencies,
    accessB1.relationship.id,
    b1Profile.id,
    "fabric",
    "original",
  );
  assert.equal(clientForeignRelationshipImage.status, 404);
  assert.deepEqual(await clientForeignRelationshipImage.json(), {
    error: "Relationship not found.",
  });

  const clientUnauthenticatedImage = await handleClientAgreementImageRequest(
    getRequest(
      "/api/client/relationships/" +
        accessA1.relationship.id +
        "/agreements/" +
        originalProfile.id +
        "/images/fabric/original",
    ),
    dependencies,
    accessA1.relationship.id,
    originalProfile.id,
    "fabric",
    "original",
  );
  assert.equal(clientUnauthenticatedImage.status, 401);
  assert.equal(clientUnauthenticatedImage.headers.get("referrer-policy"), "no-referrer");

  // Current Terms are rechecked on every protected request.
  await db.clientTermsAcceptance.deleteMany({ where: { userId: clientA1.id } });
  const termsRemoved = await handleClientAgreementRequest(
    getRequest(
      "/api/client/relationships/" +
        accessA1.relationship.id +
        "/agreements/" +
        originalProfile.id,
      clientA1Cookie,
    ),
    dependencies,
    accessA1.relationship.id,
    originalProfile.id,
  );
  assert.equal(termsRemoved.status, 403);
  assert.equal(termsRemoved.headers.get("referrer-policy"), "no-referrer");
  assert.deepEqual(await termsRemoved.json(), {
    error: "Accept the current client terms to continue.",
  });
  const termsRemovedImage = await handleClientAgreementImageRequest(
    getRequest(
      "/api/client/relationships/" +
        accessA1.relationship.id +
        "/agreements/" +
        originalProfile.id +
        "/images/fabric/original",
      clientA1Cookie,
    ),
    dependencies,
    accessA1.relationship.id,
    originalProfile.id,
    "fabric",
    "original",
  );
  assert.equal(termsRemovedImage.status, 403);
  assert.deepEqual(await termsRemovedImage.json(), {
    error: "Accept the current client terms to continue.",
  });
  await createTermsAcceptance(clientA1.id);

  // Expired persisted sessions are refused even when the request carries a
  // previously verified session input.
  await db.session.update({
    where: { id: accessA1.persistedSession.id },
    data: { expiresAt: addMs(new Date(), -60_000) },
  });
  const expiredSession = await handleClientAgreementsRequest(
    getRequest(
      "/api/client/relationships/" + accessA1.relationship.id + "/agreements",
      clientA1Cookie,
    ),
    dependencies,
    accessA1.relationship.id,
  );
  assert.equal(expiredSession.status, 401);
  assert.deepEqual(await expiredSession.json(), {
    error: "Sign in to continue.",
  });
  await db.session.update({
    where: { id: accessA1.persistedSession.id },
    data: { expiresAt: futureSession() },
  });

  // Revocation immediately removes list, detail and historical image access.
  await db.clientRelationship.update({
    where: { id: accessA1.relationship.id },
    data: { state: "REVOKED", revokedAt: new Date() },
  });
  const revokedList = await handleClientAgreementsRequest(
    getRequest(
      "/api/client/relationships/" + accessA1.relationship.id + "/agreements",
      clientA1Cookie,
    ),
    dependencies,
    accessA1.relationship.id,
  );
  assert.equal(revokedList.status, 404);
  assert.equal(revokedList.headers.get("referrer-policy"), "no-referrer");
  assert.deepEqual(await revokedList.json(), {
    error: "Relationship not found.",
  });
  const revokedDetail = await handleClientAgreementRequest(
    getRequest(
      "/api/client/relationships/" +
        accessA1.relationship.id +
        "/agreements/" +
        originalProfile.id,
      clientA1Cookie,
    ),
    dependencies,
    accessA1.relationship.id,
    originalProfile.id,
  );
  assert.equal(revokedDetail.status, 404);
  assert.deepEqual(await revokedDetail.json(), {
    error: "Relationship not found.",
  });
  const revokedImage = await handleClientAgreementImageRequest(
    getRequest(
      "/api/client/relationships/" +
        accessA1.relationship.id +
        "/agreements/" +
        originalProfile.id +
        "/images/fabric/original",
      clientA1Cookie,
    ),
    dependencies,
    accessA1.relationship.id,
    originalProfile.id,
    "fabric",
    "original",
  );
  assert.equal(revokedImage.status, 404);
  assert.equal(revokedImage.headers.get("referrer-policy"), "no-referrer");
  assert.deepEqual(await revokedImage.json(), {
    error: "Relationship not found.",
  });

  // The other relationships remain unaffected by A1's revocation.
  const stillActiveA2 = await handleClientAgreementsRequest(
    getRequest(
      "/api/client/relationships/" + accessA2.relationship.id + "/agreements",
      clientA2Cookie,
    ),
    dependencies,
    accessA2.relationship.id,
  );
  assert.equal(stillActiveA2.status, 200);
  assert.deepEqual(await stillActiveA2.json(), { agreements: [a2Profile] });
} catch (error) {
  failed = true;
  const detail =
    error instanceof SanitizedTestFailure
      ? error.message
      : error instanceof AssertionError
        ? `stage="${stage}" testCase="${testCase}" assertion="${error.message.split(/\n+Caught error:/)[0]}"`
        : `stage="${stage}" testCase="${testCase}" error="${error instanceof Error ? error.name : "UnknownError"}"`;
  console.error("Agreement HTTP integration check failed: " + detail);
} finally {
  try {
    const itemIdList = [...itemIds];
    const storedAgreements = itemIdList.length
      ? await db.agreementVersion.findMany({
          where: { clothingItemId: { in: itemIdList } },
          select: { id: true },
        })
      : [];
    const agreementIds = storedAgreements.map((row) => row.id);
    if (agreementIds.length) {
      await db.agreementVersionImage.deleteMany({
        where: { agreementVersionId: { in: agreementIds } },
      });
      await db.agreementVersion.deleteMany({
        where: { id: { in: agreementIds } },
      });
    }
    await db.clothingItemImage.deleteMany({
      where: { id: { in: [...pointerIds] } },
    });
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
      "Agreement HTTP fixture cleanup failed; review this test's synthetic fixtures.",
    );
  }
  await db.$disconnect();
}

if (failed) process.exitCode = 1;
else
  console.log(
    "Guarded agreement HTTP integration passed: tailor readiness, incomplete rejection, same-origin/strict-JSON/query/method guards, stale revision and picture conflicts, full submission and allowlisted response, idempotent retry after draft edits and picture replacement, duplicate submission refusal, immutable tailor and client history, relationship-scoped discovery, cross-business/customer/relationship denial, persisted session/Terms/revocation revalidation, private historical image delivery, and preserved isolation between unrelated relationships. Only synthetic fixtures were used.",
  );
