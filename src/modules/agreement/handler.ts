import type { PrismaClient } from "../../generated/prisma/client.ts";
import { RequestError, isSameOriginMutation, readJsonBody } from "../../lib/request.ts";
import {
  requireClientCapability,
  requireTailorCapability,
  type VerifiedSessionInput,
} from "../auth/identity.ts";
import { ImageConfigurationError } from "../image/config.ts";
import { bodyBuffer } from "../image/multipart.ts";
import { privateDeliveryHeaders } from "../image/handler.ts";
import type { ImageStorage } from "../image/service.ts";
import {
  approveAgreementVersion,
  createClientAgreementChangeRequest,
  declineAgreementChangeRequest,
  getAgreementDraftReadiness,
  getClientAgreementHistory,
  getClientRelationshipAgreementHistory,
  getClientRelationshipAgreementVersion,
  getItemAgreementHistory,
  getItemAgreementVersion,
  listClientRelationshipAgreementVersions,
  listItemAgreementVersions,
  readClientRelationshipAgreementImage,
  readItemAgreementImage,
  rejectAgreementVersion,
  submitAgreementAmendment,
  submitAgreementVersion,
  withdrawAgreementVersion,
  withdrawClientAgreementChangeRequest,
} from "./service.ts";
import {
  parseAgreementAmendmentSubmission,
  parseAgreementChangeRequestDecline,
  parseAgreementChangeRequestHttpCreate,
  parseAgreementChangeRequestWithdrawal,
  parseAgreementClientDecisionRequest,
} from "./validation.ts";

export type AgreementHttpDatabase = Pick<
  PrismaClient,
  | "business"
  | "order"
  | "clothingItem"
  | "measurementVersion"
  | "clothingItemImage"
  | "agreementVersion"
  | "agreementVersionImage"
  | "agreementDecision"
  | "agreementChangeRequest"
  | "agreementAmendment"
  | "session"
  | "user"
  | "verifiedEmail"
  | "clientTermsAcceptance"
  | "clientRelationship"
  | "$transaction"
  | "$queryRaw"
>;

export type AgreementHttpDependencies = {
  session: (headers: Headers) => Promise<VerifiedSessionInput>;
  database: () => AgreementHttpDatabase;
  storage: () => ImageStorage;
  origin: string;
};

const noStore = { "Cache-Control": "no-store" } as const;
const clientNoStore = {
  "Cache-Control": "no-store",
  "Referrer-Policy": "no-referrer",
} as const;

const json = (body: unknown, status = 200, client = false) =>
  Response.json(body, { status, headers: client ? clientNoStore : noStore });

async function guarded(action: () => Promise<Response>, client = false) {
  try {
    return await action();
  } catch (error) {
    if (error instanceof RequestError) {
      return json({ error: error.message }, error.status, client);
    }
    if (error instanceof ImageConfigurationError) {
      return json({ error: "Private picture storage is not configured." }, 503, client);
    }
    console.error("agreement_request_failed");
    return json(
      { error: "Agreement details are temporarily unavailable. Please try again." },
      503,
      client,
    );
  }
}

function rejectQuery(url: URL) {
  if (url.search) throw new RequestError(400, "Unexpected query parameters.");
}

async function readAgreementJsonBody(request: Request) {
  try {
    return await readJsonBody(request);
  } catch {
    throw new RequestError(400, "Send a valid JSON agreement request.");
  }
}

function refreshedAgreementRecordUnavailable() {
  return new RequestError(503, "A stored agreement record is unavailable.");
}

export function handleItemAgreementReadinessRequest(
  request: Request,
  dependencies: AgreementHttpDependencies,
  orderId: string,
  itemId: string,
) {
  return guarded(async () => {
    if (request.method !== "GET") return json({ error: "Method not allowed." }, 405);
    rejectQuery(new URL(request.url));

    const session = await dependencies.session(request.headers);
    requireTailorCapability(session);
    const readiness = await getAgreementDraftReadiness(
      dependencies.database(),
      session,
      orderId,
      itemId,
    );
    return json({ readiness });
  });
}

