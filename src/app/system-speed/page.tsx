import { isAuthenticated } from "@/lib/auth";
import { netConfig } from "@/lib/net";
import LoginForm from "@/components/LoginForm";
import SpeedTest from "@/components/SpeedTest";

export const dynamic = "force-dynamic";
export const metadata = { title: "Airport · 속도 측정" };

export default async function SpeedPage() {
  return (await isAuthenticated()) ? <SpeedTest net={netConfig()} /> : <LoginForm net={netConfig()} />;
}
