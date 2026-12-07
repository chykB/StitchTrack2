import { redirect } from "next/navigation";
import { getWorkspace } from "@/modules/business/server";
import { BusinessForm } from "@/components/business/business-form";
export default async function BusinessSetup() {
  const { business } = await getWorkspace();
  if (business) redirect("/workspace");
  return <><h1>Set up your business</h1><p>Add your business profile to begin. Each tailor account can own one business.</p><BusinessForm /></>;
}
