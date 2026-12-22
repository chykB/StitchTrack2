import { invitationReissueRequest } from "@/modules/invitation/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return invitationReissueRequest(request, (await params).id);
}
