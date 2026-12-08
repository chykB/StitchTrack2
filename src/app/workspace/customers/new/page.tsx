import Link from "next/link";
import { requireWorkspaceBusiness } from "@/modules/business/server";
import { CustomerForm } from "@/components/customer/customer-form";

export const dynamic = "force-dynamic";

export default async function NewCustomer() {
  await requireWorkspaceBusiness();
  return <><p><Link href="/workspace/customers">Back to customers</Link></p><h1>Add customer</h1>
    <p>Record a customer&apos;s name and optional contact details. Matching details do not merge separate customer records.</p>
    <CustomerForm /></>;
}
