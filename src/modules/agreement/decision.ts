import type { Prisma, PrismaClient } from "../../generated/prisma/client.ts";
import { RequestError } from "../../lib/request.ts";
import { requireTailorCapability, type VerifiedSessionInput } from "../auth/identity.ts";
import { requireOrderItem } from "../order/authorization.ts";
import {
  agreementVersionIdentifier,
  lockAuthorizedClientRelationship,
  requireClientAgreementScope,
  type AgreementScope,
} from "./authorization.ts";
import type {
  AgreementDecisionActorTypeValue,
  AgreementDecisionOutcomeValue,
  AgreementDecisionResult,
} from "./types.ts";
import {
  parseAgreementApprovalRequest,
  parseAgreementRejectionRequest,
  parseAgreementWithdrawalRequest,
} from "./validation.ts";

export type AgreementDecisionDatabase = Pick<
  PrismaClient,
  | "business"
  | "order"
  | "clothingItem"
  | "agreementVersion"
  | "agreementDecision"
  | "session"
  | "user"
  | "verifiedEmail"
  | "clientTermsAcceptance"
  | "clientRelationship"
  | "$transaction"
  | "$queryRaw"
>;

const DECISION_SELECT = {
  agreementVersionId: true,
  businessId: true,
  customerId: true,
  orderId: true,
  clothingItemId: true,
  outcome: true,
  actorType: true,
  actorUserId: true,
  clientRelationshipId: true,
  reason: true,
  decidedAt: true,
} as const;

type DecisionRow = Prisma.AgreementDecisionGetPayload<{ select: typeof DECISION_SELECT }>;

const VERSION_DECISION_SELECT = {
  id: true,
  state: true,
  decision: { select: DECISION_SELECT },
  amendment: {
    select: {
      agreementVersionId: true,
      baseAgreementVersionId: true,
      businessId: true,
      customerId: true,
      orderId: true,
      clothingItemId: true,
    },
  },
} as const;

type VersionDecisionRow = Prisma.AgreementVersionGetPayload<{
  select: typeof VERSION_DECISION_SELECT;
}>;

type DecisionActor = {
  actorType: AgreementDecisionActorTypeValue;
  actorUserId: string;
  clientRelationshipId: string | null;
};

type AuthorizedDecision = {
  scope: AgreementScope;
  version: VersionDecisionRow;
  actor: DecisionActor;
  currentEffectiveAgreementVersionId: string | null;
};

type ClientDecisionOutcome = "APPROVED" | "REJECTED";

function hasCode(error: unknown, code: string) {
  return error !== null && typeof error === "object" && "code" in error && error.code === code;
}

function normalizeDecisionReason(reason: string | null): string | null {
  return reason === null ? null : reason.trim();
}

function decisionInScope(
  decision: Pick<
    DecisionRow,
    | "agreementVersionId"
    | "businessId"
    | "customerId"
    | "orderId"
    | "clothingItemId"
  >,
  versionId: string,
  scope: AgreementScope,
) {
  return (
    decision.agreementVersionId === versionId &&
    decision.businessId === scope.businessId &&
    decision.customerId === scope.customerId &&
    decision.orderId === scope.orderId &&
    decision.clothingItemId === scope.clothingItemId
  );
}

function decisionResult(decision: DecisionRow): AgreementDecisionResult {
  return {
    agreementVersionId: decision.agreementVersionId,
    outcome: decision.outcome,
    actorType: decision.actorType,
    reason: decision.reason,
    decidedAt: new Date(decision.decidedAt).toISOString(),
  };
}

