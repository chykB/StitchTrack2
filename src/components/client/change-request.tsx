"use client";

import { useRef, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { useHydrated } from "@/lib/use-hydrated";
import { AGREEMENT_CHANGE_TEXT_MAX } from "@/modules/agreement/types";
import { apiErrorMessage } from "@/modules/agreement/decision-ui";
import {
  changeRequestCreatePayload,
  changeRequestWithdrawalPayload,
  validateChangeRequestMessage,
} from "@/modules/agreement/amendment-ui";
import styles from "./client.module.css";

function newIdempotencyKey() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return (
    Date.now().toString(36) +
    "-" +
    Math.random().toString(36).slice(2) +
    Math.random().toString(36).slice(2)
  );
}

function confirmedChangeRequest(
  payload: unknown,
  expected: { id?: string; itemId?: string; message?: string },
): boolean {
  const request =
    payload && typeof payload === "object"
      ? (payload as { changeRequest?: unknown }).changeRequest
      : null;
  if (!request || typeof request !== "object") return false;
  const record = request as {
    id?: unknown;
    clothingItemId?: unknown;
    message?: unknown;
  };
  if (typeof record.id !== "string") return false;
  if (expected.id !== undefined && record.id !== expected.id) return false;
  if (expected.itemId !== undefined && record.clothingItemId !== expected.itemId) {
    return false;
  }
  if (expected.message !== undefined && record.message !== expected.message) {
    return false;
  }
  return true;
}

// Client change request creation against the item's current effective approved
// agreement. The form stays inert until hydration, submits an explicit POST,
// and retains one idempotency key only for the exact pending message.
export function ClientChangeRequestForm({
  relationshipId,
  orderId,
  itemId,
  effectiveVersionId,
  effectiveVersionNumber,
  headingLevel = "h3",
}: {
  relationshipId: string;
  orderId: string;
  itemId: string;
  effectiveVersionId: string;
  effectiveVersionNumber: number;
  headingLevel?: "h3" | "h4";
}) {
  const router = useRouter();
  const ready = useHydrated();
  const submitting = useRef(false);
  const requestKey = useRef<{ signature: string; key: string } | null>(null);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [feedback, setFeedback] = useState("");
  const Heading = headingLevel;
  const headingId = "client-change-request-heading-" + effectiveVersionId;
  const trimmed = message.trim();
  const signature = [effectiveVersionId, itemId, trimmed].join(":");
  const disabled = !ready || busy;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!ready || busy || submitting.current) return;
    const messageError = validateChangeRequestMessage(message);
    if (messageError) {
      setFailed(true);
      setFeedback(messageError);
      return;
    }

    const retained =
      requestKey.current?.signature === signature ? requestKey.current.key : null;
    const idempotencyKey = retained ?? newIdempotencyKey();
    requestKey.current = { signature, key: idempotencyKey };
    submitting.current = true;
    setBusy(true);
    setFailed(false);
    setFeedback("");

    try {
      let response: Response;
      try {
        response = await fetch(
          "/api/client/relationships/" +
            encodeURIComponent(relationshipId) +
            "/change-requests",
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              orderId,
              itemId,
              ...changeRequestCreatePayload(message, idempotencyKey),
            }),
          },
        );
      } catch {
        setFailed(true);
        setFeedback(
          "The connection was interrupted, so we could not confirm whether your change request was submitted. Retry safely: the same request will not create a duplicate.",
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
        window.location.replace("/client/login");
        return;
      }
      if (response.status === 403) {
        requestKey.current = null;
        setFailed(true);
        setFeedback(
          apiErrorMessage(
            body,
            "This change request is not permitted. Reload the page to check your current client access.",
          ),
        );
        router.refresh();
        return;
      }
      if (response.status === 404) {
        requestKey.current = null;
        setFailed(true);
        setFeedback(
          apiErrorMessage(
            body,
            "This agreement is no longer available. Reload the page to see the current state.",
          ),
        );
        router.refresh();
        return;
      }
      if (response.status === 409) {
        requestKey.current = null;
        setFailed(true);
        setFeedback(
          apiErrorMessage(
            body,
            "The effective agreement or change request state changed. Reloading the latest status.",
          ),
        );
        router.refresh();
        return;
      }
      if (response.status === 400) {
        requestKey.current = null;
        setFailed(true);
        setFeedback(
          apiErrorMessage(
            body,
            "Check the change request message and try again.",
          ),
        );
        return;
      }
      if (response.status >= 500) {
        setFailed(true);
        setFeedback(
          "We could not confirm whether your change request was submitted. Retry safely: the same request will not create a duplicate.",
        );
        return;
      }
      if (!response.ok) {
        requestKey.current = null;
        setFailed(true);
        setFeedback(
          apiErrorMessage(
            body,
            "Your change request could not be submitted. Please try again.",
          ),
        );
        return;
      }
      if (
        !confirmedChangeRequest(body, {
          itemId,
          message: trimmed,
        })
      ) {
        setFailed(true);
        setFeedback(
          "We could not confirm whether your change request was submitted. Retry safely: the same request will not create a duplicate.",
        );
        return;
      }

      requestKey.current = null;
      setMessage("");
      setFailed(false);
      setFeedback(
        "Change request submitted against effective agreement version " +
          effectiveVersionNumber +
          ". Loading the refreshed agreement status...",
      );
      router.refresh();
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  return (
    <section className={styles.decisionPanel} aria-labelledby={headingId}>
      <Heading id={headingId}>Request changes to this agreement</Heading>
      <p className={styles.muted}>
        Your request is recorded against effective agreement version{" "}
        {effectiveVersionNumber}. The business will see your message and can
        propose an amendment. The current effective agreement remains in force
        until a replacement version is approved.
      </p>
      <form
        method="post"
        className={styles.decisionForm}
        aria-label={
          "Request changes to effective agreement version " +
          effectiveVersionNumber
        }
        aria-busy={!ready || busy}
        onSubmit={submit}
      >
        <label className={styles.field}>
          Change request message
          <textarea
            name="message"
            value={message}
            onChange={(event) => setMessage(event.target.value)}
            maxLength={AGREEMENT_CHANGE_TEXT_MAX}
            disabled={disabled}
            required
            rows={4}
          />
        </label>
        <p className={styles.muted}>
          {message.length} of {AGREEMENT_CHANGE_TEXT_MAX} characters required.
          This message will be visible to the business.
        </p>
        <div className={styles.actions}>
          <button
            className={styles.button}
            disabled={disabled || trimmed.length === 0}
          >
            {busy ? "Submitting change request..." : "Submit change request"}
          </button>
        </div>
        {feedback && (
          <p
            role={failed ? "alert" : "status"}
            className={styles.status + (failed ? " " + styles.error : "")}
          >
            {feedback}
          </p>
        )}
      </form>
    </section>
  );
}

