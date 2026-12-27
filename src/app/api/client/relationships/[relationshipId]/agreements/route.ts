import { clientAgreementsRequest } from "@/modules/agreement/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Context = { params: Promise<{ relationshipId: string }> };

export async function GET(request: Request, { params }: Context) {
  const { relationshipId } = await params;
  return clientAgreementsRequest(request, relationshipId);
}