function sameDecisionReplay(
  decision: DecisionRow,
  actor: DecisionActor,
  outcome: AgreementDecisionOutcomeValue,
  reason: string | null,
) {
  return (
    decision.outcome === outcome &&
    decision.actorType === actor.actorType &&
    decision.actorUserId === actor.actorUserId &&
    decision.clientRelationshipId === actor.clientRelationshipId &&
    normalizeDecisionReason(decision.reason) === normalizeDecisionReason(reason)
  );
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

// Runs under the clothing-item lock. A repeated request for the same version,
// actor and outcome returns the committed decision without writes or moving the
// effective pointer. Any other attempt against a decided version is a conflict.
async function applyDecisionLocked(
  transaction: Pick<Prisma.TransactionClient, "agreementDecision" | "agreementVersion" | "clothingItem">,
  input: {
    scope: AgreementScope;
    version: VersionDecisionRow;
    actor: DecisionActor;
    currentEffectiveAgreementVersionId: string | null;
    outcome: AgreementDecisionOutcomeValue;
    reason: string | null;
  },
): Promise<AgreementDecisionResult> {
  const { scope, version, actor, outcome, reason } = input;
  const normalizedReason = normalizeDecisionReason(reason);
  const existing = version.decision;

  if (existing) {
    if (
      !decisionInScope(existing, version.id, scope) ||
      version.state !== existing.outcome
    ) {
      throw new RequestError(409, "This agreement version has already been decided.");
    }
    if (sameDecisionReplay(existing, actor, outcome, normalizedReason)) {
      return decisionResult(existing);
    }
    throw new RequestError(409, "This agreement version has already been decided.");
  }

  if (version.state !== "SUBMITTED") {
    throw new RequestError(409, "This agreement version has already been decided.");
  }

  // A fresh approval of an amendment applies only while its stored base is
  // still the item's effective pointer. Replays above return before this check,
  // so an earlier decision remains idempotent after later amendments supersede it.
  if (outcome === "APPROVED") {
    const amendment = version.amendment ?? null;
    if (amendment) {
      const amendmentInScope =
        amendment.agreementVersionId === version.id &&
        amendment.businessId === scope.businessId &&
        amendment.customerId === scope.customerId &&
        amendment.orderId === scope.orderId &&
        amendment.clothingItemId === scope.clothingItemId;
      if (!amendmentInScope) {
        throw new RequestError(409, "This agreement amendment could not be verified.");
      }
      if (input.currentEffectiveAgreementVersionId !== amendment.baseAgreementVersionId) {
        throw new RequestError(
          409,
          "The effective agreement changed while this amendment was awaiting approval. Reload and try again.",
        );
      }
    }
  }

  const created = await transaction.agreementDecision.create({
    data: {
      agreementVersionId: version.id,
      businessId: scope.businessId,
      customerId: scope.customerId,
      orderId: scope.orderId,
      clothingItemId: scope.clothingItemId,
      outcome,
      actorType: actor.actorType,
      actorUserId: actor.actorUserId,
      clientRelationshipId: actor.clientRelationshipId,
      reason: normalizedReason,
    },
    select: DECISION_SELECT,
  });
  if (!decisionInScope(created, version.id, scope)) {
    throw new RequestError(409, "This agreement decision could not be recorded.");
  }

  const updated = await transaction.agreementVersion.updateMany({
    where: {
      id: version.id,
      businessId: scope.businessId,
      customerId: scope.customerId,
      orderId: scope.orderId,
      clothingItemId: scope.clothingItemId,
      state: "SUBMITTED",
    },
    data: { state: outcome },
  });
  if (updated.count !== 1) {
    throw new RequestError(409, "This agreement version has already been decided.");
  }

  if (outcome === "APPROVED") {
    const pointed = await transaction.clothingItem.updateMany({
      where: {
        id: scope.clothingItemId,
        orderId: scope.orderId,
        customerId: scope.customerId,
      },
      data: { effectiveAgreementVersionId: version.id },
    });
    if (pointed.count !== 1) {
      throw new RequestError(
        409,
        "The effective agreement changed while recording this decision. Reload and try again.",
      );
    }
  }

  return decisionResult(created);
}

async function authorizeClientDecisionVersion(
  transaction: Prisma.TransactionClient,
  session: VerifiedSessionInput,
  relationshipId: string,
  authorizedVersionId: string,
): Promise<AuthorizedDecision> {
  // Initial read establishes the exact identity and relationship scope so
  // locks can be acquired in the documented order:
  // User -> Customer -> ClientRelationship -> ClothingItem.
  const authorized = await lockAuthorizedClientRelationship(
    transaction,
    session,
    relationshipId,
  );

  const candidate = await transaction.agreementVersion.findFirst({
    where: {
      id: authorizedVersionId,
      businessId: authorized.relationship.businessId,
      customerId: authorized.relationship.customerId,
    },
    select: { id: true, orderId: true, clothingItemId: true },
  });
  if (!candidate) throw new RequestError(404, "Agreement version not found.");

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
    throw new RequestError(404, "Agreement version not found.");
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
    select: { id: true, effectiveAgreementVersionId: true },
  });
  if (!lockedItem) throw new RequestError(404, "Clothing item not found.");

  const version = await transaction.agreementVersion.findFirst({
    where: {
      id: authorizedVersionId,
      businessId: scope.businessId,
      customerId: scope.customerId,
      orderId: scope.orderId,
      clothingItemId: scope.clothingItemId,
    },
    select: VERSION_DECISION_SELECT,
  });
  if (!version) throw new RequestError(404, "Agreement version not found.");

  return {
    scope,
    version,
    actor: {
      actorType: "CLIENT",
      actorUserId: authorized.userId,
      clientRelationshipId: authorized.relationship.id,
    },
    currentEffectiveAgreementVersionId: lockedItem.effectiveAgreementVersionId,
  };
}

// Reads an already committed decision under a freshly reauthorized transaction.
// Recovery must never bypass current authorization, scope or actor comparison.
async function recoverDecisionRace(
  transaction: Prisma.TransactionClient,
  authorized: AuthorizedDecision,
  outcome: AgreementDecisionOutcomeValue,
  reason: string | null,
): Promise<AgreementDecisionResult> {
  const existing = await transaction.agreementDecision.findUnique({
    where: { agreementVersionId: authorized.version.id },
    select: DECISION_SELECT,
  });
  if (
    existing &&
    decisionInScope(existing, authorized.version.id, authorized.scope) &&
    sameDecisionReplay(existing, authorized.actor, outcome, reason)
  ) {
    return decisionResult(existing);
  }
  throw new RequestError(409, "This agreement version has already been decided.");
}

