import { itemImageDeliveryRequest } from "@/modules/image/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Context = { params: Promise<{ id: string; itemId: string; kind: string; variant: string }> };

async function handle(request: Request, { params }: Context) {
  const { id, itemId, kind, variant } = await params;
  return itemImageDeliveryRequest(request, id, itemId, kind, variant);
}

export const GET = handle;
export const POST = handle;
export const PATCH = handle;
export const PUT = handle;
export const DELETE = handle;
