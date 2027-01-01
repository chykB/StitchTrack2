"use client";

import { useRef, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { useHydrated } from "@/lib/use-hydrated";
import { AGREEMENT_CHANGE_TEXT_MAX } from "@/modules/agreement/types";
import type { AgreementDraftReadiness } from "@/modules/agreement/types";
import type { AgreementAmendmentBlock } from "@/modules/agreement/amendment-ui";
import {
  amendmentSubmissionPayload,
  changedAgreementTerms,
  validateAmendmentReason,
} from "@/modules/agreement/amendment-ui";
import { apiErrorMessage } from "@/modules/agreement/decision-ui";
import {
  AGREEMENT_REQUIREMENT_COPY,
  AGREEMENT_REQUIREMENT_ORDER,
  agreementRequirementStatusLabel,
} from "@/modules/agreement/readiness-ui";
import type {
  AgreementChangeRequestProfile,
  AgreementVersionProfile,
} from "@/modules/agreement/types";
import type { ClothingItemDetailProfile } from "@/modules/order/types";
import { formatOrderTimestamp } from "@/modules/order/format";
import workspace from "@/components/business/workspace.module.css";
import styles from "./order.module.css";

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

function confirmedAmendment(payload: unknown): boolean {
  if (!payload || typeof payload !== "object") return false;
  const record = payload as { agreement?: unknown; amendment?: unknown };
  const agreement =
    record.agreement && typeof record.agreement === "object"
      ? (record.agreement as { id?: unknown })
      : null;
  const amendment =
    record.amendment && typeof record.amendment === "object"
      ? (record.amendment as {
          agreementVersionId?: unknown;
          version?: unknown;
        })
      : null;
  return Boolean(
    agreement &&
      typeof agreement.id === "string" &&
      amendment &&
      amendment.agreementVersionId === agreement.id &&
      typeof amendment.version === "number",
  );
}

// Tailor amendment proposal for an item with an effective approved agreement.
// The form consumes the current editable draft, pictures and readiness result,
// requires a visible reason, optionally links an eligible open client request,
// and remains inert until hydration with explicit POST semantics.
export function AgreementAmendment({
  orderId,
  itemId,
  draft,
  readiness,
  effective,
  eligibleChangeRequests,
  initialSelectedRequestId,
  block,
  timeZone,
}: {
  orderId: string;
  itemId: string;
  draft: ClothingItemDetailProfile;
  readiness: AgreementDraftReadiness;
  effective: AgreementVersionProfile | null;
  eligibleChangeRequests: AgreementChangeRequestProfile[];
  initialSelectedRequestId?: string | null;
  block: AgreementAmendmentBlock;
  timeZone: string;
}) {
  const router = useRouter();
  const ready = useHydrated();
  const submitting = useRef(false);
  const idempotencyKey = useRef<{ signature: string; key: string } | null>(null);
  const [reason, setReason] = useState("");
  const incomingSelection = initialSelectedRequestId ?? "";
  const [selection, setSelection] = useState({
    incoming: incomingSelection,
    requestId: incomingSelection,
  });
  if (selection.incoming !== incomingSelection) {
    setSelection({ incoming: incomingSelection, requestId: incomingSelection });
  }
  const selectedRequestId = selection.requestId;
  const [busy, setBusy] = useState(false);
  const [finished, setFinished] = useState(false);
  const [failed, setFailed] = useState(false);
  const [message, setMessage] = useState("");

  const effectiveBlock = finished ? "pending" : block;
  const eligibleIds = new Set(eligibleChangeRequests.map((request) => request.id));
  const linkedRequestId =
    selectedRequestId && eligibleIds.has(selectedRequestId)
      ? selectedRequestId
      : null;
  const selectedRequest = linkedRequestId
    ? eligibleChangeRequests.find((request) => request.id === linkedRequestId) ?? null
    : null;
  const changedTerms =
    effective === null
      ? []
      : changedAgreementTerms(
          draft,
          readiness.effectivePictureChanges ?? { fabric: true, style: true },
          effective,
        );
  const readinessReady =
    readiness.ready &&
    readiness.fabricAssetId !== null &&
    readiness.styleAssetId !== null;
  const canSubmit =
    effective !== null &&
    effectiveBlock === null &&
    readinessReady &&
    changedTerms.length > 0;
  const disabled = !ready || busy || effectiveBlock !== null;
  const signature = [
    effective?.id ?? "no-effective",
    readiness.revision,
    readiness.fabricAssetId ?? "no-fabric",
    readiness.styleAssetId ?? "no-style",
    reason.trim(),
    linkedRequestId ?? "no-request",
    changedTerms.join(","),
  ].join("|");
  // The confirmation belongs only to the exact reviewed proposal. A changed
  // draft, picture, effective version, reason or request link resets it; a
  // retained retry key is ignored unless its signature still matches.
  const [review, setReview] = useState({ signature, confirmed: false });
  if (review.signature !== signature) {
    setReview({ signature, confirmed: false });
  }
  const confirmed = review.signature === signature && review.confirmed;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!ready || busy || submitting.current || effectiveBlock !== null) return;
    if (effective === null) {
      setFailed(true);
      setMessage("An effective approved agreement is required before proposing an amendment.");
      return;
    }
    const reasonError = validateAmendmentReason(reason);
    if (reasonError) {
      setFailed(true);
      setMessage(reasonError);
      return;
    }
    if (!readinessReady) {
      setFailed(true);
      setMessage(
        "Complete the required draft terms and add both current pictures before proposing an amendment.",
      );
      return;
    }
    if (changedTerms.length === 0) {
      setFailed(true);
      setMessage(
        "The proposed amendment does not change any agreement terms. Edit the draft or replace a picture first.",
      );
      return;
    }
    if (!confirmed) {
      setFailed(true);
      setMessage(
        "Confirm that you reviewed the current draft terms and both pictures before proposing an amendment.",
      );
      return;
    }

    const retained =
      idempotencyKey.current?.signature === signature
        ? idempotencyKey.current.key
        : null;
    const submissionKey = retained ?? newIdempotencyKey();
    idempotencyKey.current = { signature, key: submissionKey };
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
            "/amendments",
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(
              amendmentSubmissionPayload({
                expectedRevision: readiness.revision,
                expectedFabricAssetId: readiness.fabricAssetId!,
                expectedStyleAssetId: readiness.styleAssetId!,
                expectedEffectiveAgreementVersionId: effective.id,
                reason,
                changeRequestId: linkedRequestId,
                idempotencyKey: submissionKey,
              }),
            ),
          },
        );
      } catch {
        setFailed(true);
        setMessage(
          "The connection was interrupted, so we could not confirm whether the amendment was submitted. Retry safely: the same request will not create a duplicate.",
        );
        return;
      }

      let payload: unknown = null;
      try {
        payload = await response.json();
      } catch {
        payload = null;
      }

      if (response.status === 401) {
        router.push("/auth/login");
        router.refresh();
        return;
      }
      if (response.status === 403) {
        idempotencyKey.current = null;
        setFailed(true);
        setMessage(
          apiErrorMessage(
            payload,
            "This amendment is not permitted. Verify your email and try again.",
          ),
        );
        return;
      }
      if (response.status === 404) {
        idempotencyKey.current = null;
        setFailed(true);
        setMessage(
          apiErrorMessage(
            payload,
            "This clothing item, effective agreement or linked change request is no longer available. Reloading the latest state.",
          ),
        );
        setReview({ signature, confirmed: false });
        router.refresh();
        return;
      }
      if (response.status === 409) {
        idempotencyKey.current = null;
        setReview({ signature, confirmed: false });
        setFailed(true);
        setMessage(
          apiErrorMessage(
            payload,
            "This clothing item, its pictures or the effective agreement changed while you were preparing the amendment. Review the refreshed draft before proposing it again.",
          ),
        );
        router.refresh();
        return;
      }
      if (response.status === 400) {
        idempotencyKey.current = null;
        setFailed(true);
        setMessage(
          apiErrorMessage(payload, "Check the amendment reason and linked request and try again."),
        );
        return;
      }
      if (response.status >= 500) {
        setFailed(true);
        setMessage(
          "We could not confirm whether the amendment was submitted. Retry safely: the same request will not create a duplicate.",
        );
        return;
      }
      if (!response.ok) {
        idempotencyKey.current = null;
        setFailed(true);
        setMessage(
          apiErrorMessage(
            payload,
            "The amendment could not be submitted. Please try again.",
          ),
        );
        return;
      }
      if (!confirmedAmendment(payload)) {
        setFailed(true);
        setMessage(
          "We could not confirm whether the amendment was submitted. Retry safely: the same request will not create a duplicate.",
        );
        return;
      }

      idempotencyKey.current = null;
      setFinished(true);
      setReview({ signature, confirmed: false });
      setFailed(false);
      setMessage(
        "Amendment submitted for client decision. The current effective agreement remains in force until the client approves the replacement.",
      );
      router.refresh();
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  if (effective === null) {
    return (
      <div className={styles.agreementSubmission}>
        <p className={workspace.muted}>
          An amendment can be proposed after the client approves an initial agreement version.
          Use the initial submission flow above while no effective agreement exists.
        </p>
      </div>
    );
  }

  return (
    <div className={styles.agreementSubmission}>
      <section aria-labelledby="amendment-basis-heading">
        <h3 id="amendment-basis-heading">Effective agreement and editable draft</h3>
        <p className={workspace.muted}>
          Effective agreement version {effective.version} remains in force until the client
          approves a replacement. This proposal uses the current editable draft values and both
          current pictures. Submitting does not change the effective agreement.
        </p>
        <dl className={workspace.details}>
          <dt>Currently effective agreement</dt>
          <dd>Version {effective.version} (approved by the client and in force)</dd>
          <dt>Editable draft to propose</dt>
          <dd>
            {readinessReady
              ? "All required draft terms and both current pictures are ready."
              : "Some required draft terms or pictures still need attention."}
          </dd>
        </dl>
        <h4>Draft checklist for this amendment</h4>
        <ul
          className={styles.requirementList}
          aria-label="Amendment draft readiness requirements"
        >
          {AGREEMENT_REQUIREMENT_ORDER.map((requirement) => {
            const status = readiness.requirements[requirement];
            const copy = AGREEMENT_REQUIREMENT_COPY[requirement];
            return (
              <li key={requirement} className={styles.requirementItem}>
                <span className={styles.requirementName}>{copy.label}:</span>{" "}
                <span
                  className={
                    status === "SATISFIED"
                      ? styles.requirementReady
                      : styles.requirementMissing
                  }
                >
                  {agreementRequirementStatusLabel(status)}
                </span>
                {status !== "SATISFIED" && (
                  <span className={workspace.muted}> {copy.help}</span>
                )}
              </li>
            );
          })}
        </ul>
        <h4>Changes from effective agreement version {effective.version}</h4>
        {changedTerms.length > 0 ? (
          <ul
            className={styles.requirementList}
            aria-label="Terms changed by this amendment"
          >
            {changedTerms.map((term) => (
              <li key={term} className={styles.requirementItem}>
                {term}
              </li>
            ))}
          </ul>
        ) : (
          <p className={workspace.status} role="note">
            No agreement terms have changed compared with effective agreement version{" "}
            {effective.version}. Update the draft terms or replace a picture first. An amendment
            must change at least one term.
          </p>
        )}
        <p className={workspace.muted}>
          Need different changes?{" "}
          <a href="#edit-item-heading">Edit draft terms or replace pictures</a>, save your
          changes, then return here to review and submit.
        </p>
      </section>

      {effectiveBlock === "pending" && (
        <p className={workspace.status} role="note">
          This clothing item already has a submitted agreement version awaiting a decision.
          Another amendment cannot be proposed until that version is decided or withdrawn.
        </p>
      )}

      <section aria-labelledby="amendment-form-heading">
        <h3 id="amendment-form-heading">Review and submit the amendment</h3>
        <p className={workspace.muted}>
          Add a short reason for the client. The reason is required, visible to the client, and
          limited to {AGREEMENT_CHANGE_TEXT_MAX} characters. You can link one open client change
          request or leave this blank to initiate an amendment without a linked request.
        </p>

        <form
          method="post"
          className={workspace.form}
          aria-label="Submit agreement amendment"
          aria-busy={!ready || busy}
          onSubmit={submit}
        >
          <label className={workspace.field}>
            Amendment reason
            <textarea
              name="reason"
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              maxLength={AGREEMENT_CHANGE_TEXT_MAX}
              disabled={disabled}
              required
              rows={4}
            />
          </label>
          <p className={workspace.muted}>
            {reason.length} of {AGREEMENT_CHANGE_TEXT_MAX} characters required.
            This reason will be visible to the client.
          </p>

          <label className={workspace.field}>
            Linked client change request (optional)
            <select
              name="changeRequestId"
              className={styles.select}
              value={linkedRequestId ?? ""}
              onChange={(event) =>
                setSelection({
                  incoming: incomingSelection,
                  requestId: event.target.value,
                })
              }
              disabled={disabled}
            >
              <option value="">No linked change request</option>
              {eligibleChangeRequests.map((request) => (
                <option key={request.id} value={request.id}>
                  {request.message}
                </option>
              ))}
            </select>
          </label>
          <p className={workspace.muted}>
            {selectedRequest
              ? "A client change request is selected. It stays selected when you save draft changes or replace pictures. Choose \"No linked change request\" to propose a tailor-initiated amendment."
              : eligibleChangeRequests.length > 0
                ? eligibleChangeRequests.length +
                  " open client change request" +
                  (eligibleChangeRequests.length === 1 ? " is" : "s are") +
                  " available to link. If the client rejects an amendment, the request stays open so you can try again."
                : "No open client change request is available to link. You can still propose an amendment without one."}
          </p>

          <label className={styles.confirmation}>
            <input
              type="checkbox"
              checked={confirmed}
              onChange={(event) =>
                setReview({
                  signature,
                  confirmed: event.target.checked,
                })
              }
              disabled={disabled || !canSubmit}
              required
            />
            <span>
              I reviewed the current draft terms, selected measurement values and both current
              pictures. I understand that submitting sends a new agreement version to the client
              for approval while effective version {effective.version} remains in force until it
              is approved.
            </span>
          </label>

          <button
            className={workspace.button}
            disabled={disabled || !canSubmit || !confirmed}
          >
            {busy
              ? "Submitting amendment..."
              : finished
                ? "Amendment submitted"
                : effectiveBlock === "pending"
                  ? "Amendment pending client decision"
                  : "Submit amendment for client review"}
          </button>

          {message && (
            <p
              role={failed ? "alert" : "status"}
              className={failed ? workspace.errorText : workspace.status}
            >
              {message}
            </p>
          )}
          <p className={workspace.muted}>
            Submitting creates a new agreement version for the client to review. The currently
            effective agreement remains in force until the client approves it. Last draft update{" "}
            {formatOrderTimestamp(draft.updatedAt, timeZone)}.
          </p>
        </form>
      </section>
    </div>
  );
}
