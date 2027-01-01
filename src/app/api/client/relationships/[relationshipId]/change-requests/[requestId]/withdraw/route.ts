import { clientChangeRequestWithdrawalRequest } from "@/modules/agreement/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Context = {
  params: Promise<{ relationshipId: string; requestId: string }>;
};

async function handle(request: Request, { params }: Context) {
  const { relationshipId, requestId } = await params;
  return clientChangeRequestWithdrawalRequest(request, relationshipId, requestId);
}

export const GET = handle;
export const POST = handle;
export const PATCH = handle;
export const PUT = handle;
export const DELETE = handle;
