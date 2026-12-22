import "server-only";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { getAuth } from "./server";
import { RequestError } from "../../lib/request";
import { requireTailorCapability } from "./identity";
export async function getRequestSession(incoming: Headers) {
  if (!incoming.get("cookie")) return null;
  try { return await getAuth().api.getSession({ headers: incoming }); }
  catch { throw new RequestError(503, "Authentication is temporarily unavailable."); }
}
export async function requireVerifiedTailor() {
  const session = await getRequestSession(await headers());
  try { requireTailorCapability(session); }
  catch (error) {
    if (error instanceof RequestError) {
      if (error.status === 401) redirect("/auth/login");
      if (error.status === 403) {
        if (session && !session.user.emailVerified) redirect("/auth/verify-email");
        redirect("/auth/login");
      }
    }
    throw error;
  }
  return session!;
}
