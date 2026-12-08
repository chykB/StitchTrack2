"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { useHydrated } from "@/lib/use-hydrated";
import { customerSchema, type CustomerProfile } from "@/modules/customer/validation";
import styles from "@/components/business/workspace.module.css";

const messages: Record<string, string> = {
  fullName: "Enter the customer's full name, up to 120 characters.",
  email: "Enter a valid email address, or leave it blank.",
  phone: "Check the phone number and its maximum length.",
  notes: "Check the notes and their maximum length.",
};

export function CustomerForm({ customer }: { customer?: CustomerProfile }) {
  const router = useRouter();
  const ready = useHydrated();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [failed, setFailed] = useState(false);
  const [issues, setIssues] = useState<Record<string, string>>({});

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!ready || busy) return;
    const form = new FormData(event.currentTarget);
    const input = { fullName: form.get("fullName"), email: form.get("email"), phone: form.get("phone"), notes: form.get("notes") };
    const parsed = customerSchema.safeParse(input);
    setMessage(""); setIssues({}); setFailed(false);
    if (!parsed.success) {
      const errors: Record<string, string> = {};
      for (const issue of parsed.error.issues) {
        const key = String(issue.path[0]);
        errors[key] = messages[key] ?? "Check this field.";
      }
      setIssues(errors); setFailed(true); setMessage("Check the highlighted fields."); return;
    }
    setBusy(true);
    try {
      const response = await fetch(customer ? "/api/customers/" + encodeURIComponent(customer.id) : "/api/customers", {
        method: customer ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(parsed.data),
      });
      if (response.status === 401) { router.push("/auth/login"); router.refresh(); return; }
      if (response.status === 403) throw new Error("This request is not permitted. Verify your email and try again.");
      if (response.status === 409) throw new Error("Set up your business before managing customers.");
      if (response.status === 404) throw new Error("This customer is no longer available.");
      if (response.status === 400) throw new Error("Check the customer details and try again.");
      if (!response.ok) throw new Error("Customer details could not be saved. Please try again.");
      const body = await response.json() as { customer?: { id?: string } };
      if (customer) { setMessage("Customer details saved."); router.refresh(); }
      else if (body.customer?.id) { router.push("/workspace/customers/" + encodeURIComponent(body.customer.id)); router.refresh(); }
      else throw new Error("Customer details could not be saved. Please try again.");
    } catch (error) {
      setFailed(true);
      setMessage(error instanceof TypeError ? "Connection interrupted. Check the customer list before trying again." : error instanceof Error ? error.message : "Please try again.");
    } finally { setBusy(false); }
  }

  function field(name: string, label: string, value: string, maxLength: number, required = true, type = "text", hint?: string) {
    return <label className={styles.field}>{label}
      <input name={name} type={type} defaultValue={value} required={required} maxLength={maxLength} aria-invalid={Boolean(issues[name])} aria-describedby={issues[name] ? name + "-error" : hint ? name + "-hint" : undefined} />
      {hint && <span className={styles.muted} id={name + "-hint"}>{hint}</span>}
      {issues[name] && <span className={styles.errorText} id={name + "-error"}>{issues[name]}</span>}
    </label>;
  }

  return <form method="post" onSubmit={submit} className={styles.form} aria-label={customer ? "Edit customer" : "Add customer"} aria-busy={busy || !ready}>
    {field("fullName", "Full name", customer?.fullName || "", 120)}
    {field("email", "Email address (optional)", customer?.email || "", 254, false, "email")}
    {field("phone", "Phone number (optional)", customer?.phone || "", 50, false, "tel")}
    <label className={styles.field}>Notes (optional)
      <textarea name="notes" defaultValue={customer?.notes || ""} maxLength={2000} rows={5} aria-invalid={Boolean(issues.notes)} aria-describedby={issues.notes ? "notes-error" : "notes-hint"} />
      <span className={styles.muted} id="notes-hint">Record general preferences and other relevant notes that help you serve this customer.</span>
      {issues.notes && <span className={styles.errorText} id="notes-error">{issues.notes}</span>}
    </label>
    <button className={styles.button} disabled={!ready || busy}>{busy ? "Saving..." : customer ? "Save customer" : "Add customer"}</button>
    {message && <p role={failed ? "alert" : "status"} className={failed ? styles.errorText : styles.status}>{message}</p>}
    <div className={styles.links}><Link href={customer ? "/workspace/customers/" + encodeURIComponent(customer.id) : "/workspace/customers"}>{customer ? "Back to customer details" : "Back to customers"}</Link></div>
  </form>;
}
