import type { AgreementVersionProfile } from "@/modules/agreement/types";
import {
  agreementActorLabel,
  agreementOutcomeLabel,
  agreementStatusLabel,
  summarizeAgreementVersions,
} from "@/modules/agreement/decision-ui";
import { formatOrderTimestamp } from "@/modules/order/format";
import styles from "./agreement.module.css";

// Shared status overview for the tailor workspace and client portal. It reads
// only immutable allowlisted AgreementVersionProfile values and shows the
// latest lifecycle status, effective version, and latest decision without
// exposing actor or relationship identifiers.
export function AgreementStatusSummary({
  agreements,
  timeZone,
  headingId,
  headingLevel = "h2",
}: {
  agreements: AgreementVersionProfile[];
  timeZone: string;
  headingId: string;
  headingLevel?: "h2" | "h3";
}) {
  const Heading = headingLevel;
  const summary = summarizeAgreementVersions(agreements);
  const decision = summary.latestDecision?.decision ?? null;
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
      <p className={styles.muted}>
        {summary.pending
          ? "Agreement version " +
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
