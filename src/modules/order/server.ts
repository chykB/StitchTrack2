import "server-only";
import { getDatabase } from "../../lib/db";
import { getRequestSession } from "../auth/session";
import {
  handleOrderItemRequest,
  handleOrderItemsRequest,
  handleOrderRequest,
  handleOrdersRequest,
} from "./handler";

function dependencies() {
  try {
    return {
      session: getRequestSession,
      database: getDatabase,
      origin: new URL(process.env.BETTER_AUTH_URL || "http://localhost:3000").origin,
    };
  } catch {
    return null;
  }
}

function unavailable() {
  return Response.json(
    { error: "Order configuration is unavailable." },
    { status: 503, headers: { "Cache-Control": "no-store" } },
  );
}

export function ordersRequest(request: Request) {
  const configured = dependencies();
  return configured ? handleOrdersRequest(request, configured) : unavailable();
}

export function orderRequest(request: Request, orderId: string) {
  const configured = dependencies();
  return configured ? handleOrderRequest(request, configured, orderId) : unavailable();
}

export function orderItemsRequest(request: Request, orderId: string) {
  const configured = dependencies();
  return configured ? handleOrderItemsRequest(request, configured, orderId) : unavailable();
}

export function orderItemRequest(request: Request, orderId: string, itemId: string) {
  const configured = dependencies();
  return configured ? handleOrderItemRequest(request, configured, orderId, itemId) : unavailable();
}
