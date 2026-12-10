"use client";

import { useRef, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { useHydrated } from "@/lib/use-hydrated";
import {
  orderCreateSchema,
  ORDER_DESCRIPTION_MAX,
  ORDER_ITEMS_MAX,
  ORDER_NOTES_MAX,
} from "@/modules/order/validation";
import { MEASUREMENT_UNIT_LABELS } from "@/modules/measurement/validation";
import { formatMeasurementDate } from "@/modules/measurement/format";
import type { MeasurementOption } from "@/modules/order/types";
import workspace from "@/components/business/workspace.module.css";
import styles from "./order.module.css";

type Row = {
  key: number;
  description: string;
  notes: string;
  price: string;
  deliveryDate: string;
  measurementVersionId: string;
};

let nextRowKey = 1;
const blankRow = (): Row => ({
  key: nextRowKey++,
  description: "",
  notes: "",
  price: "",
  deliveryDate: "",
  measurementVersionId: "",
});

export function OrderCreateForm({
  customerId,
  measurementOptions,
  timezone,
}: {
  customerId: string;
  measurementOptions: MeasurementOption[];
  timezone: string;
}) {
  const router = useRouter();
  const ready = useHydrated();
  const submitting = useRef(false);
  const [rows, setRows] = useState<Row[]>([blankRow()]);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [message, setMessage] = useState("");
  const [issues, setIssues] = useState<Record<string, string>>({});

  function updateRow(key: number, field: keyof Omit<Row, "key">, value: string) {
    setRows((current) => current.map((row) => (row.key === key ? { ...row, [field]: value } : row)));
  }

  function addRow() {
    setRows((current) => (current.length >= ORDER_ITEMS_MAX ? current : [...current, blankRow()]));
  }

  function removeRow(key: number) {
    setRows((current) => (current.length <= 1 ? current : current.filter((row) => row.key !== key)));
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!ready || submitting.current) return;
    submitting.current = true;

    const input = {
      customerId,
      items: rows.map((row) => ({
        description: row.description,
        notes: row.notes,
        price: row.price,
        deliveryDate: row.deliveryDate,
        measurementVersionId: row.measurementVersionId,
      })),
    };
    const parsed = orderCreateSchema.safeParse(input);
    setMessage("");
    setIssues({});
    setFailed(false);

    if (!parsed.success) {
      const errors: Record<string, string> = {};
      for (const issue of parsed.error.issues) {
        if (issue.path[0] === "customerId") {
          errors.customer = "The customer is no longer available.";
        } else if (issue.path[0] === "items") {
          const index = issue.path[1];
          const field = issue.path[2];
          if (typeof index === "number" && typeof field === "string") {
            errors["item-" + index + "-" + field] = issue.message;
          } else if (typeof index === "number") {
            errors["item-" + index] = issue.message;
          } else {
            errors.items = "Add between 1 and 20 clothing items.";
          }
        }
      }
      setIssues(errors);
      setFailed(true);
      setMessage("Check the highlighted clothing item fields before creating the draft order.");
      submitting.current = false;
      return;
    }

    setBusy(true);
    try {
      const response = await fetch("/api/orders", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(parsed.data),
      });
      if (response.status === 401) {
        router.push("/auth/login");
        router.refresh();
        return;
      }
      if (response.status === 403) throw new Error("This request is not permitted. Verify your email and try again.");
      if (response.status === 404) throw new Error("This customer is no longer available.");
      if (response.status === 409) throw new Error("Set up your business before creating an order.");
      if (response.status === 400) throw new Error("Check the clothing item details and try again.");
      if (response.status !== 201) throw new Error("The draft order could not be created. Check the orders list before submitting again.");

      const body = (await response.json()) as { order?: { id?: string } };
      if (!body.order?.id) {
        router.push("/workspace/orders");
        router.refresh();
        return;
      }
      router.push("/workspace/orders/" + encodeURIComponent(body.order.id));
      router.refresh();
    } catch (error) {
      setFailed(true);
      setMessage(
        error instanceof TypeError
          ? "The connection was interrupted, so we could not confirm whether this order was saved. Check the orders list before submitting again."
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
      aria-label="Create draft order"
      aria-busy={busy || !ready}
    >
      <p className={workspace.muted}>
        Add between 1 and 20 clothing items. Descriptions are required. Notes, proposed prices,
        proposed delivery dates and measurement versions are optional while drafting.
      </p>

      <fieldset className={styles.fieldset}>
        <legend>Clothing items</legend>
        {rows.map((row, index) => {
          const itemNumber = index + 1;
          const id = "clothing-item-" + index;
          const rowError = issues["item-" + index];
          return (
            <fieldset className={styles.item} key={row.key}>
              <legend>Clothing item {itemNumber}</legend>
              {rowError && (
                <p className={workspace.errorText} role="alert">
                  {rowError}
                </p>
              )}
              <div className={styles.itemFields}>
                <div className={`${workspace.field} ${styles.wide}`}>
                  <label htmlFor={id + "-description"}>Clothing item {itemNumber} description</label>
                  <input
                    id={id + "-description"}
                    name={"description-" + index}
                    value={row.description}
                    onChange={(event) => updateRow(row.key, "description", event.target.value)}
                    maxLength={ORDER_DESCRIPTION_MAX}
                    required
                    autoComplete="off"
                    aria-invalid={Boolean(issues["item-" + index + "-description"])}
                    aria-describedby={
                      issues["item-" + index + "-description"]
                        ? id + "-description-error"
                        : id + "-description-hint"
                    }
                  />
                  <span className={workspace.muted} id={id + "-description-hint"}>
                    Describe the garment or alteration. Up to {ORDER_DESCRIPTION_MAX} characters.
                  </span>
                  {issues["item-" + index + "-description"] && (
                    <span className={workspace.errorText} id={id + "-description-error"}>
                      {issues["item-" + index + "-description"]}
                    </span>
                  )}
                </div>

                <div className={`${workspace.field} ${styles.wide}`}>
                  <label htmlFor={id + "-notes"}>Clothing item {itemNumber} notes (optional)</label>
                  <textarea
                    id={id + "-notes"}
                    name={"notes-" + index}
                    value={row.notes}
                    onChange={(event) => updateRow(row.key, "notes", event.target.value)}
                    maxLength={ORDER_NOTES_MAX}
                    rows={3}
                    aria-invalid={Boolean(issues["item-" + index + "-notes"])}
                    aria-describedby={
                      issues["item-" + index + "-notes"] ? id + "-notes-error" : id + "-notes-hint"
                    }
                  />
                  <span className={workspace.muted} id={id + "-notes-hint"}>
                    Add fitting or fabric notes for this item. Up to {ORDER_NOTES_MAX} characters.
                  </span>
                  {issues["item-" + index + "-notes"] && (
                    <span className={workspace.errorText} id={id + "-notes-error"}>
                      {issues["item-" + index + "-notes"]}
                    </span>
                  )}
                </div>

                <div className={workspace.field}>
                  <label htmlFor={id + "-price"}>Clothing item {itemNumber} proposed price in naira (optional)</label>
                  <input
                    id={id + "-price"}
                    name={"price-" + index}
                    inputMode="decimal"
                    value={row.price}
                    onChange={(event) => updateRow(row.key, "price", event.target.value)}
                    maxLength={13}
                    autoComplete="off"
                    placeholder="e.g. 25000.00"
                    aria-invalid={Boolean(issues["item-" + index + "-price"])}
                    aria-describedby={
                      issues["item-" + index + "-price"] ? id + "-price-error" : id + "-price-hint"
                    }
                  />
                  <span className={workspace.muted} id={id + "-price-hint"}>
                    A positive naira amount with up to two decimal places. Leave blank while drafting.
                  </span>
                  {issues["item-" + index + "-price"] && (
                    <span className={workspace.errorText} id={id + "-price-error"}>
                      {issues["item-" + index + "-price"]}
                    </span>
                  )}
                </div>

                <div className={workspace.field}>
                  <label htmlFor={id + "-deliveryDate"}>Clothing item {itemNumber} proposed delivery date (optional)</label>
                  <input
                    id={id + "-deliveryDate"}
                    name={"deliveryDate-" + index}
                    type="date"
                    value={row.deliveryDate}
                    onChange={(event) => updateRow(row.key, "deliveryDate", event.target.value)}
                    aria-invalid={Boolean(issues["item-" + index + "-deliveryDate"])}
                    aria-describedby={
                      issues["item-" + index + "-deliveryDate"]
                        ? id + "-deliveryDate-error"
                        : id + "-deliveryDate-hint"
                    }
                  />
                  <span className={workspace.muted} id={id + "-deliveryDate-hint"}>
                    The calendar date is kept exactly as entered. Leave blank while drafting.
                  </span>
                  {issues["item-" + index + "-deliveryDate"] && (
                    <span className={workspace.errorText} id={id + "-deliveryDate-error"}>
                      {issues["item-" + index + "-deliveryDate"]}
                    </span>
                  )}
                </div>

                <div className={`${workspace.field} ${styles.wide}`}>
                  <label htmlFor={id + "-measurement"}>Clothing item {itemNumber} measurement version (optional)</label>
                  <select
                    id={id + "-measurement"}
                    className={styles.select}
                    name={"measurementVersionId-" + index}
                    value={row.measurementVersionId}
                    onChange={(event) => updateRow(row.key, "measurementVersionId", event.target.value)}
                    aria-invalid={Boolean(issues["item-" + index + "-measurementVersionId"])}
                    aria-describedby={
                      issues["item-" + index + "-measurementVersionId"]
                        ? id + "-measurement-error"
                        : id + "-measurement-hint"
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
                  <span className={workspace.muted} id={id + "-measurement-hint"}>
                    Choose a saved measurement version for this customer. Measurement versions are never changed.
                  </span>
                  {issues["item-" + index + "-measurementVersionId"] && (
                    <span className={workspace.errorText} id={id + "-measurement-error"}>
                      {issues["item-" + index + "-measurementVersionId"]}
                    </span>
                  )}
                </div>
              </div>
              <div className={styles.itemActions}>
                <button
                  type="button"
                  className={workspace.secondaryButton}
                  onClick={() => removeRow(row.key)}
                  disabled={!ready || busy || rows.length <= 1}
                >
                  Remove clothing item {itemNumber}
                </button>
              </div>
            </fieldset>
          );
        })}
      </fieldset>

      {issues.items && (
        <p className={workspace.errorText} role="alert">
          {issues.items}
        </p>
      )}

      <button
        type="button"
        className={workspace.secondaryButton}
        onClick={addRow}
        disabled={!ready || busy || rows.length >= ORDER_ITEMS_MAX}
      >
        Add clothing item
      </button>

      <p className={workspace.muted}>
        {rows.length} of {ORDER_ITEMS_MAX} clothing items. The draft order and all its clothing items
        are saved together.
      </p>

      <button className={workspace.button} disabled={!ready || busy}>
        {busy ? "Creating draft order..." : "Create draft order"}
      </button>

      {message && (
        <p role={failed ? "alert" : "status"} className={failed ? workspace.errorText : workspace.status}>
          {message}
        </p>
      )}
      <p className={workspace.muted}>
        Draft prices are proposed amounts only. They are not approved prices, final payable amounts or
        outstanding balances.
      </p>
    </form>
  );
}
