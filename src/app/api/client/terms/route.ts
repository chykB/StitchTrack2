import { clientTermsRequest } from "@/modules/client-auth/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function GET(request: Request) {
  return clientTermsRequest(request);
}

export function POST(request: Request) {
  return clientTermsRequest(request);
}
