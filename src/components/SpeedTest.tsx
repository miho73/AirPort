"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { EthernetPort, Globe } from "lucide-react";
import NetSwitch, { type NetConfig } from "./NetSwitch";

// ───────── 측정 설정 ─────────
const STREAMS = 4;                      // 동시 연결 수 (파일 업로드와 같은 병렬도)
const PHASE_MS = 8_000;                 // 다운로드/업로드 각각 측정 시간
const WARMUP_MS = 1_500;                // 처음 구간(TCP 속도 올라가는 중)은 결과 계산에서 제외
const SAMPLE_MS = 250;                  // 그래프 표본 간격
const PINGS = 10;
const DOWN_REQ = 1024 ** 3;             // 다운로드 요청 1회 크기(시간이 되면 중단되므로 넉넉히)
const UP_CHUNK = 90 * 1024 * 1024;      // 업로드 요청 1회 크기: Cloudflare 요청 제한(100MB) 바로 아래

type Phase = "idle" | "ping" | "down" | "up" | "done" | "error";
type Pt = [t: number, mbps: number];
type Result = { pingMs: number | null; jitterMs: number | null; downMbps: number | null; upMbps: number | null };
type HistItem = { ts: number; ip: string | null; path?: string; device?: string | null; pingMs?: number | null; jitterMs?: number | null; downMbps?: number | null; upMbps?: number | null };

class HttpErr extends Error { constructor(public status: number) { super(`HTTP ${status}`); } }
const sleep = (ms: number, signal?: AbortSignal) => new Promise<void>((r) => {
  const t = setTimeout(r, ms);
  signal?.addEventListener("abort", () => { clearTimeout(t); r(); }, { once: true });
});

const fmtMbps = (v: number | null | undefined) => (v == null ? "–" : v >= 100 ? Math.round(v).toString() : v >= 10 ? v.toFixed(1) : v.toFixed(2));
const fmtMBs = (v: number | null | undefined) => (v == null ? "" : `${(v / 8).toFixed(v / 8 >= 10 ? 0 : 1)} MB/s`);
const fmtMs = (v: number | null | undefined) => (v == null ? "–" : v >= 10 ? Math.round(v).toString() : v.toFixed(1));
const fmtTs = (ts: number) => {
  const d = new Date(ts), p = (n: number) => String(n).padStart(2, "0");
  return `${d.getMonth() + 1}/${d.getDate()} ${p(d.getHours())}:${p(d.getMinutes())}`;
};
const fmtTick = (v: number) => (v >= 10 ? Math.round(v).toLocaleString("en-US") : String(Number(v.toFixed(2))));

// 업로드용 랜덤 데이터 (압축/중복 제거로 결과가 부풀려지지 않도록). 한 번 만들어 모든 요청에 재사용
let upBlob: Blob | null = null;
function uploadBlob(): Blob {
  if (upBlob) return upBlob;
  const part = new Uint8Array(1024 * 1024);
  for (let o = 0; o < part.length; o += 65536) crypto.getRandomValues(part.subarray(o, o + 65536));
  upBlob = new Blob(Array.from({ length: UP_CHUNK / part.length }, () => part), { type: "application/octet-stream" });
  return upBlob;
}

