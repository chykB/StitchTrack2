import { requireWorkspaceBusiness } from "@/modules/business/server";
import { businessProfile } from "@/modules/business/service";
import { BusinessForm } from "@/components/business/business-form";
export default async function BusinessSettings() {
  const { business } = await requireWorkspaceBusiness();
  return <><h1>Business settings</h1><p>Keep your contact details and timezone up to date.</p><BusinessForm business={businessProfile(business)} /></>;
}
