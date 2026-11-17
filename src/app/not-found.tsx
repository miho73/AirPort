"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

export default function NotFound() {
  const pathname = usePathname();
  let shown = pathname;
  try { shown = decodeURIComponent(pathname); } catch {}
  return (
    <main className="center">
      <div className="card">
        <h1>경로를 찾을 수 없습니다</h1>
        <p className="muted" style={{ wordBreak: "break-all", margin: 0 }}>{shown}</p>
        <p className="muted" style={{ margin: 0 }}>해당 폴더나 파일이 존재하지 않습니다.</p>
        <Link href="/">홈으로 이동</Link>
      </div>
    </main>
  );
}
