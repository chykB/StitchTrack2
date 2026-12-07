import type { Business, PrismaClient } from "../../generated/prisma/client.ts";
import { RequestError } from "../../lib/request.ts";
import { requireVerifiedIdentity, type VerifiedSessionInput } from "../auth/identity.ts";
import { requireBusinessOwner } from "./authorization.ts";
import { createBusinessSchema, updateBusinessSchema, type BusinessProfile } from "./validation.ts";
type Database = Pick<PrismaClient, "business">;
function profile(input: unknown, create: boolean): BusinessProfile {
  const result = (create ? createBusinessSchema : updateBusinessSchema).safeParse(input);
  if (!result.success) throw new RequestError(400, "Check the business name, contact email, phone and timezone. Only these profile fields are accepted.");
  return result.data;
}
function hasCode(error: unknown, code: string) {
  return error !== null && typeof error === "object" && "code" in error && error.code === code;
}
export function businessProfile(business: Business) {
  const { id, name, contactEmail, phone, timezone } = business;
  return { id, name, contactEmail, phone, timezone };
}
export async function currentBusiness(database: Database, session: VerifiedSessionInput) {
  const ownerId = requireVerifiedIdentity(session);
  return database.business.findUnique({ where: { ownerId } });
}
export async function createBusiness(database: Database, session: VerifiedSessionInput, input: unknown) {
  const ownerId = requireVerifiedIdentity(session);
  const data = profile(input, true);
  try {
    const business = await database.business.create({ data: { ...data, ownerId } });
    return { business, created: true };
  } catch (error) {
    if (!hasCode(error, "P2002")) throw error;
    // The unique owner constraint arbitrates races. A retry never edits the winner.
    const business = await database.business.findUnique({ where: { ownerId } });
    if (!business) throw error;
    if (business.name === data.name && business.contactEmail === data.contactEmail && business.phone === data.phone && business.timezone === data.timezone) return { business, created: false };
    throw new RequestError(409, "Your business is already set up. Open business settings to review or edit it.");
  }
}
export async function updateBusiness(database: Database, session: VerifiedSessionInput, businessId: string, input: unknown) {
  const ownerId = requireVerifiedIdentity(session);
  const data = profile(input, false);
  await requireBusinessOwner(database, session, businessId);
  try {
    // Repeat ownership in the write predicate; a preceding read alone is insufficient.
    return await database.business.update({ where: { id: businessId, ownerId }, data });
  } catch (error) {
    if (hasCode(error, "P2025")) throw new RequestError(404, "Business not found.");
    throw error;
  }
}
