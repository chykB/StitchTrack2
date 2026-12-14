import { RequestError } from "../../lib/request.ts";
import {
  IMAGE_FORMAT_BY_CONTENT_TYPE,
  IMAGE_IDEMPOTENCY_KEY,
  IMAGE_IDENTIFIER,
  IMAGE_INPUT_MAX_BYTES,
  IMAGE_KINDS,
  IMAGE_MULTIPART_MAX_BYTES,
  RECOGNISED_IMAGE_EXTENSIONS,
  type ImageKindValue,
} from "./constants.ts";

const ALLOWED_FIELDS = new Set(["file", "kind", "expectedAssetId", "idempotencyKey"]);
const BOUNDARY = /^[0-9A-Za-z'()+_,\-./:=?]{1,70}$/;

export type ImageMultipartRequest = {
  bytes: Uint8Array;
  contentType: string;
};

// A DOM BodyInit needs an owned ArrayBuffer. The bounded readers below always
// allocate their own array, but copying keeps this safe for any array view.
export function bodyBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

export type ImageUploadForm = {
  bytes: Uint8Array;
  filename: string;
  declaredContentType: string;
  kind: ImageKindValue;
  expectedAssetId: string | null;
  idempotencyKey: string;
};

export function parseMultipartContentType(value: string | null): string {
  if (!value) throw new RequestError(400, "Send the picture as a multipart form.");
  const parts = value.split(";");
  if (parts[0].trim().toLowerCase() !== "multipart/form-data") {
    throw new RequestError(400, "Send the picture as a multipart form.");
  }
  for (const part of parts.slice(1)) {
    const separator = part.indexOf("=");
    if (separator < 0) continue;
    if (part.slice(0, separator).trim().toLowerCase() !== "boundary") continue;
    let boundary = part.slice(separator + 1).trim();
    if (boundary.startsWith('"') && boundary.endsWith('"') && boundary.length >= 2) {
      boundary = boundary.slice(1, -1);
    }
    if (!BOUNDARY.test(boundary)) throw new RequestError(400, "Send the picture as a multipart form.");
    return boundary;
  }
  throw new RequestError(400, "Send the picture as a multipart form.");
}

export function rejectOversizedContentLength(request: Request) {
  const value = request.headers.get("content-length");
  if (value === null) return;
  if (!/^\d+$/.test(value)) throw new RequestError(400, "The upload size is not valid.");
  if (Number(value) > IMAGE_MULTIPART_MAX_BYTES) {
    throw new RequestError(413, "The picture upload is too large.");
  }
}

// Reads the request body through a bounded reader. Content-Length is only an
// early hint; these are the actual bytes that will reach multipart parsing.
export async function readBoundedMultipartBody(request: Request, limit = IMAGE_MULTIPART_MAX_BYTES) {
  const reader = request.body?.getReader();
  if (!reader) throw new RequestError(400, "Send the picture as a multipart form.");
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      length += part.value.length;
      if (length > limit) {
        await reader.cancel().catch(() => undefined);
        throw new RequestError(413, "The picture upload is too large.");
      }
      chunks.push(part.value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return bytes;
}

function isFile(value: unknown): value is File {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { arrayBuffer?: unknown }).arrayBuffer === "function" &&
    typeof (value as { name?: unknown }).name === "string" &&
    typeof (value as { size?: unknown }).size === "number"
  );
}

function extensionOf(filename: string) {
  const base = filename.split(/[\\/]/).pop() ?? "";
  const separator = base.lastIndexOf(".");
  if (separator < 0 || separator === base.length - 1) return null;
  return base.slice(separator + 1).toLowerCase();
}

export function assertRecognisedExtensionMatches(filename: string, detectedFormat: string) {
  const extension = extensionOf(filename);
  if (extension === null || !RECOGNISED_IMAGE_EXTENSIONS.has(extension)) return;
  const approved =
    (detectedFormat === "jpeg" && ["jpg", "jpeg", "jpe"].includes(extension)) ||
    (detectedFormat === "png" && extension === "png") ||
    (detectedFormat === "webp" && extension === "webp");
  if (!approved) throw new RequestError(400, "The file name and picture format do not match.");
}

