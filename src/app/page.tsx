import { isAuthenticated } from "@/lib/auth";
import LoginForm from "@/components/LoginForm";
import FileManager from "@/components/FileManager";

export const dynamic = "force-dynamic";

export default async function Home() {
  return (await isAuthenticated()) ? <FileManager /> : <LoginForm />;
}
