import "server-only";
import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";
import { DATA_DIR } from "./storage";
import { certDevice } from "./net";

export type Level = "debug" | "info" | "warn" | "error";
export type LogRow = {
  id: number; ts: number; level: Level; category: string; event: string;
  message: string; ip: string | null; ua: string | null; meta: string | null;
};

// SQLite 파일은 컨테이너 밖(호스트 볼륨)에 저장 → 재배포/컨테이너 삭제 후에도 유지됨.
// Docker: LOG_DIR=/logs (호스트 ~/airport_logs 를 마운트). 미지정 시 DATA_DIR/.logs (개발용)
const LOG_DIR = process.env.LOG_DIR ? path.resolve(process.env.LOG_DIR) : path.join(DATA_DIR, ".logs");
const DB_PATH = path.join(LOG_DIR, "airport.db");
const RETENTION_DAYS = Number(process.env.LOG_RETENTION_DAYS) || 90;
const MAX_ROWS = 200_000;

const g = globalThis as unknown as { __logdb?: DatabaseSync | null; __logn?: number };

function db(): DatabaseSync | null {
  if (g.__logdb !== undefined) return g.__logdb;
  try {
    fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
    const d = new DatabaseSync(DB_PATH);
    d.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      PRAGMA busy_timeout = 3000;
      CREATE TABLE IF NOT EXISTS logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ts INTEGER NOT NULL,
        level TEXT NOT NULL,
        category TEXT NOT NULL,
        event TEXT NOT NULL,
        message TEXT NOT NULL,
        ip TEXT, ua TEXT, meta TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_logs_ts ON logs(ts);
      CREATE INDEX IF NOT EXISTS idx_logs_cat ON logs(category, id);
    `);
    g.__logdb = d;
    prune(d);
    return d;
  } catch (e) {
    console.error("[logger] sqlite init failed:", e);
    g.__logdb = null; // 로깅 실패가 서비스를 막지 않도록 비활성화
    return null;
  }
}

function prune(d: DatabaseSync) {
  try {
    d.prepare("DELETE FROM logs WHERE ts < ?").run(Date.now() - RETENTION_DAYS * 86_400_000);
    d.prepare("DELETE FROM logs WHERE id <= (SELECT MAX(id) FROM logs) - ?").run(MAX_ROWS);
  } catch {}
}

type HeaderLike = { headers: Headers };
export function reqInfo(req?: HeaderLike) {
  if (!req) return { ip: null, ua: null };
  const h = req.headers;
  // 프록시를 거친 경우 "클라이언트, 프록시1, …" 체인 전체를 기록 (첫 값이 원 클라이언트)
  const xff = h.get("x-forwarded-for")?.split(",").map((x) => x.trim()).filter(Boolean).join(", ");
  // Cloudflare(터널/프록시) 뒤라면 X-Forwarded-For에는 CDN 주소가 섞여 있으므로 실제 방문자 IP 헤더를 우선 사용
  const cf = h.get("cf-connecting-ip");
  const ip = (cf ? (xff && xff !== cf ? `${cf} (via ${xff})` : cf) : xff || h.get("x-real-ip") || null)?.slice(0, 200) ?? null;
  // 내부망 클라이언트 인증서로 들어온 요청은 어떤 기기인지 함께 기록
  const cert = certDevice(h);
  const ua = h.get("user-agent")?.slice(0, 300) ?? null;
  return { ip, ua: cert ? `[cert:${cert}] ${ua ?? ""}`.trim() : ua };
}

// 프록시/네트워크 문제 진단에 쓰이는 요청 헤더 요약
export function proxyMeta(req: HeaderLike) {
  const h = req.headers;
  const pick = (k: string) => h.get(k) ?? undefined;
  return {
    host: pick("host"), origin: pick("origin"), xff: pick("x-forwarded-for"),
    proto: pick("x-forwarded-proto"), cfRay: pick("cf-ray"), cfIp: pick("cf-connecting-ip"), via: pick("via"),
    contentLength: pick("content-length"), contentType: pick("content-type"),
  };
}

export function errMeta(e: unknown) {
  const x = e as NodeJS.ErrnoException;
  return { name: x?.name, code: x?.code, errno: x?.errno, syscall: x?.syscall, message: x?.message?.slice(0, 300) };
}

export function log(
  level: Level, category: string, event: string, message: string,
  opts: { req?: HeaderLike; meta?: Record<string, unknown> } = {},
) {
  const { ip, ua } = reqInfo(opts.req);
  let meta: string | null = null;
  if (opts.meta) {
    try { meta = JSON.stringify(opts.meta).slice(0, 4000); } catch {}
  }
  // 컨테이너 로그(docker logs)에도 한 줄 남김
  console.log(`[${level}] ${category}.${event} ${message}${ip ? ` ip=${ip}` : ""}`);
  try {
    const d = db();
    if (!d) return;
    d.prepare("INSERT INTO logs (ts, level, category, event, message, ip, ua, meta) VALUES (?,?,?,?,?,?,?,?)")
      .run(Date.now(), level, category, event, message.slice(0, 1000), ip, ua, meta);
    g.__logn = (g.__logn ?? 0) + 1;
    if (g.__logn % 2000 === 0) prune(d);
  } catch (e) {
    console.error("[logger] write failed:", e);
  }
}

export type LogQuery = { levels?: string[]; category?: string; q?: string; before?: number; limit?: number };

export function queryLogs(q: LogQuery) {
  const d = db();
  if (!d) return { rows: [] as LogRow[], hasMore: false, counts: {} as Record<string, number>, available: false };
  const where: string[] = [];
  const args: (string | number)[] = [];
  const levels = (q.levels ?? []).filter((l) => ["debug", "info", "warn", "error"].includes(l));
  if (levels.length) { where.push(`level IN (${levels.map(() => "?").join(",")})`); args.push(...levels); }
  if (q.category) { where.push("category = ?"); args.push(q.category); }
  if (q.before) { where.push("id < ?"); args.push(q.before); }
  if (q.q) {
    const like = `%${q.q.replace(/[%_\\]/g, (c) => "\\" + c)}%`;
    where.push("(message LIKE ? ESCAPE '\\' OR event LIKE ? ESCAPE '\\' OR meta LIKE ? ESCAPE '\\' OR ip LIKE ? ESCAPE '\\' OR ua LIKE ? ESCAPE '\\')");
    args.push(like, like, like, like, like);
  }
  const limit = Math.min(Math.max(q.limit ?? 100, 1), 500);
  const rows = d
    .prepare(`SELECT * FROM logs ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY id DESC LIMIT ?`)
    .all(...args, limit + 1) as unknown as LogRow[];
  const hasMore = rows.length > limit;
  if (hasMore) rows.pop();
  const counts: Record<string, number> = {};
  for (const r of d.prepare("SELECT level, COUNT(*) c FROM logs WHERE ts > ? GROUP BY level").all(Date.now() - 86_400_000) as unknown as { level: string; c: number }[]) {
    counts[r.level] = r.c;
  }
  return { rows, hasMore, counts, available: true };
}

export function logCategories(): string[] {
  const d = db();
  if (!d) return [];
  return (d.prepare("SELECT DISTINCT category FROM logs ORDER BY category").all() as unknown as { category: string }[]).map((r) => r.category);
}
