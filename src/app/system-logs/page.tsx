import { isAuthenticated } from "@/lib/auth";
import { netConfig } from "@/lib/net";
import LoginForm from "@/components/LoginForm";
import LogViewer from "@/components/LogViewer";

export const dynamic = "force-dynamic";
export const metadata = { title: "Airport · 로그" };

export default async function LogsPage() {
  return (await isAuthenticated()) ? <LogViewer /> : <LoginForm net={netConfig()} />;
}
