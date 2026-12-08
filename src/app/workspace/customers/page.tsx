import { getDatabase } from "@/lib/db";
import { requireWorkspaceBusiness } from "@/modules/business/server";
import { customerProfile, listCustomers } from "@/modules/customer/service";
import { CustomerList } from "@/components/customer/customer-list";

export const dynamic = "force-dynamic";

export default async function Customers() {
  const { session } = await requireWorkspaceBusiness();
  const customers = await listCustomers(getDatabase(), session);
  return <><h1>Customers</h1><p>Find a customer by name, email address or phone number, or add a new record.</p>
    <CustomerList initial={customers.map(customerProfile)} /></>;
}
