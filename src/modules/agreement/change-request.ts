import { createHash } from "node:crypto";
import type { Prisma, PrismaClient } from "../../generated/prisma/client.ts";
import { RequestError } from "../../lib/request.ts";
import type { VerifiedSessionInput } from "../auth/identity.ts";
import { requireTailorCapability } from "../auth/identity.ts";
import { requireOrderItem } from "../order/authorization.ts";
import {
  agreementChangeRequestIdentifier,
  lockAuthorizedClientRelationship,
  requireClientAgreementScope,
  type AgreementScope,
} from "./authorization.ts";
import type {
  AgreementChangeRequestResolutionResult,
  AgreementChangeRequestResult,
} from "./types.ts";
import {
  parseAgreementChangeRequestCreate,
  parseAgreementChangeRequestDecline,
  parseAgreementChangeRequestWithdrawal,
} from "./validation.ts";

export type AgreementChangeRequestDatabase = Pick<
  PrismaClient,
  | "business"
  | "order"
  | "clothingItem"
  | "session"
  | "user"
  | "verifiedEmail"
  | "clientTermsAcceptance"
  | "clientRelationship"
  | "agreementVersion"
  | "agreementChangeRequest"
  | "agreementAmendment"
  | "$transaction"
  | "$queryRaw"
>;

const CHANGE_REQUEST_SELECT = {
  id: true,
  businessId: true,
  customerId: true,
  orderId: true,
  clothingItemId: true,
  effectiveAgreementVersionId: true,
  message: true,
  state: true,
  submittedByUserId: true,
  clientRelationshipId: true,
  resolutionReason: true,
  resolvedByUserId: true,
  resolvedAt: true,
  idempotencyKey: true,
  requestFingerprint: true,
  createdAt: true,
} as const;

type ChangeRequestRow = Prisma.AgreementChangeRequestGetPayload<{
  select: typeof CHANGE_REQUEST_SELECT;
}>;

export type AgreementChangeRequestFingerprintInput = {
  businessId: string;
  customerId: string;
  orderId: string;
  clothingItemId: string;
  clientRelationshipId: string;
  message: string;
  idempotencyKey: string;
};

// Canonical change-request fingerprint. The immutable request payload and its
// authorized scope are covered; mutable resolution state and the item's later
// effective pointer are not, so identical retries remain idempotent after
// subsequent actions.
export function agreementChangeRequestFingerprint(
  input: AgreementChangeRequestFingerprintInput,
): string {
  const canonical = JSON.stringify({
    version: 1,
    businessId: input.businessId,
    customerId: input.customerId,
    orderId: input.orderId,
    clothingItemId: input.clothingItemId,
    clientRelationshipId: input.clientRelationshipId,
    message: input.message.trim(),
    idempotencyKey: input.idempotencyKey,
  });
  return createHash("sha256").update(canonical).digest("hex");
}

function hasCode(error: unknown, code: string) {
  return error !== null && typeof error === "object" && "code" in error && error.code === code;
}

function scopedWhere(scope: AgreementScope) {
  return {
    businessId: scope.businessId,
    customerId: scope.customerId,
    orderId: scope.orderId,
    clothingItemId: scope.clothingItemId,
  };
}

function changeRequestResult(row: ChangeRequestRow): AgreementChangeRequestResult {
  return {
    id: row.id,
    orderId: row.orderId,
    clothingItemId: row.clothingItemId,
    effectiveAgreementVersionId: row.effectiveAgreementVersionId,
    message: row.message,
    createdAt: new Date(row.createdAt).toISOString(),
  };
}

function changeRequestResolutionResult(
  row: ChangeRequestRow,
): AgreementChangeRequestResolutionResult {
  if (
    (row.state !== "DECLINED" && row.state !== "WITHDRAWN") ||
    row.resolvedAt === null
  ) {
    throw new RequestError(409, "This change request has not been resolved.");
  }
  return {
    id: row.id,
    orderId: row.orderId,
    clothingItemId: row.clothingItemId,
    state: row.state,
    resolutionReason: row.resolutionReason,
    resolvedAt: new Date(row.resolvedAt).toISOString(),
  };
}

function normalizedReason(reason: string | null): string | null {
  return reason === null ? null : reason.trim();
}

