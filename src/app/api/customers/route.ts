import { customerRequest } from "@/modules/customer/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function GET(request: Request) { return customerRequest(request); }
export function POST(request: Request) { return customerRequest(request); }
