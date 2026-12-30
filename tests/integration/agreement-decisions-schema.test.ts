import assert, { AssertionError } from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { approvedAuthTarget, openApprovedAuthDatabase } from "../helpers/approved-auth-database.ts";
import type { Prisma as PrismaTypes } from "../../src/generated/prisma/client.ts";

const target = (() => {
  try {
    return approvedAuthTarget(process.argv.slice(2));
  } catch {
    console.error(
      "Agreement decision schema database tests refused. Supply --allow-write --database APPROVED_NAME_test for the isolated local test database.",
    );
    process.exit(1);
  }
})();
const db = await openApprovedAuthDatabase(target).catch(() => {
  console.error("Agreement decision schema test database identity or isolation could not be verified.");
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

const foreignKeyFailure = (name: string) => (error: unknown) => {
  const cause = driverCause(error);
  return (
    prismaCode(error) === "P2003" &&
    (cause?.originalCode === "23503" || cause?.originalCode === "23001") &&
    (constraintName(error) === name || driverText(error).includes(`foreign key constraint "${name}"`))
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
  decisionActor: randomUUID(),
  businessA: randomUUID(),
  businessB: randomUUID(),
  customerA: randomUUID(),
  customerB: randomUUID(),
  measurementA: randomUUID(),
  orderA: randomUUID(),
  orderB: randomUUID(),
  verifiedEmail: randomUUID(),
  invitation: randomUUID(),
  relationship: randomUUID(),
};

const userIds = [ids.tailorA, ids.tailorB, ids.clientUser, ids.decisionActor];
const businessIds = [ids.businessA, ids.businessB];
const customerIds = [ids.customerA, ids.customerB];
const measurementIds = [ids.measurementA];
const orderIds = [ids.orderA, ids.orderB];
const verifiedEmailIds = [ids.verifiedEmail];
const invitationIds = [ids.invitation];
const relationshipIds = [ids.relationship];

const itemExistingId = randomUUID();
const itemApprovedId = randomUUID();
const itemRejectedNullId = randomUUID();
const itemRejectedReasonId = randomUUID();
const itemWithdrawnId = randomUUID();
const itemEffectiveOnlyId = randomUUID();
const itemScopeId = randomUUID();
const itemErrorsId = randomUUID();
const itemActorRefId = randomUUID();
const itemB1Id = randomUUID();
const itemIds = [
  itemExistingId,
  itemApprovedId,
  itemRejectedNullId,
  itemRejectedReasonId,
  itemWithdrawnId,
  itemEffectiveOnlyId,
  itemScopeId,
  itemErrorsId,
  itemActorRefId,
  itemB1Id,
];

const versionExistingId = randomUUID();
const versionApprovedId = randomUUID();
const versionRejectedNullId = randomUUID();
const versionRejectedReasonId = randomUUID();
const versionWithdrawnId = randomUUID();
const versionEffectiveOnlyId = randomUUID();
const versionScopeId = randomUUID();
const versionErrorsId = randomUUID();
const versionActorRefId = randomUUID();
const agreementIds = [
  versionExistingId,
  versionApprovedId,
  versionRejectedNullId,
  versionRejectedReasonId,
  versionWithdrawnId,
  versionEffectiveOnlyId,
  versionScopeId,
  versionErrorsId,
  versionActorRefId,
];

const clientEmail = ids.clientUser + "@example.invalid";
const hex64 = () => randomUUID().replaceAll("-", "").repeat(2);

function agreementData(
  id: string,
  clothingItemId: string,
  overrides: Partial<PrismaTypes.AgreementVersionUncheckedCreateInput> = {},
): PrismaTypes.AgreementVersionUncheckedCreateInput {
  return {
    id,
    businessId: ids.businessA,
    customerId: ids.customerA,
    orderId: ids.orderA,
    clothingItemId,
    version: 1,
    state: "SUBMITTED",
    description: "Synthetic decision schema agreement terms",
    notes: "Synthetic decision schema notes.",
    fabricNotes: null,
    styleNotes: null,
    price: new Prisma.Decimal("125.50"),
    deliveryDate: new Date("2030-01-15T00:00:00.000Z"),
    measurementVersionId: ids.measurementA,
    sourceRevision: 0,
    idempotencyKey: "decision-" + id,
    requestFingerprint: "a".repeat(64),
    ...overrides,
  };
}

function decisionData(
  overrides: Partial<PrismaTypes.AgreementDecisionUncheckedCreateInput> = {},
): PrismaTypes.AgreementDecisionUncheckedCreateInput {
  return {
    agreementVersionId: versionApprovedId,
    businessId: ids.businessA,
    customerId: ids.customerA,
    orderId: ids.orderA,
    clothingItemId: itemApprovedId,
    outcome: "APPROVED",
    actorType: "CLIENT",
    actorUserId: ids.clientUser,
    clientRelationshipId: ids.relationship,
    reason: null,
    ...overrides,
  };
}

try {
  for (const [id, label] of [
    [ids.tailorA, "tailor A"],
    [ids.tailorB, "tailor B"],
    [ids.clientUser, "client"],
    [ids.decisionActor, "decision actor"],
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
      name: "Synthetic decision studio A",
      contactEmail: ids.businessA + "@example.invalid",
      ownerId: ids.tailorA,
    },
  });
  await db.business.create({
    data: {
      id: ids.businessB,
      name: "Synthetic decision studio B",
      contactEmail: ids.businessB + "@example.invalid",
      ownerId: ids.tailorB,
    },
  });
  await db.customer.create({
    data: { id: ids.customerA, businessId: ids.businessA, fullName: "Synthetic decision customer A" },
  });
  await db.customer.create({
    data: { id: ids.customerB, businessId: ids.businessB, fullName: "Synthetic decision customer B" },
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
  await db.order.create({ data: { id: ids.orderA, businessId: ids.businessA, customerId: ids.customerA } });
  await db.order.create({ data: { id: ids.orderB, businessId: ids.businessB, customerId: ids.customerB } });

  for (const id of [
    itemExistingId,
    itemApprovedId,
    itemRejectedNullId,
    itemRejectedReasonId,
    itemWithdrawnId,
    itemEffectiveOnlyId,
    itemScopeId,
    itemErrorsId,
    itemActorRefId,
  ]) {
    await db.clothingItem.create({
      data: {
        id,
        orderId: ids.orderA,
        customerId: ids.customerA,
        description: "Synthetic decision clothing item",
      },
    });
  }
  await db.clothingItem.create({
    data: {
      id: itemB1Id,
      orderId: ids.orderB,
      customerId: ids.customerB,
      description: "Synthetic decision clothing item B1",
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

  stage = "Task 11 compatibility fixtures";
  await db.agreementVersion.create({
    data: agreementData(versionExistingId, itemExistingId),
  });
  await db.agreementVersion.create({
    data: agreementData(versionApprovedId, itemApprovedId, { state: "APPROVED" }),
  });
  await db.agreementVersion.create({
    data: agreementData(versionRejectedNullId, itemRejectedNullId, { state: "REJECTED" }),
  });
  await db.agreementVersion.create({
    data: agreementData(versionRejectedReasonId, itemRejectedReasonId, { state: "REJECTED" }),
  });
  await db.agreementVersion.create({
    data: agreementData(versionWithdrawnId, itemWithdrawnId, { state: "WITHDRAWN" }),
  });
  await db.agreementVersion.create({
    data: agreementData(versionEffectiveOnlyId, itemEffectiveOnlyId, { state: "APPROVED" }),
  });
  await db.agreementVersion.create({
    data: agreementData(versionScopeId, itemScopeId),
  });
  await db.agreementVersion.create({
    data: agreementData(versionErrorsId, itemErrorsId),
  });
  await db.agreementVersion.create({
    data: agreementData(versionActorRefId, itemActorRefId, { state: "WITHDRAWN" }),
  });

  const existingVersion = await db.agreementVersion.findUniqueOrThrow({ where: { id: versionExistingId } });
  assert.equal(existingVersion.state, "SUBMITTED");
  const existingItem = await db.clothingItem.findUniqueOrThrow({ where: { id: itemExistingId } });
  assert.equal(existingItem.effectiveAgreementVersionId, null);
  assert.equal(
    await db.agreementDecision.count({ where: { agreementVersionId: versionExistingId } }),
    0,
  );

  stage = "valid decisions and saved reasons";
  const approved = await db.agreementDecision.create({
    data: decisionData({
      agreementVersionId: versionApprovedId,
      clothingItemId: itemApprovedId,
    }),
  });
  assert.equal(approved.outcome, "APPROVED");
  assert.equal(approved.actorType, "CLIENT");
  assert.equal(approved.actorUserId, ids.clientUser);
  assert.equal(approved.clientRelationshipId, ids.relationship);
  assert.equal(approved.reason, null);
  assert.ok(approved.decidedAt instanceof Date);

  const rejectedNull = await db.agreementDecision.create({
    data: decisionData({
      agreementVersionId: versionRejectedNullId,
      clothingItemId: itemRejectedNullId,
      outcome: "REJECTED",
    }),
  });
  assert.equal(rejectedNull.reason, null);

  const rejectionReason = "r".repeat(500);
  const rejectedWithReason = await db.agreementDecision.create({
    data: decisionData({
      agreementVersionId: versionRejectedReasonId,
      clothingItemId: itemRejectedReasonId,
      outcome: "REJECTED",
      reason: rejectionReason,
    }),
  });
  assert.equal(rejectedWithReason.reason, rejectionReason);
  assert.equal(rejectedWithReason.reason?.length, 500);

  const withdrawalReason = "w".repeat(500);
  const withdrawn = await db.agreementDecision.create({
    data: decisionData({
      agreementVersionId: versionWithdrawnId,
      clothingItemId: itemWithdrawnId,
      outcome: "WITHDRAWN",
      actorType: "TAILOR",
      actorUserId: ids.tailorA,
      clientRelationshipId: null,
      reason: withdrawalReason,
    }),
  });
  assert.equal(withdrawn.outcome, "WITHDRAWN");
  assert.equal(withdrawn.actorType, "TAILOR");
  assert.equal(withdrawn.clientRelationshipId, null);
  assert.equal(withdrawn.reason, withdrawalReason);

  await db.agreementDecision.create({
    data: decisionData({
      agreementVersionId: versionActorRefId,
      clothingItemId: itemActorRefId,
      outcome: "WITHDRAWN",
      actorType: "TAILOR",
      actorUserId: ids.decisionActor,
      clientRelationshipId: null,
      reason: "Actor reference fixture",
    }),
  });

  stage = "valid effective-version pointers";
  const pointedApproved = await db.clothingItem.update({
    where: { id: itemApprovedId },
    data: { effectiveAgreementVersionId: versionApprovedId },
  });
  assert.equal(pointedApproved.effectiveAgreementVersionId, versionApprovedId);
  const pointedEffectiveOnly = await db.clothingItem.update({
    where: { id: itemEffectiveOnlyId },
    data: { effectiveAgreementVersionId: versionEffectiveOnlyId },
  });
  assert.equal(pointedEffectiveOnly.effectiveAgreementVersionId, versionEffectiveOnlyId);

  stage = "exact decision scope foreign keys";
  const scopeMismatches: Array<[string, Partial<PrismaTypes.AgreementDecisionUncheckedCreateInput>]> = [
    ["different business", { businessId: ids.businessB }],
    ["different customer", { customerId: ids.customerB }],
    ["different order", { orderId: ids.orderB }],
    ["different clothing item", { clothingItemId: itemB1Id }],
    ["missing agreement version", { agreementVersionId: randomUUID() }],
  ];
  for (const [label, overrides] of scopeMismatches) {
    await expectRejection(
      "decision with " + label,
      () =>
        db.agreementDecision.create({
          data: decisionData({
            agreementVersionId: versionErrorsId,
            clothingItemId: itemErrorsId,
            outcome: "WITHDRAWN",
            actorType: "TAILOR",
            actorUserId: ids.tailorA,
            clientRelationshipId: null,
            reason: "Scope mismatch fixture",
            ...overrides,
          }),
        }),
      foreignKeyFailure("AgreementDecision_agreementVersionId_businessId_customerId_fkey"),
    );
  }

  await expectRejection(
    "client decision actor not matching the linked relationship identity",
    () =>
      db.agreementDecision.create({
        data: decisionData({
          agreementVersionId: versionErrorsId,
          clothingItemId: itemErrorsId,
          actorUserId: ids.tailorA,
        }),
      }),
    foreignKeyFailure("AgreementDecision_clientRelationshipId_businessId_customer_fkey"),
  );
  await expectRejection(
    "client decision with a missing relationship reference",
    () =>
      db.agreementDecision.create({
        data: decisionData({
          agreementVersionId: versionErrorsId,
          clothingItemId: itemErrorsId,
          clientRelationshipId: randomUUID(),
        }),
      }),
    foreignKeyFailure("AgreementDecision_clientRelationshipId_businessId_customer_fkey"),
  );
  await expectRejection(
    "decision actor user missing from identity records",
    () =>
      db.agreementDecision.create({
        data: decisionData({
          agreementVersionId: versionErrorsId,
          clothingItemId: itemErrorsId,
          outcome: "WITHDRAWN",
          actorType: "TAILOR",
          actorUserId: randomUUID(),
          clientRelationshipId: null,
          reason: "Missing actor fixture",
        }),
      }),
    foreignKeyFailure("AgreementDecision_actorUserId_fkey"),
  );

  stage = "outcome, actor and relationship combinations";
  const invalidActorCombinations: Array<[string, Partial<PrismaTypes.AgreementDecisionUncheckedCreateInput>]> = [
    [
      "tailor approving",
      {
        outcome: "APPROVED",
        actorType: "TAILOR",
        actorUserId: ids.tailorA,
        clientRelationshipId: null,
        reason: null,
      },
    ],
    [
      "tailor rejecting",
      {
        outcome: "REJECTED",
        actorType: "TAILOR",
        actorUserId: ids.tailorA,
        clientRelationshipId: null,
        reason: "Not permitted",
      },
    ],
    [
      "client withdrawing",
      {
        outcome: "WITHDRAWN",
        actorType: "CLIENT",
        actorUserId: ids.clientUser,
        clientRelationshipId: ids.relationship,
        reason: "Not permitted",
      },
    ],
    [
      "client approval without a relationship",
      {
        outcome: "APPROVED",
        actorType: "CLIENT",
        actorUserId: ids.clientUser,
        clientRelationshipId: null,
        reason: null,
      },
    ],
    [
      "client rejection without a relationship",
      {
        outcome: "REJECTED",
        actorType: "CLIENT",
        actorUserId: ids.clientUser,
        clientRelationshipId: null,
        reason: null,
      },
    ],
    [
      "tailor withdrawal carrying a client relationship",
      {
        outcome: "WITHDRAWN",
        actorType: "TAILOR",
        actorUserId: ids.clientUser,
        clientRelationshipId: ids.relationship,
        reason: "Relationship must be absent",
      },
    ],
  ];
  for (const [label, overrides] of invalidActorCombinations) {
    await expectRejection(
      label,
      () =>
        db.agreementDecision.create({
          data: decisionData({
            agreementVersionId: versionErrorsId,
            clothingItemId: itemErrorsId,
            ...overrides,
          }),
        }),
      checkFailure("AgreementDecision_actor_outcome_relationship_check"),
    );
  }

  stage = "reason constraints";
  const whitespaceOnlyReasons = [
    ["empty", ""],
    ["space-only", "   "],
    ["tab-only", "\t\t"],
    ["newline-only", "\n\n"],
    ["mixed-whitespace", " \t\r\n "],
  ] as const;
  const invalidReasons: Array<[string, Partial<PrismaTypes.AgreementDecisionUncheckedCreateInput>]> = [
    ["approval with a reason", { outcome: "APPROVED", reason: "Not permitted" }],
    [
      "withdrawal without a reason",
      {
        outcome: "WITHDRAWN",
        actorType: "TAILOR",
        actorUserId: ids.tailorA,
        clientRelationshipId: null,
        reason: null,
      },
    ],
    [
      "withdrawal reason over 500 characters",
      {
        outcome: "WITHDRAWN",
        actorType: "TAILOR",
        actorUserId: ids.tailorA,
        clientRelationshipId: null,
        reason: "w".repeat(501),
      },
    ],
    ["rejection reason over 500 characters", { outcome: "REJECTED", reason: "r".repeat(501) }],
    ...whitespaceOnlyReasons.flatMap(([label, reason]): Array<
      [string, Partial<PrismaTypes.AgreementDecisionUncheckedCreateInput>]
    > => [
      [
        `withdrawal with a ${label} reason`,
        {
          outcome: "WITHDRAWN",
          actorType: "TAILOR",
          actorUserId: ids.tailorA,
          clientRelationshipId: null,
          reason,
        },
      ],
      [`rejection with a ${label} reason`, { outcome: "REJECTED", reason }],
    ]),
  ];
  for (const [label, overrides] of invalidReasons) {
    await expectRejection(
      label,
      () =>
        db.agreementDecision.create({
          data: decisionData({
            agreementVersionId: versionErrorsId,
            clothingItemId: itemErrorsId,
            ...overrides,
          }),
        }),
      checkFailure("AgreementDecision_reason_check"),
    );
  }

  stage = "one final decision per agreement version";
  await expectRejection(
    "duplicate decision for one agreement version",
    () =>
      db.agreementDecision.create({
        data: decisionData({
          agreementVersionId: versionApprovedId,
          clothingItemId: itemApprovedId,
          outcome: "REJECTED",
          reason: "Conflicting duplicate",
        }),
      }),
    uniqueFailure(
      "AgreementDecision_agreementVersionId_key",
      "AgreementDecision_agreementVersionId_businessId_customerId__key",
    ),
  );
  assert.equal(
    await db.agreementDecision.count({ where: { agreementVersionId: versionApprovedId } }),
    1,
  );
  assert.equal(
    await db.agreementDecision.count({
      where: { agreementVersionId: { in: [versionScopeId, versionErrorsId] } },
    }),
    0,
  );

  stage = "effective-version reference scope";
  const effectiveMismatches: Array<[string, string, string]> = [
    [
      "effective pointer to an agreement for another item",
      itemExistingId,
      versionApprovedId,
    ],
    [
      "effective pointer to an agreement from another business",
      itemB1Id,
      versionApprovedId,
    ],
    ["effective pointer to a missing agreement", itemExistingId, randomUUID()],
  ];
  for (const [label, itemId, versionId] of effectiveMismatches) {
    await expectRejection(
      label,
      () =>
        db.clothingItem.update({
          where: { id: itemId },
          data: { effectiveAgreementVersionId: versionId },
        }),
      foreignKeyFailure("ClothingItem_effectiveAgreementVersionId_id_orderId_custom_fkey"),
    );
  }
  assert.equal(
    (await db.clothingItem.findUniqueOrThrow({ where: { id: itemExistingId } })).effectiveAgreementVersionId,
    null,
  );
  assert.equal(
    (await db.clothingItem.findUniqueOrThrow({ where: { id: itemB1Id } })).effectiveAgreementVersionId,
    null,
  );

  stage = "restrictive historical deletion";
  await expectRejection(
    "deleting an agreement version referenced by a decision",
    () => db.agreementVersion.delete({ where: { id: versionRejectedNullId } }),
    foreignKeyFailure("AgreementDecision_agreementVersionId_businessId_customerId_fkey"),
  );
  await expectRejection(
    "deleting an agreement version referenced by an effective pointer",
    () => db.agreementVersion.delete({ where: { id: versionEffectiveOnlyId } }),
    foreignKeyFailure("ClothingItem_effectiveAgreementVersionId_id_orderId_custom_fkey"),
  );
  await expectRejection(
    "deleting a user referenced as a decision actor",
    () => db.user.delete({ where: { id: ids.decisionActor } }),
    foreignKeyFailure("AgreementDecision_actorUserId_fkey"),
  );
  await expectRejection(
    "deleting a client relationship referenced by a decision",
    () => db.clientRelationship.delete({ where: { id: ids.relationship } }),
    foreignKeyFailure("AgreementDecision_clientRelationshipId_businessId_customer_fkey"),
  );
  assert.equal(await db.agreementVersion.count({ where: { id: versionRejectedNullId } }), 1);
  assert.equal(await db.agreementVersion.count({ where: { id: versionEffectiveOnlyId } }), 1);
  assert.equal(await db.user.count({ where: { id: ids.decisionActor } }), 1);
  assert.equal(await db.clientRelationship.count({ where: { id: ids.relationship } }), 1);

  stage = "preserved Task 11 pending-version uniqueness";
  await expectRejection(
    "second pending submitted version for one clothing item",
    () =>
      db.agreementVersion.create({
        data: agreementData(randomUUID(), itemScopeId, {
          version: 2,
          idempotencyKey: "second-pending-" + randomUUID(),
        }),
      }),
    uniqueFailure("AgreementVersion_one_submitted_per_item_key"),
  );
  assert.equal(
    await db.agreementVersion.count({ where: { clothingItemId: itemScopeId, state: "SUBMITTED" } }),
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
  console.error("Agreement decision schema integration check failed: " + detail);
} finally {
  try {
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
      "Agreement decision schema fixture cleanup failed; review this test's synthetic fixtures. " +
        sanitizedDiagnostic("fixture cleanup", error),
    );
  }
  await db.$disconnect();
}
if (failed) process.exitCode = 1;
else {
  console.log(
    "Guarded agreement-decisions schema integration passed: valid decisions, reasons, outcome/actor combinations, exact-scope foreign keys, one decision per version, effective-version scoping, restrictive historical deletion, Task 11 compatibility and preserved pending-version uniqueness. Only synthetic fixtures were used.",
  );
}
