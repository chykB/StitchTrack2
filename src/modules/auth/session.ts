import "server-only";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { getAuth } from "./server";
export async function requireVerifiedTailor() {
  const incoming = await headers();
  if (!incoming.get("cookie")) redirect("/auth/login");
  let session;
  try { session = await getAuth().api.getSession({ headers: incoming }); }
  catch { throw new Error("Authentication is temporarily unavailable."); }
  if (!session) redirect("/auth/login");
  if (!session.user.emailVerified) redirect("/auth/verify-email");
  return session;
}