export function handleItemAgreementsRequest(
  request: Request,
  dependencies: AgreementHttpDependencies,
  orderId: string,
  itemId: string,
) {
  return guarded(async () => {
    const method = request.method;
    if (method !== "GET" && method !== "POST") {
      return json({ error: "Method not allowed." }, 405);
    }
    rejectQuery(new URL(request.url));
    if (method === "POST" && !isSameOriginMutation(request, dependencies.origin)) {
      throw new RequestError(403, "Request origin is not permitted.");
    }

    const session = await dependencies.session(request.headers);
    requireTailorCapability(session);
    const input = method === "POST" ? await readAgreementJsonBody(request) : undefined;
    const database = dependencies.database();

    if (method === "GET") {
      const agreements = await listItemAgreementVersions(database, session, orderId, itemId);
      return json({ agreements });
    }

    const submitted = await submitAgreementVersion(database, session, orderId, itemId, input);
    // Re-read only the strict immutable profile allowlist. The raw submission
    // row (idempotency key, request fingerprint and source revision) never
    // leaves the server.
    const agreement = await getItemAgreementVersion(database, session, orderId, itemId, submitted.id);
    return json({ agreement }, 201);
  });
}

export function handleItemAgreementRequest(
  request: Request,
  dependencies: AgreementHttpDependencies,
  orderId: string,
  itemId: string,
  agreementVersionId: string,
) {
  return guarded(async () => {
    if (request.method !== "GET") return json({ error: "Method not allowed." }, 405);
    rejectQuery(new URL(request.url));

    const session = await dependencies.session(request.headers);
    requireTailorCapability(session);
    const agreement = await getItemAgreementVersion(
      dependencies.database(),
      session,
      orderId,
      itemId,
      agreementVersionId,
    );
    return json({ agreement });
  });
}

export function handleItemAgreementWithdrawalRequest(
  request: Request,
  dependencies: AgreementHttpDependencies,
  orderId: string,
  itemId: string,
  agreementVersionId: string,
) {
  return guarded(async () => {
    if (request.method !== "POST") return json({ error: "Method not allowed." }, 405);
    rejectQuery(new URL(request.url));
    if (!isSameOriginMutation(request, dependencies.origin)) {
      throw new RequestError(403, "Request origin is not permitted.");
    }

    const session = await dependencies.session(request.headers);
    requireTailorCapability(session);
    const input = await readAgreementJsonBody(request);
    const database = dependencies.database();
    await withdrawAgreementVersion(
      database,
      session,
      orderId,
      itemId,
      agreementVersionId,
      input,
    );
    const agreement = await getItemAgreementVersion(
      database,
      session,
      orderId,
      itemId,
      agreementVersionId,
    );
    return json({ agreement });
  });
}

export function handleItemAgreementImageRequest(
  request: Request,
  dependencies: AgreementHttpDependencies,
  orderId: string,
  itemId: string,
  agreementVersionId: string,
  kind: string,
  variant: string,
) {
  return guarded(async () => {
    if (request.method !== "GET") return json({ error: "Method not allowed." }, 405);
    rejectQuery(new URL(request.url));

    const session = await dependencies.session(request.headers);
    requireTailorCapability(session);
    const image = await readItemAgreementImage(
      dependencies.database(),
      dependencies.storage(),
      session,
      orderId,
      itemId,
      agreementVersionId,
      kind,
      variant,
    );
    return new Response(bodyBuffer(image.bytes), {
      status: 200,
      headers: privateDeliveryHeaders(image.contentType, image.bytes.length, image.filename),
    });
  });
}

export function handleClientAgreementsRequest(
  request: Request,
  dependencies: AgreementHttpDependencies,
  relationshipId: string,
) {
  return guarded(async () => {
    if (request.method !== "GET") return json({ error: "Method not allowed." }, 405, true);
    rejectQuery(new URL(request.url));

    const session = await dependencies.session(request.headers);
    requireClientCapability(session);
    const agreements = await listClientRelationshipAgreementVersions(
      dependencies.database(),
      session,
      relationshipId,
    );
    return json({ agreements }, 200, true);
  }, true);
}

