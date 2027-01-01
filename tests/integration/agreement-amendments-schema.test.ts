import assert, { AssertionError } from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { approvedAuthTarget, openApprovedAuthDatabase } from "../helpers/approved-auth-database.ts";
import type { Prisma as PrismaTypes } from "../../src/generated/prisma/client.ts";

const target = (() => {
  try {
    return approvedAuthTarget(process.argv.slice(2));
  } catch {
    console.error(
      "Agreement amendment schema database tests refused. Supply --allow-write --database APPROVED_NAME_test for the isolated local test database.",
    );
    process.exit(1);
  }
})();
const db = await openApprovedAuthDatabase(target).catch(() => {
  console.error("Agreement amendment schema test database identity or isolation could not be verified.");
  process.exit(1);
});

// Load the generated client only after the database guard has accepted the target.
const { Prisma } = await import("../../src/generated/prisma/client.ts");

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

const checkFailure = (name: string) => (error: unknown) =>
  prismaCode(error) === "P2039" &&
  driverCause(error)?.originalCode === "23514" &&
  (constraintName(error) === name || driverText(error).includes(`check constraint "${name}"`));

const uniqueFailure = (...names: string[]) => (error: unknown) =>
  prismaCode(error) === "P2002" &&
  driverCause(error)?.originalCode === "23505" &&
  names.some(
    (name) => constraintName(error) === name || driverText(error).includes(`unique constraint "${name}"`),
  );

const foreignKeyFailure = (...names: string[]) => (error: unknown) => {
  const cause = driverCause(error);
  return (
    prismaCode(error) === "P2003" &&
    (cause?.originalCode === "23503" || cause?.originalCode === "23001") &&
    names.some(
      (name) => constraintName(error) === name || driverText(error).includes(`foreign key constraint "${name}"`),
    )
  );
};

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

async function expectRejection(
  label: string,
  operation: () => Promise<unknown>,
  expected: (error: unknown) => boolean,
): Promise<void> {
  testCase = label;
  try {
    await operation();
  } catch (error) {
    if (expected(error)) return;
    throw new SanitizedTestFailure("Unexpected database rejection: " + sanitizedDiagnostic(label, error));
  }
  throw new SanitizedTestFailure(
    "Expected a database rejection but the write succeeded: " + sanitizedDiagnostic(label, undefined),
  );
}

let stage = "fixture creation";
let testCase = "fixture setup";
let failed = false;

const ids = {
  tailorA: randomUUID(),
  tailorB: randomUUID(),
  clientUser: randomUUID(),
  actorUser: randomUUID(),
  recorderUser: randomUUID(),
  businessA: randomUUID(),
  businessB: randomUUID(),
  customerA: randomUUID(),
  customerB: randomUUID(),
  measurementA: randomUUID(),
  measurementB: randomUUID(),
  orderA: randomUUID(),
  orderB: randomUUID(),
  verifiedEmail: randomUUID(),
  invitation: randomUUID(),
  relationship: randomUUID(),
};

const userIds = [ids.tailorA, ids.tailorB, ids.clientUser, ids.actorUser, ids.recorderUser];
const businessIds = [ids.businessA, ids.businessB];
const customerIds = [ids.customerA, ids.customerB];
const measurementIds = [ids.measurementA, ids.measurementB];
const orderIds = [ids.orderA, ids.orderB];
const verifiedEmailIds = [ids.verifiedEmail];
const invitationIds = [ids.invitation];
const relationshipIds = [ids.relationship];

const itemMainA = randomUUID();
const itemSecondA = randomUUID();
const itemErrorsA = randomUUID();
const itemB = randomUUID();
const itemIds = [itemMainA, itemSecondA, itemErrorsA, itemB];

const baseVersionA = randomUUID();
const replacementVersionA = randomUUID();
const rejectedReplacementVersionA = randomUUID();
const baseVersionSecondA = randomUUID();
const replacementVersionSecondA = randomUUID();
const unlinkedVersionSecondA = randomUUID();
const baseVersionErrorsA = randomUUID();
const replacementVersionErrorsA = randomUUID();
const versionB = randomUUID();
const agreementIds = [
  baseVersionA,
  replacementVersionA,
  rejectedReplacementVersionA,
  baseVersionSecondA,
  replacementVersionSecondA,
  unlinkedVersionSecondA,
  baseVersionErrorsA,
  replacementVersionErrorsA,
  versionB,
];

