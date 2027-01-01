import type {
  AgreementAmendmentProfile,
  AgreementChangeRequestProfile,
  AgreementVersionProfile,
} from "@/modules/agreement/types";
import {
  agreementActorLabel,
  agreementOutcomeLabel,
  agreementStatusLabel,
  summarizeAgreementVersions,
} from "@/modules/agreement/decision-ui";
import { summarizeChangeRequestStatuses } from "@/modules/agreement/amendment-ui";
import { formatOrderTimestamp } from "@/modules/order/format";
import styles from "./agreement.module.css";

// Shared status overview for the tailor workspace and client portal. It reads
// only immutable allowlisted AgreementVersionProfile values and shows the
// latest lifecycle status, effective version, and latest decision without
// exposing actor or relationship identifiers.
export function AgreementStatusSummary({
  agreements,
  changeRequests,
  amendments,
  timeZone,
  headingId,
  headingLevel = "h2",
}: {
  agreements: AgreementVersionProfile[];
  changeRequests?: AgreementChangeRequestProfile[];
  amendments?: AgreementAmendmentProfile[];
  timeZone: string;
  headingId: string;
  headingLevel?: "h2" | "h3";
}) {
  const Heading = headingLevel;
  const summary = summarizeAgreementVersions(agreements);
  const decision = summary.latestDecision?.decision ?? null;
  const pendingAmendment = summary.pending?.amendment ?? null;
  const pendingChangeRequests = (changeRequests ?? []).filter(
    (request) => request.status === "PROPOSED",
  );
  const reasonLabel =
    decision?.outcome === "REJECTED"
      ? "Rejection reason"
      : decision?.outcome === "WITHDRAWN"
        ? "Withdrawal reason"
        : "Decision reason";

  return (
    <div className={styles.summary}>
      <Heading id={headingId}>Agreement status</Heading>
      <dl className={styles.termList}>
        <dt>Status</dt>
        <dd>{agreementStatusLabel(summary.status)}</dd>
        <dt>Current effective version</dt>
        <dd>
          {summary.effective
            ? "Version " +
              summary.effective.version +
              " (approved by client)"
            : "No effective agreement yet"}
        </dd>
        {summary.pending ? (
          <>
            <dt>Pending agreement version</dt>
            <dd>
              {pendingAmendment
                ? "Version " +
                  summary.pending.version +
                  " (amendment to version " +
                  pendingAmendment.baseVersion +
                  ", awaiting client decision)"
                : "Version " +
                  summary.pending.version +
                  " (initial submission awaiting client decision)"}
            </dd>
          </>
        ) : null}
        {pendingAmendment ? (
          <>
            <dt>Pending amendment reason</dt>
            <dd className={styles.notes}>{pendingAmendment.reason}</dd>
          </>
        ) : null}
        {changeRequests ? (
          <>
            <dt>Client change requests</dt>
            <dd>{summarizeChangeRequestStatuses(changeRequests)}</dd>
          </>
        ) : null}
        {amendments && amendments.length > 0 ? (
          <>
            <dt>Amendment history</dt>
            <dd>
              {amendments.length} recorded amendment
              {amendments.length === 1 ? "" : "s"}. Every proposal keeps its
              base version and reason in the history below.
            </dd>
          </>
        ) : null}
        <dt>Latest decision</dt>
        <dd>
          {decision && summary.latestDecision
            ? agreementActorLabel(decision.actorType) +
              " " +
              agreementOutcomeLabel(decision.outcome).toLowerCase() +
              " version " +
              summary.latestDecision.version
            : "No decision recorded yet"}
        </dd>
        <dt>Latest decision date</dt>
        <dd>
          {decision
            ? formatOrderTimestamp(decision.decidedAt, timeZone)
            : "No decision recorded yet"}
        </dd>
        {decision?.reason ? (
          <>
            <dt>{reasonLabel}</dt>
            <dd className={styles.notes}>{decision.reason}</dd>
          </>
        ) : null}
      </dl>
      {pendingChangeRequests.length > 0 ? (
        <p className={styles.muted}>
          {pendingChangeRequests.length} client change request
          {pendingChangeRequests.length === 1 ? " has" : "s have"} a linked
          amendment awaiting client decision. The current effective agreement
          remains in force until the client approves a replacement.
        </p>
      ) : null}
      <p className={styles.muted}>
        {summary.pending
          ? pendingAmendment
            ? "Amendment version " +
              summary.pending.version +
              " is pending a client decision. The current effective agreement remains in force until the client approves the replacement, and decided versions remain read-only historical records."
            : "Agreement version " +
              summary.pending.version +
              " is pending a client decision. Decided versions remain read-only historical records."
          : summary.effective
            ? "The effective agreement is the approved version currently in force. Earlier versions and decisions remain in the history below."
            : summary.latest
              ? "No version is currently effective. A rejected or withdrawn version may be revised and resubmitted."
              : "Submit the editable draft for client review to create the first agreement version."}
      </p>
    </div>
  );
}
