import assert, { AssertionError } from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import {
  approvedAuthTarget,
  openApprovedAuthDatabase,
  type ApprovedAuthDatabase,
} from "../helpers/approved-auth-database.ts";
import type { VerifiedSessionInput } from "../../src/modules/auth/identity.ts";
import type { AgreementVersionProfile } from "../../src/modules/agreement/types.ts";
import type { ImageProvider, ProviderDownload } from "../../src/modules/image/provider-types.ts";
import type { ImageStorage } from "../../src/modules/image/service.ts";

const target = (() => {
  try {
    return approvedAuthTarget(process.argv.slice(2));
  } catch {
    console.error(
      "Agreement retrieval database tests refused. Supply --allow-write --database APPROVED_NAME_test for the isolated local test database.",
    );
    process.exit(1);
  }
})();
const db: ApprovedAuthDatabase = await openApprovedAuthDatabase(target).catch(() => {
  console.error("Agreement retrieval test database identity or isolation could not be verified.");
  process.exit(1);
});

// Load the generated client and application services only after the guard accepts the target.
const { Prisma } = await import("../../src/generated/prisma/client.ts");
const {
  getClientAgreementVersion,
  getItemAgreementVersion,
  listClientAgreementVersions,
  listItemAgreementVersions,
  readClientAgreementImage,
  readItemAgreementImage,
  submitAgreementVersion,
} = await import("../../src/modules/agreement/service.ts");
const { readItemImage } = await import("../../src/modules/image/service.ts");
const { FakeImageProvider } = await import("../../src/modules/image/fake-provider.ts");
const { RequestError } = await import("../../src/lib/request.ts");
const { CLIENT_TERMS_VERSION } = await import("../../src/modules/client-auth/terms.ts");

const SESSION_LIFETIME_MS = 7 * 24 * 60 * 60 * 1000;
const INVITATION_LIFETIME_MS = 72 * 60 * 60 * 1000;
const addMs = (date: Date, delta: number) => new Date(date.getTime() + delta);
const hex64 = () => (randomUUID() + randomUUID()).replaceAll("-", "");
const sha256 = (bytes: Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex");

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
let testCase = "fixture setup";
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
  return `retrieval-${label}-${randomUUID()}@example.invalid`.toLowerCase();
}

const futureSession = () => new Date(Date.now() + 60_000);

function tailorSession(
  id: string,
  capability: "TAILOR" | "CLIENT" | "NONE" = "TAILOR",
  verified = true,
): VerifiedSessionInput {
  return {
    user: { id, emailVerified: verified },
    session: { expiresAt: futureSession(), capability },
  };
}

function clientSession(args: {
  userId: string;
  sessionId: string;
  expiresAt?: Date;
  capability?: "CLIENT" | "TAILOR" | "NONE";
  verified?: boolean;
}): VerifiedSessionInput {
  return {
    user: { id: args.userId, emailVerified: args.verified ?? true },
    session: {
      id: args.sessionId,
      expiresAt: args.expiresAt ?? futureSession(),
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
      name: `Synthetic retrieval studio ${label}`,
      contactEmail: uniqueEmail(`${label}-contact`),
      ownerId,
    },
  });
  businessIds.add(id);
  return { id, name: `Synthetic retrieval studio ${label}` };
}

async function createCustomer(businessId: string, label: string, email: string | null) {
  const id = randomUUID();
  await db.customer.create({
    data: {
      id,
      businessId,
      fullName: `Synthetic retrieval customer ${label}`,
      email,
    },
  });
  customerIds.add(id);
  return { id, businessId, fullName: `Synthetic retrieval customer ${label}`, email };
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
  const order = await db.order.create({
    data: { businessId, customerId },
  });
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
  price: string;
  deliveryDate: Date;
  measurementVersionId: string;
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
      price: new Prisma.Decimal(args.price),
      deliveryDate: args.deliveryDate,
      measurementVersionId: args.measurementVersionId,
      revision: args.revision ?? 0,
    },
  });
  itemIds.add(item.id);
  return item;
}

const providerEnvironment = "fake:retrieval-integration-" + randomUUID();
const provider = new FakeImageProvider(providerEnvironment);
let downloadCalls = 0;
const countingProvider: ImageProvider = {
  environment: providerEnvironment,
  upload: (input) => provider.upload(input),
  inspect: (publicId) => provider.inspect(publicId),
  download: (input) => {
    downloadCalls += 1;
    return provider.download(input);
  },
};
const storage: ImageStorage = { provider: countingProvider, environment: "test" };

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
    `synthetic-original-${args.label}-${suffix}`,
  );
  const previewBytes = new TextEncoder().encode(
    `synthetic-preview-${args.label}-${suffix}`,
  );
  const originalPublicId = `synthetic/retrieval/${suffix}/original`;
  const previewPublicId = `synthetic/retrieval/${suffix}/preview`;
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
      originalProviderAssetId: `synthetic-provider-asset-${suffix}-original`,
      originalProviderVersion: 1,
      originalFormat: "jpeg",
      originalWidth,
      originalHeight,
      originalBytes: originalBytes.length,
      originalSha256: sha256(originalBytes),
      previewProviderPublicId: previewPublicId,
      previewProviderAssetId: `synthetic-provider-asset-${suffix}-preview`,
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
      publicId: originalPublicId,
      bytes: originalBytes,
      contentType: "image/jpeg",
      width: originalWidth,
      height: originalHeight,
    },
    preview: {
      publicId: previewPublicId,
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

async function submit(
  tailorUserId: string,
  orderId: string,
  item: { id: string; revision: number },
  pictures: Awaited<ReturnType<typeof givePictures>>,
) {
  return submitAgreementVersion(db, tailorSession(tailorUserId), orderId, item.id, {
    expectedRevision: item.revision,
    expectedFabricAssetId: pictures.fabric.asset.id,
    expectedStyleAssetId: pictures.style.asset.id,
    idempotencyKey: "retrieval-" + randomUUID(),
  });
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
  return {
    id,
    businessId: args.businessId,
    customerId: args.customerId,
    email: args.email,
  };
}

async function createRelationship(args: {
  businessId: string;
  customerId: string;
  userId: string;
  invitationId: string;
  verifiedEmailId: string;
  email: string;
  state: "ACTIVE" | "REVOKED";
}) {
  const id = randomUUID();
  const createdAt = addMs(new Date(), -30_000);
  const authorizedAt = addMs(createdAt, 5_000);
  const revokedAt = args.state === "REVOKED" ? addMs(authorizedAt, 5_000) : null;
  await db.clientRelationship.create({
    data: {
      id,
      businessId: args.businessId,
      customerId: args.customerId,
      userId: args.userId,
      invitationId: args.invitationId,
      verifiedEmailId: args.verifiedEmailId,
      email: args.email,
      state: args.state,
      authorizedAt,
      revokedAt,
      createdAt,
      updatedAt: revokedAt ?? authorizedAt,
    },
  });
  relationshipIds.add(id);
  return { id, authorizedAt, state: args.state };
}

async function createTermsAcceptance(userId: string, termsVersion: string) {
  const id = randomUUID();
  await db.clientTermsAcceptance.create({
    data: { id, userId, termsVersion, acceptedAt: new Date() },
  });
  return { id, userId, termsVersion };
}

async function createSession(
  userId: string,
  capability: "CLIENT" | "NONE" | "TAILOR" = "CLIENT",
  expiresAt = addMs(new Date(), SESSION_LIFETIME_MS),
) {
  const id = randomUUID();
  const token = hex64();
  const now = new Date();
  await db.session.create({
    data: {
      id,
      token,
      userId,
      expiresAt,
      createdAt: now,
      updatedAt: now,
      capability,
    },
  });
  sessionIds.add(id);
  return { id, token, userId, expiresAt, capability };
}

async function provisionClient(args: {
  user: { id: string; email: string };
  businessId: string;
  customerId: string;
  termsVersion?: string | null;
  relationshipState?: "ACTIVE" | "REVOKED";
  sessionCapability?: "CLIENT" | "NONE";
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
    state: args.relationshipState ?? "ACTIVE",
  });
  if (args.termsVersion !== null) {
    await createTermsAcceptance(args.user.id, args.termsVersion ?? CLIENT_TERMS_VERSION);
  }
  const persistedSession = await createSession(
    args.user.id,
    args.sessionCapability ?? "CLIENT",
  );
  return { verified, invitation, relationship, persistedSession };
}

