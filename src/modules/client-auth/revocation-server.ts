import "server-only";
import { getDatabase } from "../../lib/db";
import { getAuthConfig } from "../auth/config";
import { getRequestSession } from "../auth/session";
import {
  handleRelationshipRevokeRequest,
  type RelationshipRevocationDependencies,
} from "./revocation-handler";

function dependencies(): RelationshipRevocationDependencies {
  const config = getAuthConfig();
  return {
    session: getRequestSession,
    database: getDatabase,
    origin: config.baseURL,
    secret: config.secret,
  };
}

function configured(): RelationshipRevocationDependencies | null {
  try {
    return dependencies();
  } catch {
    return null;
  }
}

const unavailable = () =>
  Response.json(
    { error: "Relationship revocation configuration is unavailable." },
    { status: 503, headers: { "Cache-Control": "no-store" } },
  );

export function relationshipRevokeRequest(
  request: Request,
  customerId: string,
  relationshipId: string,
) {
  const resolved = configured();
  if (!resolved) return unavailable();
  return handleRelationshipRevokeRequest(
    request,
    resolved,
    customerId,
    relationshipId,
  );
}
