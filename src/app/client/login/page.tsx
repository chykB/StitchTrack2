import { headers } from "next/headers";
import { getRequestSession } from "@/modules/auth/session";
import { activeSessionSummary } from "@/modules/client-auth/portal";
import {
  ClientLoginView,
  ClientPortalUnavailable,
  ClientSessionConflict,
} from "@/components/client/views";

export const dynamic = "force-dynamic";

export default async function ClientLoginPage() {
  let session: Awaited<ReturnType<typeof getRequestSession>>;
  try {
    session = await getRequestSession(await headers());
  } catch {
    return <ClientPortalUnavailable />;
  }

  const active = activeSessionSummary(session);
  if (active) {
    return (
      <ClientSessionConflict
        email={active.email}
        capability={active.capability}
        mode="login"
      />
    );
  }

  return <ClientLoginView />;
}
