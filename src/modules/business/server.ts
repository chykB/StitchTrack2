import "server-only";
import { cache } from "react";
import { redirect } from "next/navigation";
import { getDatabase } from "../../lib/db";
import { getRequestSession, requireVerifiedTailor } from "../auth/session";
import { currentBusiness } from "./service";
import { handleBusinessRequest } from "./handler";
// React cache shares work within a server render, never between requests/users.
export const getWorkspace = cache(async () => {
  const session = await requireVerifiedTailor();
  try { return { session, business: await currentBusiness(getDatabase(), session) }; }
  catch { throw new Error("Business details are temporarily unavailable."); }
});
export async function requireWorkspaceBusiness() {
  const workspace = await getWorkspace();
  if (!workspace.business) redirect("/workspace/setup");
  return { session: workspace.session, business: workspace.business };
}
export function businessRequest(request: Request, businessId?: string) {
  let origin: string;
  try { origin = new URL(process.env.BETTER_AUTH_URL || "http://localhost:3000").origin; }
  catch { return Response.json({ error: "Business configuration is unavailable." }, { status: 503 }); }
  return handleBusinessRequest(request, { session: getRequestSession, database: getDatabase, origin }, businessId);
}