async function lockClothingItemRow(
  transaction: Pick<Prisma.TransactionClient, "$queryRaw">,
  scope: AgreementScope,
): Promise<boolean> {
  const rows = await transaction.$queryRaw<Array<{ id: string }>>`
    SELECT "id" FROM "ClothingItem"
    WHERE "id" = ${scope.clothingItemId}
      AND "orderId" = ${scope.orderId}
      AND "customerId" = ${scope.customerId}
    FOR UPDATE
  `;
  return rows.length === 1 && rows[0].id === scope.clothingItemId;
}

async function hasActiveLinkedAmendment(
  transaction: Pick<Prisma.TransactionClient, "agreementAmendment">,
  scope: AgreementScope,
  changeRequestId: string,
): Promise<boolean> {
  const active = await transaction.agreementAmendment.findFirst({
    where: {
      changeRequestId,
      ...scopedWhere(scope),
      agreementVersion: { state: { in: ["SUBMITTED", "APPROVED"] } },
    },
    select: { id: true },
  });
  return active !== null;
}

// Creates one immutable client change request against the item's exact current
// effective approved version. Authorization, locking, idempotency, eligibility
// and insertion run atomically under the clothing-item lock.
type AuthorizedChangeRequestScope = {
  scope: AgreementScope;
  clientRelationshipId: string;
  fingerprint: string;
};

export async function createClientAgreementChangeRequest(
  database: AgreementChangeRequestDatabase,
  session: VerifiedSessionInput,
  relationshipId: string,
  orderId: string,
  itemId: string,
  input: unknown,
): Promise<AgreementChangeRequestResult> {
  const request = parseAgreementChangeRequestCreate(input);
  let authorizedScope: AuthorizedChangeRequestScope | null = null;

  try {
    return await database.$transaction(async (transaction) => {
      const authorized = await lockAuthorizedClientRelationship(
        transaction,
        session,
        relationshipId,
      );
      const scope = await requireClientAgreementScope(
        transaction,
        session,
        relationshipId,
        orderId,
        itemId,
      );
      if (
        scope.businessId !== authorized.relationship.businessId ||
        scope.customerId !== authorized.relationship.customerId
      ) {
        throw new RequestError(404, "Clothing item not found.");
      }
      if (!(await lockClothingItemRow(transaction, scope))) {
        throw new RequestError(404, "Clothing item not found.");
      }
      const current = await transaction.clothingItem.findFirst({
        where: {
          id: scope.clothingItemId,
          orderId: scope.orderId,
          customerId: scope.customerId,
        },
        select: { id: true, effectiveAgreementVersionId: true },
      });
      if (!current) throw new RequestError(404, "Clothing item not found.");

      const fingerprint = agreementChangeRequestFingerprint({
        businessId: scope.businessId,
        customerId: scope.customerId,
        orderId: scope.orderId,
        clothingItemId: scope.clothingItemId,
        clientRelationshipId: relationshipId,
        message: request.message,
        idempotencyKey: request.idempotencyKey,
      });
      authorizedScope = {
        scope,
        clientRelationshipId: relationshipId,
        fingerprint,
      };

      // Idempotency is checked before current eligibility so an identical retry
      // returns the original immutable request after later amendments/resolutions.
      const existing = await transaction.agreementChangeRequest.findUnique({
        where: {
          clothingItemId_idempotencyKey: {
            clothingItemId: scope.clothingItemId,
            idempotencyKey: request.idempotencyKey,
          },
        },
        select: CHANGE_REQUEST_SELECT,
      });
      if (existing) {
        if (
          existing.businessId !== scope.businessId ||
          existing.customerId !== scope.customerId ||
          existing.orderId !== scope.orderId ||
          existing.clothingItemId !== scope.clothingItemId
        ) {
          throw new RequestError(
            409,
            "This change request identifier was already used for a different clothing item.",
          );
        }
        if (
          existing.clientRelationshipId !== relationshipId ||
          existing.requestFingerprint !== fingerprint
        ) {
          throw new RequestError(
            409,
            "This change request identifier was already used for a different change request.",
          );
        }
        return changeRequestResult(existing);
      }

      const effectiveVersionId = current.effectiveAgreementVersionId;
      if (!effectiveVersionId) {
        throw new RequestError(
          409,
          "An approved effective agreement is required before requesting changes.",
        );
      }
      const effectiveVersion = await transaction.agreementVersion.findFirst({
        where: {
          id: effectiveVersionId,
          ...scopedWhere(scope),
          state: "APPROVED",
        },
        select: { id: true },
      });
      if (!effectiveVersion || effectiveVersion.id !== effectiveVersionId) {
        throw new RequestError(
          409,
          "An approved effective agreement is required before requesting changes.",
        );
      }

      const created = await transaction.agreementChangeRequest.create({
        data: {
          businessId: scope.businessId,
          customerId: scope.customerId,
          orderId: scope.orderId,
          clothingItemId: scope.clothingItemId,
          effectiveAgreementVersionId: effectiveVersionId,
          message: request.message,
          state: "OPEN",
          submittedByUserId: authorized.userId,
          clientRelationshipId: relationshipId,
          idempotencyKey: request.idempotencyKey,
          requestFingerprint: fingerprint,
        },
        select: CHANGE_REQUEST_SELECT,
      });
      return changeRequestResult(created);
    });
  } catch (error) {
    if (!hasCode(error, "P2002")) throw error;
    const scope = authorizedScope as AuthorizedChangeRequestScope | null;
    if (scope === null) throw error;

    const existing = await database.agreementChangeRequest.findUnique({
      where: {
        clothingItemId_idempotencyKey: {
          clothingItemId: scope.scope.clothingItemId,
          idempotencyKey: request.idempotencyKey,
        },
      },
      select: CHANGE_REQUEST_SELECT,
    });
    if (
      existing &&
      existing.businessId === scope.scope.businessId &&
      existing.customerId === scope.scope.customerId &&
      existing.orderId === scope.scope.orderId &&
      existing.clothingItemId === scope.scope.clothingItemId
    ) {
      if (
        existing.clientRelationshipId === scope.clientRelationshipId &&
        existing.requestFingerprint === scope.fingerprint
      ) {
        return changeRequestResult(existing);
      }
      throw new RequestError(
        409,
        "This change request identifier was already used for a different change request.",
      );
    }
    throw new RequestError(
      409,
      "This clothing item's change request state changed while submitting. Reload and try again.",
    );
  }
}

