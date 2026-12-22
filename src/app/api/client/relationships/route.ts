import { clientRelationshipsRequest } from "@/modules/client-auth/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function GET(request: Request) {
  return clientRelationshipsRequest(request);
}
