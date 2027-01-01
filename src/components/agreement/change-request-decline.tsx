"use client";

import { useRef, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { useHydrated } from "@/lib/use-hydrated";
import { AGREEMENT_CHANGE_TEXT_MAX } from "@/modules/agreement/types";
import { apiErrorMessage } from "@/modules/agreement/decision-ui";
import {
  changeRequestDeclinePayload,
  validateChangeRequestDeclineReason,
} from "@/modules/agreement/amendment-ui";
import workspace from "@/components/business/workspace.module.css";
import styles from "./agreement.module.css";

function confirmedChangeRequest(payload: unknown, requestId: string): boolean {
  const request =
    payload && typeof payload === "object"
      ? (payload as { changeRequest?: unknown }).changeRequest
      : null;
  return Boolean(
    request &&
      typeof request === "object" &&
      (request as { id?: unknown }).id === requestId,
  );
}

// Tailor decline for one eligible open change request. The optional nonblank
// reason is visible to the client. The form stays inert until hydration and
// uses explicit POST semantics.
export function ChangeRequestDecline({
  orderId,
  itemId,
  requestId,
  headingLevel = "h4",
}: {
  orderId: string;
  itemId: string;
  requestId: string;
  headingLevel?: "h3" | "h4";
}) {
  const router = useRouter();
  const ready = useHydrated();
  const submitting = useRef(false);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [finished, setFinished] = useState(false);
  const [failed, setFailed] = useState(false);
  const [message, setMessage] = useState("");
  const Heading = headingLevel;
  const headingId = "decline-change-request-heading-" + requestId;
  const disabled = !ready || busy || finished;

  async function decline(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!ready || busy || finished || submitting.current) return;
    const reasonError = validateChangeRequestDeclineReason(reason);
    if (reasonError) {
      setFailed(true);
      setMessage(reasonError);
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
            "/change-requests/" +
            encodeURIComponent(requestId) +
            "/decline",
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(changeRequestDeclinePayload(reason)),
          },
        );
      } catch {
        setFailed(true);
        setMessage(
          "The connection was interrupted, so we could not confirm whether the change request was declined. Retry safely: the same decline will not create a duplicate resolution.",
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
            "This decline is not permitted. Verify your email and try again.",
          ),
        );
        return;
      }
      if (response.status === 404) {
        setFailed(true);
        setMessage(
          apiErrorMessage(
            body,
            "This clothing item or change request is no longer available.",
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
            "This change request has already been resolved or has a pending or approved amendment. Reloading the latest status.",
          ),
        );
        router.refresh();
        return;
      }
      if (response.status === 400) {
        setFailed(true);
        setMessage(
          apiErrorMessage(body, "Check the decline reason and try again."),
        );
        return;
      }
      if (response.status >= 500) {
        setFailed(true);
        setMessage(
          "We could not confirm whether the change request was declined. Retry safely: the same decline will not create a duplicate resolution.",
        );
        return;
      }
      if (!response.ok) {
        setFailed(true);
        setMessage(
          apiErrorMessage(
            body,
            "The change request could not be declined. Please try again.",
          ),
        );
        return;
      }
      if (!confirmedChangeRequest(body, requestId)) {
        setFailed(true);
        setMessage(
          "We could not confirm whether the change request was declined. Retry safely: the same decline will not create a duplicate resolution.",
        );
        return;
      }

      setFinished(true);
      setFailed(false);
      setMessage(
        "Change request declined. Loading the refreshed agreement status...",
      );
      router.refresh();
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  return (
    <section className={styles.inlineAction} aria-labelledby={headingId}>
      <Heading id={headingId}>Decline this change request</Heading>
      <p className={styles.muted}>
        Declining closes the request. The optional reason is visible to the
        client. Rejected or withdrawn amendment attempts do not close a request
        unless it is declined directly.
      </p>
      <form
        method="post"
        className={styles.decisionForm}
        aria-label="Decline change request"
        aria-busy={!ready || busy}
        onSubmit={decline}
      >
        <label className={workspace.field}>
          Decline reason (optional)
          <textarea
            name="reason"
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            maxLength={AGREEMENT_CHANGE_TEXT_MAX}
            disabled={disabled}
            rows={3}
          />
        </label>
        <p className={styles.muted}>
          {reason.length} of {AGREEMENT_CHANGE_TEXT_MAX} characters. Leave blank
          to decline without a reason.
        </p>
        <div className={styles.decisionActions}>
          <button className={workspace.button} disabled={disabled}>
            {busy
              ? "Declining change request..."
              : finished
                ? "Change request declined"
                : "Decline change request"}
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
