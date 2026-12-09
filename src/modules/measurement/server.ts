import "server-only";
import { getDatabase } from "../../lib/db";
import { getRequestSession } from "../auth/session";
import { handleMeasurementRequest } from "./handler";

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

export function measurementRequest(request: Request, customerId: string) {
  const configured = dependencies();
  if (!configured) {
    return Response.json(
      { error: "Measurement configuration is unavailable." },
      { status: 503, headers: { "Cache-Control": "no-store" } },
    );
  }
  return handleMeasurementRequest(request, configured, customerId);
}