function sessionForClient(
  user: { id: string },
  access: Awaited<ReturnType<typeof provisionClient>>,
  overrides: Partial<Parameters<typeof clientSession>[0]> = {},
) {
  return clientSession({
    userId: user.id,
    sessionId: access.persistedSession.id,
    expiresAt: access.persistedSession.expiresAt,
    ...overrides,
  });
}

function assertAgreementProfileAllowlist(profile: AgreementVersionProfile) {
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
  assert.deepEqual(Object.keys(profile.measurement).sort(), [
    "entries",
    "id",
    "note",
    "recordedAt",
    "unit",
    "version",
  ]);
  assert.deepEqual(Object.keys(profile.measurement.entries[0]).sort(), ["name", "value"]);
  assert.deepEqual(Object.keys(profile.images).sort(), ["fabric", "style"]);
  for (const descriptor of [profile.images.fabric, profile.images.style]) {
    assert.deepEqual(Object.keys(descriptor).sort(), ["kind", "original", "preview"]);
    assert.deepEqual(Object.keys(descriptor.original).sort(), [
      "bytes",
      "format",
      "height",
      "width",
    ]);
    assert.deepEqual(Object.keys(descriptor.preview).sort(), [
      "bytes",
      "format",
      "height",
      "width",
    ]);
  }
}

function assertNoForbiddenAgreementData(serialized: string, forbidden: string[]) {
  for (const value of forbidden) {
    assert.equal(serialized.includes(value), false, value);
  }
}