// Client withdrawal for one open change request with no pending or approved
// linked amendment. Withdrawal records no reason and is confirmed explicitly.
export function ClientChangeRequestWithdrawal({
  relationshipId,
  requestId,
  headingLevel = "h4",
}: {
  relationshipId: string;
  requestId: string;
  headingLevel?: "h3" | "h4";
}) {
  const router = useRouter();
  const ready = useHydrated();
  const submitting = useRef(false);
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [finished, setFinished] = useState(false);
  const [failed, setFailed] = useState(false);
  const [message, setMessage] = useState("");
  const Heading = headingLevel;
  const headingId = "client-change-request-withdraw-heading-" + requestId;
  const disabled = !ready || busy || finished;

  async function withdraw(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!ready || busy || finished || submitting.current) return;
    if (!confirmed) {
      setFailed(true);
      setMessage("Confirm that you want to withdraw this change request.");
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
          "/api/client/relationships/" +
            encodeURIComponent(relationshipId) +
            "/change-requests/" +
            encodeURIComponent(requestId) +
            "/withdraw",
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(changeRequestWithdrawalPayload()),
          },
        );
      } catch {
        setFailed(true);
        setMessage(
          "The connection was interrupted, so we could not confirm whether the change request was withdrawn. Retry safely: the same withdrawal request will not create a duplicate resolution.",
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
        window.location.replace("/client/login");
        return;
      }
      if (response.status === 403) {
        setFailed(true);
        setMessage(
          apiErrorMessage(
            body,
            "This withdrawal is not permitted. Reload the page to check your current client access.",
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
            "This change request is no longer available. Reload the page to see the current state.",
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
            "This change request has already been resolved or now has a linked amendment. Reloading the latest status.",
          ),
        );
        setConfirmed(false);
        router.refresh();
        return;
      }
      if (response.status === 400) {
        setFailed(true);
        setMessage(
          apiErrorMessage(body, "Check the withdrawal request and try again."),
        );
        return;
      }
      if (response.status >= 500) {
        setFailed(true);
        setMessage(
          "We could not confirm whether the change request was withdrawn. Retry safely: the same withdrawal request will not create a duplicate resolution.",
        );
        return;
      }
      if (!response.ok) {
        setFailed(true);
        setMessage(
          apiErrorMessage(
            body,
            "The change request could not be withdrawn. Please try again.",
          ),
        );
        return;
      }
      if (!confirmedChangeRequest(body, { id: requestId })) {
        setFailed(true);
        setMessage(
          "We could not confirm whether the change request was withdrawn. Retry safely: the same withdrawal request will not create a duplicate resolution.",
        );
        return;
      }

      setFinished(true);
      setFailed(false);
      setMessage(
        "Change request withdrawn. Loading the refreshed agreement status...",
      );
      router.refresh();
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  return (
    <div className={styles.inlineAction}>
      <Heading id={headingId}>Withdraw this change request</Heading>
      <form
        method="post"
        className={styles.inlineActionForm}
        aria-label="Withdraw change request"
        aria-busy={!ready || busy}
        onSubmit={withdraw}
      >
        <label className={styles.checkbox}>
          <input
            type="checkbox"
            checked={confirmed}
            onChange={(event) => setConfirmed(event.target.checked)}
            disabled={disabled}
            required
          />
          <span>
            I confirm that I want to withdraw this open change request. It will
            remain in the history as withdrawn.
          </span>
        </label>
        <div className={styles.actions}>
          <button
            className={styles.secondaryButton}
            disabled={disabled || !confirmed}
          >
            {busy
              ? "Withdrawing change request..."
              : finished
                ? "Change request withdrawn"
                : "Withdraw change request"}
          </button>
        </div>
        {message && (
          <p
            role={failed ? "alert" : "status"}
            className={styles.status + (failed ? " " + styles.error : "")}
          >
            {message}
          </p>
        )}
      </form>
    </div>
  );
}
