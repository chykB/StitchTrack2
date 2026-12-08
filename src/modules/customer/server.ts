import "server-only";
import { getDatabase } from "../../lib/db";
import { getRequestSession } from "../auth/session";
import { handleCustomerRequest, handleCustomerSearchRequest } from "./handler";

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

export function customerRequest(request: Request, customerId?: string) {
  const configured = dependencies();
  if (!configured) return Response.json({ error: "Customer configuration is unavailable." }, { status: 503 });
  return handleCustomerRequest(request, configured, customerId);
}

export function customerSearchRequest(request: Request) {
  const configured = dependencies();
  if (!configured) return Response.json({ error: "Customer configuration is unavailable." }, { status: 503 });
  return handleCustomerSearchRequest(request, configured);
}
