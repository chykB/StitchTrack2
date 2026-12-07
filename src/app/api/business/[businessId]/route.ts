import { businessRequest } from "@/modules/business/server";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
type Context = { params: Promise<{ businessId: string }> };
export async function GET(request: Request, context: Context) {
  return businessRequest(request, (await context.params).businessId);
}
export async function PATCH(request: Request, context: Context) {
  return businessRequest(request, (await context.params).businessId);
}
