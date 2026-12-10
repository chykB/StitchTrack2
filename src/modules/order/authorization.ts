import type { PrismaClient } from "../../generated/prisma/client.ts";
import { RequestError } from "../../lib/request.ts";
import { requireOwnedBusiness } from "../customer/authorization.ts";
import type { VerifiedSessionInput } from "../auth/identity.ts";

const IDENTIFIER = /^[a-zA-Z0-9_-]{1,128}$/;

export function orderIdentifier(orderId: string) {
  if (!IDENTIFIER.test(orderId)) throw new RequestError(404, "Order not found.");
  return orderId;
}

export function clothingItemIdentifier(itemId: string) {
  if (!IDENTIFIER.test(itemId)) throw new RequestError(404, "Clothing item not found.");
  return itemId;
}

export async function requireOrder(
  database: Pick<PrismaClient, "business" | "order">,
  session: VerifiedSessionInput,
  orderId: string,
) {
  const business = await requireOwnedBusiness(database, session);
  orderIdentifier(orderId);
  const order = await database.order.findFirst({ where: { id: orderId, businessId: business.id } });
  // Missing and another business's identifiers are deliberately indistinguishable.
  if (!order) throw new RequestError(404, "Order not found.");
  return { business, order };
}

export async function requireOrderItem(
  database: Pick<PrismaClient, "business" | "order" | "clothingItem">,
  session: VerifiedSessionInput,
  orderId: string,
  itemId: string,
) {
  const { business, order } = await requireOrder(database, session, orderId);
  clothingItemIdentifier(itemId);
  const item = await database.clothingItem.findFirst({ where: { id: itemId, orderId: order.id } });
  if (!item) throw new RequestError(404, "Clothing item not found.");
  return { business, order, item };
}
