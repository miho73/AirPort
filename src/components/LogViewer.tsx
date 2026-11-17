"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";

type Row = { id: number; ts: number; level: "debug" | "info" | "warn" | "error"; category: string; event: string; message: string; ip: string | null; ua: string | null; meta: string | null };
type Resp = { rows: Row[]; hasMore: boolean; counts: Record<string, number>; categories: string[]; available: boolean };

const LEVELS = [
  { v: "", label: "전체" },
  { v: "error", label: "오류" },
  { v: "warn,error", label: "경고 이상" },
  { v: "info", label: "정보" },
];

const HEADERS = ["시간", "수준", "분류", "이벤트", "내용", "IP", "User Agent"];
const DEFAULT_W = [138, 64, 84, 150, 420, 150, 150];
const MIN_W = 48;

const fmtTime = (ts: number) =>
  new Date(ts).toLocaleString("ko-KR", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });

export default function LogViewer() {
  const router = useRouter();
  const [rows, setRows] = useState<Row[]>([]);
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [cats, setCats] = useState<string[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [available, setAvailable] = useState(true);
  const [levels, setLevels] = useState("");
  const [category, setCategory] = useState("");
  const [q, setQ] = useState("");
  const [auto, setAuto] = useState(true);
  const [open, setOpen] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);
  const [widths, setWidths] = useState<number[]>(DEFAULT_W);
  const qRef = useRef(q);
  qRef.current = q;

  useEffect(() => {
    try {
      const w = JSON.parse(localStorage.getItem("airport_log_cols") ?? "null");
      if (Array.isArray(w) && w.length === DEFAULT_W.length && w.every((n) => typeof n === "number")) setWidths(w);
    } catch {}
  }, []);
  const saveWidths = (w: number[]) => { try { localStorage.setItem("airport_log_cols", JSON.stringify(w)); } catch {} };

  // 열 경계 드래그로 너비 조절 (더블클릭하면 해당 열 기본 너비로)
  function startResize(e: React.PointerEvent, i: number) {
    e.preventDefault();
    const el = e.currentTarget as HTMLElement;
    el.setPointerCapture(e.pointerId);
    const startX = e.clientX, startW = widths[i];
    let latest = widths;
    const move = (ev: PointerEvent) => {
      latest = widths.map((w, j) => (j === i ? Math.max(MIN_W, Math.round(startW + ev.clientX - startX)) : w));
      setWidths(latest);
    };
    const up = () => {
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointercancel", up);
      saveWidths(latest);
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
  }
  const resetWidth = (i: number) => setWidths((w) => { const n = w.map((x, j) => (j === i ? DEFAULT_W[i] : x)); saveWidths(n); return n; });
  const resetAll = () => { setWidths(DEFAULT_W); saveWidths(DEFAULT_W); };

  const fetchLogs = useCallback(
    async (before?: number) => {
      const p = new URLSearchParams({ limit: "100" });
      if (levels) p.set("levels", levels);
      if (category) p.set("category", category);
      if (qRef.current) p.set("q", qRef.current);
      if (before) p.set("before", String(before));
      const res = await fetch(`/api/logs?${p}`, { cache: "no-store" });
      if (res.status === 401) return router.refresh();
      const j: Resp = await res.json();
      setCounts(j.counts); setCats(j.categories); setHasMore(j.hasMore); setAvailable(j.available);
      setRows((prev) => (before ? [...prev, ...j.rows] : j.rows));
    },
    [levels, category, router],
  );

  const reload = useCallback(async () => { setLoading(true); await fetchLogs(); setLoading(false); }, [fetchLogs]);
  useEffect(() => { reload(); }, [reload]);
  useEffect(() => {
    if (!auto) return;
    const t = setInterval(() => fetchLogs(), 5000);
    return () => clearInterval(t);
  }, [auto, fetchLogs]);

  return (
    <div className="logs-page">
      <header className="logs-head">
        <Link href="/" className="tb text">‹ 파일</Link>
        <h1>시스템 로그</h1>
        <div className="log-counts">
          <span className="badge error">오류 {counts.error ?? 0}</span>
          <span className="badge warn">경고 {counts.warn ?? 0}</span>
          <span className="badge info">정보 {counts.info ?? 0}</span>
          <span className="muted">최근 24시간</span>
        </div>
      </header>

      <div className="logs-filters">
        <div className="seg">
          {LEVELS.map((l) => (
            <button key={l.v} className={levels === l.v ? "on" : ""} onClick={() => setLevels(l.v)}>{l.label}</button>
          ))}
        </div>
        <select value={category} onChange={(e) => setCategory(e.target.value)}>
          <option value="">모든 분류</option>
          {cats.map((c) => <option key={c} value={c}>{c}</option>)}
        </select>
        <form className="search" onSubmit={(e) => { e.preventDefault(); reload(); }}>
          <input placeholder="검색 (메시지, 이벤트, IP, 상세)" value={q} onChange={(e) => setQ(e.target.value)} />
        </form>
        <label className="auto"><input type="checkbox" checked={auto} onChange={(e) => setAuto(e.target.checked)} /> 자동 새로고침</label>
        <button className="tb text" onClick={reload} disabled={loading}>새로고침</button>
        <button className="tb text" onClick={resetAll} title="열 너비를 기본값으로">열 너비 초기화</button>
      </div>

      {!available && <p className="error pad">로그 DB를 열 수 없습니다. 서버 콘솔(docker logs)을 확인하세요.</p>}

      <div className="logs-table" style={{ ["--cols" as string]: widths.map((w) => `${w}px`).join(" "), ["--total" as string]: `${widths.reduce((a, b) => a + b, 0) + widths.length * 10 + 28}px` }}>
        <div className="lrow lhead">
          {HEADERS.map((h, i) => (
            <span key={h} className="th">
              {h}
              <i className="grip" title="드래그하여 너비 조절 · 더블클릭하면 초기화" onPointerDown={(e) => startResize(e, i)} onDoubleClick={() => resetWidth(i)} />
            </span>
          ))}
        </div>
        {rows.map((r) => (
          <div key={r.id} className={`lrow-wrap ${r.level}`}>
            <div className="lrow" onClick={() => setOpen(open === r.id ? null : r.id)}>
              <span className="mono">{fmtTime(r.ts)}</span>
              <span><i className={`badge ${r.level}`}>{r.level}</i></span>
              <span>{r.category}</span>
              <span className="mono">{r.event}</span>
              <span className="msg">{r.message}</span>
              <span className="mono ip" title={r.ip ?? ""}>{r.ip ?? "–"}</span>
              <span className="ua" title={r.ua ?? ""}>{shortUA(r.ua)}</span>
            </div>
            {open === r.id && (
              <pre className="detail">
{`id: ${r.id}
time: ${new Date(r.ts).toISOString()}
ip: ${r.ip ?? "-"}
user-agent: ${r.ua ?? "-"}
${r.meta ? "meta: " + safeJson(r.meta) : ""}`}
              </pre>
            )}
          </div>
        ))}
        {rows.length === 0 && <div className="empty">로그가 없습니다</div>}
      </div>
      {hasMore && (
        <div className="more"><button className="tb text" onClick={() => fetchLogs(rows[rows.length - 1]?.id)}>더 보기</button></div>
      )}
    </div>
  );
}

// User-Agent → "Chrome · macOS" 같은 짧은 표기 (원문은 title/상세에 표시)
function shortUA(ua: string | null) {
  if (!ua) return "–";
  const os = /iPhone|iPad/.test(ua) ? "iOS" : /Android/.test(ua) ? "Android" : /Windows/.test(ua) ? "Windows" : /Mac OS X|Macintosh/.test(ua) ? "macOS" : /Linux/.test(ua) ? "Linux" : "";
  const br = /Edg\//.test(ua) ? "Edge" : /OPR\//.test(ua) ? "Opera" : /Firefox\//.test(ua) ? "Firefox" : /Chrome\//.test(ua) ? "Chrome" : /Safari\//.test(ua) ? "Safari" : /curl\//.test(ua) ? "curl" : ua.split(/[ /]/)[0];
  return os ? `${br} · ${os}` : br;
}

function safeJson(s: string) {
  try { return JSON.stringify(JSON.parse(s), null, 2); } catch { return s; }
}
