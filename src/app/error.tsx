"use client";
import Link from "next/link";
export default function ApplicationError({ reset }: { reset: () => void }) {
  return <main style={{ padding: "2rem" }}><h1>Page unavailable</h1><p role="alert">We could not load this page. Please try again.</p><button onClick={reset}>Try again</button><p><Link href="/auth/login">Back to sign in</Link></p></main>;
}
