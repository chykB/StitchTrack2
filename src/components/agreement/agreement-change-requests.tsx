import type { ReactNode } from "react";
import type {
  AgreementAmendmentProfile,
  AgreementChangeRequestProfile,
  AgreementChangeRequestStatus,
  AgreementVersionProfile,
} from "@/modules/agreement/types";
import {
  amendmentStatusLabel,
  changeRequestStatusLabel,
} from "@/modules/agreement/amendment-ui";
import { formatOrderTimestamp } from "@/modules/order/format";
import styles from "./agreement.module.css";

function statusBadgeClass(status: AgreementChangeRequestStatus): string {
  if (status === "PROPOSED") return styles.submittedBadge;
  if (status === "RESOLVED") return styles.approvedBadge;
  if (status === "DECLINED") return styles.rejectedBadge;
  if (status === "WITHDRAWN") return styles.withdrawnBadge;
  return styles.openBadge;
}

// Shared allowlisted presentation for client change requests and their linked
// amendment attempts. The caller supplies already-authorized item-scoped
// profiles and decides which eligible action controls to render per request.
export function AgreementChangeRequestList({
  changeRequests,
  amendments,
  versions,
  timeZone,
  headingId,
  headingLevel = "h3",
  emptyText = "No client change requests have been submitted for this clothing item yet.",
  renderActions,
}: {
  changeRequests: AgreementChangeRequestProfile[];
  amendments: AgreementAmendmentProfile[];
  versions: AgreementVersionProfile[];
  timeZone: string;
  headingId: string;
  headingLevel?: "h2" | "h3" | "h4";
  emptyText?: string;
  renderActions?: (request: AgreementChangeRequestProfile) => ReactNode;
}) {
  const Heading = headingLevel;
  const versionNumbers = new Map(
    versions.map((version) => [version.id, version.version]),
  );

  return (
    <section
      className={styles.changeRequests}
      aria-labelledby={headingId}
    >
      <Heading id={headingId}>Client change requests</Heading>
      <p className={styles.muted}>
        Change requests are immutable messages submitted by the client against the
        effective agreement version at the time of submission. Their status is
        derived from the stored request state and any linked amendment versions.
      </p>
      {changeRequests.length === 0 ? (
        <p>{emptyText}</p>
      ) : (
        <ul className={styles.changeRequestList}>
          {changeRequests.map((request) => {
            const originalVersion = versionNumbers.get(
              request.effectiveAgreementVersionId,
            );
            const linkedAmendments = amendments.filter(
              (amendment) => amendment.changeRequestId === request.id,
            );
            const action = renderActions?.(request);
            return (
              <li key={request.id} className={styles.changeRequestItem}>
                <div className={styles.meta}>
                  <span
                    className={
                      styles.badge + " " + statusBadgeClass(request.status)
                    }
                  >
                    {changeRequestStatusLabel(request.status)}
                  </span>
                  <span>
                    Submitted {formatOrderTimestamp(request.createdAt, timeZone)}
                  </span>
                  <span>
                    {originalVersion
                      ? "Recorded against effective agreement version " +
                        originalVersion
                      : "Recorded against an earlier effective agreement version"}
                  </span>
                </div>
                <p className={styles.requestMessage}>{request.message}</p>

                {request.status === "PROPOSED" ? (
                  <p className={styles.muted}>
                    A linked amendment is awaiting the client decision. The
                    effective agreement remains in force until a replacement is
                    approved.
                  </p>
                ) : null}
                {request.status === "RESOLVED" ? (
                  <p className={styles.muted}>
                    Resolved by a client-approved amendment. The original request
                    remains part of the historical record.
                  </p>
                ) : null}
                {request.status === "DECLINED" ? (
                  <dl className={styles.requestDetails}>
                    <dt>Decline reason</dt>
                    <dd className={styles.notes}>
                      {request.resolutionReason ?? "No decline reason was provided."}
                    </dd>
                    <dt>Declined</dt>
                    <dd>
                      {request.resolvedAt
                        ? formatOrderTimestamp(request.resolvedAt, timeZone)
                        : "Resolution date unavailable"}
                    </dd>
                  </dl>
                ) : null}
                {request.status === "WITHDRAWN" ? (
                  <p className={styles.muted}>
                    Withdrawn by the client
                    {request.resolvedAt
                      ? " on " + formatOrderTimestamp(request.resolvedAt, timeZone)
                      : ""}
                    . No reason was recorded.
                  </p>
                ) : null}

                {linkedAmendments.length > 0 ? (
                  <div className={styles.linkedAmendments}>
                    <p className={styles.linkedAmendmentsTitle}>
                      Linked amendment attempts
                    </p>
                    <ul>
                      {linkedAmendments.map((amendment) => (
                        <li key={amendment.id}>
                          Version {amendment.version} (replacing version{" "}
                          {amendment.baseVersion}) —{" "}
                          {amendmentStatusLabel(amendment.status)}:{" "}
                          <span className={styles.notes}>
                            {amendment.reason}
                          </span>
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : null}

                {action}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
