import Link from "next/link";
import { notFound } from "next/navigation";
import { getDatabase } from "@/lib/db";
import { RequestError } from "@/lib/request";
import { requireWorkspaceBusiness } from "@/modules/business/server";
import {
  clothingItemDetailProfile,
  getOrder,
  getOrderItem,
  listMeasurementOptions,
  orderProfile,
} from "@/modules/order/service";
import { formatNaira, formatOrderTimestamp } from "@/modules/order/format";
import { MEASUREMENT_UNIT_LABELS } from "@/modules/measurement/validation";
import { formatMeasurementDate } from "@/modules/measurement/format";
import { itemImageState } from "@/modules/image/service";
import {
  getAgreementDraftReadiness,
  getItemAgreementHistory,
} from "@/modules/agreement/service";
import {
  agreementSubmissionBlock,
  canTailorWithdraw,
} from "@/modules/agreement/decision-ui";
import {
  agreementAmendmentBlock,
  amendmentPreparationHref,
  canPrepareAmendmentForRequest,
  canTailorDeclineChangeRequest,
  effectiveAgreement,
  eligibleChangeRequestsForAmendment,
  pendingAgreement,
  selectedChangeRequestForAmendment,
  AMENDMENT_CHANGE_REQUEST_PARAM,
} from "@/modules/agreement/amendment-ui";
import { ClothingItemForm } from "@/components/order/clothing-item-form";
import { ClothingItemImages } from "@/components/order/clothing-item-images";
import { AgreementSubmission } from "@/components/order/agreement-submission";
import { AgreementAmendment } from "@/components/order/agreement-amendment";
import { AgreementStatusSummary } from "@/components/agreement/agreement-status-summary";
import { AgreementVersionDetails } from "@/components/agreement/agreement-version-details";
import { AgreementChangeRequestList } from "@/components/agreement/agreement-change-requests";
import { ChangeRequestDecline } from "@/components/agreement/change-request-decline";
import { TailorAgreementWithdrawal } from "@/components/agreement/agreement-withdrawal";
import workspace from "@/components/business/workspace.module.css";
import styles from "@/components/order/order.module.css";

export const dynamic = "force-dynamic";

