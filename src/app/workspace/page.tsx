import Link from "next/link";
import { requireWorkspaceBusiness } from "@/modules/business/server";
import styles from "@/components/business/workspace.module.css";
export default async function Workspace() {
  const { business } = await requireWorkspaceBusiness();
  return <><h1>{business.name}</h1><p>Your business workspace</p>
    <section className={styles.card} aria-labelledby="profile-heading"><h2 id="profile-heading">Business profile</h2>
      <dl className={styles.details}><dt>Contact email</dt><dd>{business.contactEmail}</dd><dt>Phone</dt><dd>{business.phone || "Not provided"}</dd><dt>Timezone</dt><dd>{business.timezone}</dd></dl>
    </section>
    <section className={styles.card} aria-labelledby="next-heading"><h2 id="next-heading">Continue setup</h2>
      <p>Your profile is ready. Manage customers and draft orders, review subscription setup information, or update your account settings.</p>
      <div className={styles.links}><Link href="/workspace/customers">Manage customers</Link><Link href="/workspace/orders">Review orders</Link><Link href="/workspace/business">Edit business profile</Link><Link href="/workspace/subscription">Review subscription setup</Link></div>
    </section></>;
}
