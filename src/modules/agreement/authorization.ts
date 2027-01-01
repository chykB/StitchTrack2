import type { Prisma, PrismaClient } from "../../generated/prisma/client.ts";
import { RequestError } from "../../lib/request.ts";
import type { VerifiedSessionInput } from "../auth/identity.ts";
import {
  requireClientRelationship,
  type AuthorizedClientRelationship,
  type ClientAuthorizationDatabase,
} from "../client-auth/authorization.ts";
import {
  lockClientRelationshipRow,
  lockUserRow,
} from "../client-auth/lock.ts";
import { lockCustomerRow } from "../customer/lock.ts";
import { requireOrderItem } from "../order/authorization.ts";

export const AGREEMENT_VERSION_IDENTIFIER = /^[a-zA-Z0-9_-]{1,128}$/;
export const AGREEMENT_CHANGE_REQUEST_IDENTIFIER = /^[a-zA-Z0-9_-]{1,128}$/;
const ORDER_ITEM_IDENTIFIER = /^[a-zA-Z0-9_-]{1,128}$/;

export type AgreementScope = {
  businessId: string;
  customerId: string;
  orderId: string;
  clothingItemId: string;
};

export type TailorAgreementDatabase = Pick<
  PrismaClient,
  "business" | "order" | "clothingItem"
>;

export type ClientAgreementDatabase = ClientAuthorizationDatabase &
  Pick<PrismaClient, "order" | "clothingItem">;

export function agreementVersionIdentifier(versionId: string) {
  if (typeof versionId !== "string" || !AGREEMENT_VERSION_IDENTIFIER.test(versionId)) {
    throw new RequestError(404, "Agreement version not found.");
  }
  return versionId;
}

export function agreementChangeRequestIdentifier(requestId: string) {
  if (
    typeof requestId !== "string" ||
    !AGREEMENT_CHANGE_REQUEST_IDENTIFIER.test(requestId)
  ) {
    throw new RequestError(404, "Change request not found.");
  }
  return requestId;
}

// Client-scoped agreement mutations acquire the documented lock order
// User -> Customer -> ClientRelationship and revalidate the persisted session,
// verified identity, current Terms, active relationship and identity binding
// under those locks. Callers acquire ClothingItem after this returns.
export async function lockAuthorizedClientRelationship(
  transaction: Prisma.TransactionClient,
  session: VerifiedSessionInput,
  relationshipId: string,
): Promise<AuthorizedClientRelationship> {
  const initial = await requireClientRelationship(transaction, session, relationshipId);

  const lockedUser = await lockUserRow(transaction, initial.userId);
  if (!lockedUser || lockedUser.id !== initial.userId) {
    throw new RequestError(401, "Sign in to continue.");
  }
  await lockCustomerRow(
    transaction,
    initial.relationship.businessId,
    initial.relationship.customerId,
  );
  const lockedRelationship = await lockClientRelationshipRow(transaction, relationshipId);
  if (
    !lockedRelationship ||
    lockedRelationship.id !== relationshipId ||
    lockedRelationship.userId !== initial.userId ||
    lockedRelationship.businessId !== initial.relationship.businessId ||
    lockedRelationship.customerId !== initial.relationship.customerId
  ) {
    throw new RequestError(404, "Relationship not found.");
  }

  const authorized = await requireClientRelationship(transaction, session, relationshipId);
  if (
    authorized.userId !== initial.userId ||
    authorized.email !== initial.email ||
    authorized.verifiedEmailId !== initial.verifiedEmailId ||
    authorized.relationship.id !== relationshipId ||
    authorized.relationship.businessId !== initial.relationship.businessId ||
    authorized.relationship.customerId !== initial.relationship.customerId
  ) {
    throw new RequestError(404, "Relationship not found.");
  }

  return authorized;
}

function clientOrderIdentifier(orderId: string) {
  if (typeof orderId !== "string" || !ORDER_ITEM_IDENTIFIER.test(orderId)) {
    throw new RequestError(404, "Order not found.");
  }
  return orderId;
}

function clientClothingItemIdentifier(itemId: string) {
  if (typeof itemId !== "string" || !ORDER_ITEM_IDENTIFIER.test(itemId)) {
    throw new RequestError(404, "Clothing item not found.");
  }
  return itemId;
}

// Tailor retrieval uses the same verified TAILOR, owned-business, order and item
// boundary as draft editing and submission. The scope repeats every ownership
// component so agreement queries never rely on an identifier alone.
export async function requireTailorAgreementScope(
  database: TailorAgreementDatabase,
  session: VerifiedSessionInput,
  orderId: string,
  itemId: string,
): Promise<AgreementScope> {
  const { business, order, item } = await requireOrderItem(database, session, orderId, itemId);
  if (item.customerId !== order.customerId) {
    throw new RequestError(404, "Clothing item not found.");
  }
  return {
    businessId: business.id,
    customerId: order.customerId,
    orderId: order.id,
    clothingItemId: item.id,
  };
}

// Client retrieval requires the existing persisted CLIENT session, current
// verified identity and VerifiedEmail, current Terms acceptance and an ACTIVE
// relationship. The order and item must additionally belong to that exact
// relationship's business and customer; matching contact details never
// authorize access.
export async function requireClientAgreementScope(
  database: ClientAgreementDatabase,
  session: VerifiedSessionInput,
  relationshipId: string,
  orderId: string,
  itemId: string,
): Promise<AgreementScope> {
  const { relationship } = await requireClientRelationship(database, session, relationshipId);
  const authorizedOrderId = clientOrderIdentifier(orderId);
  const order = await database.order.findFirst({
    where: {
      id: authorizedOrderId,
      businessId: relationship.businessId,
      customerId: relationship.customerId,
    },
    select: { id: true, businessId: true, customerId: true },
  });
  if (
    !order ||
    order.id !== authorizedOrderId ||
    order.businessId !== relationship.businessId ||
    order.customerId !== relationship.customerId
  ) {
    throw new RequestError(404, "Order not found.");
  }

  const authorizedItemId = clientClothingItemIdentifier(itemId);
  const item = await database.clothingItem.findFirst({
    where: {
      id: authorizedItemId,
      orderId: order.id,
      customerId: order.customerId,
    },
    select: { id: true, orderId: true, customerId: true },
  });
  if (
    !item ||
    item.id !== authorizedItemId ||
    item.orderId !== order.id ||
    item.customerId !== order.customerId
  ) {
    throw new RequestError(404, "Clothing item not found.");
  }

  return {
    businessId: relationship.businessId,
    customerId: relationship.customerId,
    orderId: order.id,
    clothingItemId: item.id,
  };
}