const requestOpenId = randomUUID();
const requestDeclinedNullId = randomUUID();
const requestDeclinedReasonId = randomUUID();
const requestWithdrawnId = randomUUID();
const requestErrorsId = randomUUID();
const requestIds: string[] = [
  requestOpenId,
  requestDeclinedNullId,
  requestDeclinedReasonId,
  requestWithdrawnId,
  requestErrorsId,
];

const amendmentValidId = randomUUID();
const amendmentWithoutRequestId = randomUUID();
const amendmentSecondLinkId = randomUUID();
const amendmentIds = [amendmentValidId, amendmentWithoutRequestId, amendmentSecondLinkId];

const clientEmail = ids.clientUser + "@example.invalid";
const hex64 = () => randomUUID().replaceAll("-", "").repeat(2);

function agreementData(
  id: string,
  clothingItemId: string,
  businessId: string,
  customerId: string,
  orderId: string,
  measurementVersionId: string,
  version: number,
  overrides: Partial<PrismaTypes.AgreementVersionUncheckedCreateInput> = {},
): PrismaTypes.AgreementVersionUncheckedCreateInput {
  return {
    id,
    businessId,
    customerId,
    orderId,
    clothingItemId,
    version,
    state: "SUBMITTED",
    description: "Synthetic amendment schema agreement terms",
    notes: "Synthetic amendment schema notes.",
    fabricNotes: null,
    styleNotes: null,
    price: new Prisma.Decimal("125.50"),
    deliveryDate: new Date("2030-01-15T00:00:00.000Z"),
    measurementVersionId,
    sourceRevision: 0,
    idempotencyKey: "amendment-schema-" + id,
    requestFingerprint: "a".repeat(64),
    ...overrides,
  };
}

function requestData(
  overrides: Partial<PrismaTypes.AgreementChangeRequestUncheckedCreateInput> = {},
): PrismaTypes.AgreementChangeRequestUncheckedCreateInput {
  return {
    id: randomUUID(),
    businessId: ids.businessA,
    customerId: ids.customerA,
    orderId: ids.orderA,
    clothingItemId: itemErrorsA,
    effectiveAgreementVersionId: baseVersionErrorsA,
    message: "Synthetic change request message.",
    state: "OPEN",
    submittedByUserId: ids.clientUser,
    clientRelationshipId: ids.relationship,
    resolutionReason: null,
    resolvedByUserId: null,
    resolvedAt: null,
    idempotencyKey: "request-" + randomUUID(),
    requestFingerprint: "b".repeat(64),
    ...overrides,
  };
}

function amendmentData(
  overrides: Partial<PrismaTypes.AgreementAmendmentUncheckedCreateInput> = {},
): PrismaTypes.AgreementAmendmentUncheckedCreateInput {
  return {
    id: randomUUID(),
    businessId: ids.businessA,
    customerId: ids.customerA,
    orderId: ids.orderA,
    clothingItemId: itemErrorsA,
    agreementVersionId: replacementVersionErrorsA,
    baseAgreementVersionId: baseVersionErrorsA,
    changeRequestId: null,
    reason: "Synthetic amendment reason.",
    recordedByUserId: ids.tailorA,
    ...overrides,
  };
}

