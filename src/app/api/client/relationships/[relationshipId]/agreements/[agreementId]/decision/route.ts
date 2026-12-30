import { clientAgreementDecisionRequest } from "@/modules/agreement/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Context = {
  params: Promise<{ relationshipId: string; agreementId: string }>;
};

async function handle(request: Request, { params }: Context) {
  const { relationshipId, agreementId } = await params;
  return clientAgreementDecisionRequest(request, relationshipId, agreementId);
}

export const GET = handle;
export const POST = handle;
export const PATCH = handle;
export const PUT = handle;
export const DELETE = handle;
