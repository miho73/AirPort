import fsp from "node:fs/promises";
import { notFound, redirect } from "next/navigation";
import { isAuthenticated } from "@/lib/auth";
import { netConfig } from "@/lib/net";
import { getConfig } from "@/lib/config";
import { resolvePath, safePath } from "@/lib/storage";
import LoginForm from "@/components/LoginForm";
import FileManager from "@/components/FileManager";

export const dynamic = "force-dynamic";

// /aaa/bbb/ccc → 저장소의 aaa/bbb/ccc 폴더를 표시 (로그인 필수)
export default async function Page({ params }: { params: Promise<{ path?: string[] }> }) {
  // 인증 전에는 경로의 존재 여부를 알려주지 않고 로그인 화면만 보여줌
  if (!(await isAuthenticated())) return <LoginForm net={netConfig()} />;

  const segs = (await params).path ?? [];
  let rel = "";
  if (segs.length) {
    let decoded: string;
    try {
      decoded = segs.map(decodeURIComponent).join("/");
    } catch {
      notFound();
    }
    const safe = safePath(decoded);
    if (!safe) notFound();
    rel = safe;

    const st = await fsp.stat(resolvePath(rel)).catch(() => null);
    if (!st) notFound();
    // 파일 경로로 접근하면 다운로드
    if (st.isFile()) redirect(`/api/files?name=${encodeURIComponent(rel)}`);
    if (!st.isDirectory()) notFound();
  }

  return <FileManager cwd={rel} net={netConfig()} maxUpload={getConfig().maxUploadBytes} />;
}
