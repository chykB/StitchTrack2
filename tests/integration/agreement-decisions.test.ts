import assert, { AssertionError } from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import {
  approvedAuthTarget,
  openApprovedAuthDatabase,
  type ApprovedAuthDatabase,
} from "../helpers/approved-auth-database.ts";
import type { VerifiedSessionInput } from "../../src/modules/auth/identity.ts";
import type { ImageStorage } from "../../src/modules/image/service.ts";

const target = (() => {
  try {
    return approvedAuthTarget(process.argv.slice(2));
  } catch {
    console.error(
      "Agreement decisions database tests refused. Supply --allow-write --database APPROVED_NAME_test for the isolated local test database.",
    );
    process.exit(1);
  }
})();
const db: ApprovedAuthDatabase = await openApprovedAuthDatabase(target).catch(() => {
  console.error("Agreement decisions test database identity or isolation could not be verified.");
  process.exit(1);
});

// Load the generated client and application services only after the guard accepts the target.
const { Prisma } = await import("../../src/generated/prisma/client.ts");
const {
  approveAgreementVersion,
  getClientRelationshipAgreementVersion,
  getItemAgreementVersion,
  listClientRelationshipAgreementVersions,
  listItemAgreementVersions,
  readItemAgreementImage,
  rejectAgreementVersion,
  submitAgreementVersion,
  withdrawAgreementVersion,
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
  return `decisions-${label}-${randomUUID()}@example.invalid`.toLowerCase();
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
      name: `Synthetic decision studio ${label}`,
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
      fullName: `Synthetic decision customer ${label}`,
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
  entries: Array<{ name: string; value: string }>,
) {
  const measurement = await db.measurementVersion.create({
    data: {
      businessId,
      customerId,
      version,
      unit: "CENTIMETRES",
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

const providerEnvironment = "fake:decision-integration-" + randomUUID();
const provider = new FakeImageProvider(providerEnvironment);
const storage: ImageStorage = { provider, environment: "test" };

async function createAssetWithBytes(args: {
  businessId: string;
  orderId: string;
  clothingItemId: string;
  kind: "FABRIC" | "STYLE";
  label: string;
}) {
  const suffix = randomUUID();
  const originalBytes = new TextEncoder().encode(
    `synthetic-decision-original-${args.label}-${suffix}`,
  );
  const previewBytes = new TextEncoder().encode(
    `synthetic-decision-preview-${args.label}-${suffix}`,
  );
  const originalPublicId = `synthetic/decisions/${suffix}/original`;
  const previewPublicId = `synthetic/decisions/${suffix}/preview`;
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
      originalProviderAssetId: `synthetic-decision-provider-${suffix}-original`,
      originalProviderVersion: 1,
      originalFormat: "jpeg",
      originalWidth: 40,
      originalHeight: 30,
      originalBytes: originalBytes.length,
      originalSha256: sha256(originalBytes),
      previewProviderPublicId: previewPublicId,
      previewProviderAssetId: `synthetic-decision-provider-${suffix}-preview`,
      previewProviderVersion: 1,
      previewFormat: "webp",
      previewWidth: 20,
      previewHeight: 15,
      previewBytes: previewBytes.length,
      previewSha256: sha256(previewBytes),
    },
  });
  assetIds.add(asset.id);
  return { asset, originalBytes, previewBytes };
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
  await db.clientTermsAcceptance.create({
    data: { id: randomUUID(), userId, termsVersion, acceptedAt: new Date() },
  });
}

async function createSession(userId: string, capability: "CLIENT" | "NONE" | "TAILOR" = "CLIENT") {
  const id = randomUUID();
  const token = hex64();
  const now = new Date();
  const expiresAt = addMs(now, SESSION_LIFETIME_MS);
  await db.session.create({
    data: { id, token, userId, expiresAt, createdAt: now, updatedAt: now, capability },
  });
  sessionIds.add(id);
  return { id, token, userId, expiresAt, capability };
}

async function provisionClient(args: {
  user: { id: string; email: string };
  businessId: string;
  customerId: string;
  state?: "ACTIVE" | "REVOKED";
  acceptTerms?: boolean;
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
    state: args.state ?? "ACTIVE",
  });
  if (args.acceptTerms ?? true) {
    await createTermsAcceptance(args.user.id, CLIENT_TERMS_VERSION);
  }
  const session = await createSession(args.user.id, "CLIENT");
  return { verified, invitation, relationship, session };
}

function sessionForClient(
  user: { id: string },
  access: Awaited<ReturnType<typeof provisionClient>>,
  overrides: Partial<Parameters<typeof clientSession>[0]> = {},
) {
  return clientSession({
    userId: user.id,
    sessionId: access.session.id,
    expiresAt: access.session.expiresAt,
    ...overrides,
  });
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
    idempotencyKey: "decision-" + randomUUID(),
  });
}

