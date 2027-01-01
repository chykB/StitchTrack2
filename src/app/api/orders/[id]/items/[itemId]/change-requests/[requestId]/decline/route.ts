import { itemChangeRequestDeclineRequest } from "@/modules/agreement/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Context = {
  params: Promise<{ id: string; itemId: string; requestId: string }>;
};

async function handle(request: Request, { params }: Context) {
  const { id, itemId, requestId } = await params;
  return itemChangeRequestDeclineRequest(request, id, itemId, requestId);
}

export const GET = handle;
export const POST = handle;
export const PATCH = handle;
export const PUT = handle;
export const DELETE = handle;
