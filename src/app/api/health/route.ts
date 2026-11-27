export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Liveness only: no database/provider calls or sensitive diagnostics.
export function GET(): Response {
  return Response.json({ status: "ok" }, {
    headers: { "Cache-Control": "no-store" },
  });
}
