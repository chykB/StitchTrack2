import type { PrismaClient } from "../../generated/prisma/client.ts";
import { RequestError, isSameOriginMutation, readJsonBody } from "../../lib/request.ts";
import { requireTailorCapability, type VerifiedSessionInput } from "../auth/identity.ts";
import { consumeRelationshipRevocationLimit } from "./rate-limit.ts";
import {
  revokeClientRelationship,
  type RevokedRelationshipMetadata,
} from "./revocation.ts";
import { relationshipRevocationRequestSchema } from "./validation.ts";

type Database = Pick<
  PrismaClient,
  | "business"
  | "clientRelationship"
  | "clientChallenge"
  | "rateLimit"
  | "$transaction"
  | "$queryRaw"
>;

export type RelationshipRevocationDependencies = {
  session: (headers: Headers) => Promise<VerifiedSessionInput>;
  database: () => Database;
  origin: string;
  secret: string;
};

const json = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

async function guarded(action: () => Promise<Response>) {
  try {
    return await action();
  } catch (error) {
    if (error instanceof RequestError) return json({ error: error.message }, error.status);
    console.error("relationship_revocation_failed");
    return json(
      { error: "Relationship revocation is temporarily unavailable. Please try again." },
      503,
    );
  }
}

function rejectQuery(url: URL) {
  if (url.search) throw new RequestError(400, "Unexpected query parameters.");
}

async function authorizeMutation(
  request: Request,
  dependencies: RelationshipRevocationDependencies,
) {
  if (!isSameOriginMutation(request, dependencies.origin)) {
    throw new RequestError(403, "Request origin is not permitted.");
  }
  const session = await dependencies.session(request.headers);
  const userId = requireTailorCapability(session);
  let input: unknown;
  try {
    input = await readJsonBody(request);
  } catch {
    throw new RequestError(400, "Send a valid JSON relationship revocation request.");
  }
  if (!relationshipRevocationRequestSchema.safeParse(input).success) {
    throw new RequestError(400, "This request does not accept additional fields.");
  }
  return { session, userId };
}

// Explicit allowlist of relationship metadata returned to the tailor. Client
// identity identifiers, emails, invitations, tokens and verification evidence
// are never included.
function relationshipMetadata(relationship: RevokedRelationshipMetadata) {
  return {
    id: relationship.id,
    businessId: relationship.businessId,
    customerId: relationship.customerId,
    state: relationship.state,
    authorizedAt: relationship.authorizedAt.toISOString(),
    revokedAt: relationship.revokedAt?.toISOString() ?? null,
  };
}

export function handleRelationshipRevokeRequest(
  request: Request,
  dependencies: RelationshipRevocationDependencies,
  customerId: string,
  relationshipId: string,
) {
  return guarded(async () => {
    if (request.method !== "POST") return json({ error: "Method not allowed." }, 405);
    rejectQuery(new URL(request.url));
    const { session, userId } = await authorizeMutation(request, dependencies);
    const database = dependencies.database();
    if (
      !await consumeRelationshipRevocationLimit(
        database,
        dependencies.secret,
        userId,
      )
    ) {
      throw new RequestError(
        429,
        "Too many relationship revocation requests. Please wait and try again.",
      );
    }
    const relationship = await revokeClientRelationship(
      database,
      session,
      customerId,
      relationshipId,
    );
    return json({ relationship: relationshipMetadata(relationship) });
  });
}
