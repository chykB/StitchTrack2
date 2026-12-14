import "server-only";
import { getDatabase } from "../../lib/db";
import { getRequestSession } from "../auth/session";
import { getImageStorageConfig } from "./config";
import { createImageProvider } from "./provider";
import {
  handleItemImageDeliveryRequest,
  handleItemImageOperationRequest,
  handleItemImageReconcileRequest,
  handleItemImagesRequest,
} from "./handler";

function dependencies() {
  try {
    return {
      session: getRequestSession,
      database: getDatabase,
      storage: () => {
        const config = getImageStorageConfig();
        return {
          provider: createImageProvider(config),
          environment: config.environment,
        };
      },
      origin: new URL(process.env.BETTER_AUTH_URL || "http://localhost:3000").origin,
    };
  } catch {
    return null;
  }
}

function unavailable() {
  return Response.json(
    { error: "Private pictures are not configured." },
    { status: 503, headers: { "Cache-Control": "no-store" } },
  );
}

export function itemImagesRequest(request: Request, orderId: string, itemId: string) {
  const configured = dependencies();
  return configured ? handleItemImagesRequest(request, configured, orderId, itemId) : unavailable();
}

export function itemImageOperationRequest(
  request: Request,
  orderId: string,
  itemId: string,
  operationId: string,
) {
  const configured = dependencies();
  return configured
    ? handleItemImageOperationRequest(request, configured, orderId, itemId, operationId)
    : unavailable();
}

export function itemImageReconcileRequest(
  request: Request,
  orderId: string,
  itemId: string,
  operationId: string,
) {
  const configured = dependencies();
  return configured
    ? handleItemImageReconcileRequest(request, configured, orderId, itemId, operationId)
    : unavailable();
}

export function itemImageDeliveryRequest(
  request: Request,
  orderId: string,
  itemId: string,
  kind: string,
  variant: string,
) {
  const configured = dependencies();
  return configured
    ? handleItemImageDeliveryRequest(request, configured, orderId, itemId, kind, variant)
    : unavailable();
}
