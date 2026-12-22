import type { PrismaClient } from "../../generated/prisma/client.ts";
import { RequestError, isSameOriginMutation, readJsonBody } from "../../lib/request.ts";
import { requireTailorCapability, type VerifiedSessionInput } from "../auth/identity.ts";
import { createCustomer, customerProfile, getCustomer, listCustomers, searchCustomers, updateCustomer } from "./service.ts";
import { customerSearchRequestSchema } from "./validation.ts";

type Dependencies = {
  session: (headers: Headers) => Promise<VerifiedSessionInput>;
  database: () => Pick<
    PrismaClient,
    "business" | "customer" | "clientInvitation" | "clientChallenge" | "$transaction"
  >;
  origin: string;
};

const json = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

async function guarded(action: () => Promise<Response>) {
  try {
    return await action();
  } catch (error) {
    if (error instanceof RequestError) return json({ error: error.message }, error.status);
    console.error("customer_request_failed");
    return json({ error: "Customer details are temporarily unavailable. Please try again." }, 503);
  }
}

function rejectQuery(url: URL) {
  // Search terms now travel in POST bodies, never in request URLs.
  if (url.search) throw new RequestError(400, "Unexpected query parameters.");
}

export function handleCustomerRequest(request: Request, dependencies: Dependencies, customerId?: string) {
  return guarded(async () => {
    const method = request.method;
    const collection = customerId === undefined;
    const allowed = collection ? method === "GET" || method === "POST" : method === "GET" || method === "PATCH";
    if (!allowed) return json({ error: "Method not allowed." }, 405);

    rejectQuery(new URL(request.url));
    if (method !== "GET" && !isSameOriginMutation(request, dependencies.origin)) throw new RequestError(403, "Request origin is not permitted.");

    const session = await dependencies.session(request.headers);
    requireTailorCapability(session);
    let input: unknown;
    if (method !== "GET") {
      try { input = await readJsonBody(request); } catch { throw new RequestError(400, "Send a valid JSON customer record."); }
    }

    const database = dependencies.database();
    if (method === "GET" && collection) {
      const customers = await listCustomers(database, session);
      return json({ customers: customers.map(customerProfile) });
    }
    if (method === "GET") return json({ customer: customerProfile(await getCustomer(database, session, customerId!)) });
    if (method === "POST") return json({ customer: customerProfile(await createCustomer(database, session, input)) }, 201);
    return json({ customer: customerProfile(await updateCustomer(database, session, customerId!, input)) });
  });
}

export function handleCustomerSearchRequest(request: Request, dependencies: Dependencies) {
  return guarded(async () => {
    if (request.method !== "POST") return json({ error: "Method not allowed." }, 405);
    rejectQuery(new URL(request.url));
    if (!isSameOriginMutation(request, dependencies.origin)) throw new RequestError(403, "Request origin is not permitted.");

    const session = await dependencies.session(request.headers);
    requireTailorCapability(session);
    let input: unknown;
    try { input = await readJsonBody(request); } catch { throw new RequestError(400, "Send a valid JSON customer search."); }
    const parsed = customerSearchRequestSchema.safeParse(input);
    if (!parsed.success) throw new RequestError(400, "Enter a customer search term.");

    const customers = await searchCustomers(dependencies.database(), session, parsed.data.query);
    return json({ customers: customers.map(customerProfile) });
  });
}