export async function parseImageUploadForm(input: ImageMultipartRequest): Promise<ImageUploadForm> {
  parseMultipartContentType(input.contentType);

  let form: FormData;
  try {
    form = await new Response(bodyBuffer(input.bytes), {
      headers: { "content-type": input.contentType },
    }).formData();
  } catch {
    throw new RequestError(400, "Send the picture as a valid multipart form.");
  }

  const strings = new Map<string, string[]>();
  let file: File | null = null;
  let fileFieldCount = 0;

  try {
    for (const [name, value] of form.entries()) {
      if (!ALLOWED_FIELDS.has(name)) throw new RequestError(400, "Send only the approved picture upload fields.");
      if (isFile(value)) {
        fileFieldCount += 1;
        if (name !== "file" || fileFieldCount > 1) {
          throw new RequestError(400, "Send exactly one picture file.");
        }
        file = value;
      } else {
        if (name === "file") throw new RequestError(400, "Send exactly one picture file.");
        const values = strings.get(name) ?? [];
        values.push(value);
        strings.set(name, values);
      }
    }
  } catch (error) {
    if (error instanceof RequestError) throw error;
    throw new RequestError(400, "Send the picture as a valid multipart form.");
  }

  if (!file || fileFieldCount !== 1) throw new RequestError(400, "Choose one picture to upload.");

  for (const name of ["kind", "idempotencyKey"] as const) {
    const values = strings.get(name);
    if (!values || values.length !== 1) throw new RequestError(400, "Send each approved picture field exactly once.");
  }
  const expectedValues = strings.get("expectedAssetId");
  if (expectedValues && expectedValues.length > 1) {
    throw new RequestError(400, "Send each approved picture field exactly once.");
  }
  for (const name of strings.keys()) {
    if (!["kind", "idempotencyKey", "expectedAssetId"].includes(name)) {
      throw new RequestError(400, "Send only the approved picture upload fields.");
    }
  }

  const kindValue = strings.get("kind")![0];
  if (!IMAGE_KINDS.includes(kindValue as ImageKindValue)) {
    throw new RequestError(400, "Choose a fabric or style picture.");
  }
  const idempotencyKey = strings.get("idempotencyKey")![0];
  if (!IMAGE_IDEMPOTENCY_KEY.test(idempotencyKey)) {
    throw new RequestError(400, "The upload request identifier is not valid.");
  }
  const expectedValue = expectedValues?.[0] ?? "";
  if (expectedValue !== "" && !IMAGE_IDENTIFIER.test(expectedValue)) {
    throw new RequestError(400, "The expected current picture is not valid.");
  }

  if (file.size === 0) throw new RequestError(400, "Choose a picture that is not empty.");
  if (file.size > IMAGE_INPUT_MAX_BYTES) throw new RequestError(413, "The picture is larger than the 3 MB limit.");

  const declaredContentType = file.type.toLowerCase();
  if (!IMAGE_FORMAT_BY_CONTENT_TYPE[declaredContentType]) {
    throw new RequestError(400, "Upload a JPEG, PNG or WebP picture.");
  }

  let bytes: Uint8Array;
  try {
    bytes = new Uint8Array(await file.arrayBuffer());
  } catch {
    throw new RequestError(400, "The picture could not be read.");
  }
  if (bytes.length === 0) throw new RequestError(400, "Choose a picture that is not empty.");
  if (bytes.length > IMAGE_INPUT_MAX_BYTES) {
    throw new RequestError(413, "The picture is larger than the 3 MB limit.");
  }

  return {
    bytes,
    filename: file.name,
    declaredContentType,
    kind: kindValue as ImageKindValue,
    expectedAssetId: expectedValue === "" ? null : expectedValue,
    idempotencyKey,
  };
}
