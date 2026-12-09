import { Fragment } from "react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getDatabase } from "@/lib/db";
import { RequestError } from "@/lib/request";
import { requireWorkspaceBusiness } from "@/modules/business/server";
import { customerProfile, getCustomer } from "@/modules/customer/service";
import { listMeasurements, measurementProfile } from "@/modules/measurement/service";
import { formatMeasurementDate } from "@/modules/measurement/format";
import { MEASUREMENT_UNIT_LABELS } from "@/modules/measurement/validation";
import { MeasurementForm } from "@/components/measurement/measurement-form";
import styles from "@/components/business/workspace.module.css";

export const dynamic = "force-dynamic";

export default async function MeasurementHistory({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { session, business } = await requireWorkspaceBusiness();
  const database = getDatabase();
  const customer = await getCustomer(database, session, id).catch((error: unknown) => {
    if (error instanceof RequestError && error.status === 404) notFound();
    throw error;
  });
  const versions = (await listMeasurements(database, session, id)).map(measurementProfile);
  const profile = customerProfile(customer);

  return <>
    <p><Link href={"/workspace/customers/" + encodeURIComponent(profile.id)}>Back to customer</Link></p>
    <h1>Measurement history</h1>
    <p className={styles.muted}>{profile.fullName}</p>

    <section className={styles.card} aria-labelledby="record-measurement-heading">
      <h2 id="record-measurement-heading">Record a measurement version</h2>
      <p>Saved versions cannot be edited. To correct a measurement, record a new version; earlier versions stay unchanged for order and agreement history.</p>
      <MeasurementForm customerId={profile.id} />
    </section>

    <section className={styles.card} aria-labelledby="saved-measurements-heading">
      <h2 id="saved-measurements-heading">Saved versions</h2>
      {versions.length === 0
        ? <p className={styles.status}>No measurement versions have been recorded for this customer yet.</p>
        : <ol className={styles.customerList}>
            {versions.map((version) => {
              const label = MEASUREMENT_UNIT_LABELS[version.unit];
              return <li className={styles.customerItem} key={version.id}>
                <h3>Version {version.version}</h3>
                <p className={styles.muted}>Recorded {formatMeasurementDate(version.recordedAt, business.timezone)} · {label.name} ({label.abbreviation})</p>
                <dl className={styles.details}>
                  {version.entries.map((entry) => <Fragment key={entry.name}>
                    <dt>{entry.name}</dt>
                    <dd>{entry.value} {label.abbreviation}</dd>
                  </Fragment>)}
                </dl>
                {version.note && <p className={styles.notes}>Note: {version.note}</p>}
              </li>;
            })}
          </ol>}
      <p className={styles.muted}>Saved versions are read-only. They can be referenced by future orders and agreements without their values changing.</p>
    </section>
  </>;
}
