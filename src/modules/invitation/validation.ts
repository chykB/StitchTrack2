import { z } from "zod";
import { RequestError } from "../../lib/request.ts";

const IDENTIFIER = /^[a-zA-Z0-9_-]{1,128}$/;

// Missing and foreign identifiers are deliberately indistinguishable.
export function invitationIdentifier(invitationId: string) {
  if (!IDENTIFIER.test(invitationId)) throw new RequestError(404, "Invitation not found.");
  return invitationId;
}

const customerEmailSchema = z.string().trim().pipe(z.email().max(254)).transform((value) => value.toLowerCase());

// Revalidated inside the protected transaction from the locked customer row.
export function requireCustomerEmail(value: string | null): string {
  const parsed = customerEmailSchema.safeParse(value);
  if (!parsed.success) throw new RequestError(400, "Add a valid customer email address before sending an invitation.");
  return parsed.data;
}

// Invitation lifecycle mutations accept no client-controlled fields.
export const emptyRequestSchema = z.object({}).strict();
