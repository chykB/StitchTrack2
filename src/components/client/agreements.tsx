import Link from "next/link";
import type { AgreementVersionProfile } from "@/modules/agreement/types";
import { canClientDecide } from "@/modules/agreement/decision-ui";
import { AgreementVersionDetails } from "@/components/agreement/agreement-version-details";
import { AgreementStatusSummary } from "@/components/agreement/agreement-status-summary";
import { ClientAgreementDecision } from "./agreement-decision";
import { ClientSignOut } from "./views";
import styles from "./client.module.css";

const UTC = "UTC";

function formatDate(value: string): string {
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date.toISOString().slice(0, 10) : value;
}

export function ClientAgreementUnavailable() {
  return (
    <section className={styles.card} aria-labelledby="client-agreement-unavailable-heading">
      <h1 id="client-agreement-unavailable-heading">Agreement not available</h1>
      <p>
        This client relationship or submitted agreement is not available. It may not exist, or
        access may have been revoked or expired. Draft clothing items and records from other
        relationships are never shown here.
      </p>
      <div className={styles.actions}>
        <Link className={styles.button} href="/client">
          Return to your client portal
        </Link>
        <Link className={styles.secondaryButton} href="/client/login">
          Client sign in
        </Link>
      </div>
      <ClientSignOut />
    </section>
  );
}

export type ClientAgreementRelationshipView = {
  relationshipId: string;
  businessName: string;
  customerName: string;
  authorizedAt: string;
};

// Client agreement list for one authorized RELATIONSHIP. Every agreement is
// already a strict immutable AgreementVersionProfile from the server service;
// drafts, current picture pointers, provider identifiers and internal
// submission metadata are not part of this data.
export function ClientRelationshipAgreements({
  relationship,
  agreements,
}: {
  relationship: ClientAgreementRelationshipView;
  agreements: AgreementVersionProfile[];
}) {
  const relationshipBase =
    "/client/relationships/" + encodeURIComponent(relationship.relationshipId);

  return (
    <>
      <p>
        <Link href="/client">Back to your client portal</Link>
      </p>
      <p className={styles.eyebrow}>Client portal</p>
      <h1>Submitted agreements for {relationship.businessName}</h1>
      <p>
        <span className={styles.muted}>Customer record:</span> {relationship.customerName}
      </p>
      <p className={styles.muted}>
        Business relationship authorized {formatDate(relationship.authorizedAt)}.
      </p>

      <section className={styles.card} aria-labelledby="client-agreements-heading">
        <h2 id="client-agreements-heading">Submitted agreement versions</h2>
        <p className={styles.muted}>
          Only submitted agreement versions for this authorized business relationship are shown.
          Editable drafts and records from other relationships are not included. Each version shows
          its decision status; an approved version marked &ldquo;Effective agreement&rdquo; is the
          current effective agreement for its clothing item.
        </p>
        {agreements.length === 0 ? (
          <p>No submitted agreements are available for this authorized relationship yet.</p>
        ) : (
          <div className={styles.agreementList}>
            {agreements.map((agreement) => (
              <div key={agreement.id} className={styles.agreementRecord}>
                <p>
                  <Link
                    href={
                      relationshipBase + "/agreements/" + encodeURIComponent(agreement.id)
                    }
                  >
                    Open submitted agreement version {agreement.version} page
                  </Link>
                </p>
                <AgreementVersionDetails
                  agreement={agreement}
                  timeZone={UTC}
                  headingLevel="h3"
                  imageBaseUrl={
                    "/api/client/relationships/" +
                    encodeURIComponent(relationship.relationshipId) +
                    "/agreements/" +
                    encodeURIComponent(agreement.id) +
                    "/images"
                  }
                />
              </div>
            ))}
          </div>
        )}
        <p className={styles.muted}>Submitted and measurement dates are shown in UTC.</p>
      </section>
      <ClientSignOut />
    </>
  );
}

// Focused view for one submitted agreement inside an authorized relationship.
export function ClientAgreementDetailsView({
  relationship,
  agreement,
  itemAgreements,
}: {
  relationship: ClientAgreementRelationshipView;
  agreement: AgreementVersionProfile;
  itemAgreements: AgreementVersionProfile[];
}) {
  return (
    <>
      <p>
        <Link
          href={
            "/client/relationships/" + encodeURIComponent(relationship.relationshipId)
          }
        >
          Back to submitted agreements for {relationship.businessName}
        </Link>
      </p>
      <p className={styles.eyebrow}>Client portal</p>
      <h1>Submitted agreement</h1>
      <p>
        <span className={styles.muted}>Customer record:</span> {relationship.customerName}
      </p>
      <p className={styles.muted}>
        Business relationship: {relationship.businessName} · authorized{" "}
        {formatDate(relationship.authorizedAt)}.
      </p>
      <section
        className={styles.card}
        aria-labelledby={"client-agreement-status-heading-" + agreement.clothingItemId}
      >
        <AgreementStatusSummary
          agreements={itemAgreements}
          timeZone={UTC}
          headingId={"client-agreement-status-heading-" + agreement.clothingItemId}
        />
      </section>
      <AgreementVersionDetails
        agreement={agreement}
        timeZone={UTC}
        headingLevel="h2"
        imageBaseUrl={
          "/api/client/relationships/" +
          encodeURIComponent(relationship.relationshipId) +
          "/agreements/" +
          encodeURIComponent(agreement.id) +
          "/images"
        }
      >
        {canClientDecide(agreement) ? (
          <ClientAgreementDecision
            relationshipId={relationship.relationshipId}
            agreementId={agreement.id}
            version={agreement.version}
            headingLevel="h3"
          />
        ) : null}
      </AgreementVersionDetails>
      <p className={styles.muted}>
        Submitted and measurement dates are shown in UTC. Submitted agreement versions are
        immutable.
      </p>
      <ClientSignOut />
    </>
  );
}
