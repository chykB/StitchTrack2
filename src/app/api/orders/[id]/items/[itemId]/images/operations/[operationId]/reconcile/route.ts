import { itemImageReconcileRequest } from "@/modules/image/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Context = { params: Promise<{ id: string; itemId: string; operationId: string }> };

async function handle(request: Request, { params }: Context) {
  const { id, itemId, operationId } = await params;
  return itemImageReconcileRequest(request, id, itemId, operationId);
}

export const GET = handle;
export const POST = handle;
export const PATCH = handle;
export const PUT = handle;
export const DELETE = handle;