export function handleClientAgreementRequest(
  request: Request,
  dependencies: AgreementHttpDependencies,
  relationshipId: string,
  agreementVersionId: string,
) {
  return guarded(async () => {
    if (request.method !== "GET") return json({ error: "Method not allowed." }, 405, true);
    rejectQuery(new URL(request.url));

    const session = await dependencies.session(request.headers);
    requireClientCapability(session);
    const agreement = await getClientRelationshipAgreementVersion(
      dependencies.database(),
      session,
      relationshipId,
      agreementVersionId,
    );
    return json({ agreement }, 200, true);
  }, true);
}

export function handleClientAgreementDecisionRequest(
  request: Request,
  dependencies: AgreementHttpDependencies,
  relationshipId: string,
  agreementVersionId: string,
) {
  return guarded(async () => {
    if (request.method !== "POST") return json({ error: "Method not allowed." }, 405, true);
    rejectQuery(new URL(request.url));
    if (!isSameOriginMutation(request, dependencies.origin)) {
      throw new RequestError(403, "Request origin is not permitted.");
    }

    const session = await dependencies.session(request.headers);
    requireClientCapability(session);
    const decision = parseAgreementClientDecisionRequest(
      await readAgreementJsonBody(request),
    );
    const database = dependencies.database();
    if (decision.decision === "APPROVED") {
      await approveAgreementVersion(
        database,
        session,
        relationshipId,
        agreementVersionId,
        {},
      );
    } else {
      await rejectAgreementVersion(
        database,
        session,
        relationshipId,
        agreementVersionId,
        { reason: decision.reason },
      );
    }
    const agreement = await getClientRelationshipAgreementVersion(
      database,
      session,
      relationshipId,
      agreementVersionId,
    );
    return json({ agreement }, 200, true);
  }, true);
}

export function handleClientAgreementImageRequest(
  request: Request,
  dependencies: AgreementHttpDependencies,
  relationshipId: string,
  agreementVersionId: string,
  kind: string,
  variant: string,
) {
  return guarded(async () => {
    if (request.method !== "GET") return json({ error: "Method not allowed." }, 405, true);
    rejectQuery(new URL(request.url));

    const session = await dependencies.session(request.headers);
    requireClientCapability(session);
    const image = await readClientRelationshipAgreementImage(
      dependencies.database(),
      dependencies.storage(),
      session,
      relationshipId,
      agreementVersionId,
      kind,
      variant,
    );
    return new Response(bodyBuffer(image.bytes), {
      status: 200,
      headers: privateDeliveryHeaders(image.contentType, image.bytes.length, image.filename),
    });
  }, true);
}

export function handleItemChangeRequestsRequest(
  request: Request,
  dependencies: AgreementHttpDependencies,
  orderId: string,
  itemId: string,
) {
  return guarded(async () => {
    if (request.method !== "GET") return json({ error: "Method not allowed." }, 405);
    rejectQuery(new URL(request.url));

    const session = await dependencies.session(request.headers);
    requireTailorCapability(session);
    const history = await getItemAgreementHistory(
      dependencies.database(),
      session,
      orderId,
      itemId,
    );
    return json({ history });
  });
}

export function handleItemChangeRequestDeclineRequest(
  request: Request,
  dependencies: AgreementHttpDependencies,
  orderId: string,
  itemId: string,
  requestId: string,
) {
  return guarded(async () => {
    if (request.method !== "POST") return json({ error: "Method not allowed." }, 405);
    rejectQuery(new URL(request.url));
    if (!isSameOriginMutation(request, dependencies.origin)) {
      throw new RequestError(403, "Request origin is not permitted.");
    }

    const session = await dependencies.session(request.headers);
    requireTailorCapability(session);
    const decline = parseAgreementChangeRequestDecline(
      await readAgreementJsonBody(request),
    );
    const database = dependencies.database();
    const resolved = await declineAgreementChangeRequest(
      database,
      session,
      orderId,
      itemId,
      requestId,
      decline,
    );
    const history = await getItemAgreementHistory(
      database,
      session,
      resolved.orderId,
      resolved.clothingItemId,
    );
    const changeRequest = history.changeRequests.find(
      (entry) => entry.id === resolved.id,
    );
    if (!changeRequest) throw refreshedAgreementRecordUnavailable();
    return json({ changeRequest });
  });
}

