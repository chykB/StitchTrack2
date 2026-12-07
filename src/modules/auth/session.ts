import "server-only";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { getAuth } from "./server";
import { RequestError } from "../../lib/request";
import { requireVerifiedIdentity } from "./identity";
export async function getRequestSession(incoming: Headers) {
  if (!incoming.get("cookie")) return null;
  try { return await getAuth().api.getSession({ headers: incoming }); }
  catch { throw new RequestError(503, "Authentication is temporarily unavailable."); }
}
export async function requireVerifiedTailor() {
  const session = await getRequestSession(await headers());
  try { requireVerifiedIdentity(session); }
  catch (error) {
    if (error instanceof RequestError && error.status === 401) redirect("/auth/login");
    if (error instanceof RequestError && error.status === 403) redirect("/auth/verify-email");
    throw error;
  }
  return session!;
}
