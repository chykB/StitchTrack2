import type { PrismaClient } from "../../generated/prisma/client.ts";
import { RequestError, readJsonBody, isSameOriginMutation } from "../../lib/request.ts";
import { requireVerifiedIdentity, type VerifiedSessionInput } from "../auth/identity.ts";
import { requireBusinessOwner } from "./authorization.ts";
import { businessProfile, createBusiness, currentBusiness, updateBusiness } from "./service.ts";
export async function handleBusinessRequest(request: Request, dependencies: {
  session: (headers: Headers) => Promise<VerifiedSessionInput>;
  database: () => Pick<PrismaClient, "business">;
  origin: string;
}, businessId?: string) {
  const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
  try {
    const method = request.method;
    if (method !== "GET" && !(method === "POST" && businessId === undefined) && !(method === "PATCH" && businessId !== undefined)) return json({ error: "Method not allowed." }, 405);
    if (new URL(request.url).search) throw new RequestError(400, "Unexpected query parameters.");
    if (method !== "GET" && !isSameOriginMutation(request, dependencies.origin)) throw new RequestError(403, "Request origin is not permitted.");
    const session = await dependencies.session(request.headers);
    requireVerifiedIdentity(session);
    let input: unknown;
    if (method !== "GET") {
      try { input = await readJsonBody(request); } catch { throw new RequestError(400, "Send a valid JSON business profile."); }
    }
    const database = dependencies.database();
    if (method === "GET") {
      const business = businessId === undefined ? await currentBusiness(database, session) : await requireBusinessOwner(database, session, businessId);
      return json({ business: business ? businessProfile(business) : null });
    }
    if (method === "POST") {
      const result = await createBusiness(database, session, input);
      return json({ business: businessProfile(result.business) }, result.created ? 201 : 200);
    }
    return json({ business: businessProfile(await updateBusiness(database, session, businessId!, input)) });
  } catch (error) {
    if (error instanceof RequestError) return json({ error: error.message }, error.status);
    console.error("business_request_failed");
    return json({ error: "Business details are temporarily unavailable. Please try again." }, 503);
  }
}
