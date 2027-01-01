import Link from "next/link";
import type {
  AgreementHistoryProfile,
  AgreementVersionProfile,
} from "@/modules/agreement/types";
import {
  agreementStateLabel,
  canClientDecide,
} from "@/modules/agreement/decision-ui";
import {
  canClientRequestChanges,
  canClientWithdrawChangeRequest,
  effectiveAgreement,
  pendingAgreement,
} from "@/modules/agreement/amendment-ui";
import { AgreementVersionDetails } from "@/components/agreement/agreement-version-details";
import { AgreementStatusSummary } from "@/components/agreement/agreement-status-summary";
import { AgreementChangeRequestList } from "@/components/agreement/agreement-change-requests";
import { ClientAgreementDecision } from "./agreement-decision";
import {
  ClientChangeRequestForm,
  ClientChangeRequestWithdrawal,
} from "./change-request";
import { ClientSignOut } from "./views";
import styles from "./client.module.css";

const UTC = "UTC";

function formatDate(value: string): string {
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date.toISOString().slice(0, 10) : value;
}

type ItemAgreementHistory = {
  key: string;
  orderId: string;
  itemId: string;
  versions: AgreementVersionProfile[];
  changeRequests: AgreementHistoryProfile["changeRequests"];
  amendments: AgreementHistoryProfile["amendments"];
};

function itemHistoryGroups(history: AgreementHistoryProfile): ItemAgreementHistory[] {
  const groups = new Map<string, ItemAgreementHistory>();
  const ensure = (orderId: string, itemId: string) => {
    const key = orderId + ":" + itemId;
    let group = groups.get(key);
    if (!group) {
      group = {
        key,
        orderId,
        itemId,
        versions: [],
        changeRequests: [],
        amendments: [],
      };
      groups.set(key, group);
    }
    return group;
  };
  for (const version of history.versions) {
    ensure(version.orderId, version.clothingItemId).versions.push(version);
  }
  for (const request of history.changeRequests) {
    ensure(request.orderId, request.clothingItemId).changeRequests.push(request);
  }
  for (const amendment of history.amendments) {
    ensure(amendment.orderId, amendment.clothingItemId).amendments.push(amendment);
  }
  return [...groups.values()];
}

function clientImageBaseUrl(
  relationshipId: string,
  agreementId: string,
): string {
  return (
    "/api/client/relationships/" +
    encodeURIComponent(relationshipId) +
    "/agreements/" +
    encodeURIComponent(agreementId) +
    "/images"
  );
}

function agreementPageHref(relationshipId: string, agreementId: string): string {
  return (
    "/client/relationships/" +
    encodeURIComponent(relationshipId) +
    "/agreements/" +
    encodeURIComponent(agreementId)
  );
}

