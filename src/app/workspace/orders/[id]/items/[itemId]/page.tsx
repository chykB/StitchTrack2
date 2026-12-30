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
  listItemAgreementVersions,
} from "@/modules/agreement/service";
import {
  agreementSubmissionBlock,
  canTailorWithdraw,
} from "@/modules/agreement/decision-ui";
import { ClothingItemForm } from "@/components/order/clothing-item-form";
import { ClothingItemImages } from "@/components/order/clothing-item-images";
import { AgreementSubmission } from "@/components/order/agreement-submission";
import { AgreementStatusSummary } from "@/components/agreement/agreement-status-summary";
import { AgreementVersionDetails } from "@/components/agreement/agreement-version-details";
import { TailorAgreementWithdrawal } from "@/components/agreement/agreement-withdrawal";
import workspace from "@/components/business/workspace.module.css";
import styles from "@/components/order/order.module.css";

export const dynamic = "force-dynamic";

export default async function ClothingItemDetails({
  params,
}: {
  params: Promise<{ id: string; itemId: string }>;
}) {
  const { id, itemId } = await params;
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
  const agreementVersions = await listItemAgreementVersions(
    database,
    session,
    profile.id,
    detail.id,
  ).catch((error: unknown) => {
    if (error instanceof RequestError && error.status === 404) notFound();
    throw error;
  });
  const submissionBlock = agreementSubmissionBlock(agreementVersions);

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

      <section className={workspace.card} aria-labelledby="item-details-heading">
        <h2 id="item-details-heading">Draft values</h2>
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
          timeZone={business.timezone}
          headingId="item-agreement-status-heading"
        />
      </section>

      <section className={workspace.card} aria-labelledby="agreement-submission-heading">
        <h2 id="agreement-submission-heading">Agreement readiness and submission</h2>
        <p>
          Review the current draft terms and both pictures before submitting. A submitted agreement
          version is immutable and kept separate from the editable draft.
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

      <section className={workspace.card} aria-labelledby="item-agreements-heading">
        <h2 id="item-agreements-heading">Submitted agreement history</h2>
        <p className={workspace.muted}>
          Submitted agreement versions are immutable. Their terms, measurement snapshot and picture
          references do not change when this draft is edited or its pictures are replaced. Decided
          versions remain read-only historical records.
        </p>
        {agreementVersions.length === 0 ? (
          <p>No agreement version has been submitted for this clothing item yet.</p>
        ) : (
          agreementVersions.map((agreement) => (
            <AgreementVersionDetails
              key={agreement.id}
              agreement={agreement}
              timeZone={business.timezone}
              headingLevel="h3"
              imageBaseUrl={
                "/api/orders/" +
                encodeURIComponent(profile.id) +
                "/items/" +
                encodeURIComponent(detail.id) +
                "/agreements/" +
                encodeURIComponent(agreement.id) +
                "/images"
              }
            >
              {canTailorWithdraw(agreement) ? (
                <TailorAgreementWithdrawal
                  orderId={profile.id}
                  itemId={detail.id}
                  agreementId={agreement.id}
                  version={agreement.version}
                  headingLevel="h4"
                />
              ) : null}
            </AgreementVersionDetails>
          ))
        )}
      </section>

      <section className={workspace.card} aria-labelledby="edit-item-heading">
        <h2 id="edit-item-heading">Edit draft clothing item</h2>
        <p>
          Save changes with the current revision. If another change happens first, reload before saving
          so nothing is overwritten.
        </p>
        <p className={workspace.muted}>
          Draft edits never modify submitted agreement versions. After a draft or picture change,
          review the refreshed agreement submission section before submitting.
        </p>
        <ClothingItemForm
          orderId={profile.id}
          measurementOptions={measurementOptions}
          timezone={business.timezone}
          item={detail}
        />
      </section>
    </>
  );
}
