import { ordersRequest } from "@/modules/order/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function handle(request: Request) {
  return ordersRequest(request);
}

// Export unsupported methods too so Next.js uses the handler's JSON 405
// response, which sends no-store. Next's automatic method rejection does not.
export const GET = handle;
export const POST = handle;
export const PATCH = handle;
export const PUT = handle;
export const DELETE = handle;
