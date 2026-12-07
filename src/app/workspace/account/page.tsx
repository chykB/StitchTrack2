import { getWorkspace } from "@/modules/business/server";
import { AccountControls } from "@/components/auth/views";
import styles from "@/components/auth/auth.module.css";
export default async function AccountSettings() {
  const { session: { user, session } } = await getWorkspace();
  return <div className={styles.card}><h1>Account settings</h1><p>{user.email} &middot; Verified</p>
    <p>This session expires on {new Date(session.expiresAt).toISOString().slice(0, 10)}. Sessions do not renew automatically.</p>
    <AccountControls name={user.name} /></div>;
}