// Returns the real database except for one AgreementVersionImage lookup, whose
// returned row is mutated after the query. This exercises service-side scope
// validation that the composite database foreign keys normally enforce.
function databaseWithTamperedAgreementImage(
  mutate: (row: {
    agreementVersionId: string;
    businessId: string;
    orderId: string;
    clothingItemId: string;
    kind: "FABRIC" | "STYLE";
    assetId: string;
    asset: {
      id: string;
      businessId: string;
      orderId: string;
      clothingItemId: string;
      kind: "FABRIC" | "STYLE";
      [key: string]: unknown;
    };
    [key: string]: unknown;
  }) => void,
): ApprovedAuthDatabase {
  return new Proxy(db, {
    get(target, property, receiver) {
      if (property === "agreementVersionImage") {
        return {
          findFirst: async (args: unknown) => {
            const row = await (
              db.agreementVersionImage.findFirst as unknown as (
                query: unknown,
              ) => Promise<Record<string, unknown> | null>
            )(args);
            if (!row) return null;
            const copy = {
              ...row,
              asset: { ...(row.asset as Record<string, unknown>) },
            };
            mutate(
              copy as unknown as Parameters<typeof mutate>[0],
            );
            return copy;
          },
        };
      }
      const value = Reflect.get(target, property, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  }) as ApprovedAuthDatabase;
}

function customDownloadProvider(
  download: (input: Parameters<ImageProvider["download"]>[0]) => Promise<ProviderDownload>,
): ImageProvider {
  return {
    environment: providerEnvironment,
    upload: (input) => provider.upload(input),
    inspect: (publicId) => provider.inspect(publicId),
    download,
  };
}

try {
  stage = "fixture creation";
  const tailorA = await createUser("tailor-a");
  const tailorB = await createUser("tailor-b");
  const tailorNoBusiness = await createUser("tailor-no-business");
  const clientA1 = await createUser("client-a1");
  const clientA2 = await createUser("client-a2");
  const clientB1 = await createUser("client-b1");
  const clientRevoked = await createUser("client-revoked");
  const clientNoTerms = await createUser("client-no-terms");
  const clientStaleTerms = await createUser("client-stale-terms");
  const clientUnverified = await createUser("client-unverified", undefined, false);
  const clientNoVerifiedEmail = await createUser("client-no-verified-email");

  const businessA = await createBusiness(tailorA.id, "A");
  const businessB = await createBusiness(tailorB.id, "B");

  const customerA1 = await createCustomer(businessA.id, "A1", clientA1.email);
  const customerA2 = await createCustomer(businessA.id, "A2", clientA2.email);
  const customerB1 = await createCustomer(businessB.id, "B1", clientB1.email);
  const customerRevoked = await createCustomer(
    businessA.id,
    "revoked",
    clientRevoked.email,
  );
  const customerNoTerms = await createCustomer(
    businessA.id,
    "no-terms",
    clientNoTerms.email,
  );
  const customerStaleTerms = await createCustomer(
    businessA.id,
    "stale-terms",
    clientStaleTerms.email,
  );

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

  const itemA1 = await createItem({
    orderId: orderA1.id,
    customerId: customerA1.id,
    description: "Submitted retrieval terms A1",
    notes: "Submitted general note A1.",
    fabricNotes: "Submitted fabric note A1.",
    styleNotes: "Submitted style note A1.",
    price: "1234.56",
    deliveryDate: new Date("2030-01-15T00:00:00.000Z"),
    measurementVersionId: measurementA1.id,
  });
  const itemA2 = await createItem({
    orderId: orderA2.id,
    customerId: customerA2.id,
    description: "Submitted retrieval terms A2",
    notes: "Submitted general note A2.",
    fabricNotes: "Submitted fabric note A2.",
    styleNotes: "Submitted style note A2.",
    price: "200.00",
    deliveryDate: new Date("2030-02-01T00:00:00.000Z"),
    measurementVersionId: measurementA2.id,
  });
  const itemB1 = await createItem({
    orderId: orderB1.id,
    customerId: customerB1.id,
    description: "Submitted retrieval terms B1",
    notes: "Submitted general note B1.",
    fabricNotes: "Submitted fabric note B1.",
    styleNotes: "Submitted style note B1.",
    price: "350.75",
    deliveryDate: new Date("2030-04-01T00:00:00.000Z"),
    measurementVersionId: measurementB1.id,
  });
  const itemCorrupt = await createItem({
    orderId: orderA1.id,
    customerId: customerA1.id,
    description: "Corrupt reference fixture terms",
    notes: "Corrupt reference notes.",
    fabricNotes: "Corrupt reference fabric notes.",
    styleNotes: "Corrupt reference style notes.",
    price: "150.00",
    deliveryDate: new Date("2030-03-03T00:00:00.000Z"),
    measurementVersionId: measurementA1.id,
  });

  const a1Pictures = await givePictures(businessA.id, orderA1.id, itemA1.id, "a1");
  const a2Pictures = await givePictures(businessA.id, orderA2.id, itemA2.id, "a2");
  const b1Pictures = await givePictures(businessB.id, orderB1.id, itemB1.id, "b1");
  const corruptPictures = await givePictures(
    businessA.id,
    orderA1.id,
    itemCorrupt.id,
    "corrupt",
  );

  const submittedA1 = await submit(tailorA.id, orderA1.id, itemA1, a1Pictures);
  const submittedA2 = await submit(tailorA.id, orderA2.id, itemA2, a2Pictures);
  const submittedB1 = await submit(tailorB.id, orderB1.id, itemB1, b1Pictures);
  const submittedCorrupt = await submit(
    tailorA.id,
    orderA1.id,
    itemCorrupt,
    corruptPictures,
  );

  stage = "historical snapshot after draft edits and picture replacement";
  const a1ReplacementFabric = await createAssetWithBytes({
    businessId: businessA.id,
    orderId: orderA1.id,
    clothingItemId: itemA1.id,
    kind: "FABRIC",
    label: "a1-replacement-fabric",
    originalWidth: 55,
    originalHeight: 45,
    previewWidth: 25,
    previewHeight: 18,
  });
  const a1ReplacementStyle = await createAssetWithBytes({
    businessId: businessA.id,
    orderId: orderA1.id,
    clothingItemId: itemA1.id,
    kind: "STYLE",
    label: "a1-replacement-style",
    originalWidth: 55,
    originalHeight: 45,
    previewWidth: 25,
    previewHeight: 18,
  });
  await db.clothingItem.update({
    where: { id: itemA1.id },
    data: {
      description: "Edited draft after submission",
      notes: "Edited draft notes",
      fabricNotes: "Edited draft fabric notes",
      styleNotes: "Edited draft style notes",
      price: new Prisma.Decimal("999.99"),
      deliveryDate: new Date("2031-02-01T00:00:00.000Z"),
      measurementVersionId: measurementA1Edited.id,
      revision: { increment: 1 },
    },
  });
  await db.clothingItemImage.update({
    where: { clothingItemId_kind: { clothingItemId: itemA1.id, kind: "FABRIC" } },
    data: { assetId: a1ReplacementFabric.asset.id },
  });
  await db.clothingItemImage.update({
    where: { clothingItemId_kind: { clothingItemId: itemA1.id, kind: "STYLE" } },
    data: { assetId: a1ReplacementStyle.asset.id },
  });

  const corruptImages = await db.agreementVersionImage.findMany({
    where: { agreementVersionId: submittedCorrupt.id },
    orderBy: { kind: "asc" },
  });
  assert.equal(corruptImages.length, 2);
  const corruptFabricImage = corruptImages.find((row) => row.kind === "FABRIC");
  assert.ok(corruptFabricImage);
  await db.agreementVersionImage.delete({ where: { id: corruptFabricImage.id } });

  stage = "client access fixtures";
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
  const accessRevoked = await provisionClient({
    user: clientRevoked,
    businessId: businessA.id,
    customerId: customerRevoked.id,
    relationshipState: "REVOKED",
  });
  const accessNoTerms = await provisionClient({
    user: clientNoTerms,
    businessId: businessA.id,
    customerId: customerNoTerms.id,
    termsVersion: null,
  });
  const accessStaleTerms = await provisionClient({
    user: clientStaleTerms,
    businessId: businessA.id,
    customerId: customerStaleTerms.id,
    termsVersion: "retrieval-old-terms-2099",
  });
  const unverifiedUserSession = await createSession(clientUnverified.id, "CLIENT");
  const noVerifiedEmailSession = await createSession(clientNoVerifiedEmail.id, "CLIENT");

  const clientA1Session = sessionForClient(clientA1, accessA1);
  const clientA2Session = sessionForClient(clientA2, accessA2);
  const clientB1Session = sessionForClient(clientB1, accessB1);
  const clientRevokedSession = sessionForClient(clientRevoked, accessRevoked);
  const clientNoTermsSession = sessionForClient(clientNoTerms, accessNoTerms);
  const clientStaleTermsSession = sessionForClient(clientStaleTerms, accessStaleTerms);
  const noneCapabilitySession = await createSession(clientA1.id, "NONE");
  const expiredPersistedSession = await createSession(
    clientA1.id,
    "CLIENT",
    addMs(new Date(), -60_000),
  );

  const tailorASession = tailorSession(tailorA.id);
  const tailorBSession = tailorSession(tailorB.id);

  const expectedProfileA1: AgreementVersionProfile = {
    id: submittedA1.id,
    orderId: orderA1.id,
    clothingItemId: itemA1.id,
    version: 1,
    state: "SUBMITTED",
    effective: false,
    decision: null,
    description: "Submitted retrieval terms A1",
    notes: "Submitted general note A1.",
    fabricNotes: "Submitted fabric note A1.",
    styleNotes: "Submitted style note A1.",
    price: "1234.56",
    deliveryDate: "2030-01-15",
    measurement: {
      id: measurementA1.id,
      version: 1,
      unit: "CENTIMETRES",
      note: "Historical measurement note A1.",
      recordedAt: measurementA1.recordedAt.toISOString(),
      entries: [
        { name: "Chest", value: "98.50" },
        { name: "Waist", value: "84.25" },
      ],
    },
    images: {
      fabric: {
        kind: "FABRIC",
        original: {
          format: "jpeg",
          width: a1Pictures.fabric.original.width,
          height: a1Pictures.fabric.original.height,
          bytes: a1Pictures.fabric.original.bytes.length,
        },
        preview: {
          format: "webp",
          width: a1Pictures.fabric.preview.width,
          height: a1Pictures.fabric.preview.height,
          bytes: a1Pictures.fabric.preview.bytes.length,
        },
      },
      style: {
        kind: "STYLE",
        original: {
          format: "jpeg",
          width: a1Pictures.style.original.width,
          height: a1Pictures.style.original.height,
          bytes: a1Pictures.style.original.bytes.length,
        },
        preview: {
          format: "webp",
          width: a1Pictures.style.preview.width,
          height: a1Pictures.style.preview.height,
          bytes: a1Pictures.style.preview.bytes.length,
        },
      },
    },
    submittedAt: submittedA1.submittedAt.toISOString(),
  };

  const forbiddenA1Data = [
    "Edited draft after submission",
    "Edited draft notes",
    "Edited draft fabric notes",
    "Edited draft style notes",
    "999.99",
    "2031-02-01",
    "Hips",
    "77.00",
    "synthetic/retrieval",
    providerEnvironment,
    "providerPublicId",
    "originalProviderPublicId",
    "previewProviderPublicId",
    "originalProviderAssetId",
    "previewProviderAssetId",
    "assetId",
    "measurementVersionId",
    "idempotencyKey",
    "requestFingerprint",
    "sourceRevision",
    "businessId",
    "customerId",
    submittedA1.idempotencyKey,
    submittedA1.requestFingerprint,
    a1Pictures.fabric.asset.id,
    a1Pictures.style.asset.id,
    a1ReplacementFabric.asset.id,
    a1ReplacementStyle.asset.id,
    a1Pictures.fabric.original.publicId,
    a1Pictures.fabric.preview.publicId,
    a1Pictures.style.original.publicId,
    a1Pictures.style.preview.publicId,
  ];

  stage = "tailor retrieval returns exact immutable terms and historical descriptors";
  testCase = "tailor list";
  const tailorA1List = await listItemAgreementVersions(
    db,
    tailorASession,
    orderA1.id,
    itemA1.id,
  );
  assert.deepEqual(tailorA1List, [expectedProfileA1]);
  testCase = "tailor get";
  const tailorA1Get = await getItemAgreementVersion(
    db,
    tailorASession,
    orderA1.id,
    itemA1.id,
    submittedA1.id,
  );
  assert.deepEqual(tailorA1Get, expectedProfileA1);
  assertAgreementProfileAllowlist(tailorA1Get);
  assertNoForbiddenAgreementData(
    JSON.stringify({ tailorA1List, tailorA1Get }),
    forbiddenA1Data,
  );

  testCase = "tailor business owns other customer items within the same business";
  const tailorA2List = await listItemAgreementVersions(
    db,
    tailorASession,
    orderA2.id,
    itemA2.id,
  );
  assert.equal(tailorA2List.length, 1);
  assert.equal(tailorA2List[0].id, submittedA2.id);
  assert.equal(tailorA2List[0].description, "Submitted retrieval terms A2");
  const tailorB1List = await listItemAgreementVersions(
    db,
    tailorBSession,
    orderB1.id,
    itemB1.id,
  );
  assert.equal(tailorB1List.length, 1);
  assert.equal(tailorB1List[0].id, submittedB1.id);
  assert.equal(tailorB1List[0].description, "Submitted retrieval terms B1");

  stage = "client retrieval returns the immutable snapshot inside the exact authorized relationship";
  testCase = "client list and get";
  const clientA1List = await listClientAgreementVersions(
    db,
    clientA1Session,
    accessA1.relationship.id,
    orderA1.id,
    itemA1.id,
  );
  assert.deepEqual(clientA1List, [expectedProfileA1]);
  const clientA1Get = await getClientAgreementVersion(
    db,
    clientA1Session,
    accessA1.relationship.id,
    orderA1.id,
    itemA1.id,
    submittedA1.id,
  );
  assert.deepEqual(clientA1Get, expectedProfileA1);
  assertAgreementProfileAllowlist(clientA1Get);
  assertNoForbiddenAgreementData(
    JSON.stringify({ clientA1List, clientA1Get }),
    forbiddenA1Data,
  );

  testCase = "other clients can retrieve only their own authorized items";
  const clientA2List = await listClientAgreementVersions(
    db,
    clientA2Session,
    accessA2.relationship.id,
    orderA2.id,
    itemA2.id,
  );
  assert.equal(clientA2List.length, 1);
  assert.equal(clientA2List[0].id, submittedA2.id);
  const clientB1List = await listClientAgreementVersions(
    db,
    clientB1Session,
    accessB1.relationship.id,
    orderB1.id,
    itemB1.id,
  );
  assert.equal(clientB1List.length, 1);
  assert.equal(clientB1List[0].id, submittedB1.id);

  stage = "tailor authorization boundaries reject unrelated or invalid scope";
  const tailorAuthorizationCases: Array<{
    label: string;
    authSession: VerifiedSessionInput;
    orderId: string;
    itemId: string;
    expected: number;
  }> = [
    {
      label: "anonymous",
      authSession: null,
      orderId: orderA1.id,
      itemId: itemA1.id,
      expected: 401,
    },
    {
      label: "unverified tailor",
      authSession: tailorSession(tailorA.id, "TAILOR", false),
      orderId: orderA1.id,
      itemId: itemA1.id,
      expected: 403,
    },
    {
      label: "client capability",
      authSession: tailorSession(tailorA.id, "CLIENT"),
      orderId: orderA1.id,
      itemId: itemA1.id,
      expected: 403,
    },
    {
      label: "no capability",
      authSession: tailorSession(tailorA.id, "NONE"),
      orderId: orderA1.id,
      itemId: itemA1.id,
      expected: 403,
    },
    {
      label: "tailor without a business",
      authSession: tailorSession(tailorNoBusiness.id),
      orderId: orderA1.id,
      itemId: itemA1.id,
      expected: 409,
    },
    {
      label: "another business's order and item",
      authSession: tailorBSession,
      orderId: orderA1.id,
      itemId: itemA1.id,
      expected: 404,
    },
    {
      label: "another business's order from the other tailor",
      authSession: tailorASession,
      orderId: orderB1.id,
      itemId: itemB1.id,
      expected: 404,
    },
    {
      label: "item from another order",
      authSession: tailorASession,
      orderId: orderA1.id,
      itemId: itemB1.id,
      expected: 404,
    },
    {
      label: "invalid order identifier",
      authSession: tailorASession,
      orderId: "bad order id!",
      itemId: itemA1.id,
      expected: 404,
    },
    {
      label: "invalid item identifier",
      authSession: tailorASession,
      orderId: orderA1.id,
      itemId: "bad item id!",
      expected: 404,
    },
    {
      label: "unknown order",
      authSession: tailorASession,
      orderId: randomUUID(),
      itemId: itemA1.id,
      expected: 404,
    },
    {
      label: "unknown item",
      authSession: tailorASession,
      orderId: orderA1.id,
      itemId: randomUUID(),
      expected: 404,
    },
  ];
  for (const entry of tailorAuthorizationCases) {
    testCase = entry.label;
    await assert.rejects(
      listItemAgreementVersions(db, entry.authSession, entry.orderId, entry.itemId),
      status(entry.expected),
      entry.label,
    );
  }

  testCase = "tailor get rejects unknown, unrelated and invalid version identifiers";
  await assert.rejects(
    getItemAgreementVersion(db, tailorASession, orderA1.id, itemA1.id, randomUUID()),
    status(404),
  );
  await assert.rejects(
    getItemAgreementVersion(db, tailorASession, orderA1.id, itemA1.id, "bad version id!"),
    status(404),
  );
  await assert.rejects(
    getItemAgreementVersion(db, tailorASession, orderA1.id, itemA1.id, submittedA2.id),
    status(404),
  );
  await assert.rejects(
    getItemAgreementVersion(db, tailorBSession, orderA1.id, itemA1.id, submittedA1.id),
    status(404),
  );
  await assert.rejects(
    readItemAgreementImage(
      db,
      storage,
      clientA1Session,
      orderA1.id,
      itemA1.id,
      submittedA1.id,
      "FABRIC",
      "original",
    ),
    status(403),
  );

  stage = "client authorization enforces session, identity, Terms and exact relationship scope";
  const clientAuthorizationCases: Array<{
    label: string;
    authSession: VerifiedSessionInput;
    relationshipId: string;
    orderId: string;
    itemId: string;
    expected: number;
  }> = [
    {
      label: "anonymous",
      authSession: null,
      relationshipId: accessA1.relationship.id,
      orderId: orderA1.id,
      itemId: itemA1.id,
      expected: 401,
    },
    {
      label: "in-memory expired session",
      authSession: sessionForClient(clientA1, accessA1, {
        expiresAt: addMs(new Date(), -60_000),
      }),
      relationshipId: accessA1.relationship.id,
      orderId: orderA1.id,
      itemId: itemA1.id,
      expected: 401,
    },
    {
      label: "in-memory unverified identity",
      authSession: sessionForClient(clientA1, accessA1, { verified: false }),
      relationshipId: accessA1.relationship.id,
      orderId: orderA1.id,
      itemId: itemA1.id,
      expected: 403,
    },
    {
      label: "tailor capability",
      authSession: sessionForClient(clientA1, accessA1, { capability: "TAILOR" }),
      relationshipId: accessA1.relationship.id,
      orderId: orderA1.id,
      itemId: itemA1.id,
      expected: 403,
    },
    {
      label: "no capability",
      authSession: sessionForClient(clientA1, accessA1, { capability: "NONE" }),
      relationshipId: accessA1.relationship.id,
      orderId: orderA1.id,
      itemId: itemA1.id,
      expected: 403,
    },
    {
      label: "missing persisted session",
      authSession: clientSession({ userId: clientA1.id, sessionId: randomUUID() }),
      relationshipId: accessA1.relationship.id,
      orderId: orderA1.id,
      itemId: itemA1.id,
      expected: 401,
    },
    {
      label: "persisted session lacks CLIENT capability",
      authSession: clientSession({
        userId: clientA1.id,
        sessionId: noneCapabilitySession.id,
        expiresAt: noneCapabilitySession.expiresAt,
      }),
      relationshipId: accessA1.relationship.id,
      orderId: orderA1.id,
      itemId: itemA1.id,
      expected: 401,
    },
    {
      label: "persisted session expired",
      authSession: sessionForClient(clientA1, accessA1, {
        sessionId: expiredPersistedSession.id,
      }),
      relationshipId: accessA1.relationship.id,
      orderId: orderA1.id,
      itemId: itemA1.id,
      expected: 401,
    },
    {
      label: "persisted session belongs to another user",
      authSession: sessionForClient(clientA1, accessA1, {
        sessionId: accessA2.persistedSession.id,
      }),
      relationshipId: accessA1.relationship.id,
      orderId: orderA1.id,
      itemId: itemA1.id,
      expected: 401,
    },
    {
      label: "persisted user is unverified",
      authSession: clientSession({
        userId: clientUnverified.id,
        sessionId: unverifiedUserSession.id,
        expiresAt: unverifiedUserSession.expiresAt,
      }),
      relationshipId: accessA1.relationship.id,
      orderId: orderA1.id,
      itemId: itemA1.id,
      expected: 403,
    },
    {
      label: "persisted user is missing VerifiedEmail",
      authSession: clientSession({
        userId: clientNoVerifiedEmail.id,
        sessionId: noVerifiedEmailSession.id,
        expiresAt: noVerifiedEmailSession.expiresAt,
      }),
      relationshipId: accessA1.relationship.id,
      orderId: orderA1.id,
      itemId: itemA1.id,
      expected: 403,
    },
    {
      label: "missing current Terms acceptance",
      authSession: clientNoTermsSession,
      relationshipId: accessNoTerms.relationship.id,
      orderId: orderA1.id,
      itemId: itemA1.id,
      expected: 403,
    },
    {
      label: "stale Terms version only",
      authSession: clientStaleTermsSession,
      relationshipId: accessStaleTerms.relationship.id,
      orderId: orderA1.id,
      itemId: itemA1.id,
      expected: 403,
    },
    {
      label: "revoked relationship",
      authSession: clientRevokedSession,
      relationshipId: accessRevoked.relationship.id,
      orderId: orderA1.id,
      itemId: itemA1.id,
      expected: 404,
    },
    {
      label: "relationship belongs to another client",
      authSession: clientA2Session,
      relationshipId: accessA1.relationship.id,
      orderId: orderA1.id,
      itemId: itemA1.id,
      expected: 404,
    },
    {
      label: "relationship customer differs from order customer",
      authSession: clientA1Session,
      relationshipId: accessA1.relationship.id,
      orderId: orderA2.id,
      itemId: itemA2.id,
      expected: 404,
    },
    {
      label: "relationship business differs from order business",
      authSession: clientA1Session,
      relationshipId: accessA1.relationship.id,
      orderId: orderB1.id,
      itemId: itemB1.id,
      expected: 404,
    },
    {
      label: "another client's business order",
      authSession: clientB1Session,
      relationshipId: accessB1.relationship.id,
      orderId: orderA1.id,
      itemId: itemA1.id,
      expected: 404,
    },
    {
      label: "item from another order",
      authSession: clientA1Session,
      relationshipId: accessA1.relationship.id,
      orderId: orderA1.id,
      itemId: itemA2.id,
      expected: 404,
    },
    {
      label: "invalid relationship identifier",
      authSession: clientA1Session,
      relationshipId: "bad relationship id!",
      orderId: orderA1.id,
      itemId: itemA1.id,
      expected: 404,
    },
    {
      label: "invalid order identifier",
      authSession: clientA1Session,
      relationshipId: accessA1.relationship.id,
      orderId: "bad order id!",
      itemId: itemA1.id,
      expected: 404,
    },
    {
      label: "invalid item identifier",
      authSession: clientA1Session,
      relationshipId: accessA1.relationship.id,
      orderId: orderA1.id,
      itemId: "bad item id!",
      expected: 404,
    },
    {
      label: "unknown relationship",
      authSession: clientA1Session,
      relationshipId: randomUUID(),
      orderId: orderA1.id,
      itemId: itemA1.id,
      expected: 404,
    },
    {
      label: "unknown order",
      authSession: clientA1Session,
      relationshipId: accessA1.relationship.id,
      orderId: randomUUID(),
      itemId: itemA1.id,
      expected: 404,
    },
    {
      label: "unknown item",
      authSession: clientA1Session,
      relationshipId: accessA1.relationship.id,
      orderId: orderA1.id,
      itemId: randomUUID(),
      expected: 404,
    },
  ];
  for (const entry of clientAuthorizationCases) {
    testCase = entry.label;
    await assert.rejects(
      listClientAgreementVersions(
        db,
        entry.authSession,
        entry.relationshipId,
        entry.orderId,
        entry.itemId,
      ),
      status(entry.expected),
      entry.label,
    );
  }

  testCase = "client get denies revoked, Terms and unrelated version boundaries";
  await assert.rejects(
    getClientAgreementVersion(
      db,
      clientRevokedSession,
      accessRevoked.relationship.id,
      orderA1.id,
      itemA1.id,
      submittedA1.id,
    ),
    status(404),
  );
  await assert.rejects(
    getClientAgreementVersion(
      db,
      clientNoTermsSession,
      accessNoTerms.relationship.id,
      orderA1.id,
      itemA1.id,
      submittedA1.id,
    ),
    status(403),
  );
  await assert.rejects(
    getClientAgreementVersion(
      db,
      clientA1Session,
      accessA1.relationship.id,
      orderA1.id,
      itemA1.id,
      submittedA2.id,
    ),
    status(404),
  );
  await assert.rejects(
    getClientAgreementVersion(
      db,
      clientA1Session,
      accessA1.relationship.id,
      orderA1.id,
      itemA1.id,
      "bad version id!",
    ),
    status(404),
  );

  stage = "historical image delivery resolves referenced assets after picture replacement";
  testCase = "tailor historical fabric original";
  const tailorHistoricalFabric = await readItemAgreementImage(
    db,
    storage,
    tailorASession,
    orderA1.id,
    itemA1.id,
    submittedA1.id,
    "FABRIC",
    "original",
  );
  assert.deepEqual(tailorHistoricalFabric.bytes, a1Pictures.fabric.original.bytes);
  assert.notDeepStrictEqual(
    tailorHistoricalFabric.bytes,
    a1ReplacementFabric.original.bytes,
  );
  assert.equal(tailorHistoricalFabric.contentType, "image/jpeg");
  assert.equal(tailorHistoricalFabric.filename, "fabric-original.jpg");

  testCase = "tailor historical style preview";
  const tailorHistoricalStyle = await readItemAgreementImage(
    db,
    storage,
    tailorASession,
    orderA1.id,
    itemA1.id,
    submittedA1.id,
    "STYLE",
    "preview",
  );
  assert.deepEqual(tailorHistoricalStyle.bytes, a1Pictures.style.preview.bytes);
  assert.equal(tailorHistoricalStyle.contentType, "image/webp");
  assert.equal(tailorHistoricalStyle.filename, "style-preview.webp");

  testCase = "client historical images";
  const clientHistoricalFabric = await readClientAgreementImage(
    db,
    storage,
    clientA1Session,
    accessA1.relationship.id,
    orderA1.id,
    itemA1.id,
    submittedA1.id,
    "FABRIC",
    "original",
  );
  assert.deepEqual(clientHistoricalFabric.bytes, a1Pictures.fabric.original.bytes);
  assert.notDeepStrictEqual(
    clientHistoricalFabric.bytes,
    a1ReplacementFabric.original.bytes,
  );
  assert.equal(clientHistoricalFabric.contentType, "image/jpeg");
  assert.equal(clientHistoricalFabric.filename, "fabric-original.jpg");

  const clientHistoricalLowercasePreview = await readClientAgreementImage(
    db,
    storage,
    clientA1Session,
    accessA1.relationship.id,
    orderA1.id,
    itemA1.id,
    submittedA1.id,
    "fabric",
    "preview",
  );
  assert.deepEqual(
    clientHistoricalLowercasePreview.bytes,
    a1Pictures.fabric.preview.bytes,
  );
  assert.equal(clientHistoricalLowercasePreview.contentType, "image/webp");
  assert.equal(clientHistoricalLowercasePreview.filename, "fabric-preview.webp");

  const clientHistoricalStyle = await readClientAgreementImage(
    db,
    storage,
    clientA1Session,
    accessA1.relationship.id,
    orderA1.id,
    itemA1.id,
    submittedA1.id,
    "STYLE",
    "original",
  );
  assert.deepEqual(clientHistoricalStyle.bytes, a1Pictures.style.original.bytes);
  assert.equal(clientHistoricalStyle.contentType, "image/jpeg");
  assert.equal(clientHistoricalStyle.filename, "style-original.jpg");

  stage = "existing tailor-only current image delivery remains intact";
  const currentFabric = await readItemImage(
    db,
    storage,
    tailorASession,
    orderA1.id,
    itemA1.id,
    "FABRIC",
    "original",
  );
  assert.deepEqual(currentFabric.bytes, a1ReplacementFabric.original.bytes);
  assert.notDeepStrictEqual(currentFabric.bytes, a1Pictures.fabric.original.bytes);
  assert.equal(currentFabric.contentType, "image/jpeg");
  assert.equal(currentFabric.filename, "fabric-original.jpg");
  const currentStyle = await readItemImage(
    db,
    storage,
    tailorASession,
    orderA1.id,
    itemA1.id,
    "STYLE",
    "preview",
  );
  assert.deepEqual(currentStyle.bytes, a1ReplacementStyle.preview.bytes);
  await assert.rejects(
    readItemImage(
      db,
      storage,
      clientA1Session,
      orderA1.id,
      itemA1.id,
      "FABRIC",
      "original",
    ),
    status(403),
  );

  testCase = "client historical image authorization boundaries";
  await assert.rejects(
    readClientAgreementImage(
      db,
      storage,
      clientNoTermsSession,
      accessNoTerms.relationship.id,
      orderA1.id,
      itemA1.id,
      submittedA1.id,
      "FABRIC",
      "original",
    ),
    status(403),
  );
  await assert.rejects(
    readClientAgreementImage(
      db,
      storage,
      clientRevokedSession,
      accessRevoked.relationship.id,
      orderA1.id,
      itemA1.id,
      submittedA1.id,
      "FABRIC",
      "original",
    ),
    status(404),
  );
  await assert.rejects(
    readClientAgreementImage(
      db,
      storage,
      clientA1Session,
      accessA1.relationship.id,
      orderA2.id,
      itemA2.id,
      submittedA2.id,
      "FABRIC",
      "original",
    ),
    status(404),
  );
  await assert.rejects(
    readClientAgreementImage(
      db,
      storage,
      clientA1Session,
      accessA1.relationship.id,
      orderB1.id,
      itemB1.id,
      submittedB1.id,
      "FABRIC",
      "original",
    ),
    status(404),
  );
  await assert.rejects(
    readClientAgreementImage(
      db,
      storage,
      tailorASession,
      accessA1.relationship.id,
      orderA1.id,
      itemA1.id,
      submittedA1.id,
      "FABRIC",
      "original",
    ),
    status(403),
  );

  stage = "invalid kinds, variants and historical references are rejected before provider access";
  const beforeInvalid = downloadCalls;
  const invalidImageRequests: Array<{
    label: string;
    kind: unknown;
    variant: unknown;
  }> = [
    { label: "unsupported kind", kind: "OTHER", variant: "original" },
    { label: "empty kind", kind: "", variant: "preview" },
    { label: "non-string kind", kind: 42, variant: "original" },
    { label: "unsupported variant", kind: "FABRIC", variant: "thumbnail" },
    { label: "empty variant", kind: "STYLE", variant: "" },
    { label: "non-string variant", kind: "STYLE", variant: null },
  ];
  for (const entry of invalidImageRequests) {
    testCase = entry.label + " tailor";
    await assert.rejects(
      readItemAgreementImage(
        db,
        storage,
        tailorASession,
        orderA1.id,
        itemA1.id,
        submittedA1.id,
        entry.kind,
        entry.variant,
      ),
      status(404),
      entry.label + " tailor",
    );
    testCase = entry.label + " client";
    await assert.rejects(
      readClientAgreementImage(
        db,
        storage,
        clientA1Session,
        accessA1.relationship.id,
        orderA1.id,
        itemA1.id,
        submittedA1.id,
        entry.kind,
        entry.variant,
      ),
      status(404),
      entry.label + " client",
    );
  }
  assert.equal(downloadCalls, beforeInvalid);

  testCase = "unknown and unrelated agreement versions";
  await assert.rejects(
    readItemAgreementImage(
      db,
      storage,
      tailorASession,
      orderA1.id,
      itemA1.id,
      randomUUID(),
      "FABRIC",
      "original",
    ),
    status(404),
  );
  await assert.rejects(
    readItemAgreementImage(
      db,
      storage,
      tailorASession,
      orderA1.id,
      itemA1.id,
      submittedA2.id,
      "FABRIC",
      "original",
    ),
    status(404),
  );
  await assert.rejects(
    readItemAgreementImage(
      db,
      storage,
      tailorASession,
      orderA1.id,
      itemA1.id,
      "bad version id!",
      "FABRIC",
      "original",
    ),
    status(404),
  );
  await assert.rejects(
    readClientAgreementImage(
      db,
      storage,
      clientA1Session,
      accessA1.relationship.id,
      orderA1.id,
      itemA1.id,
      randomUUID(),
      "FABRIC",
      "original",
    ),
    status(404),
  );
  await assert.rejects(
    readClientAgreementImage(
      db,
      storage,
      clientA1Session,
      accessA1.relationship.id,
      orderA1.id,
      itemA1.id,
      submittedA2.id,
      "FABRIC",
      "original",
    ),
    status(404),
  );
  await assert.rejects(
    readClientAgreementImage(
      db,
      storage,
      clientA1Session,
      accessA1.relationship.id,
      orderA1.id,
      itemA1.id,
      "bad version id!",
      "FABRIC",
      "original",
    ),
    status(404),
  );
  assert.equal(downloadCalls, beforeInvalid);

  stage = "tampered historical asset references never reach the provider";
  const beforeTamper = downloadCalls;
  const tailorTamperCases: Array<{
    label: string;
    mutate: Parameters<typeof databaseWithTamperedAgreementImage>[0];
  }> = [
    {
      label: "asset id mismatch",
      mutate: (row) => {
        row.asset.id = "synthetic-mismatched-asset";
      },
    },
    {
      label: "asset kind mismatch",
      mutate: (row) => {
        row.asset.kind = "STYLE";
      },
    },
    {
      label: "asset business scope mismatch",
      mutate: (row) => {
        row.asset.businessId = randomUUID();
      },
    },
    {
      label: "asset order scope mismatch",
      mutate: (row) => {
        row.asset.orderId = randomUUID();
      },
    },
    {
      label: "asset item scope mismatch",
      mutate: (row) => {
        row.asset.clothingItemId = randomUUID();
      },
    },
    {
      label: "agreement image scope mismatch",
      mutate: (row) => {
        row.clothingItemId = randomUUID();
      },
    },
  ];
  for (const entry of tailorTamperCases) {
    testCase = entry.label;
    await assert.rejects(
      readItemAgreementImage(
        databaseWithTamperedAgreementImage(entry.mutate),
        storage,
        tailorASession,
        orderA1.id,
        itemA1.id,
        submittedA1.id,
        "FABRIC",
        "original",
      ),
      status(404),
      entry.label,
    );
  }

  testCase = "client tampered asset reference";
  await assert.rejects(
    readClientAgreementImage(
      databaseWithTamperedAgreementImage((row) => {
        row.asset.id = "synthetic-mismatched-asset";
      }),
      storage,
      clientA1Session,
      accessA1.relationship.id,
      orderA1.id,
      itemA1.id,
      submittedA1.id,
      "STYLE",
      "preview",
    ),
    status(404),
  );
  assert.equal(downloadCalls, beforeTamper);

  stage = "missing historical image references fail safely without bytes";
  testCase = "corrupt agreement profile read";
  await assert.rejects(
    getItemAgreementVersion(
      db,
      tailorASession,
      orderA1.id,
      itemCorrupt.id,
      submittedCorrupt.id,
    ),
    (error: unknown) =>
      status(503)(error) &&
      error instanceof RequestError &&
      error.message === "A stored agreement record is unavailable.",
  );
  await assert.rejects(
    listItemAgreementVersions(db, tailorASession, orderA1.id, itemCorrupt.id),
    status(503),
  );
  await assert.rejects(
    getClientAgreementVersion(
      db,
      clientA1Session,
      accessA1.relationship.id,
      orderA1.id,
      itemCorrupt.id,
      submittedCorrupt.id,
    ),
    status(503),
  );
  const beforeMissing = downloadCalls;
  await assert.rejects(
    readItemAgreementImage(
      db,
      storage,
      tailorASession,
      orderA1.id,
      itemCorrupt.id,
      submittedCorrupt.id,
      "FABRIC",
      "original",
    ),
    (error: unknown) =>
      status(404)(error) &&
      error instanceof RequestError &&
      error.message === "Picture not found.",
  );
  await assert.rejects(
    readClientAgreementImage(
      db,
      storage,
      clientA1Session,
      accessA1.relationship.id,
      orderA1.id,
      itemCorrupt.id,
      submittedCorrupt.id,
      "FABRIC",
      "original",
    ),
    status(404),
  );
  assert.equal(downloadCalls, beforeMissing);
  const survivingStyle = await readItemAgreementImage(
    db,
    storage,
    tailorASession,
    orderA1.id,
    itemCorrupt.id,
    submittedCorrupt.id,
    "STYLE",
    "preview",
  );
  assert.deepEqual(survivingStyle.bytes, corruptPictures.style.preview.bytes);

  stage = "provider failures and integrity checks never release unverified bytes";
  testCase = "provider download error and recovery";
  provider.failNextDownload = "error";
  await assert.rejects(
    readClientAgreementImage(
      db,
      storage,
      clientA1Session,
      accessA1.relationship.id,
      orderA1.id,
      itemA1.id,
      submittedA1.id,
      "FABRIC",
      "original",
    ),
    (error: unknown) =>
      status(502)(error) &&
      error instanceof RequestError &&
      error.message === "The picture is temporarily unavailable. Please try again.",
  );
  const recovered = await readClientAgreementImage(
    db,
    storage,
    clientA1Session,
    accessA1.relationship.id,
    orderA1.id,
    itemA1.id,
    submittedA1.id,
    "FABRIC",
    "original",
  );
  assert.deepEqual(recovered.bytes, a1Pictures.fabric.original.bytes);

  testCase = "missing provider asset";
  const emptyProvider = new FakeImageProvider(providerEnvironment);
  await assert.rejects(
    readItemAgreementImage(
      db,
      { provider: emptyProvider, environment: "test" },
      tailorASession,
      orderA1.id,
      itemA1.id,
      submittedA1.id,
      "FABRIC",
      "original",
    ),
    (error: unknown) =>
      status(502)(error) &&
      error instanceof RequestError &&
      error.message === "The picture is temporarily unavailable. Please try again.",
  );

  testCase = "image storage environment mismatch";
  const foreignProvider = new FakeImageProvider("fake:other-" + randomUUID());
  await assert.rejects(
    readItemAgreementImage(
      db,
      { provider: foreignProvider, environment: "test" },
      tailorASession,
      orderA1.id,
      itemA1.id,
      submittedA1.id,
      "FABRIC",
      "original",
    ),
    (error: unknown) =>
      status(503)(error) &&
      error instanceof RequestError &&
      error.message ===
        "A stored picture is not available with the current image storage configuration.",
  );

  const integrityCases: Array<{
    label: string;
    expectedMessage: string;
    result: () => ProviderDownload;
  }> = [
    {
      label: "wrong byte length",
      expectedMessage: "The picture could not be verified. Please try again.",
      result: () => ({
        status: "found",
        bytes: new TextEncoder().encode("short"),
        contentType: "image/jpeg",
      }),
    },
    {
      label: "wrong content type",
      expectedMessage: "The picture could not be verified. Please try again.",
      result: () => ({
        status: "found",
        bytes: a1Pictures.fabric.original.bytes,
        contentType: "image/png",
      }),
    },
    {
      label: "wrong SHA-256 with matching length",
      expectedMessage: "The picture could not be verified. Please try again.",
      result: () => {
        const bytes = new Uint8Array(a1Pictures.fabric.original.bytes);
        bytes[0] = bytes[0] === 0 ? 1 : 0;
        return {
          status: "found",
          bytes,
          contentType: "image/jpeg",
        };
      },
    },
    {
      label: "provider not found",
      expectedMessage: "The picture is temporarily unavailable. Please try again.",
      result: () => ({ status: "not_found" }),
    },
    {
      label: "provider error status",
      expectedMessage: "The picture is temporarily unavailable. Please try again.",
      result: () => ({ status: "error" }),
    },
  ];
  for (const entry of integrityCases) {
    testCase = entry.label;
    const requestedPublicIds: string[] = [];
    const tamperedProvider = customDownloadProvider(async (input) => {
      requestedPublicIds.push(input.publicId);
      return entry.result();
    });
    await assert.rejects(
      readItemAgreementImage(
        db,
        { provider: tamperedProvider, environment: "test" },
        tailorASession,
        orderA1.id,
        itemA1.id,
        submittedA1.id,
        "FABRIC",
        "original",
      ),
      (error: unknown) =>
        status(502)(error) &&
        error instanceof RequestError &&
        error.message === entry.expectedMessage,
      entry.label,
    );
    assert.deepEqual(
      requestedPublicIds,
      [a1Pictures.fabric.original.publicId],
      entry.label,
    );
  }

  stage = "authorization is revalidated after provider retrieval before bytes are released";
  testCase = "relationship revocation during provider retrieval";
  let revocationCalls = 0;
  const revocationProvider = customDownloadProvider(async (input) => {
    revocationCalls += 1;
    await db.clientRelationship.update({
      where: { id: accessA1.relationship.id },
      data: { state: "REVOKED", revokedAt: new Date() },
    });
    return provider.download(input);
  });
  await assert.rejects(
    readClientAgreementImage(
      db,
      { provider: revocationProvider, environment: "test" },
      clientA1Session,
      accessA1.relationship.id,
      orderA1.id,
      itemA1.id,
      submittedA1.id,
      "FABRIC",
      "original",
    ),
    (error: unknown) =>
      status(404)(error) &&
      error instanceof RequestError &&
      error.message === "Relationship not found.",
  );
  assert.equal(revocationCalls, 1);
  const revokedRelationship = await db.clientRelationship.findUniqueOrThrow({
    where: { id: accessA1.relationship.id },
  });
  assert.equal(revokedRelationship.state, "REVOKED");
  assert.ok(revokedRelationship.revokedAt instanceof Date);
  await assert.rejects(
    readClientAgreementImage(
      db,
      storage,
      clientA1Session,
      accessA1.relationship.id,
      orderA1.id,
      itemA1.id,
      submittedA1.id,
      "FABRIC",
      "original",
    ),
    status(404),
  );
  await assert.rejects(
    listClientAgreementVersions(
      db,
      clientA1Session,
      accessA1.relationship.id,
      orderA1.id,
      itemA1.id,
    ),
    status(404),
  );

  testCase = "session expiry during provider retrieval";
  let sessionExpiryCalls = 0;
  const sessionExpiryProvider = customDownloadProvider(async (input) => {
    sessionExpiryCalls += 1;
    await db.session.update({
      where: { id: accessA2.persistedSession.id },
      data: { expiresAt: addMs(new Date(), -60_000) },
    });
    return provider.download(input);
  });
  await assert.rejects(
    readClientAgreementImage(
      db,
      { provider: sessionExpiryProvider, environment: "test" },
      clientA2Session,
      accessA2.relationship.id,
      orderA2.id,
      itemA2.id,
      submittedA2.id,
      "FABRIC",
      "original",
    ),
    (error: unknown) =>
      status(401)(error) &&
      error instanceof RequestError &&
      error.message === "Sign in to continue.",
  );
  assert.equal(sessionExpiryCalls, 1);
  const expiredSession = await db.session.findUniqueOrThrow({
    where: { id: accessA2.persistedSession.id },
  });
  assert.ok(expiredSession.expiresAt.getTime() < Date.now());
  await assert.rejects(
    readClientAgreementImage(
      db,
      storage,
      clientA2Session,
      accessA2.relationship.id,
      orderA2.id,
      itemA2.id,
      submittedA2.id,
      "FABRIC",
      "original",
    ),
    status(401),
  );

  testCase = "Terms removal during provider retrieval";
  let termsCalls = 0;
  const termsRemovalProvider = customDownloadProvider(async (input) => {
    termsCalls += 1;
    await db.clientTermsAcceptance.deleteMany({ where: { userId: clientB1.id } });
    return provider.download(input);
  });
  await assert.rejects(
    readClientAgreementImage(
      db,
      { provider: termsRemovalProvider, environment: "test" },
      clientB1Session,
      accessB1.relationship.id,
      orderB1.id,
      itemB1.id,
      submittedB1.id,
      "FABRIC",
      "original",
    ),
    (error: unknown) =>
      status(403)(error) &&
      error instanceof RequestError &&
      error.message === "Accept the current client terms to continue.",
  );
  assert.equal(termsCalls, 1);
  await assert.rejects(
    listClientAgreementVersions(
      db,
      clientB1Session,
      accessB1.relationship.id,
      orderB1.id,
      itemB1.id,
    ),
    status(403),
  );
} catch (error) {
  failed = true;
  const detail =
    error instanceof SanitizedTestFailure
      ? error.message
      : sanitizedDiagnostic(testCase, error) +
        (error instanceof AssertionError
          ? " assertion=" + JSON.stringify(error.message.split(/\n+Caught error:/)[0])
          : "");
  console.error("Agreement retrieval integration check failed: " + detail);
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
      await db.agreementVersion.deleteMany({ where: { id: { in: agreementIds } } });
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
  } catch (error) {
    failed = true;
    console.error(
      "Agreement retrieval fixture cleanup failed; review this test's synthetic fixtures. " +
        sanitizedDiagnostic("fixture cleanup", error),
    );
  }
  await db.$disconnect();
}
if (failed) process.exitCode = 1;
else console.log(
  "Guarded agreement-retrieval integration passed: tailor and client authorization boundaries, cross-business/customer/relationship denial, persisted session/identity/Terms/relationship boundaries, immutable agreement profiles after draft edits and picture replacement, historical image delivery through AgreementVersionImage assets, invalid kinds/variants/asset references, provider failures and integrity verification, post-retrieval revocation, session expiry and Terms revalidation, response field allowlists, and preserved tailor-only current image delivery. Only synthetic fixtures were used.",
);