function ClientAgreementRecord({
  relationshipId,
  agreement,
}: {
  relationshipId: string;
  agreement: AgreementVersionProfile;
}) {
  return (
    <div className={styles.agreementRecord}>
      <p>
        <Link href={agreementPageHref(relationshipId, agreement.id)}>
          Open submitted agreement version {agreement.version} page
        </Link>
      </p>
      <AgreementVersionDetails
        agreement={agreement}
        timeZone={UTC}
        headingLevel="h4"
        imageBaseUrl={clientImageBaseUrl(relationshipId, agreement.id)}
      />
    </div>
  );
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

// Client agreement list for one authorized RELATIONSHIP. Every agreement,
// change request and amendment is already a strict allowlisted profile from
// the server service; unsubmitted drafts, current picture pointers, provider
// identifiers and internal submission metadata are not part of this data.
export function ClientRelationshipAgreements({
  relationship,
  history,
}: {
  relationship: ClientAgreementRelationshipView;
  history: AgreementHistoryProfile;
}) {
  const groups = itemHistoryGroups(history);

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
          Change requests and amendments for the same authorized relationship are shown beside
          them. Editable drafts and records from other relationships are not included. An approved
          version marked &ldquo;Effective agreement&rdquo; is the current effective agreement for
          its clothing item; pending amendments do not replace it until approved.
        </p>
        {groups.length === 0 ? (
          <p>No submitted agreements are available for this authorized relationship yet.</p>
        ) : (
          <div className={styles.agreementList}>
            {groups.map((group) => {
              const effective = effectiveAgreement(group.versions);
              const pending = pendingAgreement(group.versions);
              const historical = group.versions.filter(
                (version) =>
                  version.id !== effective?.id && version.id !== pending?.id,
              );
              const effectiveHeading =
                "client-effective-" + group.itemId + "-" + group.orderId;
              const pendingHeading =
                "client-pending-" + group.itemId + "-" + group.orderId;
              const historyHeading =
                "client-history-" + group.itemId + "-" + group.orderId;
              const requestsHeading =
                "client-requests-" + group.itemId + "-" + group.orderId;
              return (
                <section
                  key={group.key}
                  className={styles.agreementRecord}
                  aria-labelledby={
                    "client-item-agreement-" + group.itemId + "-" + group.orderId
                  }
                >
                  <h3 id={"client-item-agreement-" + group.itemId + "-" + group.orderId}>
                    Clothing item agreement
                  </h3>
                  <p className={styles.muted}>
                    Effective agreement, pending amendments and immutable historical versions for
                    this clothing item are kept separate below.
                  </p>

                  {effective ? (
                    <section
                      className={styles.agreementGroup}
                      aria-labelledby={effectiveHeading}
                    >
                      <h4 id={effectiveHeading}>Effective agreement</h4>
                      <p className={styles.muted}>
                        Version {effective.version} is the approved agreement currently in force.
                      </p>
                      <ClientAgreementRecord
                        relationshipId={relationship.relationshipId}
                        agreement={effective}
                      />
                    </section>
                  ) : (
                    <p className={styles.muted}>
                      No effective agreement is in force for this clothing item yet. Change
                      requests become available once the client approves an agreement version.
                    </p>
                  )}

                  {pending ? (
                    <section
                      className={styles.agreementGroup}
                      aria-labelledby={pendingHeading}
                    >
                      <h4 id={pendingHeading}>
                        {pending.amendment ? "Pending amendment" : "Pending agreement version"}
                      </h4>
                      <p className={styles.muted}>
                        {pending.amendment
                          ? "This proposed amendment is awaiting your decision. The current effective agreement remains in force until a replacement is approved."
                          : "This initial agreement version is awaiting your decision."}
                      </p>
                      <ClientAgreementRecord
                        relationshipId={relationship.relationshipId}
                        agreement={pending}
                      />
                    </section>
                  ) : null}

                  {historical.length > 0 ? (
                    <section
                      className={styles.agreementGroup}
                      aria-labelledby={historyHeading}
                    >
                      <h4 id={historyHeading}>Historical agreement versions</h4>
                      <p className={styles.muted}>
                        Rejected, withdrawn and previously effective versions remain immutable
                        historical records.
                      </p>
                      {historical.map((version) => (
                        <ClientAgreementRecord
                          key={version.id}
                          relationshipId={relationship.relationshipId}
                          agreement={version}
                        />
                      ))}
                    </section>
                  ) : null}

                  <AgreementChangeRequestList
                    changeRequests={group.changeRequests}
                    amendments={group.amendments}
                    versions={group.versions}
                    timeZone={UTC}
                    headingId={requestsHeading}
                    headingLevel="h4"
                    renderActions={(request) =>
                      canClientWithdrawChangeRequest(request, group.amendments) ? (
                        <ClientChangeRequestWithdrawal
                          relationshipId={relationship.relationshipId}
                          requestId={request.id}
                          headingLevel="h4"
                        />
                      ) : null
                    }
                  />

                  {effective && canClientRequestChanges(group.versions) ? (
                    <ClientChangeRequestForm
                      relationshipId={relationship.relationshipId}
                      orderId={group.orderId}
                      itemId={group.itemId}
                      effectiveVersionId={effective.id}
                      effectiveVersionNumber={effective.version}
                      headingLevel="h4"
                    />
                  ) : null}
                </section>
              );
            })}
          </div>
        )}
        <p className={styles.muted}>Submitted and measurement dates are shown in UTC.</p>
      </section>
      <ClientSignOut />
    </>
  );
}

