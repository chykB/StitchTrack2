// Shared bounded JSON parsing for same-origin application Route Handlers.
// Endpoints with larger approved payloads may supply a higher explicit limit;
// the default remains the established 8 KB boundary for existing routes.
export const DEFAULT_JSON_BODY_LIMIT = 8192;

export async function readJsonBody(request: Request, limit = DEFAULT_JSON_BODY_LIMIT) {
  if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json")) throw new Error("JSON required");
  const reader = request.body?.getReader(); if (!reader) throw new Error("Body required");
  const chunks: Uint8Array[] = []; let length = 0;
  try {
    for (;;) { const part = await reader.read(); if (part.done) break; length += part.value.length;
      if (length > limit) { await reader.cancel(); throw new Error("Body too large"); } chunks.push(part.value); }
  } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(length); let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
  return JSON.parse(new TextDecoder().decode(bytes));
}

export class RequestError extends Error {
  readonly status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}

export function isSameOriginMutation(request: Request, origin: string): boolean {
  return request.headers.get("origin") === origin && request.headers.get("sec-fetch-site") !== "cross-site";
}
