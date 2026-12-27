import { itemAgreementImageRequest } from "@/modules/agreement/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Context = {
  params: Promise<{
    id: string;
    itemId: string;
    agreementId: string;
    kind: string;
    variant: string;
  }>;
};

async function handle(request: Request, { params }: Context) {
  const { id, itemId, agreementId, kind, variant } = await params;
  return itemAgreementImageRequest(request, id, itemId, agreementId, kind, variant);
}

export const GET = handle;
export const POST = handle;
export const PATCH = handle;
export const PUT = handle;
export const DELETE = handle;
