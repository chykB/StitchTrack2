import type { Customer, PrismaClient } from "../../generated/prisma/client.ts";
import { RequestError } from "../../lib/request.ts";
import type { VerifiedSessionInput } from "../auth/identity.ts";
import { cancelPendingInvitationsForCustomer } from "../invitation/lifecycle.ts";
import { customerIdentifier, requireCustomer, requireOwnedBusiness } from "./authorization.ts";
import { lockCustomerRow } from "./lock.ts";
import { customerSchema, customerSearchSchema, customerUpdateSchema, type CustomerProfile } from "./validation.ts";

type Database = Pick<PrismaClient, "business" | "customer" | "clientInvitation" | "clientChallenge" | "$transaction">;

const ORDER = [{ fullName: "asc" as const }, { createdAt: "asc" as const }];
const searchWhere = (businessId: string, term: string) => term ? {
  businessId,
  OR: [
    { fullName: { contains: term, mode: "insensitive" as const } },
    { email: { contains: term, mode: "insensitive" as const } },
    { phone: { contains: term, mode: "insensitive" as const } },
  ],
} : { businessId };

function fields(input: unknown) {
  const result = customerSchema.safeParse(input);
  if (!result.success) throw new RequestError(400, "Check the customer name, email, phone and notes. Only these customer fields are accepted.");
  return result.data;
}

function changes(input: unknown) {
  const result = customerUpdateSchema.safeParse(input);
  if (!result.success) throw new RequestError(400, "Check the customer fields to update. Supply at least one valid field.");
  return result.data;
}

function hasCode(error: unknown, code: string) {
  return error !== null && typeof error === "object" && "code" in error && error.code === code;
}

export function customerProfile(customer: Customer): CustomerProfile {
  const { id, fullName, email, phone, notes, createdAt, updatedAt } = customer;
  return { id, fullName, email, phone, notes, createdAt: createdAt.toISOString(), updatedAt: updatedAt.toISOString() };
}

export async function listCustomers(database: Database, session: VerifiedSessionInput) {
  const business = await requireOwnedBusiness(database, session);
  return database.customer.findMany({ where: { businessId: business.id }, orderBy: ORDER });
}

export async function searchCustomers(database: Database, session: VerifiedSessionInput, rawQuery: unknown) {
  const business = await requireOwnedBusiness(database, session);
  const parsed = customerSearchSchema.safeParse(rawQuery);
  if (!parsed.success) throw new RequestError(400, "Enter a shorter customer search.");
  return database.customer.findMany({ where: searchWhere(business.id, parsed.data), orderBy: ORDER });
}

export async function getCustomer(database: Database, session: VerifiedSessionInput, customerId: string) {
  return (await requireCustomer(database, session, customerId)).customer;
}

export async function createCustomer(database: Database, session: VerifiedSessionInput, input: unknown) {
  const business = await requireOwnedBusiness(database, session);
  const data = fields(input);
  return database.customer.create({ data: { ...data, businessId: business.id } });
}

export async function updateCustomer(database: Database, session: VerifiedSessionInput, customerId: string, input: unknown) {
  const business = await requireOwnedBusiness(database, session);
  customerIdentifier(customerId);
  const data = changes(input);
  try {
    return await database.$transaction(async (transaction) => {
      const current = await lockCustomerRow(transaction, business.id, customerId);
      const updated = await transaction.customer.update({
        where: { id: customerId, businessId: business.id },
        data,
      });
      // A normalized email change invalidates only the current pending
      // invitation and its pending challenges. Established relationships are
      // historical authorization evidence and are never revoked or merged here.
      if (data.email !== undefined && data.email !== current.email) {
        await cancelPendingInvitationsForCustomer(transaction, customerId, new Date());
      }
      return updated;
    });
  } catch (error) {
    if (hasCode(error, "P2025")) throw new RequestError(404, "Customer not found.");
    throw error;
  }
}
