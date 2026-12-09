"use client";
import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { useHydrated } from "@/lib/use-hydrated";
import {
  MEASUREMENT_ENTRIES_MAX,
  MEASUREMENT_NAME_MAX,
  MEASUREMENT_NOTE_MAX,
  MEASUREMENT_SUGGESTIONS,
  MEASUREMENT_UNIT_LABELS,
  MEASUREMENT_UNITS,
  measurementCreateSchema,
  type MeasurementUnitValue,
} from "@/modules/measurement/validation";
import workspace from "@/components/business/workspace.module.css";
import styles from "./measurement.module.css";

type Row = { key: number; name: string; value: string };

let nextRowKey = 1;
const blankRow = (): Row => ({ key: nextRowKey++, name: "", value: "" });

export function MeasurementForm({ customerId }: { customerId: string }) {
  const router = useRouter();
  const ready = useHydrated();
  const [unit, setUnit] = useState<MeasurementUnitValue | "">("");
  const [note, setNote] = useState("");
  const [rows, setRows] = useState<Row[]>([blankRow()]);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [message, setMessage] = useState("");
  const [issues, setIssues] = useState<Record<string, string>>({});
  const unitLabel = unit ? MEASUREMENT_UNIT_LABELS[unit].abbreviation : "unit";

  function updateRow(key: number, field: "name" | "value", value: string) {
    setRows((current) => current.map((row) => row.key === key ? { ...row, [field]: value } : row));
  }

  function addRow() {
    setRows((current) => current.length >= MEASUREMENT_ENTRIES_MAX ? current : [...current, blankRow()]);
  }

  function removeRow(key: number) {
    setRows((current) => current.length <= 1 ? current : current.filter((row) => row.key !== key));
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!ready || busy) return;

    const input = {
      unit,
      note,
      entries: rows.map((row) => ({ name: row.name, value: row.value })),
    };
    const parsed = measurementCreateSchema.safeParse(input);
    setMessage("");
    setIssues({});
    setFailed(false);

    if (!parsed.success) {
      const errors: Record<string, string> = {};
      for (const issue of parsed.error.issues) {
        const root = String(issue.path[0] ?? "");
        if (root === "entries") {
          const index = issue.path[1];
          const field = issue.path[2];
          if (typeof index === "number" && (field === "name" || field === "value")) {
            errors["entry-" + index + "-" + field] = issue.message;
          } else {
            errors.entries = "Add between 1 and 40 measurements with unique names.";
          }
        } else if (root === "unit") {
          errors.unit = "Choose centimetres or inches.";
        } else if (root === "note") {
          errors.note = "Keep the note to 500 characters.";
        } else {
          errors.entries = "Check the measurement details.";
        }
      }
      setIssues(errors);
      setFailed(true);
      setMessage("Check the highlighted fields before saving.");
      return;
    }

    setBusy(true);
    try {
      // Measurement names, values and notes travel only in the JSON body.
      const response = await fetch(
        "/api/customers/" + encodeURIComponent(customerId) + "/measurements",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(parsed.data),
        },
      );
      if (response.status === 401) { router.push("/auth/login"); router.refresh(); return; }
      if (response.status === 403) throw new Error("This request is not permitted. Verify your email and try again.");
      if (response.status === 404) throw new Error("This customer is no longer available.");
      if (response.status === 409) throw new Error("Measurement history changed while saving. Please try again.");
      if (response.status === 400) throw new Error("Check the measurement details and try again.");
      if (response.status !== 201) throw new Error("Measurement version could not be saved. Please try again.");

      setMessage("Measurement version saved. Saved measurements cannot be edited; record a new version to correct them.");
      setFailed(false);
      setUnit("");
      setNote("");
      setRows([blankRow()]);
      router.refresh();
    } catch (error) {
      setFailed(true);
      setMessage(error instanceof TypeError
        ? "Connection interrupted. Review the saved history before trying again."
        : error instanceof Error ? error.message : "Please try again.");
    } finally {
      setBusy(false);
    }
  }

  return <form method="post" onSubmit={submit} className={workspace.form} aria-label="Record measurements" aria-busy={busy || !ready}>
    <p className={workspace.muted}>Choose one unit for this version. All measurements in the version use that unit.</p>
    <label className={workspace.field}>Unit
      <select
        className={styles.select}
        name="unit"
        value={unit}
        onChange={(event) => setUnit(event.target.value as MeasurementUnitValue | "")}
        aria-invalid={Boolean(issues.unit)}
        aria-describedby={issues.unit ? "unit-error" : "unit-hint"}
      >
        <option value="">Choose centimetres or inches</option>
        {MEASUREMENT_UNITS.map((value) => <option key={value} value={value}>{MEASUREMENT_UNIT_LABELS[value].name}</option>)}
      </select>
      <span className={workspace.muted} id="unit-hint">One unit applies to every entry in this version.</span>
      {issues.unit && <span className={workspace.errorText} id="unit-error">{issues.unit}</span>}
    </label>

    <datalist id="measurement-name-suggestions">
      {MEASUREMENT_SUGGESTIONS.map((name) => <option key={name} value={name} />)}
    </datalist>

    <div role="group" aria-label="Measurement entries">
      {rows.map((row, index) => {
        const nameId = "measurement-" + index + "-name";
        const valueId = "measurement-" + index + "-value";
        return <div className={styles.entry} key={row.key}>
          <div className={styles.entryFields}>
            <label className={workspace.field}>Measurement {index + 1} name
              <input
                name="name"
                list="measurement-name-suggestions"
                value={row.name}
                onChange={(event) => updateRow(row.key, "name", event.target.value)}
                maxLength={MEASUREMENT_NAME_MAX}
                autoComplete="off"
                aria-invalid={Boolean(issues["entry-" + index + "-name"])}
                aria-describedby={issues["entry-" + index + "-name"] ? nameId + "-error" : nameId + "-hint"}
              />
              <span className={workspace.muted} id={nameId + "-hint"}>Choose a common name or enter your own.</span>
              {issues["entry-" + index + "-name"] && <span className={workspace.errorText} id={nameId + "-error"}>{issues["entry-" + index + "-name"]}</span>}
            </label>
            <label className={workspace.field}>Measurement {index + 1} value ({unitLabel})
              <input
                name="value"
                inputMode="decimal"
                value={row.value}
                onChange={(event) => updateRow(row.key, "value", event.target.value)}
                maxLength={7}
                autoComplete="off"
                placeholder="e.g. 98.50"
                aria-invalid={Boolean(issues["entry-" + index + "-value"])}
                aria-describedby={issues["entry-" + index + "-value"] ? valueId + "-error" : valueId + "-hint"}
              />
              <span className={workspace.muted} id={valueId + "-hint"}>Positive number with up to two decimal places.</span>
              {issues["entry-" + index + "-value"] && <span className={workspace.errorText} id={valueId + "-error"}>{issues["entry-" + index + "-value"]}</span>}
            </label>
          </div>
          <div className={styles.entryActions}>
            <button
              type="button"
              className={workspace.secondaryButton}
              onClick={() => removeRow(row.key)}
              disabled={!ready || busy || rows.length <= 1}
            >Remove measurement {index + 1}</button>
          </div>
        </div>;
      })}
    </div>
    {issues.entries && <p className={workspace.errorText} role="alert">{issues.entries}</p>}
    <button
      type="button"
      className={workspace.secondaryButton}
      onClick={addRow}
      disabled={!ready || busy || rows.length >= MEASUREMENT_ENTRIES_MAX}
    >Add measurement</button>

    <label className={workspace.field}>Note (optional)
      <textarea
        name="note"
        value={note}
        onChange={(event) => setNote(event.target.value)}
        maxLength={MEASUREMENT_NOTE_MAX}
        rows={3}
        aria-invalid={Boolean(issues.note)}
        aria-describedby={issues.note ? "measurement-note-error" : "measurement-note-hint"}
      />
      <span className={workspace.muted} id="measurement-note-hint">Record context for this version, up to 500 characters.</span>
      {issues.note && <span className={workspace.errorText} id="measurement-note-error">{issues.note}</span>}
    </label>

    <button className={workspace.button} disabled={!ready || busy}>{busy ? "Saving..." : "Save measurement version"}</button>
    {message && <p role={failed ? "alert" : "status"} className={failed ? workspace.errorText : workspace.status}>{message}</p>}
    <p className={workspace.muted}>Saved versions cannot be edited. If a measurement changes, record a new version so the history stays intact.</p>
  </form>;
}
