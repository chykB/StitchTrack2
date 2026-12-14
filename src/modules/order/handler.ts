import type { PrismaClient } from "../../generated/prisma/client.ts";
import { RequestError, isSameOriginMutation, readJsonBody } from "../../lib/request.ts";
import { requireVerifiedIdentity, type VerifiedSessionInput } from "../auth/identity.ts";
import {
  addClothingItem,
  clothingItemDetailProfile,
  clothingItemProfile,
  createOrder,
  getOrder,
  getOrderItem,
  listOrders,
  orderProfile,
  updateClothingItem,
} from "./service.ts";

type Dependencies = {
  session: (headers: Headers) => Promise<VerifiedSessionInput>;
  database: () => Pick<
    PrismaClient,
    "business" | "customer" | "measurementVersion" | "order" | "clothingItem" | "$transaction"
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
    console.error("order_request_failed");
    return json({ error: "Orders are temporarily unavailable. Please try again." }, 503);
  }
}

function rejectQuery(url: URL) {
  if (url.search) throw new RequestError(400, "Unexpected query parameters.");
}

// A full draft order can exceed the default 8 KB boundary at maximum approved
// sizes even when multibyte text is JSON-escaped. These limits are scoped to
// the order endpoints so other routes keep the established 8 KB default.
export const ORDER_CREATE_JSON_BODY_LIMIT = 320 * 1024;
export const ORDER_ITEM_JSON_BODY_LIMIT = 20 * 1024;
// Persisted items also accept the two 1,000-character fabric and style notes.
export const ORDER_ITEM_UPDATE_JSON_BODY_LIMIT = 32 * 1024;

async function readBody(request: Request, limit: number) {
  try {
    return await readJsonBody(request, limit);
  } catch {
    throw new RequestError(400, "Send a valid JSON order request.");
  }
}

export function handleOrdersRequest(request: Request, dependencies: Dependencies) {
  return guarded(async () => {
    const method = request.method;
    if (method !== "GET" && method !== "POST") return json({ error: "Method not allowed." }, 405);

    rejectQuery(new URL(request.url));
    if (method === "POST" && !isSameOriginMutation(request, dependencies.origin)) {
      throw new RequestError(403, "Request origin is not permitted.");
    }

    const session = await dependencies.session(request.headers);
    requireVerifiedIdentity(session);
    const input = method === "POST" ? await readBody(request, ORDER_CREATE_JSON_BODY_LIMIT) : undefined;
    const database = dependencies.database();

    if (method === "GET") {
      const orders = await listOrders(database, session);
      return json({ orders });
    }
    const order = await createOrder(database, session, input);
    return json({ order: orderProfile(order) }, 201);
  });
}

export function handleOrderRequest(
  request: Request,
  dependencies: Dependencies,
  orderId: string,
) {
  return guarded(async () => {
    if (request.method !== "GET") return json({ error: "Method not allowed." }, 405);
    rejectQuery(new URL(request.url));

    const session = await dependencies.session(request.headers);
    requireVerifiedIdentity(session);
    const order = await getOrder(dependencies.database(), session, orderId);
    return json({ order: orderProfile(order) });
  });
}

export function handleOrderItemsRequest(
  request: Request,
  dependencies: Dependencies,
  orderId: string,
) {
  return guarded(async () => {
    if (request.method !== "POST") return json({ error: "Method not allowed." }, 405);
    rejectQuery(new URL(request.url));
    if (!isSameOriginMutation(request, dependencies.origin)) {
      throw new RequestError(403, "Request origin is not permitted.");
    }

    const session = await dependencies.session(request.headers);
    requireVerifiedIdentity(session);
    const input = await readBody(request, ORDER_ITEM_JSON_BODY_LIMIT);
    const order = await addClothingItem(dependencies.database(), session, orderId, input);
    return json({ order: orderProfile(order) }, 201);
  });
}

export function handleOrderItemRequest(
  request: Request,
  dependencies: Dependencies,
  orderId: string,
  itemId: string,
) {
  return guarded(async () => {
    const method = request.method;
    if (method !== "GET" && method !== "PATCH") return json({ error: "Method not allowed." }, 405);
    rejectQuery(new URL(request.url));
    if (method === "PATCH" && !isSameOriginMutation(request, dependencies.origin)) {
      throw new RequestError(403, "Request origin is not permitted.");
    }

    const session = await dependencies.session(request.headers);
    requireVerifiedIdentity(session);
    const input = method === "PATCH" ? await readBody(request, ORDER_ITEM_UPDATE_JSON_BODY_LIMIT) : undefined;
    const database = dependencies.database();

    if (method === "GET") {
      const item = await getOrderItem(database, session, orderId, itemId);
      return json({ item: clothingItemDetailProfile(item) });
    }
    const item = await updateClothingItem(database, session, orderId, itemId, input);
    return json({ item: clothingItemProfile(item) });
  });
}