// Withdraws one open client request in the authorized relationship scope.
// Withdrawal records the persisted actor and timestamp with no reason and is
// blocked while any linked amendment is submitted or approved.
export async function withdrawClientAgreementChangeRequest(
  database: AgreementChangeRequestDatabase,
  session: VerifiedSessionInput,
  relationshipId: string,
  requestId: string,
  input: unknown,
): Promise<AgreementChangeRequestResolutionResult> {
  parseAgreementChangeRequestWithdrawal(input);
  const authorizedRequestId = agreementChangeRequestIdentifier(requestId);

  return database.$transaction(async (transaction) => {
    const authorized = await lockAuthorizedClientRelationship(
      transaction,
      session,
      relationshipId,
    );
    const candidate = await transaction.agreementChangeRequest.findFirst({
      where: {
        id: authorizedRequestId,
        businessId: authorized.relationship.businessId,
        customerId: authorized.relationship.customerId,
      },
      select: { id: true, orderId: true, clothingItemId: true },
    });
    if (!candidate) throw new RequestError(404, "Change request not found.");

    const scope = await requireClientAgreementScope(
      transaction,
      session,
      relationshipId,
      candidate.orderId,
      candidate.clothingItemId,
    );
    if (
      scope.businessId !== authorized.relationship.businessId ||
      scope.customerId !== authorized.relationship.customerId ||
      scope.orderId !== candidate.orderId ||
      scope.clothingItemId !== candidate.clothingItemId
    ) {
      throw new RequestError(404, "Change request not found.");
    }

    if (!(await lockClothingItemRow(transaction, scope))) {
      throw new RequestError(404, "Clothing item not found.");
    }
    const lockedItem = await transaction.clothingItem.findFirst({
      where: {
        id: scope.clothingItemId,
        orderId: scope.orderId,
        customerId: scope.customerId,
      },
      select: { id: true },
    });
    if (!lockedItem) throw new RequestError(404, "Clothing item not found.");

    const request = await transaction.agreementChangeRequest.findFirst({
      where: { id: authorizedRequestId, ...scopedWhere(scope) },
      select: CHANGE_REQUEST_SELECT,
    });
    if (!request) throw new RequestError(404, "Change request not found.");

    if (request.state === "WITHDRAWN") {
      if (
        request.resolvedByUserId === authorized.userId &&
        request.resolutionReason === null &&
        request.resolvedAt !== null
      ) {
        return changeRequestResolutionResult(request);
      }
      throw new RequestError(409, "This change request has already been resolved.");
    }
    if (request.state !== "OPEN") {
      throw new RequestError(409, "This change request has already been resolved.");
    }

    if (await hasActiveLinkedAmendment(transaction, scope, request.id)) {
      throw new RequestError(
        409,
        "This change request cannot be withdrawn while a linked amendment is pending or approved.",
      );
    }

    const resolvedAt = new Date();
    const updated = await transaction.agreementChangeRequest.updateMany({
      where: {
        id: request.id,
        ...scopedWhere(scope),
        state: "OPEN",
      },
      data: {
        state: "WITHDRAWN",
        resolutionReason: null,
        resolvedByUserId: authorized.userId,
        resolvedAt,
      },
    });
    if (updated.count !== 1) {
      throw new RequestError(
        409,
        "This change request changed while withdrawing it. Reload and try again.",
      );
    }

    return {
      id: request.id,
      orderId: request.orderId,
      clothingItemId: request.clothingItemId,
      state: "WITHDRAWN" as const,
      resolutionReason: null,
      resolvedAt: resolvedAt.toISOString(),
    };
  });
}

