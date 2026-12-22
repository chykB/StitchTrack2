import type { PrismaClient } from "../../generated/prisma/client.ts";
import type { VerifiedSessionInput } from "../auth/identity.ts";
import { requireCustomer } from "../customer/authorization.ts";

export type CustomerRelationshipAccess = {
  id: string;
  state: "ACTIVE" | "REVOKED";
  authorizedAt: string;
  revokedAt: string | null;
};

export type CustomerClientAccess = {
  active: CustomerRelationshipAccess | null;
  revoked: CustomerRelationshipAccess[];
};

export type CustomerAccessDatabase = Pick<
  PrismaClient,
  "business" | "customer" | "clientRelationship"
>;

// Tailor-facing relationship status for one owned customer. Ownership is
// revalidated through the existing customer authorization boundary, and only
// relationship metadata is selected. Client identity identifiers, emails,
// invitation references and verification evidence are never read.
export async function customerClientAccess(
  database: CustomerAccessDatabase,
  session: VerifiedSessionInput,
  customerId: string,
): Promise<CustomerClientAccess> {
  const { business, customer } = await requireCustomer(database, session, customerId);
  const rows = await database.clientRelationship.findMany({
    where: { businessId: business.id, customerId: customer.id },
    select: { id: true, state: true, authorizedAt: true, revokedAt: true },
    orderBy: [{ authorizedAt: "desc" }, { id: "desc" }],
  });

  const mapped: CustomerRelationshipAccess[] = rows.map((row) => ({
    id: row.id,
    state: row.state,
    authorizedAt: row.authorizedAt.toISOString(),
    revokedAt: row.revokedAt?.toISOString() ?? null,
  }));

  return {
    active: mapped.find((row) => row.state === "ACTIVE") ?? null,
    revoked: mapped.filter((row) => row.state === "REVOKED"),
  };
}