// 한 구간(다운로드/업로드) 측정: STREAMS개 연결을 PHASE_MS 동안 반복 → 워밍업 이후 평균 속도
async function measure(
  stream: (add: (n: number) => void, signal: AbortSignal) => Promise<void>,
  onSample: (p: Pt) => void,
  outer: AbortSignal,
): Promise<{ mbps: number | null; bytes: number }> {
  const ac = new AbortController();
  const stop = () => ac.abort();
  outer.addEventListener("abort", stop, { once: true });
  let total = 0, fatal: unknown = null;
  const add = (n: number) => { if (n > 0) total += n; };
  const t0 = performance.now();
  const loops = Array.from({ length: STREAMS }, async () => {
    while (!ac.signal.aborted) {
      try { await stream(add, ac.signal); }
      catch (e) {
        if (ac.signal.aborted) break;
        if (e instanceof HttpErr && (e.status === 409 || e.status === 401 || e.status === 403)) { fatal = e; ac.abort(); break; }
        await sleep(300, ac.signal); // 일시적 오류: 잠시 뒤 다시
      }
    }
  });
  // 1초 이동 평균으로 그래프 표본
  const hist: { t: number; b: number }[] = [{ t: t0, b: 0 }];
  let warm: { t: number; b: number } | null = null;
  const timer = setInterval(() => {
    const now = performance.now();
    hist.push({ t: now, b: total });
    const ref = hist.find((h) => now - h.t <= 1000) ?? hist[0];
    if (now - ref.t > 0) onSample([(now - t0) / 1000, ((total - ref.b) * 8) / ((now - ref.t) / 1000) / 1e6]);
    if (!warm && now - t0 >= WARMUP_MS) warm = { t: now, b: total };
  }, SAMPLE_MS);
  await sleep(PHASE_MS, ac.signal);
  const end = performance.now(), endBytes = total;
  clearInterval(timer);
  ac.abort();
  outer.removeEventListener("abort", stop);
  await Promise.allSettled(loops);
  if (fatal) throw fatal;
  const w = warm as { t: number; b: number } | null;
  const mbps = w && end > w.t ? ((endBytes - w.b) * 8) / ((end - w.t) / 1000) / 1e6 : null;
  return { mbps, bytes: endBytes };
}

