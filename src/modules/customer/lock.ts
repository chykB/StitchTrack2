import type { Prisma } from "../../generated/prisma/client.ts";
import { RequestError } from "../../lib/request.ts";

export type LockedCustomer = { id: string; email: string | null };

// Every invitation lifecycle operation and customer email correction locks the
// exact customer row first. This serializes concurrent issuance, reissue,
// cancellation and email updates for the same customer without locks on
// unrelated rows. Missing and foreign customers both produce 404.
export async function lockCustomerRow(
  transaction: Pick<Prisma.TransactionClient, "$queryRaw">,
  businessId: string,
  customerId: string,
): Promise<LockedCustomer> {
  const rows = await transaction.$queryRaw<LockedCustomer[]>`
    SELECT "id", "email" FROM "Customer"
    WHERE "id" = ${customerId} AND "businessId" = ${businessId}
    FOR UPDATE`;
  if (!rows[0]) throw new RequestError(404, "Customer not found.");
  return rows[0];
}
