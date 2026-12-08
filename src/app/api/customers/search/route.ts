import { customerSearchRequest } from "@/modules/customer/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function POST(request: Request) { return customerSearchRequest(request); }