export default function SpeedTest({ net }: { net: NetConfig }) {
  const [phase, setPhase] = useState<Phase>("idle");
  const [msg, setMsg] = useState("");
  const [res, setRes] = useState<Result>({ pingMs: null, jitterMs: null, downMbps: null, upMbps: null });
  const [live, setLive] = useState<{ down: number | null; up: number | null }>({ down: null, up: null });
  const [down, setDown] = useState<Pt[]>([]);
  const [up, setUp] = useState<Pt[]>([]);
  const [hist, setHist] = useState<HistItem[]>([]);
  const abortRef = useRef<AbortController | null>(null);
  const idRef = useRef<string | null>(null);

  const loadHist = useCallback(async () => {
    const r = await fetch("/api/speed?op=history", { cache: "no-store" }).catch(() => null);
    if (r?.ok) setHist((await r.json()).items ?? []);
  }, []);
  useEffect(() => { loadHist(); }, [loadHist]);
  // 페이지를 떠나면 측정 중단 + 잠금 해제
  useEffect(() => () => {
    abortRef.current?.abort();
    if (idRef.current) navigator.sendBeacon?.(`/api/speed?op=stop&id=${idRef.current}`);
  }, []);

  async function run() {
    const ac = new AbortController();
    abortRef.current = ac;
    setRes({ pingMs: null, jitterMs: null, downMbps: null, upMbps: null });
    setLive({ down: null, up: null });
    setDown([]); setUp([]); setMsg("");
    setPhase("ping");

    const s = await fetch("/api/speed?op=start", { method: "POST", cache: "no-store" }).catch(() => null);
    if (!s || !s.ok) {
      const j = s ? await s.json().catch(() => ({})) : {};
      setPhase("error");
      setMsg(s?.status === 409 ? `다른 기기에서 측정 중입니다. 약 ${j.retryInSec ?? 20}초 후 다시 시도하십시오.` : "측정을 시작할 수 없습니다.");
      return;
    }
    const id: string = (await s.json()).id;
    idRef.current = id;
    const q = `id=${encodeURIComponent(id)}`;
    const out: Result & { downBytes?: number; upBytes?: number } = { pingMs: null, jitterMs: null, downMbps: null, upMbps: null };

    try {
      // 1) Ping: 첫 요청(연결 수립)은 버리고 10번의 중앙값, Jitter = 연속 측정값 차이의 평균
      await fetch(`/api/speed?op=ping&${q}`, { cache: "no-store", signal: ac.signal });
      const rtts: number[] = [];
      for (let i = 0; i < PINGS && !ac.signal.aborted; i++) {
        const t = performance.now();
        const r = await fetch(`/api/speed?op=ping&${q}&n=${i}`, { cache: "no-store", signal: ac.signal });
        if (!r.ok) throw new HttpErr(r.status);
        rtts.push(performance.now() - t);
      }
      const sorted = [...rtts].sort((a, b) => a - b);
      out.pingMs = sorted[Math.floor(sorted.length / 2)];
      out.jitterMs = rtts.length > 1 ? rtts.slice(1).reduce((a, v, i) => a + Math.abs(v - rtts[i]), 0) / (rtts.length - 1) : 0;
      setRes({ ...out });

      // 2) 다운로드
      setPhase("down");
      const d = await measure(async (add, signal) => {
        const r = await fetch(`/api/speed?op=down&${q}&bytes=${DOWN_REQ}`, { cache: "no-store", signal });
        if (!r.ok || !r.body) throw new HttpErr(r.status);
        const reader = r.body.getReader();
        for (;;) { const { done, value } = await reader.read(); if (done) break; add(value.byteLength); }
      }, (p) => { setDown((a) => [...a, p]); setLive((l) => ({ ...l, down: p[1] })); }, ac.signal);
      out.downMbps = d.mbps; out.downBytes = d.bytes;
      setRes({ ...out });

      // 3) 업로드 (진행 이벤트로 보낸 바이트를 셈 → 시간이 되면 요청을 끊음)
      setPhase("up");
      const blob = uploadBlob();
      const u = await measure((add, signal) => new Promise<void>((resolve, reject) => {
        const x = new XMLHttpRequest();
        let last = 0;
        x.open("POST", `/api/speed?op=up&${q}`);
        x.upload.onprogress = (e) => { add(e.loaded - last); last = e.loaded; };
        x.onload = () => (x.status < 300 ? resolve() : reject(new HttpErr(x.status)));
        x.onerror = () => reject(new Error("network"));
        x.onabort = () => resolve();
        signal.addEventListener("abort", () => x.abort(), { once: true });
        x.send(blob);
      }), (p) => { setUp((a) => [...a, p]); setLive((l) => ({ ...l, up: p[1] })); }, ac.signal);
      out.upMbps = u.mbps; out.upBytes = u.bytes;
      setRes({ ...out });

      if (ac.signal.aborted) throw new Error("stopped");
      await fetch(`/api/speed?op=result&${q}`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...out, streams: STREAMS, upChunk: UP_CHUNK }),
      }).catch(() => null);
      idRef.current = null;
      setPhase("done");
      loadHist();
    } catch (e) {
      fetch(`/api/speed?op=stop&${q}`, { method: "POST" }).catch(() => null);
      idRef.current = null;
      if (ac.signal.aborted) { setPhase("idle"); setMsg("측정을 중지했습니다."); return; }
      setPhase("error");
      setMsg(e instanceof HttpErr && e.status === 409 ? "측정 시간이 초과되어 중단되었습니다. 다시 시도하십시오." : "측정 중 연결 오류가 발생했습니다.");
    }
  }

  const running = phase === "ping" || phase === "down" || phase === "up";
  const status =
    phase === "ping" ? "Ping 측정 중…" :
    phase === "down" ? "다운로드 측정 중…" :
    phase === "up" ? "업로드 측정 중…" :
    phase === "done" ? "측정이 끝났습니다." : msg;

  return (
    <div className="logs-page speed-page">
      <header className="logs-head">
        <Link href="/" className="tb text">‹ 파일</Link>
        <h1>속도 측정</h1>
        <div className="speed-head-r"><NetSwitch net={net} variant="toolbar" authed /></div>
      </header>

      <div className="speed-body">
        <section className="speed-run">
          <div className="speed-tiles">
            <Tile label="Ping" active={phase === "ping"} value={fmtMs(res.pingMs)} unit="ms"
              sub={res.jitterMs != null ? `Jitter ${fmtMs(res.jitterMs)} ms` : ""} />
            <Tile label="다운로드" swatch="down" active={phase === "down"}
              value={fmtMbps(phase === "down" ? live.down : res.downMbps)} unit="Mbps"
              sub={fmtMBs(phase === "down" ? live.down : res.downMbps)} />
            <Tile label="업로드" swatch="up" active={phase === "up"}
              value={fmtMbps(phase === "up" ? live.up : res.upMbps)} unit="Mbps"
              sub={fmtMBs(phase === "up" ? live.up : res.upMbps)} />
          </div>

          <SpeedChart down={down} up={up} />

          <div className="speed-actions">
            {running
              ? <button className="tb text" onClick={() => abortRef.current?.abort()}>중지</button>
              : <button className="speed-go" onClick={run}>{phase === "idle" && !msg ? "측정 시작" : "다시 측정"}</button>}
            <span className={`muted ${phase === "error" ? "error" : ""}`}>{status}</span>
          </div>
        </section>

        <section className="speed-hist">
          <h2>최근 측정</h2>
          {hist.length === 0 ? <p className="muted">아직 측정 기록이 없습니다.</p> : (
            <div className="speed-table" role="table">
              <div className="sh-row sh-head" role="row">
                <span>시각</span><span><span className="lbl">경로</span></span><span>기기 / IP</span><span className="num">Ping</span><span className="num">다운로드</span><span className="num">업로드</span>
              </div>
              {hist.map((h) => (
                <div className="sh-row" role="row" key={h.ts}>
                  <span>{fmtTs(h.ts)}</span>
                  <span className={`sh-path ${h.path}`}>
                    {h.path === "lan" ? <><EthernetPort size={14} strokeWidth={1.75} /><span className="lbl">내부망</span></> : h.path === "wan" ? <><Globe size={14} strokeWidth={1.75} /><span className="lbl">외부망</span></> : "기타"}
                  </span>
                  <span className="sh-who" title={h.ip ?? ""}>{h.device ?? h.ip?.split(" ")[0] ?? "–"}</span>
                  <span className="num">{fmtMs(h.pingMs)} ms</span>
                  <span className="num">{fmtMbps(h.downMbps)} Mbps</span>
                  <span className="num">{fmtMbps(h.upMbps)} Mbps</span>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}

function Tile({ label, value, unit, sub, active, swatch }: { label: string; value: string; unit: string; sub: string; active: boolean; swatch?: "down" | "up" }) {
  return (
    <div className={`speed-tile ${active ? "active" : ""}`}>
      <div className="st-label">{swatch && <i className={`sw ${swatch}`} />}{label}</div>
      <div className="st-value">{value}<small>{unit}</small></div>
      <div className="st-sub muted">{sub || " "}</div>
    </div>
  );
}

// ───────── 실시간 속도 그래프: x = 구간 시작부터 경과 초, y = Mbps (다운로드/업로드 같은 축) ─────────
const H = 180, PL = 48, PR = 70, PT = 12, PB = 24;
function niceMax(v: number) {
  if (v <= 0) return 10;
  const p = 10 ** Math.floor(Math.log10(v));
  for (const m of [1, 2, 2.5, 5, 10]) if (m * p >= v) return m * p;
  return 10 * p;
}
function SpeedChart({ down, up }: { down: Pt[]; up: Pt[] }) {
  const [hover, setHover] = useState<number | null>(null); // 초
  // 화면 너비 그대로 그려서 글자 크기가 화면에 따라 줄어들지 않게 함
  const wrapRef = useRef<HTMLDivElement>(null);
  const [W, setW] = useState(640);
  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setW(Math.max(260, Math.round(e.contentRect.width))));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const tMax = PHASE_MS / 1000;
  const yMax = niceMax(Math.max(0, ...down.map((p) => p[1]), ...up.map((p) => p[1])) * 1.1);
  const x = (t: number) => PL + (Math.min(t, tMax) / tMax) * (W - PL - PR);
  const y = (v: number) => PT + (1 - v / yMax) * (H - PT - PB);
  const path = (pts: Pt[]) => pts.map((p, i) => `${i ? "L" : "M"}${x(p[0]).toFixed(1)},${y(p[1]).toFixed(1)}`).join("");
  const ticks = [0, yMax / 2, yMax];
  const near = (pts: Pt[], t: number) => pts.reduce<Pt | null>((b, p) => (!b || Math.abs(p[0] - t) < Math.abs(b[0] - t) ? p : b), null);
  const hd = hover !== null ? near(down, hover) : null;
  const hu = hover !== null ? near(up, hover) : null;
  const lastD = down[down.length - 1], lastU = up[up.length - 1];

  function move(e: React.PointerEvent<SVGRectElement>) {
    const r = e.currentTarget.ownerSVGElement!.getBoundingClientRect();
    const px = ((e.clientX - r.left) / r.width) * W;
    setHover(Math.max(0, Math.min(tMax, ((px - PL) / (W - PL - PR)) * tMax)));
  }

  return (
    <div className="speed-chart">
      <div className="sc-legend">
        <span><i className="sw down" />다운로드</span>
        <span><i className="sw up" />업로드</span>
        <span className="muted">Mbps</span>
      </div>
      <div className="sc-wrap" ref={wrapRef}>
        <svg viewBox={`0 0 ${W} ${H}`} width={W} height={H} role="img" aria-label="다운로드·업로드 실시간 속도 그래프">
          {ticks.map((v) => (
            <g key={v}>
              <line className="sc-grid" x1={PL} x2={W - PR} y1={y(v)} y2={y(v)} />
              <text className="sc-tick" x={PL - 6} y={y(v) + 4} textAnchor="end">{fmtTick(v)}</text>
            </g>
          ))}
          {[0, 2, 4, 6, 8].map((t) => <text key={t} className="sc-tick" x={x(t)} y={H - 6} textAnchor="middle">{t}s</text>)}
          {down.length > 1 && <path className="sc-line down" d={path(down)} />}
          {up.length > 1 && <path className="sc-line up" d={path(up)} />}
          {/* 선 끝 직접 라벨 (값은 본문 글자색, 옆의 색 점이 계열 표시) */}
          {lastD && <g><circle className="sc-dot down" cx={x(lastD[0])} cy={y(lastD[1])} r={4} /><text className="sc-end" x={x(lastD[0]) + 8} y={y(lastD[1]) + 4}>↓ {fmtMbps(lastD[1])}</text></g>}
          {lastU && <g><circle className="sc-dot up" cx={x(lastU[0])} cy={y(lastU[1])} r={4} /><text className="sc-end" x={x(lastU[0]) + 8} y={y(lastU[1]) + (lastD && Math.abs(y(lastD[1]) - y(lastU[1])) < 14 ? 18 : 4)}>↑ {fmtMbps(lastU[1])}</text></g>}
          {hover !== null && (hd || hu) && <line className="sc-cross" x1={x(hover)} x2={x(hover)} y1={PT} y2={H - PB} />}
          {hover !== null && hd && <circle className="sc-dot down" cx={x(hd[0])} cy={y(hd[1])} r={4} />}
          {hover !== null && hu && <circle className="sc-dot up" cx={x(hu[0])} cy={y(hu[1])} r={4} />}
          <rect x={PL} y={PT} width={W - PL - PR} height={H - PT - PB} fill="transparent"
            onPointerMove={move} onPointerLeave={() => setHover(null)} />
        </svg>
        {hover !== null && (hd || hu) && (
          <div className="sc-tip" style={{ left: `${(x(hover) / W) * 100}%` }}>
            <b>{hover.toFixed(1)}초</b>
            {hd && <span><i className="sw down" />다운로드 {fmtMbps(hd[1])} Mbps</span>}
            {hu && <span><i className="sw up" />업로드 {fmtMbps(hu[1])} Mbps</span>}
          </div>
        )}
      </div>
    </div>
  );
}
