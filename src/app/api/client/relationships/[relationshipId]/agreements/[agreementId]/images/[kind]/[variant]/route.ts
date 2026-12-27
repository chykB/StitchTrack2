import { clientAgreementImageRequest } from "@/modules/agreement/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Context = {
  params: Promise<{
    relationshipId: string;
    agreementId: string;
    kind: string;
    variant: string;
  }>;
};

export async function GET(request: Request, { params }: Context) {
  const { relationshipId, agreementId, kind, variant } = await params;
  return clientAgreementImageRequest(request, relationshipId, agreementId, kind, variant);
}