export function handleItemAmendmentsRequest(
  request: Request,
  dependencies: AgreementHttpDependencies,
  orderId: string,
  itemId: string,
) {
  return guarded(async () => {
    if (request.method !== "POST") return json({ error: "Method not allowed." }, 405);
    rejectQuery(new URL(request.url));
    if (!isSameOriginMutation(request, dependencies.origin)) {
      throw new RequestError(403, "Request origin is not permitted.");
    }

    const session = await dependencies.session(request.headers);
    requireTailorCapability(session);
    const input = parseAgreementAmendmentSubmission(
      await readAgreementJsonBody(request),
    );
    const database = dependencies.database();
    const submitted = await submitAgreementAmendment(
      database,
      session,
      orderId,
      itemId,
      input,
    );
    const history = await getItemAgreementHistory(database, session, orderId, itemId);
    const amendment = history.amendments.find(
      (entry) => entry.agreementVersionId === submitted.id,
    );
    const agreement = history.versions.find((entry) => entry.id === submitted.id);
    if (!amendment || !agreement) throw refreshedAgreementRecordUnavailable();
    return json({ amendment, agreement }, 201);
  });
}

export function handleClientChangeRequestsRequest(
  request: Request,
  dependencies: AgreementHttpDependencies,
  relationshipId: string,
) {
  return guarded(async () => {
    const method = request.method;
    if (method !== "GET" && method !== "POST") {
      return json({ error: "Method not allowed." }, 405, true);
    }
    rejectQuery(new URL(request.url));
    if (method === "POST" && !isSameOriginMutation(request, dependencies.origin)) {
      throw new RequestError(403, "Request origin is not permitted.");
    }

    const session = await dependencies.session(request.headers);
    requireClientCapability(session);
    const database = dependencies.database();

    if (method === "GET") {
      const history = await getClientRelationshipAgreementHistory(
        database,
        session,
        relationshipId,
      );
      return json({ history }, 200, true);
    }

    const input = parseAgreementChangeRequestHttpCreate(
      await readAgreementJsonBody(request),
    );
    const created = await createClientAgreementChangeRequest(
      database,
      session,
      relationshipId,
      input.orderId,
      input.itemId,
      { message: input.message, idempotencyKey: input.idempotencyKey },
    );
    const history = await getClientAgreementHistory(
      database,
      session,
      relationshipId,
      input.orderId,
      input.itemId,
    );
    const changeRequest = history.changeRequests.find(
      (entry) => entry.id === created.id,
    );
    if (!changeRequest) throw refreshedAgreementRecordUnavailable();
    return json({ changeRequest }, 201, true);
  }, true);
}

export function handleClientChangeRequestWithdrawalRequest(
  request: Request,
  dependencies: AgreementHttpDependencies,
  relationshipId: string,
  requestId: string,
) {
  return guarded(async () => {
    if (request.method !== "POST") return json({ error: "Method not allowed." }, 405, true);
    rejectQuery(new URL(request.url));
    if (!isSameOriginMutation(request, dependencies.origin)) {
      throw new RequestError(403, "Request origin is not permitted.");
    }

    const session = await dependencies.session(request.headers);
    requireClientCapability(session);
    const input = await readAgreementJsonBody(request);
    parseAgreementChangeRequestWithdrawal(input);
    const database = dependencies.database();
    const resolved = await withdrawClientAgreementChangeRequest(
      database,
      session,
      relationshipId,
      requestId,
      input,
    );
    const history = await getClientAgreementHistory(
      database,
      session,
      relationshipId,
      resolved.orderId,
      resolved.clothingItemId,
    );
    const changeRequest = history.changeRequests.find(
      (entry) => entry.id === resolved.id,
    );
    if (!changeRequest) throw refreshedAgreementRecordUnavailable();
    return json({ changeRequest }, 200, true);
  }, true);
}
