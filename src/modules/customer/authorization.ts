import type { PrismaClient } from "../../generated/prisma/client.ts";
import { RequestError } from "../../lib/request.ts";
import { requireVerifiedIdentity, type VerifiedSessionInput } from "../auth/identity.ts";

const IDENTIFIER = /^[a-zA-Z0-9_-]{1,128}$/;

export function customerIdentifier(customerId: string) {
  if (!IDENTIFIER.test(customerId)) throw new RequestError(404, "Customer not found.");
  return customerId;
}

export async function requireOwnedBusiness(database: Pick<PrismaClient, "business">, session: VerifiedSessionInput) {
  const ownerId = requireVerifiedIdentity(session);
  const business = await database.business.findUnique({ where: { ownerId } });
  if (!business) throw new RequestError(409, "Set up your business before managing customers.");
  return business;
}

export async function requireCustomer(
  database: Pick<PrismaClient, "business" | "customer">,
  session: VerifiedSessionInput,
  customerId: string,
) {
  const business = await requireOwnedBusiness(database, session);
  customerIdentifier(customerId);
  const customer = await database.customer.findFirst({ where: { id: customerId, businessId: business.id } });
  // Missing and another business's identifiers are deliberately indistinguishable.
  if (!customer) throw new RequestError(404, "Customer not found.");
  return { business, customer };
}
