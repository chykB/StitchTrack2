"use client";

import { useRef, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { useHydrated } from "@/lib/use-hydrated";
import { AGREEMENT_DECISION_REASON_MAX } from "@/modules/agreement/types";
import {
  apiErrorMessage,
  clientDecisionPayload,
  validateDecisionReason,
} from "@/modules/agreement/decision-ui";
import styles from "./client.module.css";

function confirmedAgreement(payload: unknown, agreementId: string): boolean {
  const agreement =
    payload && typeof payload === "object"
      ? (payload as { agreement?: unknown }).agreement
      : null;
  return Boolean(
    agreement &&
      typeof agreement === "object" &&
      (agreement as { id?: unknown }).id === agreementId,
  );
}

// Client decision form for one pending SUBMITTED agreement version. Both
// actions use explicit POST semantics and stay disabled until hydration so a
// native or pre-hydration submit can never reach the decision API.
export function ClientAgreementDecision({
  relationshipId,
  agreementId,
  version,
  headingLevel = "h3",
}: {
  relationshipId: string;
  agreementId: string;
  version: number;
  headingLevel?: "h3" | "h4";
}) {
  const router = useRouter();
  const ready = useHydrated();
  const submitting = useRef(false);
  const [approvalConfirmed, setApprovalConfirmed] = useState(false);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState<"APPROVED" | "REJECTED" | null>(null);
  const [finished, setFinished] = useState(false);
  const [failed, setFailed] = useState(false);
  const [message, setMessage] = useState("");
  const Heading = headingLevel;
  const disabled = !ready || busy !== null || finished;
  const headingId = "client-decision-heading-" + agreementId;

  async function decide(
    event: FormEvent<HTMLFormElement>,
    decision: "APPROVED" | "REJECTED",
  ) {
    event.preventDefault();
    if (!ready || busy !== null || finished || submitting.current) return;
    if (decision === "APPROVED" && !approvalConfirmed) {
      setFailed(true);
      setMessage("Confirm that you reviewed and approve this agreement version.");
      return;
    }
    if (decision === "REJECTED") {
      const reasonError = validateDecisionReason(reason, false);
      if (reasonError) {
        setFailed(true);
        setMessage(reasonError);
        return;
      }
    }

    const payload = clientDecisionPayload(decision, reason);
    submitting.current = true;
    setBusy(decision);
    setFailed(false);
    setMessage("");

    try {
      let response: Response;
      try {
        response = await fetch(
          "/api/client/relationships/" +
            encodeURIComponent(relationshipId) +
            "/agreements/" +
            encodeURIComponent(agreementId) +
            "/decision",
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload),
          },
        );
      } catch {
        setFailed(true);
        setMessage(
          "The connection was interrupted, so we could not confirm whether your decision was recorded. Retry safely: the same decision will not be recorded twice.",
        );
        return;
      }

      let body: unknown = null;
      try {
        body = await response.json();
      } catch {
        body = null;
      }

      if (response.status === 401) {
        // The client session expired. A hard navigation clears protected state.
        window.location.replace("/client/login");
        return;
      }
      if (response.status === 403) {
        setFailed(true);
        setMessage(
          apiErrorMessage(
            body,
            "This decision is not permitted. Reload the page to check your current client access.",
          ),
        );
        router.refresh();
        return;
      }
      if (response.status === 404) {
        setFailed(true);
        setMessage(
          apiErrorMessage(
            body,
            "This agreement is no longer available. Reload the page to see the current state.",
          ),
        );
        router.refresh();
        return;
      }
      if (response.status === 409) {
        setFailed(true);
        setMessage(
          apiErrorMessage(
            body,
            "This agreement version has already been decided or changed. Reloading the latest status.",
          ),
        );
        setApprovalConfirmed(false);
        router.refresh();
        return;
      }
      if (response.status === 400) {
        setFailed(true);
        setMessage(apiErrorMessage(body, "Check the decision and try again."));
        return;
      }
      if (response.status >= 500) {
        setFailed(true);
        setMessage(
          "We could not confirm whether your decision was recorded. Retry safely: the same decision will not be recorded twice.",
        );
        return;
      }
      if (!response.ok) {
        setFailed(true);
        setMessage(
          apiErrorMessage(
            body,
            "Your decision could not be recorded. Please try again.",
          ),
        );
        return;
      }
      if (!confirmedAgreement(body, agreementId)) {
        setFailed(true);
        setMessage(
          "We could not confirm whether your decision was recorded. Retry safely: the same decision will not be recorded twice.",
        );
        return;
      }

      setFinished(true);
      setFailed(false);
      setMessage(
        decision === "APPROVED"
          ? "Agreement approved. Loading the refreshed agreement status..."
          : "Agreement rejected. Loading the refreshed agreement status...",
      );
      router.refresh();
    } finally {
      submitting.current = false;
      setBusy(null);
    }
  }

  return (
    <section className={styles.decisionPanel} aria-labelledby={headingId}>
      <Heading id={headingId}>Your decision</Heading>
      <p className={styles.muted}>
        Approve or reject agreement version {version}. Decisions are final for
        this version and remain part of the historical record.
      </p>

      <form
        method="post"
        className={styles.decisionForm}
        aria-label={"Approve agreement version " + version}
        aria-busy={!ready || busy !== null}
        onSubmit={(event) => decide(event, "APPROVED")}
      >
        <h4>Approve this agreement</h4>
        <p className={styles.muted}>
          Approval makes version {version} the effective agreement. It cannot be
          changed or withdrawn after approval.
        </p>
        <label className={styles.checkbox}>
          <input
            type="checkbox"
            checked={approvalConfirmed}
            onChange={(event) => setApprovalConfirmed(event.target.checked)}
            disabled={disabled}
            required
          />
          <span>
            I reviewed agreement version {version} and confirm that I approve
            these terms.
          </span>
        </label>
        <div className={styles.actions}>
          <button
            className={styles.button}
            disabled={disabled || !approvalConfirmed}
          >
            {busy === "APPROVED"
              ? "Approving agreement..."
              : finished
                ? "Agreement decided"
                : "Approve agreement version"}
          </button>
        </div>
      </form>

      <form
        method="post"
        className={styles.decisionForm}
        aria-label={"Reject agreement version " + version}
        aria-busy={!ready || busy !== null}
        onSubmit={(event) => decide(event, "REJECTED")}
      >
        <h4>Reject this agreement</h4>
        <p className={styles.muted}>
          Rejection leaves no effective version from this submission. The
          business may revise and resubmit.
        </p>
        <label className={styles.field}>
          Rejection reason (optional)
          <textarea
            name="reason"
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            maxLength={AGREEMENT_DECISION_REASON_MAX}
            disabled={disabled}
            rows={3}
          />
        </label>
        <p className={styles.muted}>
          {reason.length} of {AGREEMENT_DECISION_REASON_MAX} characters. Leave
          blank to reject without a reason.
        </p>
        <div className={styles.actions}>
          <button className={styles.secondaryButton} disabled={disabled}>
            {busy === "REJECTED"
              ? "Rejecting agreement..."
              : finished
                ? "Agreement decided"
                : "Reject agreement version"}
          </button>
        </div>
      </form>

      {message && (
        <p
          role={failed ? "alert" : "status"}
          className={styles.status + (failed ? " " + styles.error : "")}
        >
          {message}
        </p>
      )}
    </section>
  );
}
