import Link from "next/link";
import type { Metadata } from "next";
import styles from "@/components/auth/auth.module.css";
export const metadata: Metadata = { title: "Your account | StitchTrack", robots: { index: false, follow: false }, referrer: "no-referrer" };
export default function AuthLayout({ children }: { children: React.ReactNode }) {
  return <div className={styles.shell}>
    <aside className={styles.aside}><Link href="/" className={styles.brand}>st. <span>StitchTrack</span></Link>
      <div><p className={styles.eyebrow}>Made for the craft</p><h2>A little care.<br />In every detail.</h2><p>A thoughtful place to begin bringing your tailoring work together.</p></div>
      <p className={styles.note}>A personal portfolio demonstration. Synthetic data only.</p>
    </aside>
    <div className={styles.content}><a className={styles.skip} href="#auth-main">Skip to form</a>
      <main id="auth-main" className={styles.card} tabIndex={-1}>
        <noscript><p className={styles.status}>JavaScript is required to submit account forms securely. Enable JavaScript, then reload this page.</p></noscript>
        {children}
      </main>
      <nav className={styles.footer} aria-label="Authentication policies"><Link href="/auth/terms">Platform Terms</Link><Link href="/auth/privacy">Privacy Notice</Link><Link href="/">Home</Link></nav>
    </div>
  </div>;
}
