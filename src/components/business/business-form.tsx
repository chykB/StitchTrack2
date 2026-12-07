"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { createBusinessSchema, updateBusinessSchema, type BusinessProfile } from "@/modules/business/validation";
import { useHydrated } from "@/lib/use-hydrated";
import styles from "./workspace.module.css";
export function BusinessForm({ business }: { business?: BusinessProfile & { id: string } }) {
  const router = useRouter();
  const ready = useHydrated();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [failed, setFailed] = useState(false);
  const [issues, setIssues] = useState<Record<string, string>>({});
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); if (!ready || busy) return;
    const form = new FormData(event.currentTarget);
    const input = { name: form.get("name"), contactEmail: form.get("contactEmail"), phone: form.get("phone"), timezone: form.get("timezone") };
    const parsed = (business ? updateBusinessSchema : createBusinessSchema).safeParse(input);
    setMessage(""); setIssues({}); setFailed(false);
    if (!parsed.success) {
      const errors: Record<string, string> = {};
      for (const issue of parsed.error.issues) errors[String(issue.path[0])] = issue.path[0] === "timezone" ? "Enter a valid timezone, such as Africa/Lagos." : "Check this field and its maximum length.";
      setIssues(errors); setFailed(true); setMessage("Check the highlighted fields."); return;
    }
    setBusy(true);
    try {
      const response = await fetch(business ? "/api/business/" + encodeURIComponent(business.id) : "/api/business", {
        method: business ? "PATCH" : "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(parsed.data),
      });
      if (response.status === 401) { router.push("/auth/login"); router.refresh(); return; }
      if (response.status === 403) throw new Error("This request is not permitted. Verify your email and try again.");
      if (response.status === 409) throw new Error("Your business is already set up. Open your workspace to review it.");
      if (!response.ok) throw new Error(response.status === 400 ? "Check your business details and try again." : "Business details could not be saved. Please try again.");
      if (business) { setMessage("Business details saved."); router.refresh(); }
      else { router.push("/workspace"); router.refresh(); }
    } catch (error) {
      setFailed(true); setMessage(error instanceof TypeError ? "Connection interrupted. Try again with the same details; your business will not be duplicated." : error instanceof Error ? error.message : "Please try again.");
    } finally { setBusy(false); }
  }
  function field(name: string, label: string, value: string, maxLength: number, required = true, type = "text", hint?: string) {
    return <label className={styles.field}>{label}
      <input name={name} type={type} defaultValue={value} required={required} maxLength={maxLength} aria-invalid={Boolean(issues[name])} aria-describedby={issues[name] ? name + "-error" : hint ? name + "-hint" : undefined} />
      {hint && <span className={styles.muted} id={name + "-hint"}>{hint}</span>}
      {issues[name] && <span className={styles.errorText} id={name + "-error"}>{issues[name]}</span>}
    </label>;
  }
  return <form method="post" onSubmit={submit} className={styles.form} aria-label={business ? "Business settings" : "Business setup"} aria-busy={busy || !ready}>
    {field("name", "Business name", business?.name || "", 120)}
    {field("contactEmail", "Business contact email", business?.contactEmail || "", 254, true, "email")}
    {field("phone", "Phone number (optional)", business?.phone || "", 50, false, "tel")}
    {field("timezone", "Business timezone", business?.timezone || "Africa/Lagos", 100, true, "text", "Use an IANA timezone, such as Africa/Lagos or Europe/London. This will control delivery reminder scheduling.")}
    <button className={styles.button} disabled={!ready || busy}>{busy ? "Saving..." : business ? "Save business details" : "Create business"}</button>
    {message && <p role={failed ? "alert" : "status"} className={failed ? styles.errorText : styles.status}>{message}</p>}
    <Link href="/workspace">Back to workspace</Link>
  </form>;
}
