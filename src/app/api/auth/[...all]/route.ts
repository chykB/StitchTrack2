import { getAuth } from "@/modules/auth/server";
import { handleAuthRequest } from "@/modules/auth/handler";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export function POST(request: Request) {
  let origin: string;
  try { origin = new URL(process.env.BETTER_AUTH_URL || "http://localhost:3000").origin; }
  catch { return Response.json({ error: "Authentication is temporarily unavailable." }, { status: 503 }); }
  return handleAuthRequest(request, getAuth, origin);
}
export function GET() { return Response.json({ error: "Not found." }, { status: 404, headers: { "Cache-Control": "no-store" } }); }
