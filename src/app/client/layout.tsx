import Link from "next/link";
import type { Metadata } from "next";
import styles from "@/components/client/client.module.css";

export const metadata: Metadata = {
  title: "Client portal | StitchTrack",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

export default function ClientLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className={styles.shell}>
      <a className={styles.skip} href="#client-main">
        Skip to content
      </a>
      <header className={styles.header}>
        <Link className={styles.brand} href="/">
          StitchTrack
        </Link>
        <nav aria-label="Client navigation" className={styles.nav}>
          <Link href="/client">Client portal</Link>
          <Link href="/client/login">Client sign in</Link>
          <Link href="/client/terms">Client terms</Link>
          <Link href="/auth/login">Tailor sign in</Link>
        </nav>
      </header>
      <main id="client-main" tabIndex={-1} className={styles.main}>
        <noscript>
          <p className={styles.status}>
            JavaScript is required to submit client forms securely. Enable
            JavaScript, then reload this page.
          </p>
        </noscript>
        {children}
      </main>
      <footer className={styles.footer}>
        <Link href="/client/terms">Client demonstration terms</Link>
        <Link href="/">Home</Link>
      </footer>
    </div>
  );
}
