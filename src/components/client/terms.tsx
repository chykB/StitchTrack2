import type { ClientTermsSection } from "@/modules/client-auth/terms";
import styles from "./client.module.css";

export type ClientTermsContent = {
  version: string;
  title: string;
  notice: string;
  sections: readonly ClientTermsSection[];
};

// Renders the canonical demonstration Terms document supplied by the server.
// The wording is never duplicated or invented here, so the displayed version
// always matches the version recorded by acceptance.
export function ClientTermsDocument({ terms }: { terms: ClientTermsContent }) {
  return (
    <section className={styles.terms} aria-labelledby="client-terms-heading">
      <h2 id="client-terms-heading">{terms.title}</h2>
      <p className={styles.notice}>{terms.notice}</p>
      <p className={styles.muted}>
        Version {terms.version}. Demonstration terms only; not legally approved
        production Terms.
      </p>
      {terms.sections.map((section) => (
        <section key={section.heading} aria-labelledby={"client-terms-" + section.heading}>
          <h3 id={"client-terms-" + section.heading}>{section.heading}</h3>
          {section.paragraphs.map((paragraph, index) => (
            <p key={index}>{paragraph}</p>
          ))}
        </section>
      ))}
    </section>
  );
}
