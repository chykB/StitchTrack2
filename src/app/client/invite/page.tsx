import { headers } from "next/headers";
import { getRequestSession } from "@/modules/auth/session";
import { classifyClientInviteSession } from "@/modules/client-auth/portal";
import { CLIENT_TERMS_DOCUMENT } from "@/modules/client-auth/terms";
import {
  ClientInviteView,
  ClientPortalUnavailable,
  ClientSessionConflict,
} from "@/components/client/views";

export const dynamic = "force-dynamic";

export default async function ClientInvitePage() {
  let session: Awaited<ReturnType<typeof getRequestSession>>;
  try {
    session = await getRequestSession(await headers());
  } catch {
    return <ClientPortalUnavailable />;
  }

  const access = classifyClientInviteSession(session);
  if (access.state === "conflict") {
    return (
      <ClientSessionConflict
        email={access.email}
        capability={access.capability}
        mode="invite"
      />
    );
  }

  return (
    <ClientInviteView
      terms={CLIENT_TERMS_DOCUMENT}
      activeClientEmail={access.state === "client" ? access.email : null}
    />
  );
}
