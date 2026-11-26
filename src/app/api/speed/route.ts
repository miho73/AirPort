import { NextRequest, NextResponse } from "next/server";
import { randomBytes, randomUUID } from "node:crypto";
import { isAuthenticated } from "@/lib/auth";
import { log, queryLogs } from "@/lib/logger";
import { certDevice, netConfig, sameOrigin } from "@/lib/net";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// ───────── 속도 측정 ─────────
// 한 번의 측정 = start → ping 여러 번 → down/up 을 4개 연결로 각 ~8초 → result.
// 측정은 서버 전체에서 한 번에 하나만(다른 기기가 측정 중이면 409). 데이터 요청마다 잠금 만료를 연장.
//   POST ?op=start            → { id }            (잠금 획득)
//   GET  ?op=ping&id=         → {}                (ping)
//   GET  ?op=down&id=&bytes=N → 랜덤 N바이트       (클라이언트가 시간이 되면 중단)
//   POST ?op=up&id=           → { bytes, ms }     (받은 데이터는 디스크에 쓰지 않고 버림)
//   POST ?op=result&id=       → 결과를 로그(category "speed")에 기록하고 잠금 해제
//   POST ?op=stop&id=         → 잠금 해제
//   GET  ?op=history          → 최근 측정 결과

const LOCK_IDLE_MS = 20_000;        // 마지막 요청 후 이 시간이 지나면 잠금 자동 해제
const MAX_DOWN = 4 * 1024 ** 3;     // 다운로드 요청 1회 상한
const MAX_UP = 512 * 1024 ** 2;     // 업로드 요청 1회 상한

const g = globalThis as unknown as { __speed?: { id: string; until: number } | null; __speedBuf?: Buffer };
// 압축되지 않는 랜덤 데이터 1MiB를 만들어 두고 반복해서 보냄
const BUF = (g.__speedBuf ??= randomBytes(1024 * 1024));

const noStore = { "Cache-Control": "no-store, no-transform" };
const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: noStore });

function lockFor(id: string | null): boolean {
  const l = g.__speed;
  if (!id || !l || l.id !== id || l.until <= Date.now()) return false;
  l.until = Date.now() + LOCK_IDLE_MS;
  return true;
}

// 이 요청이 어느 경로로 왔는지 (서버 기준 판단 → 기록용)
function pathOf(req: NextRequest): "lan" | "wan" | "other" {
  if (req.headers.get("cf-ray")) return "wan";
  const host = req.headers.get("host") ?? "";
  const { lan } = netConfig();
  if (certDevice(req.headers) || (lan && new URL(lan).hostname === host.split(":")[0])) return "lan";
  return "other";
}

export async function GET(req: NextRequest) {
  if (!(await isAuthenticated())) return json({ error: "unauthorized" }, 401);
  const q = req.nextUrl.searchParams;
  const op = q.get("op");

  if (op === "history") {
    const { rows } = queryLogs({ category: "speed", limit: 200 });
    const items = rows
      .filter((r) => r.event === "result")
      .slice(0, 30)
      .map((r) => {
        let m: Record<string, unknown> = {};
        try { m = JSON.parse(r.meta ?? "{}"); } catch {}
        return { ts: r.ts, ip: r.ip, ...m };
      });
    return json({ items });
  }

  if (!lockFor(q.get("id"))) return json({ error: "no active test" }, 409);

  if (op === "ping") return json({});

  if (op === "down") {
    const want = Math.min(Math.max(Number(q.get("bytes")) || 0, 0), MAX_DOWN);
    let sent = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(c) {
        if (sent >= want) return c.close();
        const n = Math.min(BUF.length, want - sent);
        c.enqueue(n === BUF.length ? BUF : BUF.subarray(0, n));
        sent += n;
      },
      // 클라이언트가 시간이 되어 연결을 끊으면 더 만들지 않음
      cancel() { sent = want; },
    }, { highWaterMark: 4 });
    return new Response(stream, {
      headers: { ...noStore, "Content-Type": "application/octet-stream", "Content-Length": String(want), "X-Content-Type-Options": "nosniff" },
    });
  }

  return json({ error: "bad op" }, 400);
}

export async function POST(req: NextRequest) {
  if (!(await isAuthenticated())) return json({ error: "unauthorized" }, 401);
  if (!sameOrigin(req)) return json({ error: "forbidden" }, 403);
  const q = req.nextUrl.searchParams;
  const op = q.get("op");
  const id = q.get("id");

  if (op === "start") {
    const l = g.__speed;
    if (l && l.until > Date.now()) return json({ error: "busy", retryInSec: Math.ceil((l.until - Date.now()) / 1000) }, 409);
    const nid = randomUUID();
    g.__speed = { id: nid, until: Date.now() + LOCK_IDLE_MS };
    return json({ id: nid, path: pathOf(req) });
  }

  if (op === "stop") {
    if (g.__speed?.id === id) g.__speed = null;
    return json({ ok: true });
  }

  if (!lockFor(id)) return json({ error: "no active test" }, 409);

  if (op === "up") {
    const len = Number(req.headers.get("content-length"));
    if (Number.isFinite(len) && len > MAX_UP) return json({ error: "too large" }, 413);
    const t0 = Date.now();
    let bytes = 0;
    try {
      const reader = req.body?.getReader();
      if (reader) {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          bytes += value.byteLength;
          if (bytes > MAX_UP) { await reader.cancel(); return json({ error: "too large" }, 413); }
        }
      }
    } catch {
      // 시간이 되어 클라이언트가 중단한 경우: 정상
      return json({ bytes, ms: Date.now() - t0, aborted: true });
    }
    return json({ bytes, ms: Date.now() - t0 });
  }

  if (op === "result") {
    let b: Record<string, unknown> = {};
    try { b = await req.json(); } catch {}
    const num = (v: unknown, max: number) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.min(v, max) : null);
    const r = {
      path: pathOf(req),
      device: certDevice(req.headers),
      pingMs: num(b.pingMs, 60_000), jitterMs: num(b.jitterMs, 60_000),
      downMbps: num(b.downMbps, 1e6), upMbps: num(b.upMbps, 1e6),
      downBytes: num(b.downBytes, 1e12), upBytes: num(b.upBytes, 1e12),
      streams: num(b.streams, 64), upChunk: num(b.upChunk, MAX_UP),
    };
    g.__speed = null;
    const f = (v: number | null) => (v === null ? "-" : v >= 100 ? Math.round(v) : v.toFixed(1));
    const label = r.path === "lan" ? "내부망" : r.path === "wan" ? "외부망" : "기타";
    log("info", "speed", "result", `${label} ping ${f(r.pingMs)}ms, ↓ ${f(r.downMbps)} Mbps, ↑ ${f(r.upMbps)} Mbps`, { req, meta: r });
    return json({ ok: true, ...r });
  }

  return json({ error: "bad op" }, 400);
}
