import { notFound } from "next/navigation";
import { isAuthView } from "@/modules/auth/policy";
import { AuthViewContent } from "@/components/auth/views";
export default async function AuthPage({ params }: { params: Promise<{ view: string }> }) {
  const { view } = await params;
  if (!isAuthView(view)) notFound();
  return <AuthViewContent key={view} view={view} />;
}
