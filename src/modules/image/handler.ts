import type { PrismaClient } from "../../generated/prisma/client.ts";
import { RequestError, isSameOriginMutation } from "../../lib/request.ts";
import { requireVerifiedIdentity, type VerifiedSessionInput } from "../auth/identity.ts";
import { IMAGE_KINDS, type ImageKindValue } from "./constants.ts";
import { ImageConfigurationError } from "./config.ts";
import {
  bodyBuffer,
  parseImageUploadForm,
  parseMultipartContentType,
  readBoundedMultipartBody,
  rejectOversizedContentLength,
} from "./multipart.ts";
import {
  getItemImageOperation,
  itemImageState,
  readItemImage,
  reconcileItemImage,
  uploadItemImage,
  type ImageStorage,
  type ImageVariant,
} from "./service.ts";

type Database = Pick<
  PrismaClient,
  | "business"
  | "order"
  | "clothingItem"
  | "imageAsset"
  | "clothingItemImage"
  | "imageUploadOperation"
  | "$transaction"
>;

type Dependencies = {
  session: (headers: Headers) => Promise<VerifiedSessionInput>;
  database: () => Database;
  storage: () => ImageStorage;
  origin: string;
};

const noStore = { "Cache-Control": "no-store" } as const;

// Private picture bytes must never be cached by shared caches or embedded
// cross-origin. The filename is generated from internal kind and variant values,
// but is sanitised defensively for the inline disposition.
export function privateDeliveryHeaders(
  contentType: string,
  contentLength: number,
  filename: string,
) {
  const safeFilename = filename.replace(/[^A-Za-z0-9._-]/g, "_");
  return {
    "Cache-Control": "private, no-store, max-age=0",
    "CDN-Cache-Control": "no-store",
    "Cross-Origin-Resource-Policy": "same-origin",
    "X-Content-Type-Options": "nosniff",
    "Content-Type": contentType,
    "Content-Length": String(contentLength),
    "Content-Disposition": 'inline; filename="' + safeFilename + '"',
    "Content-Security-Policy": "default-src 'none'; sandbox",
    "Referrer-Policy": "no-referrer",
  } as const;
}

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  Response.json(body, { status, headers: { ...noStore, ...headers } });

async function guarded(action: () => Promise<Response>) {
  try {
    return await action();
  } catch (error) {
    if (error instanceof RequestError) return json({ error: error.message }, error.status);
    if (error instanceof ImageConfigurationError) {
      return json({ error: "Private picture storage is not configured." }, 503);
    }
    console.error("image_request_failed");
    return json({ error: "Private pictures are temporarily unavailable. Please try again." }, 503);
  }
}

function rejectQuery(url: URL) {
  if (url.search) throw new RequestError(400, "Unexpected query parameters.");
}

function operationResponse(operation: Awaited<ReturnType<typeof uploadItemImage>>) {
  if (operation.state === "ATTACHED" || operation.state === "SUPERSEDED") {
    return json({ operation }, 200);
  }
  if (operation.state === "FAILED") {
    return json({ operation }, 502);
  }
  // PENDING, UPLOADING, RECONCILING, UPLOADED and UNCERTAIN remain durable work
  // that the client may confirm through the reconcile endpoint.
  return json({ operation }, 202);
}

function requireKind(value: string): ImageKindValue {
  const kind = value.toUpperCase();
  if (!IMAGE_KINDS.includes(kind as ImageKindValue)) throw new RequestError(404, "Picture not found.");
  return kind as ImageKindValue;
}

function requireVariant(value: string): ImageVariant {
  if (value === "original" || value === "preview") return value;
  throw new RequestError(404, "Picture not found.");
}

export function handleItemImagesRequest(
  request: Request,
  dependencies: Dependencies,
  orderId: string,
  itemId: string,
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
    const database = dependencies.database();

    if (method === "GET") {
      return json(await itemImageState(database, session, orderId, itemId));
    }

    rejectOversizedContentLength(request);
    const contentType = request.headers.get("content-type") ?? "";
    parseMultipartContentType(contentType);
    const body = await readBoundedMultipartBody(request);
    const form = await parseImageUploadForm({ bytes: body, contentType });
    const operation = await uploadItemImage(
      database,
      dependencies.storage(),
      session,
      orderId,
      itemId,
      form,
    );
    return operationResponse(operation);
  });
}

export function handleItemImageOperationRequest(
  request: Request,
  dependencies: Dependencies,
  orderId: string,
  itemId: string,
  operationId: string,
) {
  return guarded(async () => {
    if (request.method !== "GET") return json({ error: "Method not allowed." }, 405);
    rejectQuery(new URL(request.url));

    const session = await dependencies.session(request.headers);
    requireVerifiedIdentity(session);
    const operation = await getItemImageOperation(
      dependencies.database(),
      session,
      orderId,
      itemId,
      operationId,
    );
    return json({ operation });
  });
}

export function handleItemImageReconcileRequest(
  request: Request,
  dependencies: Dependencies,
  orderId: string,
  itemId: string,
  operationId: string,
) {
  return guarded(async () => {
    if (request.method !== "POST") return json({ error: "Method not allowed." }, 405);
    rejectQuery(new URL(request.url));
    if (!isSameOriginMutation(request, dependencies.origin)) {
      throw new RequestError(403, "Request origin is not permitted.");
    }

    const session = await dependencies.session(request.headers);
    requireVerifiedIdentity(session);
    const operation = await reconcileItemImage(
      dependencies.database(),
      dependencies.storage(),
      session,
      orderId,
      itemId,
      operationId,
    );
    return operationResponse(operation);
  });
}

export function handleItemImageDeliveryRequest(
  request: Request,
  dependencies: Dependencies,
  orderId: string,
  itemId: string,
  kind: string,
  variant: string,
) {
  return guarded(async () => {
    if (request.method !== "GET") return json({ error: "Method not allowed." }, 405);
    rejectQuery(new URL(request.url));

    const session = await dependencies.session(request.headers);
    requireVerifiedIdentity(session);
    const image = await readItemImage(
      dependencies.database(),
      dependencies.storage(),
      session,
      orderId,
      itemId,
      requireKind(kind),
      requireVariant(variant),
    );

    return new Response(bodyBuffer(image.bytes), {
      status: 200,
      headers: privateDeliveryHeaders(image.contentType, image.bytes.length, image.filename),
    });
  });
}
