"use client";

import { useRef, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { useHydrated } from "@/lib/use-hydrated";
import {
  orderItemCreateSchema,
  orderItemUpdateSchema,
  ORDER_DESCRIPTION_MAX,
  ORDER_FABRIC_NOTES_MAX,
  ORDER_NOTES_MAX,
  ORDER_STYLE_NOTES_MAX,
} from "@/modules/order/validation";
import { MEASUREMENT_UNIT_LABELS } from "@/modules/measurement/validation";
import { formatMeasurementDate } from "@/modules/measurement/format";
import type { ClothingItemProfile, MeasurementOption } from "@/modules/order/types";
import workspace from "@/components/business/workspace.module.css";
import styles from "./order.module.css";

export function ClothingItemForm({
  orderId,
  measurementOptions,
  timezone,
  item,
}: {
  orderId: string;
  measurementOptions: MeasurementOption[];
  timezone: string;
  item?: ClothingItemProfile;
}) {
  const router = useRouter();
  const ready = useHydrated();
  const submitting = useRef(false);
  const [description, setDescription] = useState(item?.description ?? "");
  const [notes, setNotes] = useState(item?.notes ?? "");
  const [fabricNotes, setFabricNotes] = useState(item?.fabricNotes ?? "");
  const [styleNotes, setStyleNotes] = useState(item?.styleNotes ?? "");
  const [price, setPrice] = useState(item?.proposedPrice ?? "");
  const [deliveryDate, setDeliveryDate] = useState(item?.proposedDeliveryDate ?? "");
  const [measurementVersionId, setMeasurementVersionId] = useState(item?.measurementVersion?.id ?? "");
  const [revision, setRevision] = useState(item?.revision ?? 0);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [message, setMessage] = useState("");
  const [issues, setIssues] = useState<Record<string, string>>({});
  const editing = Boolean(item);

  function reset() {
    setDescription("");
    setNotes("");
    setFabricNotes("");
    setStyleNotes("");
    setPrice("");
    setDeliveryDate("");
    setMeasurementVersionId("");
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!ready || submitting.current) return;
    submitting.current = true;

    const fields = { description, notes, price, deliveryDate, measurementVersionId };
    const parsed = editing
      ? orderItemUpdateSchema.safeParse({ ...fields, fabricNotes, styleNotes, revision })
      : orderItemCreateSchema.safeParse(fields);
    setMessage("");
    setIssues({});
    setFailed(false);

    if (!parsed.success) {
      const errors: Record<string, string> = {};
      for (const issue of parsed.error.issues) {
        const field = issue.path[0];
        if (typeof field === "string") errors[field] = issue.message;
      }
      setIssues(errors);
      setFailed(true);
      setMessage("Check the highlighted clothing item fields before saving.");
      submitting.current = false;
      return;
    }

    setBusy(true);
    try {
      const response = await fetch(
        "/api/orders/" +
          encodeURIComponent(orderId) +
          "/items" +
          (item ? "/" + encodeURIComponent(item.id) : ""),
        {
          method: editing ? "PATCH" : "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(parsed.data),
        },
      );
      if (response.status === 401) {
        router.push("/auth/login");
        router.refresh();
        return;
      }
      if (response.status === 403) throw new Error("This request is not permitted. Verify your email and try again.");
      if (response.status === 404) throw new Error("This order or clothing item is no longer available.");
      if (response.status === 409 && editing) {
        throw new Error("This clothing item changed while you were editing. Reload the page and try again.");
      }
      if (response.status === 409) {
        throw new Error("This order already has the maximum of 20 clothing items. Reload to check the current items.");
      }
      if (response.status === 400) throw new Error("Check the clothing item details and try again.");
      if (editing && response.status !== 200) {
        throw new Error("The draft clothing item could not be saved. Please try again.");
      }
      if (!editing && response.status !== 201) {
        throw new Error("The clothing item could not be added. Reload the order and check the existing items before submitting again.");
      }

      if (editing) {
        const body = (await response.json()) as { item?: { revision?: number } };
        if (typeof body.item?.revision === "number") setRevision(body.item.revision);
        setMessage("Draft clothing item saved. The change is reflected on the order.");
        router.refresh();
      } else {
        setMessage("Clothing item added to the draft order.");
        reset();
        router.refresh();
      }
    } catch (error) {
      setFailed(true);
      setMessage(
        error instanceof TypeError
          ? "The connection was interrupted, so we could not confirm whether this clothing item was saved. Reload the order and check the existing items before submitting again."
          : error instanceof Error
            ? error.message
            : "Please try again.",
      );
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  return (
    <form
      method="post"
      onSubmit={submit}
      className={workspace.form}
      aria-label={editing ? "Edit draft clothing item" : "Add clothing item"}
      aria-busy={busy || !ready}
    >
      <fieldset className={styles.fieldset}>
        <legend>{editing ? "Draft clothing item details" : "New clothing item"}</legend>

        <div className={workspace.field}>
          <label htmlFor="order-item-description">Description</label>
          <input
            id="order-item-description"
            name="description"
            value={description}
            onChange={(event) => setDescription(event.target.value)}
            maxLength={ORDER_DESCRIPTION_MAX}
            required
            autoComplete="off"
            aria-invalid={Boolean(issues.description)}
            aria-describedby={issues.description ? "order-item-description-error" : "order-item-description-hint"}
          />
          <span className={workspace.muted} id="order-item-description-hint">
            Describe the garment or alteration. Up to {ORDER_DESCRIPTION_MAX} characters.
          </span>
          {issues.description && (
            <span className={workspace.errorText} id="order-item-description-error">
              {issues.description}
            </span>
          )}
        </div>

        <div className={workspace.field}>
          <label htmlFor="order-item-notes">Notes (optional)</label>
          <textarea
            id="order-item-notes"
            name="notes"
            value={notes}
            onChange={(event) => setNotes(event.target.value)}
            maxLength={ORDER_NOTES_MAX}
            rows={4}
            aria-invalid={Boolean(issues.notes)}
            aria-describedby={issues.notes ? "order-item-notes-error" : "order-item-notes-hint"}
          />
          <span className={workspace.muted} id="order-item-notes-hint">
            Fitting or fabric notes for this item. Up to {ORDER_NOTES_MAX} characters. Clear the field to remove the note.
          </span>
          {issues.notes && (
            <span className={workspace.errorText} id="order-item-notes-error">
              {issues.notes}
            </span>
          )}
        </div>

        {editing && (
          <>
            <div className={workspace.field}>
              <label htmlFor="order-item-fabric-notes">Fabric notes (optional)</label>
              <textarea
                id="order-item-fabric-notes"
                name="fabricNotes"
                value={fabricNotes}
                onChange={(event) => setFabricNotes(event.target.value)}
                maxLength={ORDER_FABRIC_NOTES_MAX}
                rows={3}
                aria-invalid={Boolean(issues.fabricNotes)}
                aria-describedby={
                  issues.fabricNotes ? "order-item-fabric-notes-error" : "order-item-fabric-notes-hint"
                }
              />
              <span className={workspace.muted} id="order-item-fabric-notes-hint">
                Describe the selected fabric. Up to {ORDER_FABRIC_NOTES_MAX} characters. Clear the field to remove
                the note.
              </span>
              {issues.fabricNotes && (
                <span className={workspace.errorText} id="order-item-fabric-notes-error">
                  {issues.fabricNotes}
                </span>
              )}
            </div>

            <div className={workspace.field}>
              <label htmlFor="order-item-style-notes">Style notes (optional)</label>
              <textarea
                id="order-item-style-notes"
                name="styleNotes"
                value={styleNotes}
                onChange={(event) => setStyleNotes(event.target.value)}
                maxLength={ORDER_STYLE_NOTES_MAX}
                rows={3}
                aria-invalid={Boolean(issues.styleNotes)}
                aria-describedby={
                  issues.styleNotes ? "order-item-style-notes-error" : "order-item-style-notes-hint"
                }
              />
              <span className={workspace.muted} id="order-item-style-notes-hint">
                Describe the intended design or styling. Up to {ORDER_STYLE_NOTES_MAX} characters. Clear the field
                to remove the note.
              </span>
              {issues.styleNotes && (
                <span className={workspace.errorText} id="order-item-style-notes-error">
                  {issues.styleNotes}
                </span>
              )}
            </div>
          </>
        )}

        <div className={workspace.field}>
          <label htmlFor="order-item-price">Proposed price in naira (optional)</label>
          <input
            id="order-item-price"
            name="price"
            inputMode="decimal"
            value={price}
            onChange={(event) => setPrice(event.target.value)}
            maxLength={13}
            autoComplete="off"
            placeholder="e.g. 25000.00"
            aria-invalid={Boolean(issues.price)}
            aria-describedby={issues.price ? "order-item-price-error" : "order-item-price-hint"}
          />
          <span className={workspace.muted} id="order-item-price-hint">
            Enter a positive naira amount with up to two decimal places. This is a draft proposed
            price only. Clear the field to remove it.
          </span>
          {issues.price && (
            <span className={workspace.errorText} id="order-item-price-error">
              {issues.price}
            </span>
          )}
        </div>

        <div className={workspace.field}>
          <label htmlFor="order-item-delivery-date">Proposed delivery date (optional)</label>
          <input
            id="order-item-delivery-date"
            name="deliveryDate"
            type="date"
            value={deliveryDate}
            onChange={(event) => setDeliveryDate(event.target.value)}
            aria-invalid={Boolean(issues.deliveryDate)}
            aria-describedby={issues.deliveryDate ? "order-item-date-error" : "order-item-date-hint"}
          />
          <span className={workspace.muted} id="order-item-date-hint">
            Choose the proposed delivery date. Clear the field to remove the proposed date.
          </span>
          {issues.deliveryDate && (
            <span className={workspace.errorText} id="order-item-date-error">
              {issues.deliveryDate}
            </span>
          )}
        </div>

        <div className={workspace.field}>
          <label htmlFor="order-item-measurement">Measurement version (optional)</label>
          <select
            id="order-item-measurement"
            className={styles.select}
            name="measurementVersionId"
            value={measurementVersionId}
            onChange={(event) => setMeasurementVersionId(event.target.value)}
            aria-invalid={Boolean(issues.measurementVersionId)}
            aria-describedby={
              issues.measurementVersionId ? "order-item-measurement-error" : "order-item-measurement-hint"
            }
          >
            <option value="">No measurement version</option>
            {measurementOptions.map((option) => (
              <option key={option.id} value={option.id}>
                Version {option.version} · {formatMeasurementDate(option.recordedAt, timezone)} ·{" "}
                {MEASUREMENT_UNIT_LABELS[option.unit].name}
              </option>
            ))}
          </select>
          <span className={workspace.muted} id="order-item-measurement-hint">
            Choose a saved measurement version for this customer. Saved versions cannot be edited.
            To change the measurements, record a new version in the customer&apos;s measurement
            history first.
          </span>
          {issues.measurementVersionId && (
            <span className={workspace.errorText} id="order-item-measurement-error">
              {issues.measurementVersionId}
            </span>
          )}
        </div>
      </fieldset>

      <button className={workspace.button} disabled={!ready || busy}>
        {busy ? "Saving..." : editing ? "Save draft clothing item" : "Add clothing item"}
      </button>

      {message && (
        <p role={failed ? "alert" : "status"} className={failed ? workspace.errorText : workspace.status}>
          {message}
        </p>
      )}
      <p className={workspace.muted}>
        Proposed prices are draft amounts only. They are not approved prices, final payable amounts or
        outstanding balances.
      </p>
    </form>
  );
}
