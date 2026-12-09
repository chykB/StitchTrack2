import type { PrismaClient } from "../../generated/prisma/client.ts";
import { RequestError, isSameOriginMutation, readJsonBody } from "../../lib/request.ts";
import { requireVerifiedIdentity, type VerifiedSessionInput } from "../auth/identity.ts";
import { createMeasurement, listMeasurements, measurementProfile } from "./service.ts";

type Dependencies = {
  session: (headers: Headers) => Promise<VerifiedSessionInput>;
  database: () => Pick<PrismaClient, "business" | "customer" | "measurementVersion">;
  origin: string;
};

// The approved maxima (40 entries, 60-character names, 500-character note) can
// exceed 8 KB on the wire when multibyte names are JSON-escaped. This scoped
// limit covers them without changing the default used by other endpoints.
export const MEASUREMENT_JSON_BODY_LIMIT = 24 * 1024;

const json = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

async function guarded(action: () => Promise<Response>) {
  try {
    return await action();
  } catch (error) {
    if (error instanceof RequestError) return json({ error: error.message }, error.status);
    console.error("measurement_request_failed");
    return json({ error: "Measurement history is temporarily unavailable. Please try again." }, 503);
  }
}

function rejectQuery(url: URL) {
  if (url.search) throw new RequestError(400, "Unexpected query parameters.");
}

export function handleMeasurementRequest(
  request: Request,
  dependencies: Dependencies,
  customerId: string,
) {
  return guarded(async () => {
    const method = request.method;
    if (method !== "GET" && method !== "POST") return json({ error: "Method not allowed." }, 405);

    rejectQuery(new URL(request.url));
    if (method === "POST" && !isSameOriginMutation(request, dependencies.origin)) {
      throw new RequestError(403, "Request origin is not permitted.");
    }

    const session = await dependencies.session(request.headers);
    requireVerifiedIdentity(session);

    let input: unknown;
    if (method === "POST") {
      try {
        input = await readJsonBody(request, MEASUREMENT_JSON_BODY_LIMIT);
      } catch {
        throw new RequestError(400, "Send a valid JSON measurement version.");
      }
    }

    const database = dependencies.database();
    if (method === "GET") {
      const versions = await listMeasurements(database, session, customerId);
      return json({ measurements: versions.map(measurementProfile) });
    }
    return json({ measurement: measurementProfile(await createMeasurement(database, session, customerId, input)) }, 201);
  });
}
