"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";

const MAX_FILE_SIZE = 5 * 1024 ** 3; // 서버와 동일: 5GiB

type Entry = { name: string; type: "dir" | "file"; size: number; modified: number };
type Item = { file: File; rel: string }; // rel: 현재 폴더 기준 상대 경로
type Progress = {
  totalBytes: number;
  doneBytes: number;
  fileCount: number;
  fileIndex: number;
  current: string;
  curLoaded: number;
  curSize: number;
  startedAt: number;
  errors: string[];
  finished: boolean;
};

function fmtSize(n: number) {
  const u = ["B", "KB", "MB", "GB", "TB"];
  let i = 0;
  while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
  return `${n.toFixed(i ? 1 : 0)} ${u[i]}`;
}
function fmtTime(s: number) {
  if (!isFinite(s) || s < 0) return "–";
  s = Math.round(s);
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60);
  return h ? `${h}시간 ${m}분` : m ? `${m}분 ${s % 60}초` : `${s}초`;
}

// 드래그앤드롭된 폴더 트리를 재귀적으로 읽기 (webkitGetAsEntry)
function readAll(reader: FileSystemDirectoryReader): Promise<FileSystemEntry[]> {
  return new Promise((resolve, reject) => {
    const all: FileSystemEntry[] = [];
    const next = () =>
      reader.readEntries((batch) => {
        if (!batch.length) return resolve(all);
        all.push(...batch);
        next();
      }, reject);
    next();
  });
}
async function walk(entry: FileSystemEntry, prefix: string, out: Item[]) {
  if (entry.isFile) {
    const file = await new Promise<File>((res, rej) => (entry as FileSystemFileEntry).file(res, rej));
    out.push({ file, rel: prefix + entry.name });
  } else if (entry.isDirectory) {
    const children = await readAll((entry as FileSystemDirectoryEntry).createReader());
    for (const c of children) await walk(c, `${prefix}${entry.name}/`, out);
  }
}

const href = (p: string) => "/" + p.split("/").filter(Boolean).map(encodeURIComponent).join("/");

