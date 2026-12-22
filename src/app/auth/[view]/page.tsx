import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { getRequestSession } from "@/modules/auth/session";
import { isAuthView } from "@/modules/auth/policy";
import { activeSessionSummary } from "@/modules/client-auth/portal";
import { AuthViewContent, SessionSwitchView } from "@/components/auth/views";

export const dynamic = "force-dynamic";

export default async function AuthPage({ params }: { params: Promise<{ view: string }> }) {
  const { view } = await params;
  if (!isAuthView(view)) notFound();
  if (view === "login") {
    let session: Awaited<ReturnType<typeof getRequestSession>> = null;
    try {
      session = await getRequestSession(await headers());
    } catch {
      // If session lookup is temporarily unavailable, fall back to the normal
      // sign-in form; the submission reports the service error safely.
      session = null;
    }
    const active = activeSessionSummary(session);
    if (active) {
      return <SessionSwitchView email={active.email} capability={active.capability} />;
    }
  }
  return <AuthViewContent key={view} view={view} />;
}
