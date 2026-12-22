import { relationshipRevokeRequest } from "@/modules/client-auth/revocation-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string; relationshipId: string }> },
) {
  const { id, relationshipId } = await params;
  return relationshipRevokeRequest(request, id, relationshipId);
}