export default async function ClothingItemDetails({
  params,
  searchParams,
}: {
  params: Promise<{ id: string; itemId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { id, itemId } = await params;
  const query = await searchParams;
  const { session, business } = await requireWorkspaceBusiness();
  const database = getDatabase();
  const item = await getOrderItem(database, session, id, itemId).catch((error: unknown) => {
    if (error instanceof RequestError && error.status === 404) notFound();
    throw error;
  });
  const order = await getOrder(database, session, id);
  const profile = orderProfile(order);
  const detail = clothingItemDetailProfile(item);
  const measurementOptions = await listMeasurementOptions(database, session, profile.customer.id);
  const images = await itemImageState(database, session, profile.id, detail.id).catch((error: unknown) => {
    if (error instanceof RequestError && error.status === 404) notFound();
    throw error;
  });
  const readiness = await getAgreementDraftReadiness(database, session, profile.id, detail.id).catch(
    (error: unknown) => {
      if (error instanceof RequestError && error.status === 404) notFound();
      throw error;
    },
  );
  const agreementHistory = await getItemAgreementHistory(
    database,
    session,
    profile.id,
    detail.id,
  ).catch((error: unknown) => {
    if (error instanceof RequestError && error.status === 404) notFound();
    throw error;
  });
  const agreementVersions = agreementHistory.versions;
  const changeRequests = agreementHistory.changeRequests;
  const amendments = agreementHistory.amendments;
  const effective = effectiveAgreement(agreementVersions);
  const pending = pendingAgreement(agreementVersions);
  const historicalVersions = agreementVersions.filter(
    (agreement) =>
      agreement.id !== effective?.id && agreement.id !== pending?.id,
  );
  const submissionBlock = agreementSubmissionBlock(agreementVersions);
  const amendmentBlock = agreementAmendmentBlock(agreementVersions);
  const eligibleChangeRequests = eligibleChangeRequestsForAmendment(
    changeRequests,
    amendments,
  );
  const selectedChangeRequest = selectedChangeRequestForAmendment(
    query[AMENDMENT_CHANGE_REQUEST_PARAM],
    eligibleChangeRequests,
  );
  const initialSelectedRequestId = selectedChangeRequest?.id ?? null;
  const measurementHistoryHref =
    "/workspace/customers/" +
    encodeURIComponent(profile.customer.id) +
    "/measurements";

  return (
    <>
      <p>
        <Link href={"/workspace/orders/" + encodeURIComponent(profile.id)}>
          Back to draft order for {profile.customer.fullName}
        </Link>
      </p>
      <h1>Clothing item details</h1>
      <p className={workspace.muted}>
        Editable draft clothing item <span className={styles.badge}>Editable draft</span>
      </p>
      {effective ? (
        <p className={workspace.muted}>
          The currently effective approved agreement is version {effective.version}. It is
          separate from these editable draft terms and remains in force until the client approves
          an amendment.
        </p>
      ) : (
        <p className={workspace.muted}>
          These editable draft terms have not been submitted or approved yet.
        </p>
      )}

      <section className={workspace.card} aria-labelledby="item-details-heading">
        <h2 id="item-details-heading">Draft values</h2>
        <p className={workspace.muted}>
          {effective
            ? "Editable draft terms. These are not the effective approved agreement."
            : "Editable draft terms. These are not an approved agreement."}
        </p>
        <dl className={workspace.details}>
          <dt>Description</dt>
          <dd>{detail.description}</dd>
          <dt>Notes</dt>
          <dd className={workspace.notes}>{detail.notes || "No notes"}</dd>
          <dt>Fabric notes</dt>
          <dd className={workspace.notes}>{detail.fabricNotes || "No fabric notes"}</dd>
          <dt>Style notes</dt>
          <dd className={workspace.notes}>{detail.styleNotes || "No style notes"}</dd>
          <dt>Proposed price</dt>
          <dd>
            {detail.proposedPrice
              ? formatNaira(detail.proposedPrice)
              : "Not set. A proposed price is not an approved or final payable amount."}
          </dd>
          <dt>Proposed delivery date</dt>
          <dd>{detail.proposedDeliveryDate || "Not set"}</dd>
          <dt>Measurement version</dt>
          <dd>
            {detail.measurementVersion
              ? "Version " +
                detail.measurementVersion.version +
                " · " +
                formatMeasurementDate(detail.measurementVersion.recordedAt, business.timezone) +
                " · " +
                MEASUREMENT_UNIT_LABELS[detail.measurementVersion.unit].name
              : "No measurement version selected"}
          </dd>
          <dt>Revision</dt>
          <dd>{detail.revision}</dd>
          <dt>Created</dt>
          <dd>{formatOrderTimestamp(detail.createdAt, business.timezone)}</dd>
          <dt>Last updated</dt>
          <dd>{formatOrderTimestamp(detail.updatedAt, business.timezone)}</dd>
        </dl>

        {detail.measurementEntries.length > 0 && (
          <>
            <h3>Saved measurement values</h3>
            <dl className={styles.entries}>
              {detail.measurementEntries.map((entry) => (
                <div key={entry.name} className={styles.entryPair}>
                  <dt>{entry.name}</dt>
                  <dd>
                    {entry.value}{" "}
                    {detail.measurementVersion
                      ? MEASUREMENT_UNIT_LABELS[detail.measurementVersion.unit].abbreviation
                      : ""}
                  </dd>
                </div>
              ))}
            </dl>
            <p className={workspace.muted}>
              Saved measurement versions are read-only and are never modified by order or clothing item
              changes.
            </p>
          </>
        )}
      </section>

      <section className={workspace.card} aria-labelledby="item-images-heading">
        <h2 id="item-images-heading">Fabric and style pictures</h2>
        <ClothingItemImages orderId={profile.id} itemId={detail.id} initialState={images} />
      </section>

      <section className={workspace.card} aria-labelledby="item-agreement-status-heading">
        <AgreementStatusSummary
          agreements={agreementVersions}
          changeRequests={changeRequests}
          amendments={amendments}
          timeZone={business.timezone}
          headingId="item-agreement-status-heading"
        />
      </section>

      <section className={workspace.card} aria-labelledby="agreement-submission-heading">
        <h2 id="agreement-submission-heading">Agreement readiness and submission</h2>
        <p>
          Review the current draft terms and both pictures before submitting. A submitted agreement
          version is locked and kept separate from the editable draft.
        </p>
        <AgreementSubmission
          orderId={profile.id}
          itemId={detail.id}
          readiness={readiness}
          item={detail}
          images={images.images}
          timeZone={business.timezone}
          submissionBlock={submissionBlock}
        />
      </section>

      <section className={workspace.card} aria-labelledby="item-amendment-heading">
        <h2 id="item-amendment-heading">Agreement amendments</h2>
        <p>
          Update the editable draft first, then submit an amendment for the client to approve. The
          effective approved agreement stays separate from draft values and remains in force until
          the client approves a replacement.
        </p>
        <AgreementAmendment
          orderId={profile.id}
          itemId={detail.id}
          draft={detail}
          readiness={readiness}
          effective={effective}
          eligibleChangeRequests={eligibleChangeRequests}
          initialSelectedRequestId={initialSelectedRequestId}
          block={amendmentBlock}
          timeZone={business.timezone}
        />
      </section>

      <section className={workspace.card} aria-labelledby="item-change-requests-heading">
        <AgreementChangeRequestList
          changeRequests={changeRequests}
          amendments={amendments}
          versions={agreementVersions}
          timeZone={business.timezone}
          headingId="item-change-requests-heading"
          headingLevel="h2"
          renderActions={(request) =>
            canTailorDeclineChangeRequest(request, amendments) ? (
              <div className={styles.requestActions}>
                {canPrepareAmendmentForRequest(request, amendments, amendmentBlock) ? (
                  <>
                    <Link
                      className={workspace.button + " " + styles.prepareAction}
                      href={amendmentPreparationHref(profile.id, detail.id, request.id)}
                    >
                      Prepare amendment
                    </Link>
                    <p className={workspace.muted}>
                      Update the draft, save your changes, then review and submit the amendment.
                    </p>
                  </>
                ) : null}
                <ChangeRequestDecline
                  orderId={profile.id}
                  itemId={detail.id}
                  requestId={request.id}
                  headingLevel="h4"
                />
              </div>
            ) : null
          }
        />
      </section>

      <section className={workspace.card} aria-labelledby="item-agreements-heading">
        <h2 id="item-agreements-heading">Submitted agreement history</h2>
        <p className={workspace.muted}>
          Submitted agreement versions are locked and kept as history. Their terms, measurement
          values and pictures do not change when you edit the draft or replace a picture. These
          approved terms remain separate from the editable draft.
        </p>
        {agreementVersions.length === 0 ? (
          <p>No agreement version has been submitted for this clothing item yet.</p>
        ) : (
          <>
            {effective && (
              <div className={styles.historyGroup}>
                <h3>Effective agreement</h3>
                <p className={workspace.muted}>
                  This approved version is currently in force and is separate from the editable
                  draft. Pending amendments do not change these effective terms until a replacement
                  version is approved.
                </p>
                <AgreementVersionDetails
                  agreement={effective}
                  timeZone={business.timezone}
                  headingLevel="h4"
                  imageBaseUrl={
                    "/api/orders/" +
                    encodeURIComponent(profile.id) +
                    "/items/" +
                    encodeURIComponent(detail.id) +
                    "/agreements/" +
                    encodeURIComponent(effective.id) +
                    "/images"
                  }
                />
              </div>
            )}
            {pending && (
              <div className={styles.historyGroup}>
                <h3>
                  {pending.amendment
                    ? "Pending amendment proposal"
                    : "Pending agreement version"}
                </h3>
                <p className={workspace.muted}>
                  {pending.amendment
                    ? "This amendment is awaiting a client decision and has not replaced the effective agreement."
                    : "This initial submission is awaiting a client decision."}
                </p>
                <AgreementVersionDetails
                  agreement={pending}
                  timeZone={business.timezone}
                  headingLevel="h4"
                  imageBaseUrl={
                    "/api/orders/" +
                    encodeURIComponent(profile.id) +
                    "/items/" +
                    encodeURIComponent(detail.id) +
                    "/agreements/" +
                    encodeURIComponent(pending.id) +
                    "/images"
                  }
                >
                  {canTailorWithdraw(pending) ? (
                    <TailorAgreementWithdrawal
                      orderId={profile.id}
                      itemId={detail.id}
                      agreementId={pending.id}
                      version={pending.version}
                      headingLevel="h5"
                    />
                  ) : null}
                </AgreementVersionDetails>
              </div>
            )}
            {historicalVersions.length > 0 && (
              <div className={styles.historyGroup}>
                <h3>Historical agreement versions</h3>
                <p className={workspace.muted}>
                  Rejected, withdrawn and previously effective versions remain read-only history.
                </p>
                {historicalVersions.map((agreement) => (
                  <AgreementVersionDetails
                    key={agreement.id}
                    agreement={agreement}
                    timeZone={business.timezone}
                    headingLevel="h4"
                    imageBaseUrl={
                      "/api/orders/" +
                      encodeURIComponent(profile.id) +
                      "/items/" +
                      encodeURIComponent(detail.id) +
                      "/agreements/" +
                      encodeURIComponent(agreement.id) +
                      "/images"
                    }
                  />
                ))}
              </div>
            )}
          </>
        )}
      </section>

      <section className={workspace.card} aria-labelledby="edit-item-heading">
        <h2 id="edit-item-heading">Edit draft clothing item</h2>
        <p>
          <span className={styles.badge}>Editable draft</span>{" "}
          {effective
            ? "Update the draft terms below. The effective approved agreement version " +
              effective.version +
              " remains in force and does not change until the client approves an amendment."
            : "Update the draft terms below. These draft changes are not approved agreement terms."}
        </p>
        {selectedChangeRequest && (
          <p className={workspace.status} role="note">
            Preparing an amendment for this client change request:{" "}
            <strong>{selectedChangeRequest.message}</strong>. The request stays selected in the
            amendment form when you review and submit.
          </p>
        )}
        {effective ? (
          <section
            className={styles.amendmentGuide}
            aria-labelledby="amendment-guide-heading"
          >
            <h3 id="amendment-guide-heading">Prepare draft changes for the amendment</h3>
            <ol>
              <li>
                <strong>Record new measurements if needed.</strong>{" "}
                <Link href={measurementHistoryHref}>
                  Record a new measurement version
                </Link>{" "}
                in the customer&apos;s measurement history. Saved measurement versions cannot be
                edited.
              </li>
              <li>
                <strong>Select a measurement version and update draft terms.</strong> In the form
                below, choose a saved measurement version and update the proposed delivery date,
                proposed price, description or notes. Replace pictures in the Fabric and style
                pictures section if needed.
              </li>
              <li>
                <strong>Save the draft clothing item.</strong> Wait for the saved confirmation
                before reviewing the amendment.
              </li>
              <li>
                <strong>Review and submit the amendment.</strong> Open{" "}
                <a href="#item-amendment-heading">Agreement amendments</a> to confirm the changes
                from effective agreement version {effective.version}, add a reason and submit the
                amendment for client approval.
              </li>
            </ol>
          </section>
        ) : null}
        <p>
          Save your changes below. If the item was changed somewhere else first, reload the page
          before saving so nothing is overwritten.
        </p>
        <p className={workspace.muted}>
          Draft edits never modify submitted agreement versions. After saving a draft or picture
          change, review the refreshed agreement amendment section before submitting.
        </p>
        <ClothingItemForm
          orderId={profile.id}
          measurementOptions={measurementOptions}
          timezone={business.timezone}
          item={detail}
        />
        {effective ? (
          <p className={styles.nextStep}>
            <a className={workspace.button} href="#item-amendment-heading">
              Review and submit amendment
            </a>{" "}
            <span className={workspace.muted}>after saving your draft changes.</span>
          </p>
        ) : null}
      </section>
    </>
  );
}
