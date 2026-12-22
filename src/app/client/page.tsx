import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { getDatabase } from "@/lib/db";
import { getRequestSession } from "@/modules/auth/session";
import { loadClientPortal } from "@/modules/client-auth/portal";
import {
  ClientNoAccess,
  ClientPortalUnavailable,
  ClientRelationships,
  ClientSessionConflict,
  ClientTermsGate,
} from "@/components/client/views";

export const dynamic = "force-dynamic";

export default async function ClientHome() {
  let session: Awaited<ReturnType<typeof getRequestSession>>;
  try {
    session = await getRequestSession(await headers());
  } catch {
    return <ClientPortalUnavailable />;
  }

  const state = await loadClientPortal(getDatabase(), session).catch(() => ({
    state: "unavailable" as const,
  }));

  switch (state.state) {
    case "unauthenticated":
      redirect("/client/login");
    case "conflict":
      return (
        <ClientSessionConflict
          email={state.email}
          capability={state.capability}
          mode="portal"
        />
      );
    case "no-access":
      return <ClientNoAccess />;
    case "terms-required":
      return <ClientTermsGate terms={state.terms} />;
    case "ready":
      return (
        <ClientRelationships
          email={state.email ?? "your account"}
          expiresAt={state.expiresAt}
          termsVersion={state.terms.version}
          relationships={state.relationships.map((relationship) => ({
            relationshipId: relationship.relationshipId,
            businessName: relationship.businessName,
            customerName: relationship.customerName,
            authorizedAt: relationship.authorizedAt.toISOString(),
          }))}
        />
      );
    case "unavailable":
    default:
      return <ClientPortalUnavailable />;
  }
}