// Focused view for one submitted agreement inside an authorized relationship.
// The selected version can be effective, pending or historical; the effective
// and pending versions are also shown separately when they differ so the
// client always sees which terms are actually in force.
export function ClientAgreementDetailsView({
  relationship,
  agreement,
  history,
}: {
  relationship: ClientAgreementRelationshipView;
  agreement: AgreementVersionProfile;
  history: AgreementHistoryProfile;
}) {
  const versions = history.versions;
  const changeRequests = history.changeRequests;
  const amendments = history.amendments;
  const effective = effectiveAgreement(versions);
  const pending = pendingAgreement(versions);
  const historical = versions.filter(
    (version) => version.id !== effective?.id && version.id !== pending?.id,
  );
  const selectedLabel = agreement.effective
    ? "Effective agreement"
    : agreement.state === "SUBMITTED"
      ? agreement.amendment
        ? "Pending amendment"
        : "Pending agreement version"
      : "Historical agreement version";
  const requestsHeading =
    "client-detail-requests-heading-" +
    agreement.clothingItemId +
    "-" +
    agreement.orderId;
  const historyHeading =
    "client-detail-history-heading-" +
    agreement.clothingItemId +
    "-" +
    agreement.orderId;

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
          agreements={versions}
          changeRequests={changeRequests}
          amendments={amendments}
          timeZone={UTC}
          headingId={"client-agreement-status-heading-" + agreement.clothingItemId}
        />
      </section>

      {effective && effective.id !== agreement.id ? (
        <section
          className={styles.card}
          aria-labelledby="client-detail-effective-heading"
        >
          <h2 id="client-detail-effective-heading">Effective agreement</h2>
          <p className={styles.muted}>
            Effective agreement version {effective.version} remains in force until a replacement
            amendment is approved.
          </p>
          <p>
            <Link href={agreementPageHref(relationship.relationshipId, effective.id)}>
              Open effective agreement version {effective.version} page
            </Link>
          </p>
          <AgreementVersionDetails
            agreement={effective}
            timeZone={UTC}
            headingLevel="h3"
            imageBaseUrl={clientImageBaseUrl(
              relationship.relationshipId,
              effective.id,
            )}
          />
        </section>
      ) : null}

      {pending && pending.id !== agreement.id ? (
        <section
          className={styles.card}
          aria-labelledby="client-detail-pending-heading"
        >
          <h2 id="client-detail-pending-heading">
            {pending.amendment ? "Pending amendment" : "Pending agreement version"}
          </h2>
          <p className={styles.muted}>
            {pending.amendment
              ? "This proposed amendment is awaiting your decision. The effective agreement remains in force until you approve a replacement."
              : "This initial agreement version is awaiting your decision."}
          </p>
          <p>
            <Link href={agreementPageHref(relationship.relationshipId, pending.id)}>
              Open pending agreement version {pending.version} page
            </Link>
          </p>
          <AgreementVersionDetails
            agreement={pending}
            timeZone={UTC}
            headingLevel="h3"
            imageBaseUrl={clientImageBaseUrl(
              relationship.relationshipId,
              pending.id,
            )}
          >
            {canClientDecide(pending) ? (
              <ClientAgreementDecision
                relationshipId={relationship.relationshipId}
                agreementId={pending.id}
                version={pending.version}
                headingLevel="h4"
              />
            ) : null}
          </AgreementVersionDetails>
        </section>
      ) : null}

      <section
        className={styles.card}
        aria-labelledby="client-selected-agreement-heading"
      >
        <h2 id="client-selected-agreement-heading">{selectedLabel}</h2>
        <p className={styles.muted}>
          {agreement.effective
            ? "This approved version is the effective agreement currently in force."
            : agreement.state === "SUBMITTED"
              ? agreement.amendment
                ? "This amendment is awaiting a client decision and has not replaced the effective agreement."
                : "This agreement version is awaiting a client decision."
              : "This decided version is preserved as immutable agreement history."}
        </p>
        <AgreementVersionDetails
          agreement={agreement}
          timeZone={UTC}
          headingLevel="h2"
          imageBaseUrl={clientImageBaseUrl(relationship.relationshipId, agreement.id)}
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
      </section>

      {historical.length > 0 ? (
        <section className={styles.card} aria-labelledby={historyHeading}>
          <h2 id={historyHeading}>Historical agreement versions</h2>
          <p className={styles.muted}>
            Decided and superseded versions remain accessible as immutable history. Opening a
            version shows its preserved terms, decision record and amendment details.
          </p>
          <ul className={styles.agreementHistoryList}>
            {historical.map((version) => (
              <li key={version.id}>
                <Link href={agreementPageHref(relationship.relationshipId, version.id)}>
                  Open submitted agreement version {version.version} page
                </Link>{" "}
                — {agreementStateLabel(version.state)}
                {version.decision?.reason
                  ? " — " + version.decision.reason
                  : ""}
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <section className={styles.card}>
        <AgreementChangeRequestList
          changeRequests={changeRequests}
          amendments={amendments}
          versions={versions}
          timeZone={UTC}
          headingId={requestsHeading}
          headingLevel="h2"
          renderActions={(request) =>
            canClientWithdrawChangeRequest(request, amendments) ? (
              <ClientChangeRequestWithdrawal
                relationshipId={relationship.relationshipId}
                requestId={request.id}
                headingLevel="h4"
              />
            ) : null
          }
        />
        {effective && canClientRequestChanges(versions) ? (
          <ClientChangeRequestForm
            relationshipId={relationship.relationshipId}
            orderId={agreement.orderId}
            itemId={agreement.clothingItemId}
            effectiveVersionId={effective.id}
            effectiveVersionNumber={effective.version}
            headingLevel="h3"
          />
        ) : null}
      </section>

      <p className={styles.muted}>
        Submitted and measurement dates are shown in UTC. Submitted agreement versions are
        immutable.
      </p>
      <ClientSignOut />
    </>
  );
}
