import { measurementRequest } from "@/modules/measurement/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Context = { params: Promise<{ id: string }> };

async function handle(request: Request, { params }: Context) {
  return measurementRequest(request, (await params).id);
}

// Export unsupported methods as well so Next.js uses the handler's JSON 405
// response, which sends no-store. Next's automatic method rejection does not.
export const GET = handle;
export const POST = handle;
export const PATCH = handle;
export const PUT = handle;
export const DELETE = handle;
