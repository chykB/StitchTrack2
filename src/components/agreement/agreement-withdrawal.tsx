"use client";

import { useRef, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { useHydrated } from "@/lib/use-hydrated";
import { AGREEMENT_DECISION_REASON_MAX } from "@/modules/agreement/types";
import {
  apiErrorMessage,
  validateDecisionReason,
  withdrawalPayload,
} from "@/modules/agreement/decision-ui";
import workspace from "@/components/business/workspace.module.css";
import styles from "./agreement.module.css";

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

// Tailor withdrawal for one pending SUBMITTED agreement version. The form
// requires a nonblank client-visible reason and explicit confirmation, and
// remains inert until hydration so a native POST cannot reach the API.
export function TailorAgreementWithdrawal({
  orderId,
  itemId,
  agreementId,
  version,
  headingLevel = "h4",
}: {
  orderId: string;
  itemId: string;
  agreementId: string;
  version: number;
  headingLevel?: "h3" | "h4" | "h5";
}) {
  const router = useRouter();
  const ready = useHydrated();
  const submitting = useRef(false);
  const [reason, setReason] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [finished, setFinished] = useState(false);
  const [failed, setFailed] = useState(false);
  const [message, setMessage] = useState("");
  const Heading = headingLevel;
  const disabled = !ready || busy || finished;
  const headingId = "withdraw-heading-" + agreementId;

  async function withdraw(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!ready || busy || finished || submitting.current) return;
    const reasonError = validateDecisionReason(reason, true);
    if (reasonError) {
      setFailed(true);
      setMessage(reasonError);
      return;
    }
    if (!confirmed) {
      setFailed(true);
      setMessage(
        "Confirm that you want to withdraw this agreement version before continuing.",
      );
      return;
    }

    submitting.current = true;
    setBusy(true);
    setFailed(false);
    setMessage("");

    try {
      let response: Response;
      try {
        response = await fetch(
          "/api/orders/" +
            encodeURIComponent(orderId) +
            "/items/" +
            encodeURIComponent(itemId) +
            "/agreements/" +
            encodeURIComponent(agreementId) +
            "/withdraw",
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(withdrawalPayload(reason)),
          },
        );
      } catch {
        setFailed(true);
        setMessage(
          "The connection was interrupted, so we could not confirm whether the agreement was withdrawn. Retry safely: the same withdrawal request will not create a duplicate decision.",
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
        router.push("/auth/login");
        router.refresh();
        return;
      }
      if (response.status === 403) {
        setFailed(true);
        setMessage(
          apiErrorMessage(
            body,
            "This withdrawal is not permitted. Verify your email and try again.",
          ),
        );
        return;
      }
      if (response.status === 404) {
        setFailed(true);
        setMessage(
          apiErrorMessage(
            body,
            "This clothing item or agreement version is no longer available.",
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
        setConfirmed(false);
        router.refresh();
        return;
      }
      if (response.status === 400) {
        setFailed(true);
        setMessage(apiErrorMessage(body, "Check the withdrawal reason and try again."));
        return;
      }
      if (response.status >= 500) {
        setFailed(true);
        setMessage(
          "We could not confirm whether the agreement was withdrawn. Retry safely: the same withdrawal request will not create a duplicate decision.",
        );
        return;
      }
      if (!response.ok) {
        setFailed(true);
        setMessage(
          apiErrorMessage(
            body,
            "The agreement could not be withdrawn. Please try again.",
          ),
        );
        return;
      }
      if (!confirmedAgreement(body, agreementId)) {
        setFailed(true);
        setMessage(
          "We could not confirm whether the agreement was withdrawn. Retry safely: the same withdrawal request will not create a duplicate decision.",
        );
        return;
      }

      setFinished(true);
      setFailed(false);
      setMessage(
        "Agreement version withdrawn. Loading the refreshed agreement status...",
      );
      router.refresh();
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  return (
    <section className={styles.decisionPanel} aria-labelledby={headingId}>
      <Heading id={headingId}>Withdraw this agreement version</Heading>
      <p className={styles.muted}>
        Withdrawal ends client review of version {version} before a decision is
        recorded. The nonblank reason is visible to the client, and this version
        remains in the historical record.
      </p>
      <form
        method="post"
        className={styles.decisionForm}
        aria-label={"Withdraw agreement version " + version}
        aria-busy={!ready || busy}
        onSubmit={withdraw}
      >
        <label className={workspace.field}>
          Withdrawal reason
          <textarea
            name="reason"
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            maxLength={AGREEMENT_DECISION_REASON_MAX}
            disabled={disabled}
            required
            rows={3}
          />
        </label>
        <p className={styles.muted}>
          {reason.length} of {AGREEMENT_DECISION_REASON_MAX} characters
          required. This reason will be visible to the client.
        </p>
        <label className={styles.confirmation}>
          <input
            type="checkbox"
            checked={confirmed}
            onChange={(event) => setConfirmed(event.target.checked)}
            disabled={disabled}
            required
          />
          <span>
            I confirm that I want to withdraw agreement version {version} and
            that the client will see the reason above.
          </span>
        </label>
        <div className={styles.decisionActions}>
          <button
            className={workspace.button}
            disabled={disabled || !confirmed || reason.trim().length === 0}
          >
            {busy
              ? "Withdrawing agreement..."
              : finished
                ? "Agreement version withdrawn"
                : "Withdraw agreement version"}
          </button>
        </div>
        {message && (
          <p
            role={failed ? "alert" : "status"}
            className={failed ? workspace.errorText : workspace.status}
          >
            {message}
          </p>
        )}
      </form>
    </section>
  );
}