// Declines one open change request for an authorized tailor-owned item.
// Declining stores an optional trimmed reason. Identical retries by the same
// tailor return the original resolution; conflicting resolutions return 409.
export async function declineAgreementChangeRequest(
  database: AgreementChangeRequestDatabase,
  session: VerifiedSessionInput,
  orderId: string,
  itemId: string,
  requestId: string,
  input: unknown,
): Promise<AgreementChangeRequestResolutionResult> {
  const decline = parseAgreementChangeRequestDecline(input);
  const authorizedRequestId = agreementChangeRequestIdentifier(requestId);

  return database.$transaction(async (transaction) => {
    const { business, order, item } = await requireOrderItem(
      transaction,
      session,
      orderId,
      itemId,
    );
    if (item.customerId !== order.customerId) {
      throw new RequestError(404, "Clothing item not found.");
    }
    const actorUserId = requireTailorCapability(session);
    const scope: AgreementScope = {
      businessId: business.id,
      customerId: order.customerId,
      orderId: order.id,
      clothingItemId: item.id,
    };

    if (!(await lockClothingItemRow(transaction, scope))) {
      throw new RequestError(404, "Clothing item not found.");
    }
    const lockedItem = await transaction.clothingItem.findFirst({
      where: {
        id: scope.clothingItemId,
        orderId: scope.orderId,
        customerId: scope.customerId,
      },
      select: { id: true },
    });
    if (!lockedItem) throw new RequestError(404, "Clothing item not found.");

    const request = await transaction.agreementChangeRequest.findFirst({
      where: { id: authorizedRequestId, ...scopedWhere(scope) },
      select: CHANGE_REQUEST_SELECT,
    });
    if (!request) throw new RequestError(404, "Change request not found.");

    if (request.state === "DECLINED") {
      if (
        request.resolvedByUserId === actorUserId &&
        request.resolvedAt !== null &&
        normalizedReason(request.resolutionReason) === normalizedReason(decline.reason)
      ) {
        return changeRequestResolutionResult(request);
      }
      throw new RequestError(409, "This change request has already been resolved.");
    }
    if (request.state !== "OPEN") {
      throw new RequestError(409, "This change request has already been resolved.");
    }

    if (await hasActiveLinkedAmendment(transaction, scope, request.id)) {
      throw new RequestError(
        409,
        "This change request cannot be declined while a linked amendment is pending or approved.",
      );
    }

    const resolvedAt = new Date();
    const updated = await transaction.agreementChangeRequest.updateMany({
      where: {
        id: request.id,
        ...scopedWhere(scope),
        state: "OPEN",
      },
      data: {
        state: "DECLINED",
        resolutionReason: decline.reason,
        resolvedByUserId: actorUserId,
        resolvedAt,
      },
    });
    if (updated.count !== 1) {
      throw new RequestError(
        409,
        "This change request changed while declining it. Reload and try again.",
      );
    }

    return {
      id: request.id,
      orderId: request.orderId,
      clothingItemId: request.clothingItemId,
      state: "DECLINED" as const,
      resolutionReason: decline.reason,
      resolvedAt: resolvedAt.toISOString(),
    };
  });
}
