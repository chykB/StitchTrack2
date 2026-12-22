import { returningAuthenticationRequest } from "@/modules/client-auth/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function POST(request: Request) {
  return returningAuthenticationRequest(request);
}
