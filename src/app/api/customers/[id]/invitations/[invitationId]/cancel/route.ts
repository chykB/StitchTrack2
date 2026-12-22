import { invitationCancelRequest } from "@/modules/invitation/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string; invitationId: string }> },
) {
  const { id, invitationId } = await params;
  return invitationCancelRequest(request, id, invitationId);
}
