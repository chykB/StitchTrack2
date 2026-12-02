import Link from "next/link";
import { requireVerifiedTailor } from "@/modules/auth/session";
import { AccountControls } from "@/components/auth/views";
import styles from "@/components/auth/auth.module.css";
export const dynamic = "force-dynamic";
export default async function Workspace() {
  const { user, session } = await requireVerifiedTailor();
  return <div className={styles.content}><main className={styles.card}><Link href="/">StitchTrack</Link><h1>Your account is ready.</h1><p>You are signed in with a verified email. This is an authentication checkpoint; the business workspace has not been implemented.</p><h2>Account settings</h2><p>{user.email} ? Verified</p><p className={styles.muted}>This session expires on {new Date(session.expiresAt).toISOString().slice(0, 10)}. Sessions do not renew automatically.</p><AccountControls name={user.name} /></main></div>;
}