async function submitNewVersion(
  tailorUserId: string,
  orderId: string,
  itemId: string,
  revision: number,
  pictures: Awaited<ReturnType<typeof givePictures>>,
) {
  return submitAgreementVersion(db, tailorSession(tailorUserId), orderId, itemId, {
    expectedRevision: revision,
    expectedFabricAssetId: pictures.fabric.asset.id,
    expectedStyleAssetId: pictures.style.asset.id,
    idempotencyKey: "decision-" + randomUUID(),
  });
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

// Returns the real database except that the agreement-version state update
// fails after executing, forcing the decision transaction to roll back the
// inserted decision and version state together.
function databaseFailingAfterDecisionVersionUpdate(
  database: ApprovedAuthDatabase,
  message: string,
): ApprovedAuthDatabase {
  const wrapTransactionClient = (transaction: object) =>
    new Proxy(transaction, {
      get(target, property, receiver) {
        if (property === "agreementVersion") {
          const delegate = Reflect.get(target, property, receiver) as object;
          return new Proxy(delegate, {
            get(delegateTarget, delegateProperty, delegateReceiver) {
              if (delegateProperty === "updateMany") {
                const original = Reflect.get(
                  delegateTarget,
                  delegateProperty,
                  delegateReceiver,
                ) as (...args: unknown[]) => Promise<unknown>;
                return async (...args: unknown[]) => {
                  await original.apply(delegateTarget, args);
                  throw new Error(message);
                };
              }
              const value = Reflect.get(
                delegateTarget,
                delegateProperty,
                delegateReceiver,
              );
              return typeof value === "function" ? value.bind(delegateTarget) : value;
            },
          });
        }
        const value = Reflect.get(target, property, receiver);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });

  const proxy = new Proxy(database, {
    get(target, property, receiver) {
      if (property === "$transaction") {
        const runTransaction = database.$transaction.bind(database) as unknown as (
          callback: (transaction: object) => Promise<unknown>,
          options?: unknown,
        ) => Promise<unknown>;
        return (callback: (transaction: object) => Promise<unknown>, options?: unknown) =>
          runTransaction((transaction) => callback(wrapTransactionClient(transaction)), options);
      }
      const value = Reflect.get(target, property, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  return proxy as unknown as ApprovedAuthDatabase;
}

// Keeps a committed decision visible only after the first transaction's
// version read and forces that transaction's create into the P2002 race
// recovery path. The commit represents a conflicting decision from another
// writer; recovery must reauthorize and compare its normalized reason.
function databaseWithSimulatedDecisionRace(
  database: ApprovedAuthDatabase,
  raceVersionId: string,
): ApprovedAuthDatabase {
  let firstTransaction = true;
  const wrapInitialTransaction = (transaction: object) =>
    new Proxy(transaction, {
      get(target, property, receiver) {
        if (property === "agreementVersion") {
          const delegate = Reflect.get(target, property, receiver) as object;
          return new Proxy(delegate, {
            get(delegateTarget, delegateProperty, delegateReceiver) {
              const value = Reflect.get(delegateTarget, delegateProperty, delegateReceiver);
              if (delegateProperty === "findFirst") {
                const original = value as (args: unknown) => Promise<unknown>;
                return async (args: unknown) => {
                  const row = await original.call(delegateTarget, args);
                  if (
                    row &&
                    typeof row === "object" &&
                    "id" in row &&
                    (row as { id?: unknown }).id === raceVersionId &&
                    "decision" in row
                  ) {
                    return { ...(row as object), state: "SUBMITTED", decision: null };
                  }
                  return row;
                };
              }
              return typeof value === "function" ? value.bind(delegateTarget) : value;
            },
          });
        }
        if (property === "agreementDecision") {
          const delegate = Reflect.get(target, property, receiver) as object;
          return new Proxy(delegate, {
            get(delegateTarget, delegateProperty, delegateReceiver) {
              const value = Reflect.get(delegateTarget, delegateProperty, delegateReceiver);
              if (delegateProperty === "create") {
                return async () => {
                  throw Object.assign(new Error("Simulated decision unique race"), {
                    code: "P2002",
                  });
                };
              }
              return typeof value === "function" ? value.bind(delegateTarget) : value;
            },
          });
        }
        const value = Reflect.get(target, property, receiver);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });

  const proxy = new Proxy(database, {
    get(target, property, receiver) {
      if (property === "$transaction") {
        const runTransaction = database.$transaction.bind(database) as unknown as (
          callback: (transaction: object) => Promise<unknown>,
          options?: unknown,
        ) => Promise<unknown>;
        return (callback: (transaction: object) => Promise<unknown>, options?: unknown) => {
          const simulateRace = firstTransaction;
          firstTransaction = false;
          return runTransaction(
            (transaction) =>
              callback(simulateRace ? wrapInitialTransaction(transaction) : transaction),
            options,
          );
        };
      }
      const value = Reflect.get(target, property, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  return proxy as unknown as ApprovedAuthDatabase;
}

function assertDecisionAllowlist(value: {
  outcome: string;
  actorType: string;
  reason: string | null;
  decidedAt: string;
}) {
  assert.deepEqual(Object.keys(value).sort(), [
    "actorType",
    "decidedAt",
    "outcome",
    "reason",
  ]);
}

function assertDecisionResultAllowlist(value: {
  agreementVersionId: string;
  outcome: string;
  actorType: string;
  reason: string | null;
  decidedAt: string;
}) {
  assert.deepEqual(Object.keys(value).sort(), [
    "actorType",
    "agreementVersionId",
    "decidedAt",
    "outcome",
    "reason",
  ]);
}

try {
  stage = "fixture creation";
  const tailorA = await createUser("tailor-a");
  const tailorB = await createUser("tailor-b");
  const clientA = await createUser("client-a");
  const clientA2 = await createUser("client-a2");
  const clientNoTerms = await createUser("client-no-terms");
  const clientRevoked = await createUser("client-revoked");
  const clientB = await createUser("client-b");

  const businessA = await createBusiness(tailorA.id, "A");
  const businessB = await createBusiness(tailorB.id, "B");

  const customerA = await createCustomer(businessA.id, "A", clientA.email);
  const customerA2 = await createCustomer(businessA.id, "A2", clientA2.email);
  const customerNoTerms = await createCustomer(businessA.id, "no-terms", clientNoTerms.email);
  const customerB = await createCustomer(businessB.id, "B", clientB.email);

  const measurementA = await createMeasurement(businessA.id, customerA.id, 1, [
    { name: "Chest", value: "98.50" },
    { name: "Waist", value: "84.25" },
  ]);
  const measurementA2 = await createMeasurement(businessA.id, customerA2.id, 1, [
    { name: "Hips", value: "90.00" },
  ]);
  const measurementNoTerms = await createMeasurement(businessA.id, customerNoTerms.id, 1, [
    { name: "Shoulders", value: "46.00" },
  ]);

  const orderA = await createOrder(businessA.id, customerA.id);
  const orderA2 = await createOrder(businessA.id, customerA2.id);
  const orderNoTerms = await createOrder(businessA.id, customerNoTerms.id);

  const createReadyItem = async (
    label: string,
    order: { id: string; customerId: string; businessId: string },
    customerId: string,
    measurementVersionId: string,
    price: string,
    deliveryDate: string,
  ) => {
    const item = await createItem({
      orderId: order.id,
      customerId,
      description: `Synthetic decision terms ${label}`,
      price,
      deliveryDate: new Date(deliveryDate + "T00:00:00.000Z"),
      measurementVersionId,
    });
    const pictures = await givePictures(order.businessId, order.id, item.id, label);
    return { item, pictures };
  };

  const orderABusinessId = businessA.id;
  const itemAuthApproveFixture = await createReadyItem(
    "auth-approve",
    { id: orderA.id, customerId: customerA.id, businessId: orderABusinessId },
    customerA.id,
    measurementA.id,
    "100.00",
    "2030-01-15",
  );
  const itemRejectResubmitFixture = await createReadyItem(
    "reject-resubmit",
    { id: orderA.id, customerId: customerA.id, businessId: orderABusinessId },
    customerA.id,
    measurementA.id,
    "110.00",
    "2030-02-15",
  );
  const itemWithdrawFixture = await createReadyItem(
    "withdraw",
    { id: orderA.id, customerId: customerA.id, businessId: orderABusinessId },
    customerA.id,
    measurementA.id,
    "120.00",
    "2030-03-15",
  );
  const itemRollbackFixture = await createReadyItem(
    "rollback",
    { id: orderA.id, customerId: customerA.id, businessId: orderABusinessId },
    customerA.id,
    measurementA.id,
    "130.00",
    "2030-04-15",
  );
  const itemDuplicateFixture = await createReadyItem(
    "duplicate",
    { id: orderA.id, customerId: customerA.id, businessId: orderABusinessId },
    customerA.id,
    measurementA.id,
    "140.00",
    "2030-05-15",
  );
  const itemCompetingFixture = await createReadyItem(
    "competing",
    { id: orderA.id, customerId: customerA.id, businessId: orderABusinessId },
    customerA.id,
    measurementA.id,
    "150.00",
    "2030-06-15",
  );
  const itemWithdrawRaceFixture = await createReadyItem(
    "withdraw-race",
    { id: orderA.id, customerId: customerA.id, businessId: orderABusinessId },
    customerA.id,
    measurementA.id,
    "160.00",
    "2030-07-15",
  );
  const itemSubmitRaceFixture = await createReadyItem(
    "submit-race",
    { id: orderA.id, customerId: customerA.id, businessId: orderABusinessId },
    customerA.id,
    measurementA.id,
    "170.00",
    "2030-08-15",
  );
  const itemPreserveRejectFixture = await createReadyItem(
    "preserve-reject",
    { id: orderA.id, customerId: customerA.id, businessId: orderABusinessId },
    customerA.id,
    measurementA.id,
    "180.00",
    "2030-09-15",
  );
  const itemPreserveWithdrawFixture = await createReadyItem(
    "preserve-withdraw",
    { id: orderA.id, customerId: customerA.id, businessId: orderABusinessId },
    customerA.id,
    measurementA.id,
    "190.00",
    "2030-10-15",
  );
  const itemRevocationRaceFixture = await createReadyItem(
    "revocation-race",
    { id: orderA2.id, customerId: customerA2.id, businessId: businessA.id },
    customerA2.id,
    measurementA2.id,
    "200.00",
    "2030-11-15",
  );
  const itemNullRejectFixture = await createReadyItem(
    "null-reject",
    { id: orderA.id, customerId: customerA.id, businessId: orderABusinessId },
    customerA.id,
    measurementA.id,
    "210.00",
    "2030-12-15",
  );
  const itemP2002RaceFixture = await createReadyItem(
    "p2002-race",
    { id: orderA.id, customerId: customerA.id, businessId: orderABusinessId },
    customerA.id,
    measurementA.id,
    "220.00",
    "2031-01-15",
  );
  const itemNoTermsFixture = await createReadyItem(
    "no-terms",
    {
      id: orderNoTerms.id,
      customerId: customerNoTerms.id,
      businessId: businessA.id,
    },
    customerNoTerms.id,
    measurementNoTerms.id,
    "230.00",
    "2031-02-15",
  );

  const accessA = await provisionClient({
    user: clientA,
    businessId: businessA.id,
    customerId: customerA.id,
  });
  const accessA2 = await provisionClient({
    user: clientA2,
    businessId: businessA.id,
    customerId: customerA2.id,
  });
  const accessNoTerms = await provisionClient({
    user: clientNoTerms,
    businessId: businessA.id,
    customerId: customerNoTerms.id,
    acceptTerms: false,
  });
  const accessRevoked = await provisionClient({
    user: clientRevoked,
    businessId: businessA.id,
    customerId: customerA.id,
    state: "REVOKED",
  });
  const accessB = await provisionClient({
    user: clientB,
    businessId: businessB.id,
    customerId: customerB.id,
  });

  const submittedAuthApprove = await submit(
    tailorA.id,
    orderA.id,
    itemAuthApproveFixture.item,
    itemAuthApproveFixture.pictures,
  );
  const submittedRejectResubmit = await submit(
    tailorA.id,
    orderA.id,
    itemRejectResubmitFixture.item,
    itemRejectResubmitFixture.pictures,
  );
  const submittedWithdraw = await submit(
    tailorA.id,
    orderA.id,
    itemWithdrawFixture.item,
    itemWithdrawFixture.pictures,
  );
  const submittedRollback = await submit(
    tailorA.id,
    orderA.id,
    itemRollbackFixture.item,
    itemRollbackFixture.pictures,
  );
  const submittedDuplicate = await submit(
    tailorA.id,
    orderA.id,
    itemDuplicateFixture.item,
    itemDuplicateFixture.pictures,
  );
  const submittedCompeting = await submit(
    tailorA.id,
    orderA.id,
    itemCompetingFixture.item,
    itemCompetingFixture.pictures,
  );
  const submittedWithdrawRace = await submit(
    tailorA.id,
    orderA.id,
    itemWithdrawRaceFixture.item,
    itemWithdrawRaceFixture.pictures,
  );
  const submittedSubmitRace = await submit(
    tailorA.id,
    orderA.id,
    itemSubmitRaceFixture.item,
    itemSubmitRaceFixture.pictures,
  );
  const submittedPreserveReject = await submit(
    tailorA.id,
    orderA.id,
    itemPreserveRejectFixture.item,
    itemPreserveRejectFixture.pictures,
  );
  const submittedPreserveWithdraw = await submit(
    tailorA.id,
    orderA.id,
    itemPreserveWithdrawFixture.item,
    itemPreserveWithdrawFixture.pictures,
  );
  const submittedRevocationRace = await submit(
    tailorA.id,
    orderA2.id,
    itemRevocationRaceFixture.item,
    itemRevocationRaceFixture.pictures,
  );
  const submittedNullReject = await submit(
    tailorA.id,
    orderA.id,
    itemNullRejectFixture.item,
    itemNullRejectFixture.pictures,
  );
  const submittedP2002Race = await submit(
    tailorA.id,
    orderA.id,
    itemP2002RaceFixture.item,
    itemP2002RaceFixture.pictures,
  );
  const submittedNoTerms = await submit(
    tailorA.id,
    orderNoTerms.id,
    itemNoTermsFixture.item,
    itemNoTermsFixture.pictures,
  );

  const clientASession = sessionForClient(clientA, accessA);
  const clientA2Session = sessionForClient(clientA2, accessA2);
  const clientNoTermsSession = sessionForClient(clientNoTerms, accessNoTerms);
  const clientRevokedSession = sessionForClient(clientRevoked, accessRevoked);
  const clientBSession = sessionForClient(clientB, accessB);

  stage = "authorization boundaries are enforced before any decision write";
  const authCases: Array<{
    label: string;
    operation: () => Promise<unknown>;
    expected: number;
  }> = [
    {
      label: "anonymous approval",
      operation: () =>
        approveAgreementVersion(
          db,
          null,
          accessA.relationship.id,
          submittedAuthApprove.id,
          {},
        ),
      expected: 401,
    },
    {
      label: "unverified client session approval",
      operation: () =>
        approveAgreementVersion(
          db,
          sessionForClient(clientA, accessA, { verified: false }),
          accessA.relationship.id,
          submittedAuthApprove.id,
          {},
        ),
      expected: 403,
    },
    {
      label: "tailor capability approval",
      operation: () =>
        approveAgreementVersion(
          db,
          tailorSession(tailorA.id),
          accessA.relationship.id,
          submittedAuthApprove.id,
          {},
        ),
      expected: 403,
    },
    {
      label: "client without current Terms",
      operation: () =>
        rejectAgreementVersion(
          db,
          clientNoTermsSession,
          accessNoTerms.relationship.id,
          submittedNoTerms.id,
          {},
        ),
      expected: 403,
    },
    {
      label: "revoked relationship",
      operation: () =>
        approveAgreementVersion(
          db,
          clientRevokedSession,
          accessRevoked.relationship.id,
          submittedAuthApprove.id,
          {},
        ),
      expected: 404,
    },
    {
      label: "another business relationship",
      operation: () =>
        approveAgreementVersion(
          db,
          clientBSession,
          accessB.relationship.id,
          submittedAuthApprove.id,
          {},
        ),
      expected: 404,
    },
    {
      label: "another business relationship rejection",
      operation: () =>
        rejectAgreementVersion(
          db,
          clientBSession,
          accessB.relationship.id,
          submittedAuthApprove.id,
          { reason: "Not allowed." },
        ),
      expected: 404,
    },
    {
      label: "malformed relationship identifier",
      operation: () =>
        approveAgreementVersion(
          db,
          clientASession,
          "bad relationship!",
          submittedAuthApprove.id,
          {},
        ),
      expected: 404,
    },
    {
      label: "approval with a reason",
      operation: () =>
        approveAgreementVersion(
          db,
          clientASession,
          accessA.relationship.id,
          submittedAuthApprove.id,
          { reason: "Approval must not include a reason." },
        ),
      expected: 400,
    },
    {
      label: "client capability withdrawal",
      operation: () =>
        withdrawAgreementVersion(
          db,
          clientASession,
          orderA.id,
          itemWithdrawFixture.item.id,
          submittedWithdraw.id,
          { reason: "Clients cannot withdraw." },
        ),
      expected: 403,
    },
    {
      label: "another tailor's withdrawal",
      operation: () =>
        withdrawAgreementVersion(
          db,
          tailorSession(tailorB.id),
          orderA.id,
          itemWithdrawFixture.item.id,
          submittedWithdraw.id,
          { reason: "Not the owner." },
        ),
      expected: 404,
    },
    {
      label: "withdrawal with missing reason",
      operation: () =>
        withdrawAgreementVersion(
          db,
          tailorSession(tailorA.id),
          orderA.id,
          itemWithdrawFixture.item.id,
          submittedWithdraw.id,
          {},
        ),
      expected: 400,
    },
    {
      label: "withdrawal with blank reason",
      operation: () =>
        withdrawAgreementVersion(
          db,
          tailorSession(tailorA.id),
          orderA.id,
          itemWithdrawFixture.item.id,
          submittedWithdraw.id,
          { reason: " \n\t " },
        ),
      expected: 400,
    },
    {
      label: "withdrawal with over-limit reason",
      operation: () =>
        withdrawAgreementVersion(
          db,
          tailorSession(tailorA.id),
          orderA.id,
          itemWithdrawFixture.item.id,
          submittedWithdraw.id,
          { reason: "r".repeat(501) },
        ),
      expected: 400,
    },
    {
      label: "withdrawal outside exact item scope",
      operation: () =>
        withdrawAgreementVersion(
          db,
          tailorSession(tailorA.id),
          orderA.id,
          itemAuthApproveFixture.item.id,
          submittedWithdraw.id,
          { reason: "Wrong item." },
        ),
      expected: 404,
    },
  ];
  for (const entry of authCases) {
    testCase = entry.label;
    await assert.rejects(entry.operation(), status(entry.expected), entry.label);
  }
  assert.equal(await db.agreementDecision.count({ where: { clothingItemId: itemAuthApproveFixture.item.id } }), 0);
  assert.equal(await db.agreementDecision.count({ where: { clothingItemId: itemWithdrawFixture.item.id } }), 0);
  assert.equal(
    (await db.agreementVersion.findUniqueOrThrow({ where: { id: submittedAuthApprove.id } })).state,
    "SUBMITTED",
  );
  assert.equal(
    (await db.clothingItem.findUniqueOrThrow({ where: { id: itemAuthApproveFixture.item.id } }))
      .effectiveAgreementVersionId,
    null,
  );

  stage = "approval serializes under the item lock and commits decision, state and effective pointer atomically";
  let releaseApprovalHold = () => {};
  const approvalHoldDone = new Promise<void>((resolve) => {
    releaseApprovalHold = resolve;
  });
  let markApprovalLocked = () => {};
  const approvalLocked = new Promise<void>((resolve) => {
    markApprovalLocked = resolve;
  });
  const holdingApprovalItem = db.$transaction(
    async (transaction) => {
      const rows = await transaction.$queryRaw<Array<{ id: string }>>`
        SELECT "id" FROM "ClothingItem"
        WHERE "id" = ${itemAuthApproveFixture.item.id}
        FOR UPDATE`;
      assert.equal(rows[0]?.id, itemAuthApproveFixture.item.id);
      markApprovalLocked();
      await approvalHoldDone;
    },
    { timeout: 15_000 },
  );
  let waitingApproval: ReturnType<typeof approveAgreementVersion> | undefined;
  try {
    await approvalLocked;
    waitingApproval = approveAgreementVersion(
      db,
      clientASession,
      accessA.relationship.id,
      submittedAuthApprove.id,
      {},
    );
    await waitForBlockedBackend();
  } catch (error) {
    releaseApprovalHold();
    await holdingApprovalItem.catch(() => {});
    await waitingApproval?.catch(() => {});
    throw error;
  }
  releaseApprovalHold();
  await holdingApprovalItem;
  const approvedAuth = await waitingApproval!;
  assert.deepEqual(approvedAuth, {
    agreementVersionId: submittedAuthApprove.id,
    outcome: "APPROVED",
    actorType: "CLIENT",
    reason: null,
    decidedAt: approvedAuth.decidedAt,
  });
  assertDecisionResultAllowlist(approvedAuth);
  const authDecisionRow = await db.agreementDecision.findUniqueOrThrow({
    where: { agreementVersionId: submittedAuthApprove.id },
  });
  assert.equal(authDecisionRow.businessId, businessA.id);
  assert.equal(authDecisionRow.customerId, customerA.id);
  assert.equal(authDecisionRow.orderId, orderA.id);
  assert.equal(authDecisionRow.clothingItemId, itemAuthApproveFixture.item.id);
  assert.equal(authDecisionRow.outcome, "APPROVED");
  assert.equal(authDecisionRow.actorType, "CLIENT");
  assert.equal(authDecisionRow.actorUserId, clientA.id);
  assert.equal(authDecisionRow.clientRelationshipId, accessA.relationship.id);
  assert.equal(authDecisionRow.reason, null);
  assert.equal(authDecisionRow.decidedAt.toISOString(), approvedAuth.decidedAt);
  assert.equal(
    (await db.agreementVersion.findUniqueOrThrow({ where: { id: submittedAuthApprove.id } })).state,
    "APPROVED",
  );
  assert.equal(
    (await db.clothingItem.findUniqueOrThrow({ where: { id: itemAuthApproveFixture.item.id } }))
      .effectiveAgreementVersionId,
    submittedAuthApprove.id,
  );

  stage = "same-actor approval retry is idempotent and conflicting decisions are rejected";
  const approvedRetry = await approveAgreementVersion(
    db,
    clientASession,
    accessA.relationship.id,
    submittedAuthApprove.id,
    {},
  );
  assert.deepEqual(approvedRetry, approvedAuth);
  assert.equal(
    await db.agreementDecision.count({
      where: { clothingItemId: itemAuthApproveFixture.item.id },
    }),
    1,
  );
  await assert.rejects(
    rejectAgreementVersion(
      db,
      clientASession,
      accessA.relationship.id,
      submittedAuthApprove.id,
      { reason: "Conflicting rejection." },
    ),
    status(409),
  );
  await assert.rejects(
    withdrawAgreementVersion(
      db,
      tailorSession(tailorA.id),
      orderA.id,
      itemAuthApproveFixture.item.id,
      submittedAuthApprove.id,
      { reason: "Conflicting withdrawal." },
    ),
    status(409),
  );
  assert.equal(
    await db.agreementDecision.count({
      where: { clothingItemId: itemAuthApproveFixture.item.id },
    }),
    1,
  );
  assert.equal(
    (await db.clothingItem.findUniqueOrThrow({ where: { id: itemAuthApproveFixture.item.id } }))
      .effectiveAgreementVersionId,
    submittedAuthApprove.id,
  );

  stage = "resubmission after an approved agreement is blocked even after draft edits";
  await updateClothingItem(db, tailorSession(tailorA.id), orderA.id, itemAuthApproveFixture.item.id, {
    revision: itemAuthApproveFixture.item.revision,
    description: "Edited draft after approval",
    notes: "Edited notes after approval.",
    fabricNotes: null,
    styleNotes: null,
    price: "333.00",
    deliveryDate: "2031-03-01",
    measurementVersionId: measurementA.id,
  });
  await assert.rejects(
    submitNewVersion(
      tailorA.id,
      orderA.id,
      itemAuthApproveFixture.item.id,
      1,
      itemAuthApproveFixture.pictures,
    ),
    status(409),
  );
  assert.equal(
    await db.agreementVersion.count({ where: { clothingItemId: itemAuthApproveFixture.item.id } }),
    1,
  );
  const approvedAfterBlockedSubmission = await db.agreementVersion.findUniqueOrThrow({
    where: { id: submittedAuthApprove.id },
  });
  assert.equal(approvedAfterBlockedSubmission.description, "Synthetic decision terms auth-approve");
  assert.equal(
    (await db.clothingItem.findUniqueOrThrow({ where: { id: itemAuthApproveFixture.item.id } }))
      .effectiveAgreementVersionId,
    submittedAuthApprove.id,
  );

  stage = "client rejection records a trimmed reason, requires the same normalized reason on retry and allows revised resubmission";
  const rejected = await rejectAgreementVersion(
    db,
    clientASession,
    accessA.relationship.id,
    submittedRejectResubmit.id,
    { reason: "  Please shorten the sleeves.  " },
  );
  assert.equal(rejected.outcome, "REJECTED");
  assert.equal(rejected.actorType, "CLIENT");
  assert.equal(rejected.reason, "Please shorten the sleeves.");
  assertDecisionResultAllowlist(rejected);
  assert.equal(
    (await db.agreementVersion.findUniqueOrThrow({ where: { id: submittedRejectResubmit.id } })).state,
    "REJECTED",
  );
  assert.equal(
    (await db.clothingItem.findUniqueOrThrow({ where: { id: itemRejectResubmitFixture.item.id } }))
      .effectiveAgreementVersionId,
    null,
  );
  const rejectionRetry = await rejectAgreementVersion(
    db,
    clientASession,
    accessA.relationship.id,
    submittedRejectResubmit.id,
    { reason: "Please shorten the sleeves." },
  );
  assert.deepEqual(rejectionRetry, rejected);
  const equivalentRejectionRetry = await rejectAgreementVersion(
    db,
    clientASession,
    accessA.relationship.id,
    submittedRejectResubmit.id,
    { reason: "  Please shorten the sleeves.  " },
  );
  assert.deepEqual(equivalentRejectionRetry, rejected);
  await assert.rejects(
    rejectAgreementVersion(
      db,
      clientASession,
      accessA.relationship.id,
      submittedRejectResubmit.id,
      { reason: "A different retry reason must not overwrite history." },
    ),
    status(409),
  );
  await assert.rejects(
    rejectAgreementVersion(
      db,
      clientASession,
      accessA.relationship.id,
      submittedRejectResubmit.id,
      {},
    ),
    status(409),
  );
  assert.equal(
    (await db.agreementDecision.findUniqueOrThrow({
      where: { agreementVersionId: submittedRejectResubmit.id },
    })).reason,
    "Please shorten the sleeves.",
  );
  assert.equal(
    (await db.agreementVersion.findUniqueOrThrow({ where: { id: submittedRejectResubmit.id } })).state,
    "REJECTED",
  );
  await assert.rejects(
    approveAgreementVersion(
      db,
      clientASession,
      accessA.relationship.id,
      submittedRejectResubmit.id,
      {},
    ),
    status(409),
  );
  assert.equal(
    await db.agreementDecision.count({
      where: { clothingItemId: itemRejectResubmitFixture.item.id },
    }),
    1,
  );

  await updateClothingItem(
    db,
    tailorSession(tailorA.id),
    orderA.id,
    itemRejectResubmitFixture.item.id,
    {
      revision: itemRejectResubmitFixture.item.revision,
      description: "Revised terms after rejection",
      notes: "Revised notes after rejection.",
      fabricNotes: null,
      styleNotes: null,
      price: "456.78",
      deliveryDate: "2030-06-15",
      measurementVersionId: measurementA.id,
    },
  );
  const resubmittedAfterReject = await submitNewVersion(
    tailorA.id,
    orderA.id,
    itemRejectResubmitFixture.item.id,
    1,
    itemRejectResubmitFixture.pictures,
  );
  assert.equal(resubmittedAfterReject.version, 2);
  assert.equal(resubmittedAfterReject.state, "SUBMITTED");
  assert.equal(resubmittedAfterReject.description, "Revised terms after rejection");
  assert.equal(resubmittedAfterReject.price.toFixed(2), "456.78");
  const originalRejectedTerms = await db.agreementVersion.findUniqueOrThrow({
    where: { id: submittedRejectResubmit.id },
  });
  assert.equal(originalRejectedTerms.description, "Synthetic decision terms reject-resubmit");
  assert.equal(originalRejectedTerms.price.toFixed(2), "110.00");
  assert.equal(
    (await db.clothingItem.findUniqueOrThrow({ where: { id: itemRejectResubmitFixture.item.id } }))
      .effectiveAgreementVersionId,
    null,
  );

  const approvedResubmission = await approveAgreementVersion(
    db,
    clientASession,
    accessA.relationship.id,
    resubmittedAfterReject.id,
    {},
  );
  assert.equal(approvedResubmission.outcome, "APPROVED");
  assert.equal(
    (await db.clothingItem.findUniqueOrThrow({ where: { id: itemRejectResubmitFixture.item.id } }))
      .effectiveAgreementVersionId,
    resubmittedAfterReject.id,
  );
  assert.equal(
    (await db.agreementVersion.findUniqueOrThrow({ where: { id: submittedRejectResubmit.id } })).state,
    "REJECTED",
  );

  stage = "previously absent rejection reason conflicts with a newly supplied reason";
  const rejectedWithoutReason = await rejectAgreementVersion(
    db,
    clientASession,
    accessA.relationship.id,
    submittedNullReject.id,
    {},
  );
  assert.equal(rejectedWithoutReason.outcome, "REJECTED");
  assert.equal(rejectedWithoutReason.reason, null);
  const absentReasonRetry = await rejectAgreementVersion(
    db,
    clientASession,
    accessA.relationship.id,
    submittedNullReject.id,
    {},
  );
  assert.deepEqual(absentReasonRetry, rejectedWithoutReason);
  const explicitNullReasonRetry = await rejectAgreementVersion(
    db,
    clientASession,
    accessA.relationship.id,
    submittedNullReject.id,
    { reason: null },
  );
  assert.deepEqual(explicitNullReasonRetry, rejectedWithoutReason);
  await assert.rejects(
    rejectAgreementVersion(
      db,
      clientASession,
      accessA.relationship.id,
      submittedNullReject.id,
      { reason: "Newly supplied rejection reason." },
    ),
    status(409),
  );
  const absentReasonDecision = await db.agreementDecision.findUniqueOrThrow({
    where: { agreementVersionId: submittedNullReject.id },
  });
  assert.equal(absentReasonDecision.reason, null);
  assert.equal(absentReasonDecision.decidedAt.toISOString(), rejectedWithoutReason.decidedAt);
  assert.equal(
    (await db.agreementVersion.findUniqueOrThrow({ where: { id: submittedNullReject.id } })).state,
    "REJECTED",
  );
  assert.equal(
    (await db.clothingItem.findUniqueOrThrow({ where: { id: itemNullRejectFixture.item.id } }))
      .effectiveAgreementVersionId,
    null,
  );
  assert.equal(
    await db.agreementDecision.count({
      where: { clothingItemId: itemNullRejectFixture.item.id },
    }),
    1,
  );

  stage = "retrieval exposes decided history, effective selection and allowlisted decision metadata";
  const rejectedProfile = await getItemAgreementVersion(
    db,
    tailorSession(tailorA.id),
    orderA.id,
    itemRejectResubmitFixture.item.id,
    submittedRejectResubmit.id,
  );
  assert.equal(rejectedProfile.state, "REJECTED");
  assert.equal(rejectedProfile.effective, false);
  assert.deepEqual(rejectedProfile.decision, {
    outcome: "REJECTED",
    actorType: "CLIENT",
    reason: "Please shorten the sleeves.",
    decidedAt: rejected.decidedAt,
  });
  assertDecisionAllowlist(rejectedProfile.decision!);
  const approvedProfile = await getItemAgreementVersion(
    db,
    tailorSession(tailorA.id),
    orderA.id,
    itemRejectResubmitFixture.item.id,
    resubmittedAfterReject.id,
  );
  assert.equal(approvedProfile.state, "APPROVED");
  assert.equal(approvedProfile.effective, true);
  assert.deepEqual(approvedProfile.decision, {
    outcome: "APPROVED",
    actorType: "CLIENT",
    reason: null,
    decidedAt: approvedResubmission.decidedAt,
  });
  const itemProfiles = await listItemAgreementVersions(
    db,
    tailorSession(tailorA.id),
    orderA.id,
    itemRejectResubmitFixture.item.id,
  );
  assert.deepEqual(
    itemProfiles.map((profile) => profile.id),
    [resubmittedAfterReject.id, submittedRejectResubmit.id],
  );
  const relationshipProfiles = await listClientRelationshipAgreementVersions(
    db,
    clientASession,
    accessA.relationship.id,
  );
  const rejectedRelationshipProfile = relationshipProfiles.find(
    (profile) => profile.id === submittedRejectResubmit.id,
  );
  assert.ok(rejectedRelationshipProfile);
  assert.equal(rejectedRelationshipProfile.effective, false);
  assert.equal(rejectedRelationshipProfile.decision?.reason, "Please shorten the sleeves.");
  assert.equal(
    relationshipProfiles.find((profile) => profile.id === resubmittedAfterReject.id)?.effective,
    true,
  );
  const relationshipDetail = await getClientRelationshipAgreementVersion(
    db,
    clientASession,
    accessA.relationship.id,
    submittedRejectResubmit.id,
  );
  assert.equal(relationshipDetail.decision?.outcome, "REJECTED");
  const serializedProfiles = JSON.stringify({
    rejectedProfile,
    approvedProfile,
    itemProfiles,
    relationshipProfiles,
    relationshipDetail,
  });
  for (const forbidden of [
    clientA.id,
    accessA.relationship.id,
    "actorUserId",
    "clientRelationshipId",
    "requestFingerprint",
    "idempotencyKey",
  ]) {
    assert.equal(serializedProfiles.includes(forbidden), false, forbidden);
  }
  const decidedImage = await readItemAgreementImage(
    db,
    storage,
    tailorSession(tailorA.id),
    orderA.id,
    itemRejectResubmitFixture.item.id,
    resubmittedAfterReject.id,
    "FABRIC",
    "original",
  );
  assert.equal(
    sha256(decidedImage.bytes),
    sha256(itemRejectResubmitFixture.pictures.fabric.originalBytes),
  );

  stage = "tailor withdrawal requires a reason, is idempotent and allows resubmission";
  const withdrawn = await withdrawAgreementVersion(
    db,
    tailorSession(tailorA.id),
    orderA.id,
    itemWithdrawFixture.item.id,
    submittedWithdraw.id,
    { reason: "  Supplier discontinued the fabric.  " },
  );
  assert.deepEqual(withdrawn, {
    agreementVersionId: submittedWithdraw.id,
    outcome: "WITHDRAWN",
    actorType: "TAILOR",
    reason: "Supplier discontinued the fabric.",
    decidedAt: withdrawn.decidedAt,
  });
  assertDecisionResultAllowlist(withdrawn);
  const withdrawalRow = await db.agreementDecision.findUniqueOrThrow({
    where: { agreementVersionId: submittedWithdraw.id },
  });
  assert.equal(withdrawalRow.actorType, "TAILOR");
  assert.equal(withdrawalRow.actorUserId, tailorA.id);
  assert.equal(withdrawalRow.clientRelationshipId, null);
  assert.equal(withdrawalRow.reason, "Supplier discontinued the fabric.");
  assert.equal(
    (await db.agreementVersion.findUniqueOrThrow({ where: { id: submittedWithdraw.id } })).state,
    "WITHDRAWN",
  );
  assert.equal(
    (await db.clothingItem.findUniqueOrThrow({ where: { id: itemWithdrawFixture.item.id } }))
      .effectiveAgreementVersionId,
    null,
  );
  const withdrawalRetry = await withdrawAgreementVersion(
    db,
    tailorSession(tailorA.id),
    orderA.id,
    itemWithdrawFixture.item.id,
    submittedWithdraw.id,
    { reason: "Supplier discontinued the fabric." },
  );
  assert.deepEqual(withdrawalRetry, withdrawn);
  const equivalentWithdrawalRetry = await withdrawAgreementVersion(
    db,
    tailorSession(tailorA.id),
    orderA.id,
    itemWithdrawFixture.item.id,
    submittedWithdraw.id,
    { reason: "  Supplier discontinued the fabric.  " },
  );
  assert.deepEqual(equivalentWithdrawalRetry, withdrawn);
  await assert.rejects(
    withdrawAgreementVersion(
      db,
      tailorSession(tailorA.id),
      orderA.id,
      itemWithdrawFixture.item.id,
      submittedWithdraw.id,
      { reason: "A different retry reason must not overwrite history." },
    ),
    status(409),
  );
  assert.equal(
    (await db.agreementDecision.findUniqueOrThrow({
      where: { agreementVersionId: submittedWithdraw.id },
    })).reason,
    "Supplier discontinued the fabric.",
  );
  assert.equal(
    (await db.agreementVersion.findUniqueOrThrow({ where: { id: submittedWithdraw.id } })).state,
    "WITHDRAWN",
  );
  assert.equal(
    (await db.clothingItem.findUniqueOrThrow({ where: { id: itemWithdrawFixture.item.id } }))
      .effectiveAgreementVersionId,
    null,
  );
  await assert.rejects(
    approveAgreementVersion(
      db,
      clientASession,
      accessA.relationship.id,
      submittedWithdraw.id,
      {},
    ),
    status(409),
  );
  assert.equal(
    await db.agreementDecision.count({ where: { clothingItemId: itemWithdrawFixture.item.id } }),
    1,
  );
  const resubmittedAfterWithdrawal = await submitNewVersion(
    tailorA.id,
    orderA.id,
    itemWithdrawFixture.item.id,
    itemWithdrawFixture.item.revision,
    itemWithdrawFixture.pictures,
  );
  assert.equal(resubmittedAfterWithdrawal.version, 2);
  assert.equal(resubmittedAfterWithdrawal.state, "SUBMITTED");
  assert.equal(
    (await db.clothingItem.findUniqueOrThrow({ where: { id: itemWithdrawFixture.item.id } }))
      .effectiveAgreementVersionId,
    null,
  );

  stage = "transaction failure rolls back decision, version state and effective pointer";
  const rollbackFailingDatabase = databaseFailingAfterDecisionVersionUpdate(
    db,
    "Synthetic decision rollback failure",
  );
  await assert.rejects(
    approveAgreementVersion(
      rollbackFailingDatabase,
      clientASession,
      accessA.relationship.id,
      submittedRollback.id,
      {},
    ),
    /Synthetic decision rollback failure/,
  );
  assert.equal(
    await db.agreementDecision.count({ where: { clothingItemId: itemRollbackFixture.item.id } }),
    0,
  );
  assert.equal(
    (await db.agreementVersion.findUniqueOrThrow({ where: { id: submittedRollback.id } })).state,
    "SUBMITTED",
  );
  assert.equal(
    (await db.clothingItem.findUniqueOrThrow({ where: { id: itemRollbackFixture.item.id } }))
      .effectiveAgreementVersionId,
    null,
  );
  const rollbackRetry = await approveAgreementVersion(
    db,
    clientASession,
    accessA.relationship.id,
    submittedRollback.id,
    {},
  );
  assert.equal(rollbackRetry.outcome, "APPROVED");
  assert.equal(
    (await db.clothingItem.findUniqueOrThrow({ where: { id: itemRollbackFixture.item.id } }))
      .effectiveAgreementVersionId,
    submittedRollback.id,
  );

  stage = "P2002 decision race recovery reauthorizes and rejects a conflicting reason";
  const committedRaceDecision = await db.agreementDecision.create({
    data: {
      agreementVersionId: submittedP2002Race.id,
      businessId: businessA.id,
      customerId: customerA.id,
      orderId: orderA.id,
      clothingItemId: itemP2002RaceFixture.item.id,
      outcome: "REJECTED",
      actorType: "CLIENT",
      actorUserId: clientA.id,
      clientRelationshipId: accessA.relationship.id,
      reason: "Committed race rejection reason.",
    },
  });
  await db.agreementVersion.update({
    where: { id: submittedP2002Race.id },
    data: { state: "REJECTED" },
  });
  const raceDatabase = databaseWithSimulatedDecisionRace(db, submittedP2002Race.id);
  await assert.rejects(
    rejectAgreementVersion(
      raceDatabase,
      clientASession,
      accessA.relationship.id,
      submittedP2002Race.id,
      { reason: "Conflicting race rejection reason." },
    ),
    status(409),
  );
  const raceDecisionAfter = await db.agreementDecision.findUniqueOrThrow({
    where: { agreementVersionId: submittedP2002Race.id },
  });
  assert.equal(raceDecisionAfter.reason, "Committed race rejection reason.");
  assert.equal(raceDecisionAfter.outcome, "REJECTED");
  assert.equal(raceDecisionAfter.actorType, "CLIENT");
  assert.equal(raceDecisionAfter.actorUserId, clientA.id);
  assert.equal(raceDecisionAfter.clientRelationshipId, accessA.relationship.id);
  assert.equal(raceDecisionAfter.decidedAt.toISOString(), committedRaceDecision.decidedAt.toISOString());
  assert.equal(
    (await db.agreementVersion.findUniqueOrThrow({ where: { id: submittedP2002Race.id } })).state,
    "REJECTED",
  );
  assert.equal(
    (await db.clothingItem.findUniqueOrThrow({ where: { id: itemP2002RaceFixture.item.id } }))
      .effectiveAgreementVersionId,
    null,
  );
  assert.equal(
    await db.agreementDecision.count({
      where: { clothingItemId: itemP2002RaceFixture.item.id },
    }),
    1,
  );

  stage = "concurrent duplicate approvals return one committed decision";
  const duplicateSettled = await Promise.all([
    approveAgreementVersion(
      db,
      clientASession,
      accessA.relationship.id,
      submittedDuplicate.id,
      {},
    ),
    approveAgreementVersion(
      db,
      clientASession,
      accessA.relationship.id,
      submittedDuplicate.id,
      {},
    ),
  ]);
  assert.deepEqual(duplicateSettled[0], duplicateSettled[1]);
  assert.equal(duplicateSettled[0].outcome, "APPROVED");
  assert.equal(
    await db.agreementDecision.count({ where: { clothingItemId: itemDuplicateFixture.item.id } }),
    1,
  );
  assert.equal(
    (await db.clothingItem.findUniqueOrThrow({ where: { id: itemDuplicateFixture.item.id } }))
      .effectiveAgreementVersionId,
    submittedDuplicate.id,
  );

  stage = "concurrent competing client decisions allow exactly one terminal outcome";
  const competingSettled = await Promise.allSettled([
    approveAgreementVersion(
      db,
      clientASession,
      accessA.relationship.id,
      submittedCompeting.id,
      {},
    ),
    rejectAgreementVersion(
      db,
      clientASession,
      accessA.relationship.id,
      submittedCompeting.id,
      { reason: "Competing rejection." },
    ),
  ]);
  const competingFulfilled = competingSettled.filter(
    (result): result is PromiseFulfilledResult<Awaited<ReturnType<typeof approveAgreementVersion>>> =>
      result.status === "fulfilled",
  );
  const competingRejected = competingSettled.filter(
    (result): result is PromiseRejectedResult => result.status === "rejected",
  );
  assert.equal(competingFulfilled.length, 1);
  assert.equal(competingRejected.length, 1);
  assert.equal(status(409)(competingRejected[0].reason), true);
  const competingWinner = competingFulfilled[0].value;
  const competingVersion = await db.agreementVersion.findUniqueOrThrow({
    where: { id: submittedCompeting.id },
  });
  assert.equal(competingVersion.state, competingWinner.outcome);
  assert.equal(
    (await db.clothingItem.findUniqueOrThrow({ where: { id: itemCompetingFixture.item.id } }))
      .effectiveAgreementVersionId,
    competingWinner.outcome === "APPROVED" ? submittedCompeting.id : null,
  );
  assert.equal(
    await db.agreementDecision.count({ where: { clothingItemId: itemCompetingFixture.item.id } }),
    1,
  );

  stage = "concurrent client approval and tailor withdrawal serialize under the item lock";
  const withdrawRaceSettled = await Promise.allSettled([
    approveAgreementVersion(
      db,
      clientASession,
      accessA.relationship.id,
      submittedWithdrawRace.id,
      {},
    ),
    withdrawAgreementVersion(
      db,
      tailorSession(tailorA.id),
      orderA.id,
      itemWithdrawRaceFixture.item.id,
      submittedWithdrawRace.id,
      { reason: "Concurrent withdrawal." },
    ),
  ]);
  const withdrawRaceFulfilled = withdrawRaceSettled.filter(
    (result): result is PromiseFulfilledResult<Awaited<ReturnType<typeof approveAgreementVersion>>> =>
      result.status === "fulfilled",
  );
  const withdrawRaceRejected = withdrawRaceSettled.filter(
    (result): result is PromiseRejectedResult => result.status === "rejected",
  );
  assert.equal(withdrawRaceFulfilled.length, 1);
  assert.equal(withdrawRaceRejected.length, 1);
  assert.equal(status(409)(withdrawRaceRejected[0].reason), true);
  const withdrawRaceWinner = withdrawRaceFulfilled[0].value;
  const withdrawRaceVersion = await db.agreementVersion.findUniqueOrThrow({
    where: { id: submittedWithdrawRace.id },
  });
  assert.equal(withdrawRaceVersion.state, withdrawRaceWinner.outcome);
  assert.equal(
    (await db.clothingItem.findUniqueOrThrow({ where: { id: itemWithdrawRaceFixture.item.id } }))
      .effectiveAgreementVersionId,
    withdrawRaceWinner.outcome === "APPROVED" ? submittedWithdrawRace.id : null,
  );
  assert.equal(
    await db.agreementDecision.count({
      where: { clothingItemId: itemWithdrawRaceFixture.item.id },
    }),
    1,
  );

  stage = "concurrent submission and client approval serialize without allocating a new version";
  const submitRaceSettled = await Promise.allSettled([
    approveAgreementVersion(
      db,
      clientASession,
      accessA.relationship.id,
      submittedSubmitRace.id,
      {},
    ),
    submitNewVersion(
      tailorA.id,
      orderA.id,
      itemSubmitRaceFixture.item.id,
      itemSubmitRaceFixture.item.revision,
      itemSubmitRaceFixture.pictures,
    ),
  ]);
  const submitRaceApproval = submitRaceSettled[0];
  const submitRaceSubmission = submitRaceSettled[1];
  assert.equal(submitRaceApproval.status, "fulfilled");
  if (submitRaceApproval.status === "fulfilled") {
    assert.equal(submitRaceApproval.value.outcome, "APPROVED");
  }
  assert.equal(submitRaceSubmission.status, "rejected");
  if (submitRaceSubmission.status === "rejected") {
    assert.equal(status(409)(submitRaceSubmission.reason), true);
  }
  assert.equal(
    await db.agreementVersion.count({ where: { clothingItemId: itemSubmitRaceFixture.item.id } }),
    1,
  );
  assert.equal(
    (await db.clothingItem.findUniqueOrThrow({ where: { id: itemSubmitRaceFixture.item.id } }))
      .effectiveAgreementVersionId,
    submittedSubmitRace.id,
  );

  stage = "rejection and withdrawal preserve a previously approved effective pointer";
  const approvePreserveReject = await approveAgreementVersion(
    db,
    clientASession,
    accessA.relationship.id,
    submittedPreserveReject.id,
    {},
  );
  assert.equal(approvePreserveReject.outcome, "APPROVED");
  const v1PreserveReject = await db.agreementVersion.findUniqueOrThrow({
    where: { id: submittedPreserveReject.id },
  });
  const v2PreserveReject = await db.agreementVersion.create({
    data: {
      businessId: v1PreserveReject.businessId,
      customerId: v1PreserveReject.customerId,
      orderId: v1PreserveReject.orderId,
      clothingItemId: v1PreserveReject.clothingItemId,
      version: 2,
      state: "SUBMITTED",
      description: "Direct amendment rejected while v1 stays effective",
      notes: v1PreserveReject.notes,
      fabricNotes: v1PreserveReject.fabricNotes,
      styleNotes: v1PreserveReject.styleNotes,
      price: v1PreserveReject.price,
      deliveryDate: v1PreserveReject.deliveryDate,
      measurementVersionId: v1PreserveReject.measurementVersionId,
      sourceRevision: v1PreserveReject.sourceRevision + 1,
      idempotencyKey: "amendment-" + randomUUID(),
      requestFingerprint: "b".repeat(64),
    },
  });
  const v1PreserveRejectImages = await db.agreementVersionImage.findMany({
    where: { agreementVersionId: v1PreserveReject.id },
  });
  await db.agreementVersionImage.createMany({
    data: v1PreserveRejectImages.map((image) => ({
      agreementVersionId: v2PreserveReject.id,
      businessId: image.businessId,
      orderId: image.orderId,
      clothingItemId: image.clothingItemId,
      kind: image.kind,
      assetId: image.assetId,
    })),
  });
  const rejectedPreservingPointer = await rejectAgreementVersion(
    db,
    clientASession,
    accessA.relationship.id,
    v2PreserveReject.id,
    {},
  );
  assert.equal(rejectedPreservingPointer.outcome, "REJECTED");
  assert.equal(rejectedPreservingPointer.reason, null);
  assert.equal(
    (await db.clothingItem.findUniqueOrThrow({ where: { id: itemPreserveRejectFixture.item.id } }))
      .effectiveAgreementVersionId,
    submittedPreserveReject.id,
  );
  const preservedRejectV1 = await getItemAgreementVersion(
    db,
    tailorSession(tailorA.id),
    orderA.id,
    itemPreserveRejectFixture.item.id,
    submittedPreserveReject.id,
  );
  const preservedRejectV2 = await getItemAgreementVersion(
    db,
    tailorSession(tailorA.id),
    orderA.id,
    itemPreserveRejectFixture.item.id,
    v2PreserveReject.id,
  );
  assert.equal(preservedRejectV1.effective, true);
  assert.equal(preservedRejectV1.state, "APPROVED");
  assert.equal(preservedRejectV2.effective, false);
  assert.equal(preservedRejectV2.state, "REJECTED");
  assert.deepEqual(preservedRejectV2.decision, {
    outcome: "REJECTED",
    actorType: "CLIENT",
    reason: null,
    decidedAt: rejectedPreservingPointer.decidedAt,
  });

  const approvePreserveWithdraw = await approveAgreementVersion(
    db,
    clientASession,
    accessA.relationship.id,
    submittedPreserveWithdraw.id,
    {},
  );
  assert.equal(approvePreserveWithdraw.outcome, "APPROVED");
  const v1PreserveWithdraw = await db.agreementVersion.findUniqueOrThrow({
    where: { id: submittedPreserveWithdraw.id },
  });
  const v2PreserveWithdraw = await db.agreementVersion.create({
    data: {
      businessId: v1PreserveWithdraw.businessId,
      customerId: v1PreserveWithdraw.customerId,
      orderId: v1PreserveWithdraw.orderId,
      clothingItemId: v1PreserveWithdraw.clothingItemId,
      version: 2,
      state: "SUBMITTED",
      description: "Direct amendment withdrawn while v1 stays effective",
      notes: v1PreserveWithdraw.notes,
      fabricNotes: v1PreserveWithdraw.fabricNotes,
      styleNotes: v1PreserveWithdraw.styleNotes,
      price: v1PreserveWithdraw.price,
      deliveryDate: v1PreserveWithdraw.deliveryDate,
      measurementVersionId: v1PreserveWithdraw.measurementVersionId,
      sourceRevision: v1PreserveWithdraw.sourceRevision + 1,
      idempotencyKey: "amendment-" + randomUUID(),
      requestFingerprint: "c".repeat(64),
    },
  });
  const v1PreserveWithdrawImages = await db.agreementVersionImage.findMany({
    where: { agreementVersionId: v1PreserveWithdraw.id },
  });
  await db.agreementVersionImage.createMany({
    data: v1PreserveWithdrawImages.map((image) => ({
      agreementVersionId: v2PreserveWithdraw.id,
      businessId: image.businessId,
      orderId: image.orderId,
      clothingItemId: image.clothingItemId,
      kind: image.kind,
      assetId: image.assetId,
    })),
  });
  const withdrawnPreservingPointer = await withdrawAgreementVersion(
    db,
    tailorSession(tailorA.id),
    orderA.id,
    itemPreserveWithdrawFixture.item.id,
    v2PreserveWithdraw.id,
    { reason: "Preserve approved version while withdrawing amendment." },
  );
  assert.equal(withdrawnPreservingPointer.outcome, "WITHDRAWN");
  assert.equal(
    (await db.clothingItem.findUniqueOrThrow({
      where: { id: itemPreserveWithdrawFixture.item.id },
    })).effectiveAgreementVersionId,
    submittedPreserveWithdraw.id,
  );
  const preservedWithdrawV2 = await getItemAgreementVersion(
    db,
    tailorSession(tailorA.id),
    orderA.id,
    itemPreserveWithdrawFixture.item.id,
    v2PreserveWithdraw.id,
  );
  assert.equal(preservedWithdrawV2.effective, false);
  assert.equal(preservedWithdrawV2.state, "WITHDRAWN");
  assert.deepEqual(preservedWithdrawV2.decision, {
    outcome: "WITHDRAWN",
    actorType: "TAILOR",
    reason: "Preserve approved version while withdrawing amendment.",
    decidedAt: withdrawnPreservingPointer.decidedAt,
  });

  stage = "client decision serializes with relationship revocation and revalidates after the lock";
  let releaseRevocationHold = () => {};
  const revocationHoldDone = new Promise<void>((resolve) => {
    releaseRevocationHold = resolve;
  });
  let markRevocationLocked = () => {};
  const revocationLocked = new Promise<void>((resolve) => {
    markRevocationLocked = resolve;
  });
  const holdingRevocation = db.$transaction(
    async (transaction) => {
      const userRows = await transaction.$queryRaw<Array<{ id: string }>>`
        SELECT "id" FROM "User"
        WHERE "id" = ${clientA2.id}
        FOR UPDATE`;
      assert.equal(userRows[0]?.id, clientA2.id);
      const customerRows = await transaction.$queryRaw<Array<{ id: string }>>`
        SELECT "id" FROM "Customer"
        WHERE "id" = ${customerA2.id} AND "businessId" = ${businessA.id}
        FOR UPDATE`;
      assert.equal(customerRows[0]?.id, customerA2.id);
      const relationshipRows = await transaction.$queryRaw<Array<{ id: string }>>`
        SELECT "id" FROM "ClientRelationship"
        WHERE "id" = ${accessA2.relationship.id}
        FOR UPDATE`;
      assert.equal(relationshipRows[0]?.id, accessA2.relationship.id);
      markRevocationLocked();
      await revocationHoldDone;
      const revokedAt = new Date(Math.max(Date.now(), accessA2.relationship.authorizedAt.getTime()));
      await transaction.clientRelationship.update({
        where: { id: accessA2.relationship.id },
        data: { state: "REVOKED", revokedAt, updatedAt: revokedAt },
      });
    },
    { timeout: 15_000 },
  );
  let waitingRevocationApproval: ReturnType<typeof approveAgreementVersion> | undefined;
  try {
    await revocationLocked;
    waitingRevocationApproval = approveAgreementVersion(
      db,
      clientA2Session,
      accessA2.relationship.id,
      submittedRevocationRace.id,
      {},
    );
    await waitForBlockedBackend();
  } catch (error) {
    releaseRevocationHold();
    await holdingRevocation.catch(() => {});
    await waitingRevocationApproval?.catch(() => {});
    throw error;
  }
  releaseRevocationHold();
  await holdingRevocation;
  await assert.rejects(waitingRevocationApproval!, status(404));
  assert.equal(
    await db.agreementDecision.count({
      where: { clothingItemId: itemRevocationRaceFixture.item.id },
    }),
    0,
  );
  assert.equal(
    (await db.agreementVersion.findUniqueOrThrow({ where: { id: submittedRevocationRace.id } }))
      .state,
    "SUBMITTED",
  );
  assert.equal(
    (await db.clothingItem.findUniqueOrThrow({ where: { id: itemRevocationRaceFixture.item.id } }))
      .effectiveAgreementVersionId,
    null,
  );
  assert.equal(
    (await db.clientRelationship.findUniqueOrThrow({ where: { id: accessA2.relationship.id } }))
      .state,
    "REVOKED",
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
  console.error("Agreement decisions integration check failed: " + detail);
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
      await db.agreementDecision.deleteMany({
        where: { agreementVersionId: { in: agreementIds } },
      });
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
      "Agreement decisions fixture cleanup failed; review this test's synthetic fixtures. " +
        sanitizedDiagnostic("fixture cleanup", error),
    );
  }
  await db.$disconnect();
}
if (failed) process.exitCode = 1;
else console.log(
  "Guarded agreement-decisions integration passed: authorization boundaries, atomic approval/rejection/withdrawal, effective selection and preservation, idempotent retries and conflicts, resubmission policy, rollback, item-lock and relationship-revocation serialization, and expanded retrieval with allowlisted decision metadata. Only synthetic fixtures were used.",
);
