import Link from "next/link";
import { notFound } from "next/navigation";
import { getDatabase } from "@/lib/db";
import { RequestError } from "@/lib/request";
import { requireWorkspaceBusiness } from "@/modules/business/server";
import { customerProfile, getCustomer } from "@/modules/customer/service";
import { listMeasurementOptions } from "@/modules/order/service";
import { OrderCreateForm } from "@/components/order/order-create-form";

export const dynamic = "force-dynamic";

export default async function NewOrder({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { session, business } = await requireWorkspaceBusiness();
  const database = getDatabase();
  const customer = await getCustomer(database, session, id).catch((error: unknown) => {
    if (error instanceof RequestError && error.status === 404) notFound();
    throw error;
  });
  const profile = customerProfile(customer);
  const measurementOptions = await listMeasurementOptions(database, session, id);

  return (
    <>
      <p>
        <Link href={"/workspace/customers/" + encodeURIComponent(profile.id) + "/orders"}>
          Back to orders
        </Link>
      </p>
      <h1>New draft order for {profile.fullName}</h1>
      <p>
        Add clothing items with draft descriptions, notes, proposed prices, proposed delivery dates and
        saved measurement versions. The order and its clothing items are saved together.
      </p>
      <OrderCreateForm
        customerId={profile.id}
        measurementOptions={measurementOptions}
        timezone={business.timezone}
      />
    </>
  );
}
