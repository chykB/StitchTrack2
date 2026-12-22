import type { PrismaClient } from "../../generated/prisma/client.ts";
import { RequestError } from "../../lib/request.ts";
import { requireTailorCapability, type VerifiedSessionInput } from "../auth/identity.ts";

export async function requireBusinessOwner(database: Pick<PrismaClient, "business">, session: VerifiedSessionInput, businessId: string) {
  const ownerId = requireTailorCapability(session);
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(businessId)) throw new RequestError(404, "Business not found.");
  const business = await database.business.findFirst({ where: { id: businessId, ownerId } });
  // Missing and another owner's identifiers are deliberately indistinguishable.
  if (!business) throw new RequestError(404, "Business not found.");
  return business;
}
