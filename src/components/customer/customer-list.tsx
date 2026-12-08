"use client";
import Link from "next/link";
import { useState, type FormEvent } from "react";
import { useHydrated } from "@/lib/use-hydrated";
import type { CustomerProfile } from "@/modules/customer/validation";
import styles from "@/components/business/workspace.module.css";

export function CustomerList({ initial }: { initial: CustomerProfile[] }) {
  const ready = useHydrated();
  const [items, setItems] = useState(initial);
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [message, setMessage] = useState("");

  async function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!ready || busy) return;
    setBusy(true); setFailed(false); setMessage("");
    try {
      // The term travels in the POST body so it never appears in request URLs or logs.
      const response = await fetch("/api/customers/search", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ query: query.trim() }),
      });
      if (response.status === 401) throw new Error("Your session has expired. Sign in again.");
      if (response.status === 403) throw new Error("Verify your email to continue.");
      if (response.status === 409) throw new Error("Set up your business before managing customers.");
      if (response.status === 400) throw new Error("Enter a shorter customer search.");
      if (!response.ok) throw new Error("Customer search is temporarily unavailable. Please try again.");
      const body = await response.json() as { customers?: CustomerProfile[] };
      if (!Array.isArray(body.customers)) throw new Error("Customer search is temporarily unavailable. Please try again.");
      setItems(body.customers);
    } catch (error) {
      setFailed(true); setMessage(error instanceof Error ? error.message : "Please try again.");
    } finally { setBusy(false); }
  }

  function clear() {
    setQuery(""); setItems(initial); setFailed(false); setMessage("");
  }

  return <>
    <div className={styles.toolbar}>
      <form method="post" onSubmit={search} className={styles.searchForm} aria-label="Search customers" aria-busy={busy || !ready}>
        <label className={styles.field}>Search customers
          <input name="q" type="search" value={query} onChange={(event) => setQuery(event.target.value)} maxLength={120} placeholder="Name, email or phone" />
          <span className={styles.muted}>Search by name, email address or phone number.</span>
        </label>
        <div className={styles.links}>
          <button className={styles.button} disabled={!ready || busy}>{busy ? "Searching..." : "Search"}</button>
          <button type="button" className={styles.secondaryButton} onClick={clear} disabled={!ready || busy}>Clear</button>
        </div>
      </form>
      <Link className={styles.button} href="/workspace/customers/new">Add customer</Link>
    </div>
    {message && <p role={failed ? "alert" : "status"} className={failed ? styles.errorText : styles.status}>{message}</p>}
    {items.length === 0 ? <p className={styles.status}>{query.trim() ? "No customers match your search." : "No customers yet. Add your first customer to get started."}</p> :
      <ul className={styles.customerList}>{items.map((customer) => <li className={styles.customerItem} key={customer.id}>
        <Link href={"/workspace/customers/" + encodeURIComponent(customer.id)}>{customer.fullName}</Link>
        <p className={styles.muted}>{[customer.email, customer.phone].filter(Boolean).join(" · ") || "No contact details"}</p>
      </li>)}</ul>}
  </>;
}
