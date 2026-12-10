import Link from "next/link";
import { getWorkspace } from "@/modules/business/server";
import styles from "@/components/business/workspace.module.css";
export const dynamic = "force-dynamic";
export default async function WorkspaceLayout({ children }: { children: React.ReactNode }) {
  const { business } = await getWorkspace();
  return <div className={styles.shell}><a className={styles.skip} href="#workspace-main">Skip to content</a>
    <header className={styles.header}><Link className={styles.brand} href="/workspace">StitchTrack</Link>
      <nav aria-label="Workspace navigation" className={styles.nav}>
        <Link href="/workspace">Workspace</Link>
        <Link href={business ? "/workspace/business" : "/workspace/setup"}>{business ? "Business settings" : "Business setup"}</Link>
        <Link href="/workspace/customers">Customers</Link>
        <Link href="/workspace/orders">Orders</Link>
        <Link href="/workspace/subscription">Subscription setup</Link>
        <Link href="/workspace/account">Account settings</Link>
      </nav>
    </header><main id="workspace-main" tabIndex={-1} className={styles.main}>
      <noscript><p className={styles.status}>JavaScript is required to submit workspace forms securely. Enable JavaScript, then reload this page.</p></noscript>
      {children}
    </main></div>;
}
