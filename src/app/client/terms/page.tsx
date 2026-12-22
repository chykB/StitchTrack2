import Link from "next/link";
import { CLIENT_TERMS_DOCUMENT } from "@/modules/client-auth/terms";
import { ClientTermsDocument } from "@/components/client/terms";
import styles from "@/components/client/client.module.css";

export const metadata = {
  title: "Client Terms | StitchTrack",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

export default function ClientTermsPage() {
  return (
    <>
      <p className={styles.eyebrow}>Demonstration document</p>
      <h1>Client Terms</h1>
      <p>
        These terms apply to the StitchTrack client portal. They are
        demonstration terms for a portfolio application and are not legally
        approved production Terms.
      </p>
      <ClientTermsDocument terms={CLIENT_TERMS_DOCUMENT} />
      <div className={styles.actions}>
        <Link className={styles.button} href="/client/login">
          Client sign in
        </Link>
      </div>
    </>
  );
}