export default function FileManager({ cwd }: { cwd: string }) {
  const router = useRouter();
  const [entries, setEntries] = useState<Entry[]>([]);
  const [drag, setDrag] = useState(false);
  const [prog, setProg] = useState<Progress | null>(null);
  const [now, setNow] = useState(Date.now());
  const fileInput = useRef<HTMLInputElement>(null);
  const dirInput = useRef<HTMLInputElement>(null);
  const xhrRef = useRef<XMLHttpRequest | null>(null);
  const cancelled = useRef(false);
  const uploading = prog !== null && !prog.finished;

  const load = useCallback(
    async (dir = cwd) => {
      const res = await fetch(`/api/files?path=${encodeURIComponent(dir)}`, { cache: "no-store" });
      if (res.status === 401) return router.refresh(); // 세션 만료 → 로그인 화면
      if (!res.ok) return router.replace("/");
      setEntries((await res.json()).entries);
    },
    [cwd, router],
  );

  useEffect(() => { load(); }, [load]);

  // 속도/남은 시간 갱신용 타이머
  useEffect(() => {
    if (!uploading) return;
    const t = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(t);
  }, [uploading]);

  // 업로드 중 페이지 이탈 경고
  useEffect(() => {
    if (!uploading) return;
    const h = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", h);
    return () => window.removeEventListener("beforeunload", h);
  }, [uploading]);

  function sendOne(item: Item, onProgress: (loaded: number) => void): Promise<string | null> {
    return new Promise((resolve) => {
      const name = cwd ? `${cwd}/${item.rel}` : item.rel;
      const xhr = new XMLHttpRequest();
      xhrRef.current = xhr;
      xhr.open("PUT", `/api/files?name=${encodeURIComponent(name)}`);
      xhr.upload.onprogress = (e) => onProgress(e.loaded);
      xhr.onload = () => {
        if (xhr.status === 200) return resolve(null);
        if (xhr.status === 401) router.refresh();
        let msg = `업로드 실패 (${xhr.status})`;
        try { msg = JSON.parse(xhr.responseText).error ?? msg; } catch {}
        resolve(msg);
      };
      xhr.onerror = () => resolve("네트워크 오류");
      xhr.onabort = () => resolve("취소됨");
      xhr.send(item.file);
    });
  }

  async function upload(items: Item[]) {
    if (!items.length || uploading) return;
    cancelled.current = false;
    const totalBytes = items.reduce((s, i) => s + i.file.size, 0);
    const p: Progress = {
      totalBytes, doneBytes: 0, fileCount: items.length, fileIndex: 0,
      current: "", curLoaded: 0, curSize: 0, startedAt: Date.now(), errors: [], finished: false,
    };
    setProg({ ...p });
    let last = 0;

    for (let i = 0; i < items.length; i++) {
      if (cancelled.current) break;
      const it = items[i];
      p.fileIndex = i + 1; p.current = it.rel; p.curLoaded = 0; p.curSize = it.file.size;
      setProg({ ...p });
      if (it.file.size > MAX_FILE_SIZE) {
        p.errors.push(`${it.rel}: 5GB 초과`);
        p.doneBytes += it.file.size;
        continue;
      }
      const err = await sendOne(it, (loaded) => {
        p.curLoaded = loaded;
        const t = performance.now();
        if (t - last > 100) { last = t; setProg({ ...p }); } // 갱신 빈도 제한
      });
      if (err) p.errors.push(`${it.rel}: ${err}`);
      p.doneBytes += it.file.size;
      p.curLoaded = 0;
      setProg({ ...p });
      if (i % 20 === 19) load();
    }
    p.finished = true;
    p.current = "";
    setProg({ ...p });
    if (fileInput.current) fileInput.current.value = "";
    if (dirInput.current) dirInput.current.value = "";
    load();
  }

  function fromInput(list: FileList | null) {
    if (!list) return;
    upload(
      Array.from(list).map((file) => ({
        file,
        // 폴더 선택 시 webkitRelativePath에 "폴더/하위/파일" 형태로 들어옴
        rel: (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name,
      })),
    );
  }

  async function onDrop(e: React.DragEvent) {
    e.preventDefault();
    setDrag(false);
    // 비동기 작업 전에 동기적으로 엔트리를 확보해야 함
    const entries = Array.from(e.dataTransfer.items)
      .map((i) => i.webkitGetAsEntry())
      .filter((x): x is FileSystemEntry => !!x);
    const items: Item[] = [];
    for (const en of entries) await walk(en, "", items);
    upload(items);
  }

  async function remove(e: Entry) {
    const msg = e.type === "dir" ? `폴더 "${e.name}"와 안의 모든 파일을 삭제할까요?` : `"${e.name}" 파일을 삭제할까요?`;
    if (!confirm(msg)) return;
    const res = await fetch(`/api/files?name=${encodeURIComponent(cwd ? `${cwd}/${e.name}` : e.name)}`, { method: "DELETE" });
    if (res.status === 401) return router.refresh();
    load();
  }

  async function logout() {
    await fetch("/api/logout", { method: "POST" });
    router.refresh();
  }

  const crumbs = cwd ? cwd.split("/") : [];
  const sent = prog ? prog.doneBytes + prog.curLoaded : 0;
  const pct = prog && prog.totalBytes ? Math.min(100, (sent / prog.totalBytes) * 100) : 100;
  const curPct = prog && prog.curSize ? Math.min(100, (prog.curLoaded / prog.curSize) * 100) : 0;
  const elapsed = prog ? ((prog.finished ? now : now) - prog.startedAt) / 1000 : 0;
  const speed = elapsed > 0 ? sent / elapsed : 0;

  return (
    <main className="wrap">
      <header>
        <h1>Airport</h1>
        <button className="ghost" onClick={logout}>로그아웃</button>
      </header>

      <div
        className={`drop ${drag ? "on" : ""}`}
        onDragOver={(e) => { e.preventDefault(); setDrag(true); }}
        onDragLeave={() => setDrag(false)}
        onDrop={onDrop}
      >
        파일이나 폴더를 여기로 끌어놓으세요 (파일당 최대 5GB)
        <div className="pick">
          <button disabled={uploading} onClick={() => fileInput.current?.click()}>파일 선택</button>
          <button disabled={uploading} onClick={() => dirInput.current?.click()}>폴더 선택</button>
        </div>
        <input ref={fileInput} type="file" multiple hidden onChange={(e) => fromInput(e.target.files)} />
        <input
          ref={dirInput}
          type="file"
          hidden
          // @ts-expect-error webkitdirectory는 비표준 속성
          webkitdirectory=""
          onChange={(e) => fromInput(e.target.files)}
        />
      </div>

      {prog && (
        <section className="prog">
          <div className="row">
            <strong>
              {prog.finished ? (cancelled.current ? "업로드 취소됨" : "업로드 완료") : `업로드 중 ${prog.fileIndex}/${prog.fileCount}`}
            </strong>
            <span>{pct.toFixed(1)}%</span>
          </div>
          <div className="bar"><div style={{ width: `${pct}%` }} /></div>
          <div className="row muted small">
            <span>{fmtSize(sent)} / {fmtSize(prog.totalBytes)}</span>
            {!prog.finished && (
              <span>
                {fmtSize(speed)}/s · 남은 시간 {fmtTime(speed > 0 ? (prog.totalBytes - sent) / speed : Infinity)}
              </span>
            )}
          </div>
          {!prog.finished && prog.current && (
            <>
              <div className="row small current">
                <span className="name">{prog.current}</span>
                <span>{curPct.toFixed(0)}%</span>
              </div>
              <div className="bar thin"><div style={{ width: `${curPct}%` }} /></div>
            </>
          )}
          {prog.errors.length > 0 && (
            <ul className="errors">{prog.errors.slice(0, 10).map((m, i) => <li key={i}>{m}</li>)}
              {prog.errors.length > 10 && <li>…외 {prog.errors.length - 10}건</li>}</ul>
          )}
          <div className="row">
            {!prog.finished
              ? <button className="ghost" onClick={() => { cancelled.current = true; xhrRef.current?.abort(); }}>취소</button>
              : <button className="ghost" onClick={() => setProg(null)}>닫기</button>}
          </div>
        </section>
      )}

      <nav className="crumbs">
        <Link className="link" href="/">홈</Link>
        {crumbs.map((c, i) => (
          <span key={i}> / <Link className="link" href={href(crumbs.slice(0, i + 1).join("/"))}>{c}</Link></span>
        ))}
      </nav>

      <table>
        <thead><tr><th>이름</th><th>크기</th><th>수정일</th><th /></tr></thead>
        <tbody>
          {cwd && (
            <tr><td colSpan={4}><Link className="link" href={href(crumbs.slice(0, -1).join("/"))}>📁 ..</Link></td></tr>
          )}
          {entries.map((f) => (
            <tr key={f.name}>
              <td className="name">
                {f.type === "dir"
                  ? <Link className="link" href={href(cwd ? `${cwd}/${f.name}` : f.name)}>📁 {f.name}</Link>
                  : f.name}
              </td>
              <td>{f.type === "dir" ? "–" : fmtSize(f.size)}</td>
              <td>{new Date(f.modified).toLocaleString("ko-KR")}</td>
              <td className="actions">
                {f.type === "file" && (
                  <a href={`/api/files?name=${encodeURIComponent(cwd ? `${cwd}/${f.name}` : f.name)}`} download>다운로드</a>
                )}
                <button className="danger" onClick={() => remove(f)}>삭제</button>
              </td>
            </tr>
          ))}
          {entries.length === 0 && <tr><td colSpan={4} className="muted empty">비어 있습니다</td></tr>}
        </tbody>
      </table>
    </main>
  );
}
