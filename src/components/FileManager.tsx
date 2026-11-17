"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";

type FileInfo = { name: string; size: number; modified: number };
type Upload = { name: string; pct: number; error?: string };

function fmtSize(n: number) {
  const u = ["B", "KB", "MB", "GB", "TB"];
  let i = 0;
  while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
  return `${n.toFixed(i ? 1 : 0)} ${u[i]}`;
}

export default function FileManager() {
  const router = useRouter();
  const [files, setFiles] = useState<FileInfo[]>([]);
  const [uploads, setUploads] = useState<Upload[]>([]);
  const [drag, setDrag] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    const res = await fetch("/api/files", { cache: "no-store" });
    if (res.status === 401) return router.refresh(); // 세션 만료 → 로그인 화면
    setFiles((await res.json()).files);
  }, [router]);

  useEffect(() => { load(); }, [load]);

  function uploadOne(file: File) {
    return new Promise<void>((resolve) => {
      const upd = (p: Partial<Upload>) =>
        setUploads((u) => u.map((x) => (x.name === file.name ? { ...x, ...p } : x)));
      setUploads((u) => [...u.filter((x) => x.name !== file.name), { name: file.name, pct: 0 }]);
      const xhr = new XMLHttpRequest();
      xhr.open("PUT", `/api/files?name=${encodeURIComponent(file.name)}`);
      xhr.upload.onprogress = (e) => e.lengthComputable && upd({ pct: Math.round((e.loaded / e.total) * 100) });
      xhr.onload = () => {
        if (xhr.status === 401) router.refresh();
        if (xhr.status === 200) {
          setUploads((u) => u.filter((x) => x.name !== file.name));
        } else {
          let msg = "업로드 실패";
          try { msg = JSON.parse(xhr.responseText).error ?? msg; } catch {}
          upd({ error: msg });
        }
        resolve();
      };
      xhr.onerror = () => { upd({ error: "네트워크 오류" }); resolve(); };
      xhr.send(file);
    });
  }

  async function handleFiles(list: FileList | null) {
    if (!list) return;
    for (const f of Array.from(list)) {
      await uploadOne(f);
      await load();
    }
    if (input.current) input.current.value = "";
  }

  async function remove(name: string) {
    if (!confirm(`"${name}" 파일을 삭제할까요?`)) return;
    const res = await fetch(`/api/files?name=${encodeURIComponent(name)}`, { method: "DELETE" });
    if (res.status === 401) return router.refresh();
    load();
  }

  async function logout() {
    await fetch("/api/logout", { method: "POST" });
    router.refresh();
  }

  return (
    <main className="wrap">
      <header>
        <h1>AirPacket</h1>
        <button className="ghost" onClick={logout}>로그아웃</button>
      </header>

      <div
        className={`drop ${drag ? "on" : ""}`}
        onDragOver={(e) => { e.preventDefault(); setDrag(true); }}
        onDragLeave={() => setDrag(false)}
        onDrop={(e) => { e.preventDefault(); setDrag(false); handleFiles(e.dataTransfer.files); }}
        onClick={() => input.current?.click()}
      >
        파일을 여기로 끌어놓거나 클릭하여 업로드
        <input ref={input} type="file" multiple hidden onChange={(e) => handleFiles(e.target.files)} />
      </div>

      {uploads.map((u) => (
        <div key={u.name} className="upload">
          <span>{u.name}</span>
          {u.error ? <span className="error">{u.error}</span> : <span>{u.pct}%</span>}
          <div className="bar"><div style={{ width: `${u.pct}%` }} /></div>
        </div>
      ))}

      <table>
        <thead><tr><th>이름</th><th>크기</th><th>수정일</th><th /></tr></thead>
        <tbody>
          {files.map((f) => (
            <tr key={f.name}>
              <td className="name">{f.name}</td>
              <td>{fmtSize(f.size)}</td>
              <td>{new Date(f.modified).toLocaleString("ko-KR")}</td>
              <td className="actions">
                <a href={`/api/files?name=${encodeURIComponent(f.name)}`} download>다운로드</a>
                <button className="danger" onClick={() => remove(f.name)}>삭제</button>
              </td>
            </tr>
          ))}
          {files.length === 0 && <tr><td colSpan={4} className="muted empty">파일이 없습니다</td></tr>}
        </tbody>
      </table>
    </main>
  );
}
