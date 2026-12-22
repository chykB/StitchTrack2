import Link from "next/link";
import { notFound } from "next/navigation";
import { getDatabase } from "@/lib/db";
import { RequestError } from "@/lib/request";
import { requireWorkspaceBusiness } from "@/modules/business/server";
import { invitationSummary, listInvitations } from "@/modules/invitation/service";
import { requestTime } from "@/modules/invitation/clock";
import { customerClientAccess } from "@/modules/client-auth/customer-access";
import { customerProfile, getCustomer } from "@/modules/customer/service";
import { CustomerForm } from "@/components/customer/customer-form";
import { CustomerInvitations } from "@/components/customer/customer-invitations";
import styles from "@/components/business/workspace.module.css";

export const dynamic = "force-dynamic";

export default async function CustomerDetails({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { session } = await requireWorkspaceBusiness();
  const customer = await getCustomer(getDatabase(), session, id).catch((error: unknown) => {
    if (error instanceof RequestError && error.status === 404) notFound();
    throw error;
  });
  const profile = customerProfile(customer);
  const database = getDatabase();
  const [invitations, access] = await Promise.all([
    listInvitations(database, session, profile.id),
    customerClientAccess(database, session, profile.id),
  ]);
  const invitationViews = invitations.map(invitationSummary);
  const now = requestTime();
  return <><p><Link href="/workspace/customers">Back to customers</Link></p><h1>{profile.fullName}</h1>
    <p className={styles.muted}>Customer details</p>
    <section className={styles.card} aria-labelledby="customer-details-heading">
      <h2 id="customer-details-heading">Contact and notes</h2>
      <dl className={styles.details}>
        <dt>Full name</dt><dd>{profile.fullName}</dd>
        <dt>Email</dt><dd>{profile.email || "Not provided"}</dd>
        <dt>Phone</dt><dd>{profile.phone || "Not provided"}</dd>
        <dt>Notes</dt><dd className={styles.notes}>{profile.notes || "No notes"}</dd>
        <dt>Added</dt><dd>{profile.createdAt.slice(0, 10)}</dd>
        <dt>Last updated</dt><dd>{profile.updatedAt.slice(0, 10)}</dd>
      </dl>
    </section>
    <section className={styles.card} aria-labelledby="measurements-heading">
      <h2 id="measurements-heading">Measurements</h2>
      <p>Record a new measurement version or review the complete saved history. Saved versions cannot be edited.</p>
      <Link className={styles.button} href={"/workspace/customers/" + encodeURIComponent(profile.id) + "/measurements"}>Measurement history</Link>
    </section>
    <section className={styles.card} aria-labelledby="orders-heading">
      <h2 id="orders-heading">Orders</h2>
      <p>Create a draft order for this customer or review their existing orders and clothing items.</p>
      <div className={styles.links}>
        <Link href={"/workspace/customers/" + encodeURIComponent(profile.id) + "/orders"}>Customer orders</Link>
        <Link href={"/workspace/customers/" + encodeURIComponent(profile.id) + "/orders/new"}>Create draft order</Link>
      </div>
    </section>
    <CustomerInvitations
      customerId={profile.id}
      customerEmail={profile.email}
      invitations={invitationViews}
      access={access}
      now={now}
    />
    <section className={styles.card} aria-labelledby="edit-customer-heading">
      <h2 id="edit-customer-heading">Edit customer</h2>
      <p>Update the customer&apos;s details. Their identity and business relationship are preserved.</p>
      <CustomerForm customer={profile} />
    </section></>;
}
