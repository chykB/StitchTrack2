import { businessRequest } from "@/modules/business/server";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export function GET(request: Request) { return businessRequest(request); }
export function POST(request: Request) { return businessRequest(request); }
