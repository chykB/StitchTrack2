"use client";

import { useRef, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { useHydrated } from "@/lib/use-hydrated";
import type {
  AgreementDraftReadiness,
  AgreementRequirement,
  AgreementRequirementStatus,
} from "@/modules/agreement/types";
import type { AgreementSubmissionBlock } from "@/modules/agreement/decision-ui";
import type { ImageAssetProfile } from "@/modules/image/types";
import type { ClothingItemDetailProfile } from "@/modules/order/types";
import { formatNaira } from "@/modules/order/format";
import { formatMeasurementDate } from "@/modules/measurement/format";
import { MEASUREMENT_UNIT_LABELS } from "@/modules/measurement/validation";
import workspace from "@/components/business/workspace.module.css";
import styles from "./order.module.css";

const REQUIREMENT_ORDER: AgreementRequirement[] = [
  "description",
  "measurementVersion",
  "fabricImage",
  "styleImage",
  "price",
  "deliveryDate",
];

const REQUIREMENT_COPY: Record<
  AgreementRequirement,
  { label: string; help: string }
> = {
  description: {
    label: "Description",
    help: "Enter a valid clothing item description.",
  },
  measurementVersion: {
    label: "Measurement version",
    help: "Select a saved customer measurement version with at least one entry.",
  },
  fabricImage: {
    label: "Fabric picture",
    help: "Upload the required fabric picture and wait for it to be confirmed.",
  },
  styleImage: {
    label: "Style picture",
    help: "Upload the required style picture and wait for it to be confirmed.",
  },
  price: {
    label: "Proposed price",
    help: "Enter a valid positive proposed price with up to two decimal places.",
  },
  deliveryDate: {
    label: "Proposed delivery date",
    help: "Enter a valid calendar delivery date.",
  },
};

function statusLabel(status: AgreementRequirementStatus) {
  if (status === "SATISFIED") return "Ready";
  if (status === "MISSING") return "Missing";
  return "Invalid";
}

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

function apiErrorMessage(payload: unknown, fallback: string) {
  return payload &&
    typeof payload === "object" &&
    typeof (payload as { error?: unknown }).error === "string"
    ? (payload as { error: string }).error
    : fallback;
}

function detailSignature(
  item: ClothingItemDetailProfile,
  readiness: AgreementDraftReadiness,
) {
  return [
    item.revision,
    item.updatedAt,
    readiness.revision,
    readiness.fabricAssetId ?? "no-fabric",
    readiness.styleAssetId ?? "no-style",
    readiness.ready ? "ready" : "not-ready",
  ].join(":");
}

export function AgreementSubmission({
  orderId,
  itemId,
  readiness,
  item,
  images,
  timeZone,
  submissionBlock,
}: {
  orderId: string;
  itemId: string;
  readiness: AgreementDraftReadiness;
  item: ClothingItemDetailProfile;
  images: ImageAssetProfile[];
  timeZone: string;
  submissionBlock: AgreementSubmissionBlock;
}) {
  const router = useRouter();
  const ready = useHydrated();
  const submitting = useRef(false);
  // The review signature changes whenever the server draft, its pictures or
  // its submission state changes. The confirmation and any retained retry key
  // belong to that exact reviewed snapshot only, so stale confirmation and
  // idempotency values can never be reused after a draft or picture change.
  const reviewSignature = [
    detailSignature(item, readiness),
    submissionBlock ?? "open",
  ].join(":");
  // Kept only for the exact pending request. It survives uncertain network or
  // server failures so a retry can return the original committed version
  // instead of creating a duplicate, and is cleared only after a definitive
  // outcome or when the reviewed snapshot changes.
  const idempotencyKey = useRef<{ signature: string; key: string } | null>(null);
  const [review, setReview] = useState({ signature: reviewSignature, confirmed: false });
  if (review.signature !== reviewSignature) {
    setReview({ signature: reviewSignature, confirmed: false });
  }
  const confirmed = review.signature === reviewSignature && review.confirmed;
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [message, setMessage] = useState("");
  const [submittedHere, setSubmittedHere] = useState(false);

  const effectiveBlock = submittedHere ? "pending" : submissionBlock;
  const blocked = effectiveBlock !== null;
  const missing = REQUIREMENT_ORDER.filter(
    (requirement) => readiness.requirements[requirement] !== "SATISFIED",
  );
  const unit = item.measurementVersion
    ? MEASUREMENT_UNIT_LABELS[item.measurementVersion.unit]
    : null;
  const currentImages = {
    FABRIC: images.find((image) => image.kind === "FABRIC"),
    STYLE: images.find((image) => image.kind === "STYLE"),
  };
  const currentImageBaseUrl =
    "/api/orders/" +
    encodeURIComponent(orderId) +
    "/items/" +
    encodeURIComponent(itemId) +
    "/images";

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!ready || submitting.current || blocked) return;
    if (!confirmed) {
      setFailed(true);
      setMessage("Confirm that you reviewed the draft terms before submitting the agreement.");
      return;
    }
    if (!readiness.fabricAssetId || !readiness.styleAssetId) {
      setFailed(true);
      setMessage("Both current pictures are required. Reload the clothing item and try again.");
      return;
    }

    const retained =
      idempotencyKey.current?.signature === reviewSignature
        ? idempotencyKey.current.key
        : null;
    const submissionKey = retained ?? newIdempotencyKey();
    idempotencyKey.current = { signature: reviewSignature, key: submissionKey };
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
            "/agreements",
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              expectedRevision: readiness.revision,
              expectedFabricAssetId: readiness.fabricAssetId,
              expectedStyleAssetId: readiness.styleAssetId,
              idempotencyKey: submissionKey,
            }),
          },
        );
      } catch {
        // The outcome is uncertain. Keep the submission key so an explicit
        // retry of the same request is idempotent server-side.
        setFailed(true);
        setMessage(
          "The connection was interrupted, so we could not confirm whether the agreement was submitted. Retry safely: the same request will not create a duplicate.",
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
            "This request is not permitted. Verify your email and try again.",
          ),
        );
        return;
      }
      if (response.status === 404) {
        idempotencyKey.current = null;
        setFailed(true);
        setMessage(apiErrorMessage(payload, "This order or clothing item is no longer available."));
        return;
      }
      if (response.status === 409) {
        idempotencyKey.current = null;
        setReview({ signature: reviewSignature, confirmed: false });
        setFailed(true);
        setMessage(
          apiErrorMessage(
            payload,
            "This clothing item or its pictures changed while you were preparing the agreement. Review the refreshed draft before submitting again.",
          ),
        );
        // Reload the server draft and pictures. The incoming review signature
        // clears the old confirmation and stale idempotency key while this
        // explanation stays visible until the retry outcome is known.
        router.refresh();
        return;
      }
      if (response.status === 400) {
        idempotencyKey.current = null;
        setFailed(true);
        setMessage(apiErrorMessage(payload, "Check the agreement details and try again."));
        return;
      }
      if (response.status >= 500) {
        // A server failure may have happened after the commit. Preserve the
        // key so retrying the same request is safe and idempotent.
        setFailed(true);
        setMessage(
          "We could not confirm whether the agreement was submitted. Retry safely: the same request will not create a duplicate.",
        );
        return;
      }
      if (!response.ok) {
        idempotencyKey.current = null;
        setFailed(true);
        setMessage(apiErrorMessage(payload, "The agreement could not be submitted. Please try again."));
        return;
      }

      const agreement =
        payload && typeof payload === "object"
          ? (payload as { agreement?: unknown }).agreement
          : null;
      if (
        !agreement ||
        typeof agreement !== "object" ||
        typeof (agreement as { id?: unknown }).id !== "string"
      ) {
        // The request reached the API but no confirmed version was returned.
        // Keep the key and let the user retry to confirm safely.
        setFailed(true);
        setMessage(
          "We could not confirm whether the agreement was submitted. Retry safely: the same request will not create a duplicate.",
        );
        return;
      }

      idempotencyKey.current = null;
      setSubmittedHere(true);
      setFailed(false);
      setMessage("Agreement version submitted. Loading the immutable submitted record...");
      router.refresh();
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  return (
    <div className={styles.agreementSubmission}>
      <section aria-labelledby="agreement-readiness-heading">
        <h3 id="agreement-readiness-heading">Draft readiness</h3>
        <p
          role="status"
          className={readiness.ready ? workspace.status : workspace.errorText}
        >
          {effectiveBlock === "approved"
            ? "This clothing item has an approved agreement and cannot be resubmitted until amendments are available."
            : effectiveBlock === "pending"
              ? "This clothing item already has a submitted agreement version awaiting a decision and cannot be submitted again."
              : readiness.ready
                ? "This draft is ready to submit for client review."
                : "This draft is not ready to submit. Resolve the missing or invalid requirements below."}
        </p>
        {effectiveBlock === "approved" && (
          <p className={workspace.status} role="note">
            Approved terms are locked. Further revisions to an approved agreement require an
            amendment, which is not available yet. You can still edit draft values, but those
            edits remain separate draft data and cannot be resubmitted after approval.
          </p>
        )}
        <p className={workspace.muted}>
          Advisory check for draft revision {readiness.revision}. The server revalidates every
          requirement and both current pictures again when you submit.
        </p>
        <ul className={styles.requirementList} aria-label="Agreement readiness requirements">
          {REQUIREMENT_ORDER.map((requirement) => {
            const status = readiness.requirements[requirement];
            const copy = REQUIREMENT_COPY[requirement];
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
                  {statusLabel(status)}
                </span>
                {status !== "SATISFIED" && (
                  <span className={workspace.muted}> {copy.help}</span>
                )}
              </li>
            );
          })}
        </ul>
        {missing.length > 0 && (
          <p className={workspace.muted}>
            {missing.length} requirement{missing.length === 1 ? "" : "s"} need attention before
            submission.
          </p>
        )}
      </section>

      <section aria-labelledby="agreement-review-heading">
        <h3 id="agreement-review-heading">Review draft terms before submitting</h3>
        <p className={workspace.muted}>
          These are the current editable draft terms. Submitting creates an immutable version for
          client review; later draft edits do not change that submitted version.
        </p>
        <dl className={workspace.details}>
          <dt>Description</dt>
          <dd>{item.description}</dd>
          <dt>Notes</dt>
          <dd className={workspace.notes}>{item.notes || "No notes"}</dd>
          <dt>Fabric notes</dt>
          <dd className={workspace.notes}>{item.fabricNotes || "No fabric notes"}</dd>
          <dt>Style notes</dt>
          <dd className={workspace.notes}>{item.styleNotes || "No style notes"}</dd>
          <dt>Proposed price</dt>
          <dd>
            {item.proposedPrice
              ? formatNaira(item.proposedPrice)
              : "Not set. A proposed price is not an approved price."}
          </dd>
          <dt>Proposed delivery date</dt>
          <dd>{item.proposedDeliveryDate || "Not set"}</dd>
          <dt>Measurement version</dt>
          <dd>
            {item.measurementVersion && unit
              ? "Version " +
                item.measurementVersion.version +
                " · " +
                formatMeasurementDate(item.measurementVersion.recordedAt, timeZone) +
                " · " +
                unit.name
              : "No measurement version selected"}
          </dd>
        </dl>

        {item.measurementEntries.length > 0 && (
          <>
            <h4>Selected measurement values</h4>
            <dl className={styles.entries}>
              {item.measurementEntries.map((entry) => (
                <div key={entry.name} className={styles.entryPair}>
                  <dt>{entry.name}</dt>
                  <dd>
                    {entry.value} {unit?.abbreviation ?? ""}
                  </dd>
                </div>
              ))}
            </dl>
          </>
        )}

        <h4>Current pictures included in the submission</h4>
        <div className={styles.imageGrid}>
          {(["FABRIC", "STYLE"] as const).map((kind) => {
            const image = currentImages[kind];
            const label = kind === "FABRIC" ? "Fabric" : "Style";
            return (
              <div key={kind} className={styles.imagePanel}>
                <h4>{label} picture</h4>
                {image ? (
                  <>
                    {/* Authenticated private proxy; the Next.js optimizer cannot
                        carry the tailor session cookie. */}
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      key={image.assetId}
                      className={styles.image}
                      src={currentImageBaseUrl + "/" + kind.toLowerCase() + "/preview"}
                      alt={"Current " + label.toLowerCase() + " picture included in the draft agreement"}
                    />
                    <p className={workspace.muted}>
                      {image.original.width} × {image.original.height} pixels.{" "}
                      <a
                        href={currentImageBaseUrl + "/" + kind.toLowerCase() + "/original"}
                        target="_blank"
                        rel="noreferrer"
                      >
                        View the full-quality original
                      </a>
                    </p>
                  </>
                ) : (
                  <p className={workspace.muted}>No {label.toLowerCase()} picture yet.</p>
                )}
              </div>
            );
          })}
        </div>
      </section>

      <form
        method="post"
        className={workspace.form}
        onSubmit={submit}
        aria-label="Submit agreement for client review"
        aria-busy={busy || !ready}
      >
        <label className={styles.confirmation}>
          <input
            type="checkbox"
            checked={confirmed}
            onChange={(event) =>
              setReview({ signature: reviewSignature, confirmed: event.target.checked })
            }
            disabled={!ready || busy || blocked || !readiness.ready}
            required
          />
          <span>
            I reviewed the current draft terms, selected measurement values and both current
            pictures for draft revision {readiness.revision}. I understand that submitting creates
            an immutable agreement version for this clothing item.
          </span>
        </label>
        <button
          className={workspace.button}
          disabled={!ready || busy || blocked || !readiness.ready || !confirmed}
        >
          {busy
            ? "Submitting agreement..."
            : effectiveBlock === "approved"
              ? "Submission blocked after approval"
              : effectiveBlock === "pending"
                ? "Agreement version submitted"
                : "Submit agreement version"}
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
          Submitted versions are immutable. Editing the draft later does not change a submitted
          agreement version.
        </p>
      </form>
    </div>
  );
}
