import { clientAgreementRequest } from "@/modules/agreement/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Context = {
  params: Promise<{ relationshipId: string; agreementId: string }>;
};

export async function GET(request: Request, { params }: Context) {
  const { relationshipId, agreementId } = await params;
  return clientAgreementRequest(request, relationshipId, agreementId);
}
