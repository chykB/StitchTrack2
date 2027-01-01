import type { ReactNode } from "react";
import type {
  AgreementImageDescriptor,
  AgreementVersionProfile,
} from "@/modules/agreement/types";
import {
  agreementActorLabel,
  agreementStateLabel,
} from "@/modules/agreement/decision-ui";
import { formatNaira, formatOrderTimestamp } from "@/modules/order/format";
import { formatMeasurementDate } from "@/modules/measurement/format";
import { MEASUREMENT_UNIT_LABELS } from "@/modules/measurement/validation";
import styles from "./agreement.module.css";

function HistoricalImage({
  agreement,
  descriptor,
  imageBaseUrl,
  label,
}: {
  agreement: AgreementVersionProfile;
  descriptor: AgreementImageDescriptor;
  imageBaseUrl: string;
  label: string;
}) {
  const kind = descriptor.kind.toLowerCase();
  const previewUrl = imageBaseUrl + "/" + kind + "/preview";
  const originalUrl = imageBaseUrl + "/" + kind + "/original";
  return (
    <div className={styles.imagePanel}>
      <h4>{label} picture</h4>
      {/* Private historical bytes are delivered only through the authenticated
          agreement image proxy, never through the Next.js image optimizer. */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        key={agreement.id + "-" + descriptor.kind}
        className={styles.image}
        src={previewUrl}
        alt={
          label +
          " picture preserved in submitted agreement version " +
          agreement.version
        }
      />
      <p className={styles.imageMeta}>
        {descriptor.original.width} × {descriptor.original.height} pixels.{" "}
        <a href={originalUrl} target="_blank" rel="noreferrer">
          View the full-quality original
        </a>
      </p>
    </div>
  );
}

function stateBadgeClass(state: AgreementVersionProfile["state"]) {
  if (state === "SUBMITTED") return styles.submittedBadge;
  if (state === "APPROVED") return styles.approvedBadge;
  if (state === "REJECTED") return styles.rejectedBadge;
  return styles.withdrawnBadge;
}

// Shared immutable submitted-agreement presentation for the tailor workspace
// and the authorized client portal. It receives only the strict allowlisted
// AgreementVersionProfile: drafts, current pointers, provider identifiers,
// idempotency metadata and internal revisions are never part of the input.
export function AgreementVersionDetails({
  agreement,
  imageBaseUrl,
  timeZone,
  headingLevel = "h3",
  children,
}: {
  agreement: AgreementVersionProfile;
  imageBaseUrl: string;
  timeZone: string;
  headingLevel?: "h2" | "h3" | "h4";
  children?: ReactNode;
}) {
  const Heading = headingLevel;
  const Subheading =
    headingLevel === "h2" ? "h3" : headingLevel === "h3" ? "h4" : "h5";
  const headingId = "agreement-" + agreement.id + "-heading";
  const unit = MEASUREMENT_UNIT_LABELS[agreement.measurement.unit];
  const decision = agreement.decision;

  return (
    <article className={styles.agreement} aria-labelledby={headingId}>
      <header className={styles.header}>
        <Heading id={headingId}>Submitted agreement version {agreement.version}</Heading>
        <p className={styles.meta}>
          <span className={styles.badge + " " + stateBadgeClass(agreement.state)}>
            {agreementStateLabel(agreement.state)}
          </span>
          {agreement.effective && (
            <span className={styles.badge + " " + styles.effectiveBadge}>
              Effective agreement
            </span>
          )}
          <span>Immutable agreement record</span>
          <span>Submitted {formatOrderTimestamp(agreement.submittedAt, timeZone)}</span>
          {decision && (
            <span>Decided {formatOrderTimestamp(decision.decidedAt, timeZone)}</span>
          )}
        </p>
      </header>

      {agreement.amendment && (
        <section className={styles.section} aria-labelledby={headingId + "-amendment"}>
          <Subheading id={headingId + "-amendment"}>Amendment details</Subheading>
          <dl className={styles.termList}>
            <dt>Amendment reason</dt>
            <dd className={styles.notes}>{agreement.amendment.reason}</dd>
            <dt>Base version replaced</dt>
            <dd>
              Version {agreement.amendment.baseVersion}
              {agreement.amendment.baseVersion !== agreement.version
                ? " (the effective agreement before this proposal)"
                : ""}
            </dd>
            <dt>Client change request</dt>
            <dd>
              {agreement.amendment.changeRequestId
                ? "Linked to a client change request"
                : "Initiated by the tailor without a linked change request"}
            </dd>
          </dl>
        </section>
      )}

      {decision && (
        <section className={styles.section} aria-labelledby={headingId + "-decision"}>
          <Subheading id={headingId + "-decision"}>Decision record</Subheading>
          <dl className={styles.termList}>
            <dt>Decision</dt>
            <dd>{agreementStateLabel(agreement.state)}</dd>
            <dt>Decided by</dt>
            <dd>{agreementActorLabel(decision.actorType)}</dd>
            <dt>Decision date</dt>
            <dd>{formatOrderTimestamp(decision.decidedAt, timeZone)}</dd>
            <dt>
              {decision.outcome === "REJECTED"
                ? "Rejection reason"
                : decision.outcome === "WITHDRAWN"
                  ? "Withdrawal reason"
                  : "Reason"}
            </dt>
            <dd className={styles.notes}>
              {decision.reason ??
                (decision.outcome === "APPROVED"
                  ? "No reason recorded for approval"
                  : "No reason was provided")}
            </dd>
          </dl>
        </section>
      )}

      <section className={styles.section} aria-labelledby={headingId + "-terms"}>
        <Subheading id={headingId + "-terms"}>Submitted terms</Subheading>
        <dl className={styles.termList}>
          <dt>Description</dt>
          <dd>{agreement.description}</dd>
          <dt>Notes</dt>
          <dd className={styles.notes}>{agreement.notes || "No notes"}</dd>
          <dt>Fabric notes</dt>
          <dd className={styles.notes}>{agreement.fabricNotes || "No fabric notes"}</dd>
          <dt>Style notes</dt>
          <dd className={styles.notes}>{agreement.styleNotes || "No style notes"}</dd>
          <dt>Price</dt>
          <dd>{formatNaira(agreement.price)}</dd>
          <dt>Delivery date</dt>
          <dd>{agreement.deliveryDate}</dd>
          <dt>Version</dt>
          <dd>{agreement.version}</dd>
          <dt>Status</dt>
          <dd>
            {agreementStateLabel(agreement.state)}
            {agreement.effective ? " — effective agreement" : ""}
          </dd>
        </dl>
      </section>

      <section className={styles.section} aria-labelledby={headingId + "-pictures"}>
        <Subheading id={headingId + "-pictures"}>Preserved fabric and style pictures</Subheading>
        <p className={styles.muted}>
          These are the exact historical pictures referenced when this version was submitted.
          They do not change if the draft pictures are replaced later.
        </p>
        <div className={styles.imageGrid}>
          <HistoricalImage
            agreement={agreement}
            descriptor={agreement.images.fabric}
            imageBaseUrl={imageBaseUrl}
            label="Fabric"
          />
          <HistoricalImage
            agreement={agreement}
            descriptor={agreement.images.style}
            imageBaseUrl={imageBaseUrl}
            label="Style"
          />
        </div>
      </section>

      <section className={styles.section} aria-labelledby={headingId + "-measurements"}>
        <Subheading id={headingId + "-measurements"}>Preserved measurement snapshot</Subheading>
        <dl className={styles.termList}>
          <dt>Measurement version</dt>
          <dd>{agreement.measurement.version}</dd>
          <dt>Recorded</dt>
          <dd>{formatMeasurementDate(agreement.measurement.recordedAt, timeZone)}</dd>
          <dt>Unit</dt>
          <dd>{unit.name}</dd>
          <dt>Note</dt>
          <dd className={styles.notes}>{agreement.measurement.note || "No measurement note"}</dd>
        </dl>
        <dl className={styles.entries}>
          {agreement.measurement.entries.map((entry) => (
            <div key={entry.name} className={styles.entryPair}>
              <dt>{entry.name}</dt>
              <dd>
                {entry.value} {unit.abbreviation}
              </dd>
            </div>
          ))}
        </dl>
      </section>

      {children}
    </article>
  );
}