async function recoverClientDecisionRace(
  database: AgreementDecisionDatabase,
  session: VerifiedSessionInput,
  relationshipId: string,
  authorizedVersionId: string,
  outcome: ClientDecisionOutcome,
  reason: string | null,
): Promise<AgreementDecisionResult> {
  return database.$transaction(async (transaction) => {
    const authorized = await authorizeClientDecisionVersion(
      transaction,
      session,
      relationshipId,
      authorizedVersionId,
    );
    return recoverDecisionRace(transaction, authorized, outcome, reason);
  });
}

async function applyClientDecision(
  database: AgreementDecisionDatabase,
  session: VerifiedSessionInput,
  relationshipId: string,
  versionId: string,
  outcome: ClientDecisionOutcome,
  reason: string | null,
): Promise<AgreementDecisionResult> {
  const authorizedVersionId = agreementVersionIdentifier(versionId);

  try {
    return await database.$transaction(async (transaction) => {
      const authorized = await authorizeClientDecisionVersion(
        transaction,
        session,
        relationshipId,
        authorizedVersionId,
      );
      return applyDecisionLocked(transaction, {
        ...authorized,
        outcome,
        reason,
      });
    });
  } catch (error) {
    if (!hasCode(error, "P2002")) throw error;
    return recoverClientDecisionRace(
      database,
      session,
      relationshipId,
      authorizedVersionId,
      outcome,
      reason,
    );
  }
}

// Client approval for one exact submitted agreement version. Only the linked
// client may approve, and approval records no reason.
export async function approveAgreementVersion(
  database: AgreementDecisionDatabase,
  session: VerifiedSessionInput,
  relationshipId: string,
  versionId: string,
  input: unknown,
): Promise<AgreementDecisionResult> {
  parseAgreementApprovalRequest(input);
  return applyClientDecision(database, session, relationshipId, versionId, "APPROVED", null);
}

// Client rejection for one exact submitted agreement version with an optional
// tailor-visible reason.
export async function rejectAgreementVersion(
  database: AgreementDecisionDatabase,
  session: VerifiedSessionInput,
  relationshipId: string,
  versionId: string,
  input: unknown,
): Promise<AgreementDecisionResult> {
  const request = parseAgreementRejectionRequest(input);
  return applyClientDecision(
    database,
    session,
    relationshipId,
    versionId,
    "REJECTED",
    request.reason,
  );
}

async function authorizeWithdrawalVersion(
  transaction: Prisma.TransactionClient,
  session: VerifiedSessionInput,
  orderId: string,
  itemId: string,
  authorizedVersionId: string,
): Promise<AuthorizedDecision> {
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
    select: { id: true, effectiveAgreementVersionId: true },
  });
  if (!lockedItem) throw new RequestError(404, "Clothing item not found.");

  const version = await transaction.agreementVersion.findFirst({
    where: {
      id: authorizedVersionId,
      businessId: scope.businessId,
      customerId: scope.customerId,
      orderId: scope.orderId,
      clothingItemId: scope.clothingItemId,
    },
    select: VERSION_DECISION_SELECT,
  });
  if (!version) throw new RequestError(404, "Agreement version not found.");

  return {
    scope,
    version,
    actor: {
      actorType: "TAILOR",
      actorUserId,
      clientRelationshipId: null,
    },
    currentEffectiveAgreementVersionId: lockedItem.effectiveAgreementVersionId,
  };
}

async function recoverWithdrawalRace(
  database: AgreementDecisionDatabase,
  session: VerifiedSessionInput,
  orderId: string,
  itemId: string,
  authorizedVersionId: string,
  reason: string | null,
): Promise<AgreementDecisionResult> {
  return database.$transaction(async (transaction) => {
    const authorized = await authorizeWithdrawalVersion(
      transaction,
      session,
      orderId,
      itemId,
      authorizedVersionId,
    );
    return recoverDecisionRace(transaction, authorized, "WITHDRAWN", reason);
  });
}

// Tailor withdrawal for one exact submitted agreement version awaiting a
// decision. Ownership is revalidated inside the transaction and a nonblank
// client-visible reason is required.
export async function withdrawAgreementVersion(
  database: AgreementDecisionDatabase,
  session: VerifiedSessionInput,
  orderId: string,
  itemId: string,
  versionId: string,
  input: unknown,
): Promise<AgreementDecisionResult> {
  const request = parseAgreementWithdrawalRequest(input);
  const authorizedVersionId = agreementVersionIdentifier(versionId);

  try {
    return await database.$transaction(async (transaction) => {
      const authorized = await authorizeWithdrawalVersion(
        transaction,
        session,
        orderId,
        itemId,
        authorizedVersionId,
      );
      return applyDecisionLocked(transaction, {
        ...authorized,
        outcome: "WITHDRAWN",
        reason: request.reason,
      });
    });
  } catch (error) {
    if (!hasCode(error, "P2002")) throw error;
    return recoverWithdrawalRace(
      database,
      session,
      orderId,
      itemId,
      authorizedVersionId,
      request.reason,
    );
  }
}
