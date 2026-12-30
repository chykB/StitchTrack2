import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { getDatabase } from "@/lib/db";
import { RequestError } from "@/lib/request";
import { getRequestSession } from "@/modules/auth/session";
import { loadClientPortal } from "@/modules/client-auth/portal";
import {
  getClientRelationshipAgreementVersion,
  listClientAgreementVersions,
} from "@/modules/agreement/service";
import {
  ClientNoAccess,
  ClientPortalUnavailable,
  ClientSessionConflict,
  ClientTermsGate,
} from "@/components/client/views";
import {
  ClientAgreementDetailsView,
  ClientAgreementUnavailable,
} from "@/components/client/agreements";

export const dynamic = "force-dynamic";

export default async function ClientAgreementDetailsPage({
  params,
}: {
  params: Promise<{ relationshipId: string; agreementId: string }>;
}) {
  const { relationshipId, agreementId } = await params;
  let session: Awaited<ReturnType<typeof getRequestSession>>;
  try {
    session = await getRequestSession(await headers());
  } catch {
    return <ClientPortalUnavailable />;
  }

  const database = getDatabase();
  const state = await loadClientPortal(database, session).catch(() => ({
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
    case "ready": {
      const relationship = state.relationships.find(
        (item) => item.relationshipId === relationshipId,
      );
      if (!relationship) return <ClientAgreementUnavailable />;

      let agreement;
      let itemAgreements;
      try {
        agreement = await getClientRelationshipAgreementVersion(
          database,
          session,
          relationship.relationshipId,
          agreementId,
        );
        itemAgreements = await listClientAgreementVersions(
          database,
          session,
          relationship.relationshipId,
          agreement.orderId,
          agreement.clothingItemId,
        );
      } catch (error) {
        if (error instanceof RequestError && error.status === 401) {
          redirect("/client/login");
        }
        if (
          error instanceof RequestError &&
          (error.status === 403 || error.status === 404)
        ) {
          return <ClientAgreementUnavailable />;
        }
        return <ClientPortalUnavailable />;
      }

      return (
        <ClientAgreementDetailsView
          relationship={{
            relationshipId: relationship.relationshipId,
            businessName: relationship.businessName,
            customerName: relationship.customerName,
            authorizedAt: relationship.authorizedAt.toISOString(),
          }}
          agreement={agreement}
          itemAgreements={itemAgreements}
        />
      );
    }
    case "unavailable":
    default:
      return <ClientPortalUnavailable />;
  }
}