try {
  for (const [id, label] of [
    [ids.tailorA, "tailor A"],
    [ids.tailorB, "tailor B"],
    [ids.clientUser, "client"],
    [ids.actorUser, "resolver"],
    [ids.recorderUser, "recorder"],
  ] as const) {
    await db.user.create({
      data: {
        id,
        name: "Synthetic " + label,
        email: id + "@example.invalid",
        emailVerified: true,
      },
    });
  }

  stage = "business, customer, measurement, order and item fixtures";
  await db.business.create({
    data: {
      id: ids.businessA,
      name: "Synthetic amendment studio A",
      contactEmail: ids.businessA + "@example.invalid",
      ownerId: ids.tailorA,
    },
  });
  await db.business.create({
    data: {
      id: ids.businessB,
      name: "Synthetic amendment studio B",
      contactEmail: ids.businessB + "@example.invalid",
      ownerId: ids.tailorB,
    },
  });
  await db.customer.create({
    data: { id: ids.customerA, businessId: ids.businessA, fullName: "Synthetic amendment customer A" },
  });
  await db.customer.create({
    data: { id: ids.customerB, businessId: ids.businessB, fullName: "Synthetic amendment customer B" },
  });
  await db.measurementVersion.create({
    data: {
      id: ids.measurementA,
      businessId: ids.businessA,
      customerId: ids.customerA,
      version: 1,
      unit: "CENTIMETRES",
    },
  });
  await db.measurementVersion.create({
    data: {
      id: ids.measurementB,
      businessId: ids.businessB,
      customerId: ids.customerB,
      version: 1,
      unit: "CENTIMETRES",
    },
  });
  await db.order.create({ data: { id: ids.orderA, businessId: ids.businessA, customerId: ids.customerA } });
  await db.order.create({ data: { id: ids.orderB, businessId: ids.businessB, customerId: ids.customerB } });

  for (const id of [itemMainA, itemSecondA, itemErrorsA]) {
    await db.clothingItem.create({
      data: {
        id,
        orderId: ids.orderA,
        customerId: ids.customerA,
        description: "Synthetic amendment clothing item",
      },
    });
  }
  await db.clothingItem.create({
    data: {
      id: itemB,
      orderId: ids.orderB,
      customerId: ids.customerB,
      description: "Synthetic amendment clothing item B",
    },
  });

  stage = "client relationship fixture";
  const invitationCreatedAt = new Date(Date.now() - 120_000);
  const invitationAcceptedAt = new Date(invitationCreatedAt.getTime() + 60_000);
  const invitationExpiresAt = new Date(invitationCreatedAt.getTime() + 72 * 60 * 60 * 1000);
  await db.verifiedEmail.create({
    data: {
      id: ids.verifiedEmail,
      userId: ids.clientUser,
      email: clientEmail,
      verifiedAt: new Date(),
    },
  });
  await db.clientInvitation.create({
    data: {
      id: ids.invitation,
      businessId: ids.businessA,
      customerId: ids.customerA,
      email: clientEmail,
      tokenHash: hex64(),
      state: "ACCEPTED",
      deliveryState: "PENDING",
      expiresAt: invitationExpiresAt,
      acceptedAt: invitationAcceptedAt,
      acceptedByUserId: ids.clientUser,
      acceptedEmailId: ids.verifiedEmail,
      createdAt: invitationCreatedAt,
    },
  });
  const relationshipCreatedAt = new Date(Date.now() - 30_000);
  const relationshipAuthorizedAt = new Date(relationshipCreatedAt.getTime() + 5_000);
  await db.clientRelationship.create({
    data: {
      id: ids.relationship,
      businessId: ids.businessA,
      customerId: ids.customerA,
      userId: ids.clientUser,
      invitationId: ids.invitation,
      verifiedEmailId: ids.verifiedEmail,
      email: clientEmail,
      state: "ACTIVE",
      authorizedAt: relationshipAuthorizedAt,
      createdAt: relationshipCreatedAt,
      updatedAt: relationshipAuthorizedAt,
    },
  });

  stage = "Task 11 and Task 12 agreement compatibility fixtures";
  await db.agreementVersion.create({
    data: agreementData(baseVersionA, itemMainA, ids.businessA, ids.customerA, ids.orderA, ids.measurementA, 1, {
      state: "APPROVED",
    }),
  });
  await db.agreementVersion.create({
    data: agreementData(replacementVersionA, itemMainA, ids.businessA, ids.customerA, ids.orderA, ids.measurementA, 2),
  });
  await db.agreementVersion.create({
    data: agreementData(
      rejectedReplacementVersionA,
      itemMainA,
      ids.businessA,
      ids.customerA,
      ids.orderA,
      ids.measurementA,
      3,
      { state: "REJECTED" },
    ),
  });
  await db.agreementVersion.create({
    data: agreementData(
      baseVersionSecondA,
      itemSecondA,
      ids.businessA,
      ids.customerA,
      ids.orderA,
      ids.measurementA,
      1,
      { state: "APPROVED" },
    ),
  });
  await db.agreementVersion.create({
    data: agreementData(
      replacementVersionSecondA,
      itemSecondA,
      ids.businessA,
      ids.customerA,
      ids.orderA,
      ids.measurementA,
      2,
    ),
  });
  await db.agreementVersion.create({
    data: agreementData(
      unlinkedVersionSecondA,
      itemSecondA,
      ids.businessA,
      ids.customerA,
      ids.orderA,
      ids.measurementA,
      3,
      { state: "REJECTED" },
    ),
  });
  await db.agreementVersion.create({
    data: agreementData(
      baseVersionErrorsA,
      itemErrorsA,
      ids.businessA,
      ids.customerA,
      ids.orderA,
      ids.measurementA,
      1,
      { state: "APPROVED" },
    ),
  });
  await db.agreementVersion.create({
    data: agreementData(
      replacementVersionErrorsA,
      itemErrorsA,
      ids.businessA,
      ids.customerA,
      ids.orderA,
      ids.measurementA,
      2,
    ),
  });
  await db.agreementVersion.create({
    data: agreementData(versionB, itemB, ids.businessB, ids.customerB, ids.orderB, ids.measurementB, 1, {
      state: "APPROVED",
    }),
  });

  await db.agreementDecision.create({
    data: {
      agreementVersionId: baseVersionA,
      businessId: ids.businessA,
      customerId: ids.customerA,
      orderId: ids.orderA,
      clothingItemId: itemMainA,
      outcome: "APPROVED",
      actorType: "CLIENT",
      actorUserId: ids.clientUser,
      clientRelationshipId: ids.relationship,
      reason: null,
    },
  });
  for (const [itemId, versionId] of [
    [itemMainA, baseVersionA],
    [itemSecondA, baseVersionSecondA],
    [itemErrorsA, baseVersionErrorsA],
    [itemB, versionB],
  ] as const) {
    await db.clothingItem.update({
      where: { id: itemId },
      data: { effectiveAgreementVersionId: versionId },
    });
  }

  stage = "valid change requests and resolutions";
  const openRequest = await db.agreementChangeRequest.create({
    data: requestData({
      id: requestOpenId,
      clothingItemId: itemMainA,
      effectiveAgreementVersionId: baseVersionA,
      message: "m".repeat(500),
      idempotencyKey: "change-request-open-key",
      requestFingerprint: "c".repeat(64),
    }),
  });
  assert.equal(openRequest.state, "OPEN");
  assert.equal(openRequest.effectiveAgreementVersionId, baseVersionA);
  assert.equal(openRequest.message.length, 500);
  assert.equal(openRequest.resolutionReason, null);
  assert.equal(openRequest.resolvedByUserId, null);
  assert.equal(openRequest.resolvedAt, null);
  assert.ok(openRequest.createdAt instanceof Date);

  const declinedNull = await db.agreementChangeRequest.create({
    data: requestData({
      id: requestDeclinedNullId,
      clothingItemId: itemMainA,
      effectiveAgreementVersionId: baseVersionA,
      state: "DECLINED",
      resolvedByUserId: ids.actorUser,
      resolvedAt: new Date("2030-02-01T10:00:00.000Z"),
      resolutionReason: null,
    }),
  });
  assert.equal(declinedNull.state, "DECLINED");
  assert.equal(declinedNull.resolvedByUserId, ids.actorUser);
  assert.equal(declinedNull.resolutionReason, null);

  const declinedReason = "d".repeat(500);
  const declinedWithReason = await db.agreementChangeRequest.create({
    data: requestData({
      id: requestDeclinedReasonId,
      clothingItemId: itemMainA,
      effectiveAgreementVersionId: baseVersionA,
      state: "DECLINED",
      resolvedByUserId: ids.tailorA,
      resolvedAt: new Date("2030-02-01T11:00:00.000Z"),
      resolutionReason: declinedReason,
    }),
  });
  assert.equal(declinedWithReason.resolutionReason, declinedReason);
  assert.equal(declinedWithReason.resolutionReason?.length, 500);

  const withdrawn = await db.agreementChangeRequest.create({
    data: requestData({
      id: requestWithdrawnId,
      clothingItemId: itemMainA,
      effectiveAgreementVersionId: baseVersionA,
      state: "WITHDRAWN",
      resolvedByUserId: ids.clientUser,
      resolvedAt: new Date("2030-02-01T12:00:00.000Z"),
    }),
  });
  assert.equal(withdrawn.state, "WITHDRAWN");
  assert.equal(withdrawn.resolutionReason, null);

  await db.agreementChangeRequest.create({
    data: requestData({
      id: requestErrorsId,
      clothingItemId: itemErrorsA,
      effectiveAgreementVersionId: baseVersionErrorsA,
    }),
  });

  stage = "valid amendment links";
  const amendmentReason = "a".repeat(500);
  const amendmentValid = await db.agreementAmendment.create({
    data: amendmentData({
      id: amendmentValidId,
      clothingItemId: itemMainA,
      agreementVersionId: replacementVersionA,
      baseAgreementVersionId: baseVersionA,
      changeRequestId: requestOpenId,
      reason: amendmentReason,
      recordedByUserId: ids.tailorA,
    }),
  });
  assert.equal(amendmentValid.agreementVersionId, replacementVersionA);
  assert.equal(amendmentValid.baseAgreementVersionId, baseVersionA);
  assert.equal(amendmentValid.changeRequestId, requestOpenId);
  assert.equal(amendmentValid.reason, amendmentReason);
  assert.equal(amendmentValid.reason.length, 500);
  assert.ok(amendmentValid.createdAt instanceof Date);
  assert.equal("state" in amendmentValid, false, "amendment rows must not store redundant state");

  await db.agreementAmendment.create({
    data: amendmentData({
      id: amendmentWithoutRequestId,
      clothingItemId: itemSecondA,
      agreementVersionId: replacementVersionSecondA,
      baseAgreementVersionId: baseVersionSecondA,
      changeRequestId: null,
      recordedByUserId: ids.recorderUser,
    }),
  });
  await db.agreementAmendment.create({
    data: amendmentData({
      id: amendmentSecondLinkId,
      clothingItemId: itemMainA,
      agreementVersionId: rejectedReplacementVersionA,
      baseAgreementVersionId: baseVersionA,
      changeRequestId: requestOpenId,
      recordedByUserId: ids.tailorA,
      reason: "Second amendment linked to the same open request",
    }),
  });
  assert.equal(
    await db.agreementAmendment.count({ where: { changeRequestId: requestOpenId } }),
    2,
    "A request may retain multiple amendment attempts after a rejection or withdrawal.",
  );

  stage = "preserved effective pointer and decision history";
  assert.equal(
    (await db.clothingItem.findUniqueOrThrow({ where: { id: itemMainA } })).effectiveAgreementVersionId,
    baseVersionA,
  );
  assert.equal(
    (await db.agreementVersion.findUniqueOrThrow({ where: { id: baseVersionA } })).state,
    "APPROVED",
  );
  assert.equal(
    (await db.agreementVersion.findUniqueOrThrow({ where: { id: replacementVersionA } })).state,
    "SUBMITTED",
  );
  assert.equal(
    await db.agreementDecision.count({ where: { agreementVersionId: baseVersionA } }),
    1,
  );

  stage = "change-request uniqueness and idempotency namespace";
  await expectRejection(
    "duplicate change-request idempotency key for one item",
    () =>
      db.agreementChangeRequest.create({
        data: requestData({
          id: randomUUID(),
          clothingItemId: itemMainA,
          effectiveAgreementVersionId: baseVersionA,
          idempotencyKey: "change-request-open-key",
        }),
      }),
    uniqueFailure("AgreementChangeRequest_clothingItemId_idempotencyKey_key"),
  );
  const otherItemSameKey = await db.agreementChangeRequest.create({
    data: requestData({
      clothingItemId: itemSecondA,
      effectiveAgreementVersionId: baseVersionSecondA,
      idempotencyKey: "change-request-open-key",
    }),
  });
  requestIds.push(otherItemSameKey.id);

  await expectRejection(
    "duplicate amendment for one replacement version",
    () =>
      db.agreementAmendment.create({
        data: amendmentData({
          id: randomUUID(),
          clothingItemId: itemMainA,
          agreementVersionId: replacementVersionA,
          baseAgreementVersionId: baseVersionA,
          changeRequestId: requestOpenId,
        }),
      }),
    uniqueFailure(
      "AgreementAmendment_agreementVersionId_key",
      "AgreementAmendment_agreementVersionId_businessId_customerId_key",
    ),
  );

  stage = "change-request message constraints";
  const whitespaceOnly = [
    ["empty", ""],
    ["space-only", "   "],
    ["tab-only", "\t\t"],
    ["newline-only", "\n\n"],
    ["mixed-whitespace", " \t\r\n "],
  ] as const;
  for (const [label, message] of [
    ...whitespaceOnly,
    ["over 500 characters", "m".repeat(501)],
  ] as const) {
    await expectRejection(
      "change request with " + label + " message",
      () =>
        db.agreementChangeRequest.create({
          data: requestData({ message }),
        }),
      checkFailure("AgreementChangeRequest_message_check"),
    );
  }

  stage = "change-request resolution constraints";
  const resolvedAt = new Date("2030-02-01T13:00:00.000Z");
  const invalidResolutionStates: Array<[string, Partial<PrismaTypes.AgreementChangeRequestUncheckedCreateInput>]> = [
    ["open request carrying a resolver", { resolvedByUserId: ids.tailorA }],
    ["open request carrying a resolution timestamp", { resolvedAt }],
    ["open request carrying a resolution reason", { resolutionReason: "Not permitted" }],
    ["declined request without a resolver", { state: "DECLINED", resolvedAt }],
    ["declined request without a timestamp", { state: "DECLINED", resolvedByUserId: ids.tailorA }],
    [
      "withdrawn request without a resolver",
      { state: "WITHDRAWN", resolvedAt },
    ],
    [
      "withdrawn request without a timestamp",
      { state: "WITHDRAWN", resolvedByUserId: ids.clientUser },
    ],
    [
      "withdrawn request carrying a reason",
      {
        state: "WITHDRAWN",
        resolvedByUserId: ids.clientUser,
        resolvedAt,
        resolutionReason: "Not permitted on withdrawal",
      },
    ],
  ];
  for (const [label, overrides] of invalidResolutionStates) {
    await expectRejection(
      label,
      () =>
        db.agreementChangeRequest.create({
          data: requestData(overrides),
        }),
      checkFailure("AgreementChangeRequest_resolution_state_check"),
    );
  }

  for (const [label, reason] of [
    ...whitespaceOnly,
    ["over 500 characters", "d".repeat(501)],
  ] as const) {
    await expectRejection(
      "declined request with " + label + " reason",
      () =>
        db.agreementChangeRequest.create({
          data: requestData({
            state: "DECLINED",
            resolvedByUserId: ids.tailorA,
            resolvedAt,
            resolutionReason: reason,
          }),
        }),
      checkFailure("AgreementChangeRequest_resolution_reason_check"),
    );
  }

  stage = "amendment reason and version constraints";
  for (const [label, reason] of [
    ...whitespaceOnly,
    ["over 500 characters", "a".repeat(501)],
  ] as const) {
    await expectRejection(
      "amendment with " + label + " reason",
      () =>
        db.agreementAmendment.create({
          data: amendmentData({ reason }),
        }),
      checkFailure("AgreementAmendment_reason_check"),
    );
  }
  await expectRejection(
    "amendment replacing its own base version",
    () =>
      db.agreementAmendment.create({
        data: amendmentData({
          agreementVersionId: baseVersionErrorsA,
          baseAgreementVersionId: baseVersionErrorsA,
        }),
      }),
    checkFailure("AgreementAmendment_versions_differ_check"),
  );

  stage = "change-request exact-scope foreign keys";
  await expectRejection(
    "change request referencing an effective agreement for another item",
    () =>
      db.agreementChangeRequest.create({
        data: requestData({
          effectiveAgreementVersionId: replacementVersionSecondA,
        }),
      }),
    foreignKeyFailure("AgreementChangeRequest_effectiveAgreementVersionId_busines_fkey"),
  );
  await expectRejection(
    "change request referencing a missing effective agreement",
    () =>
      db.agreementChangeRequest.create({
        data: requestData({ effectiveAgreementVersionId: randomUUID() }),
      }),
    foreignKeyFailure("AgreementChangeRequest_effectiveAgreementVersionId_busines_fkey"),
  );
  await expectRejection(
    "change request submitter not matching the linked relationship identity",
    () =>
      db.agreementChangeRequest.create({
        data: requestData({ submittedByUserId: ids.tailorA }),
      }),
    foreignKeyFailure("AgreementChangeRequest_clientRelationshipId_businessId_cus_fkey"),
  );
  await expectRejection(
    "change request with a missing submitting user",
    () =>
      db.agreementChangeRequest.create({
        data: requestData({ submittedByUserId: randomUUID() }),
      }),
    foreignKeyFailure(
      "AgreementChangeRequest_submittedByUserId_fkey",
      "AgreementChangeRequest_clientRelationshipId_businessId_cus_fkey",
    ),
  );
  await expectRejection(
    "change request with a missing client relationship",
    () =>
      db.agreementChangeRequest.create({
        data: requestData({ clientRelationshipId: randomUUID() }),
      }),
    foreignKeyFailure("AgreementChangeRequest_clientRelationshipId_businessId_cus_fkey"),
  );
  await expectRejection(
    "declined change request with a missing resolver user",
    () =>
      db.agreementChangeRequest.create({
        data: requestData({
          state: "DECLINED",
          resolvedByUserId: randomUUID(),
          resolvedAt,
        }),
      }),
    foreignKeyFailure("AgreementChangeRequest_resolvedByUserId_fkey"),
  );
  await expectRejection(
    "change request outside its order, customer, business and item scope",
    () =>
      db.agreementChangeRequest.create({
        data: requestData({
          businessId: ids.businessB,
          customerId: ids.customerB,
          orderId: ids.orderB,
          clothingItemId: itemB,
          effectiveAgreementVersionId: versionB,
        }),
      }),
    foreignKeyFailure(
      "AgreementChangeRequest_orderId_customerId_businessId_fkey",
      "AgreementChangeRequest_clothingItemId_orderId_fkey",
      "AgreementChangeRequest_effectiveAgreementVersionId_busines_fkey",
      "AgreementChangeRequest_clientRelationshipId_businessId_cus_fkey",
    ),
  );

  stage = "amendment exact-scope foreign keys";
  await expectRejection(
    "amendment whose replacement version belongs to another item",
    () =>
      db.agreementAmendment.create({
        data: amendmentData({ agreementVersionId: unlinkedVersionSecondA }),
      }),
    foreignKeyFailure("AgreementAmendment_agreementVersionId_businessId_customerI_fkey"),
  );
  await expectRejection(
    "amendment whose base version belongs to another item",
    () =>
      db.agreementAmendment.create({
        data: amendmentData({ baseAgreementVersionId: baseVersionSecondA }),
      }),
    foreignKeyFailure("AgreementAmendment_baseAgreementVersionId_businessId_custo_fkey"),
  );
  await expectRejection(
    "amendment linked to a change request from another item",
    () =>
      db.agreementAmendment.create({
        data: amendmentData({ changeRequestId: requestOpenId }),
      }),
    foreignKeyFailure("AgreementAmendment_changeRequestId_businessId_customerId_o_fkey"),
  );
  await expectRejection(
    "amendment referencing a missing replacement version",
    () =>
      db.agreementAmendment.create({
        data: amendmentData({ agreementVersionId: randomUUID() }),
      }),
    foreignKeyFailure("AgreementAmendment_agreementVersionId_businessId_customerI_fkey"),
  );
  await expectRejection(
    "amendment referencing a missing base version",
    () =>
      db.agreementAmendment.create({
        data: amendmentData({ baseAgreementVersionId: randomUUID() }),
      }),
    foreignKeyFailure("AgreementAmendment_baseAgreementVersionId_businessId_custo_fkey"),
  );
  await expectRejection(
    "amendment referencing a missing change request",
    () =>
      db.agreementAmendment.create({
        data: amendmentData({ changeRequestId: randomUUID() }),
      }),
    foreignKeyFailure("AgreementAmendment_changeRequestId_businessId_customerId_o_fkey"),
  );
  await expectRejection(
    "amendment with a missing recording tailor identity",
    () =>
      db.agreementAmendment.create({
        data: amendmentData({ recordedByUserId: randomUUID() }),
      }),
    foreignKeyFailure("AgreementAmendment_recordedByUserId_fkey"),
  );

  stage = "restrictive historical deletion";
  await expectRejection(
    "deleting an agreement version referenced as a change request effective agreement",
    () => db.agreementVersion.delete({ where: { id: baseVersionA } }),
    foreignKeyFailure(
      "AgreementChangeRequest_effectiveAgreementVersionId_busines_fkey",
      "AgreementAmendment_baseAgreementVersionId_businessId_custo_fkey",
      "ClothingItem_effectiveAgreementVersionId_id_orderId_custom_fkey",
    ),
  );
  await expectRejection(
    "deleting an agreement version referenced as an amendment replacement",
    () => db.agreementVersion.delete({ where: { id: replacementVersionA } }),
    foreignKeyFailure("AgreementAmendment_agreementVersionId_businessId_customerI_fkey"),
  );
  await expectRejection(
    "deleting a change request referenced by an amendment",
    () => db.agreementChangeRequest.delete({ where: { id: requestOpenId } }),
    foreignKeyFailure("AgreementAmendment_changeRequestId_businessId_customerId_o_fkey"),
  );
  await expectRejection(
    "deleting a user referenced as a change-request resolver",
    () => db.user.delete({ where: { id: ids.actorUser } }),
    foreignKeyFailure("AgreementChangeRequest_resolvedByUserId_fkey"),
  );
  await expectRejection(
    "deleting a user referenced as an amendment recorder",
    () => db.user.delete({ where: { id: ids.recorderUser } }),
    foreignKeyFailure("AgreementAmendment_recordedByUserId_fkey"),
  );
  await expectRejection(
    "deleting a client relationship referenced by change requests",
    () => db.clientRelationship.delete({ where: { id: ids.relationship } }),
    foreignKeyFailure(
      "AgreementChangeRequest_clientRelationshipId_businessId_cus_fkey",
      "AgreementDecision_clientRelationshipId_businessId_customer_fkey",
    ),
  );
  assert.equal(await db.agreementVersion.count({ where: { id: { in: agreementIds } } }), agreementIds.length);
  assert.equal(await db.agreementChangeRequest.count({ where: { id: { in: requestIds } } }), requestIds.length);
  assert.equal(await db.agreementAmendment.count({ where: { id: { in: amendmentIds } } }), amendmentIds.length);
  assert.equal(await db.user.count({ where: { id: ids.actorUser } }), 1);
  assert.equal(await db.user.count({ where: { id: ids.recorderUser } }), 1);
  assert.equal(await db.clientRelationship.count({ where: { id: ids.relationship } }), 1);

  stage = "preserved Task 11 pending-version uniqueness";
  await expectRejection(
    "second pending submitted version for one clothing item",
    () =>
      db.agreementVersion.create({
        data: agreementData(
          randomUUID(),
          itemMainA,
          ids.businessA,
          ids.customerA,
          ids.orderA,
          ids.measurementA,
          4,
          { idempotencyKey: "second-pending-" + randomUUID() },
        ),
      }),
    uniqueFailure("AgreementVersion_one_submitted_per_item_key"),
  );
  assert.equal(
    await db.agreementVersion.count({ where: { clothingItemId: itemMainA, state: "SUBMITTED" } }),
    1,
  );
} catch (error) {
  failed = true;
  const detail = error instanceof SanitizedTestFailure
    ? error.message
    : sanitizedDiagnostic(testCase, error) +
      (error instanceof AssertionError
        ? " assertion=" + JSON.stringify(error.message.split(/\n+Caught error:/)[0])
        : "");
  console.error("Agreement amendment schema integration check failed: " + detail);
} finally {
  try {
    await db.agreementAmendment.deleteMany({ where: { id: { in: amendmentIds } } });
    await db.agreementChangeRequest.deleteMany({ where: { id: { in: requestIds } } });
    await db.agreementDecision.deleteMany({ where: { agreementVersionId: { in: agreementIds } } });
    await db.clothingItem.updateMany({
      where: { id: { in: itemIds } },
      data: { effectiveAgreementVersionId: null },
    });
    await db.agreementVersion.deleteMany({ where: { id: { in: agreementIds } } });
    await db.clothingItem.deleteMany({ where: { id: { in: itemIds } } });
    await db.order.deleteMany({ where: { id: { in: orderIds } } });
    await db.measurementVersion.deleteMany({ where: { id: { in: measurementIds } } });
    await db.clientRelationship.deleteMany({ where: { id: { in: relationshipIds } } });
    await db.clientInvitation.deleteMany({ where: { id: { in: invitationIds } } });
    await db.verifiedEmail.deleteMany({ where: { id: { in: verifiedEmailIds } } });
    await db.customer.deleteMany({ where: { id: { in: customerIds } } });
    await db.business.deleteMany({ where: { id: { in: businessIds } } });
    await db.user.deleteMany({ where: { id: { in: userIds } } });
  } catch (error) {
    failed = true;
    console.error(
      "Agreement amendment schema fixture cleanup failed; review this test's synthetic fixtures. " +
        sanitizedDiagnostic("fixture cleanup", error),
    );
  }
  await db.$disconnect();
}
if (failed) process.exitCode = 1;
else {
  console.log(
    "Guarded agreement-amendments schema integration passed: valid change requests and resolution metadata, append-only amendment links, message/reason/state checks, version-difference check, exact-scope composite foreign keys, uniqueness/idempotency constraints, restrictive historical deletion, effective-pointer preservation and Task 11/12 compatibility. Only synthetic fixtures were used.",
  );
}
