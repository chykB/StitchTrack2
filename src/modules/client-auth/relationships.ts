import type { VerifiedSessionInput } from "../auth/identity.ts";
import {
  requireClientContext,
  type ClientAuthorizationDatabase,
} from "./authorization.ts";

export type ClientRelationshipSummary = {
  relationshipId: string;
  businessId: string;
  businessName: string;
  customerId: string;
  customerName: string;
  authorizedAt: Date;
};

// Internal discovery for the authenticated client's independently authorized
// ACTIVE relationships. It exposes only selection metadata: no email, notes,
// orders, measurements, images, financial data, tokens or verification state.
export async function listClientRelationships(
  database: ClientAuthorizationDatabase,
  session: VerifiedSessionInput,
): Promise<ClientRelationshipSummary[]> {
  const context = await requireClientContext(database, session);
  const rows = await database.clientRelationship.findMany({
    where: {
      userId: context.userId,
      email: context.email,
      verifiedEmailId: context.verifiedEmailId,
      state: "ACTIVE",
    },
    select: {
      id: true,
      businessId: true,
      customerId: true,
      authorizedAt: true,
      customer: {
        select: {
          fullName: true,
          business: { select: { name: true } },
        },
      },
    },
    orderBy: { id: "asc" },
  });

  return rows.map((row) => ({
    relationshipId: row.id,
    businessId: row.businessId,
    businessName: row.customer.business.name,
    customerId: row.customerId,
    customerName: row.customer.fullName,
    authorizedAt: new Date(row.authorizedAt),
  }));
}
