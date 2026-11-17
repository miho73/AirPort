import { NextRequest, NextResponse } from "next/server";
import { isAuthenticated } from "@/lib/auth";
import { log, logCategories, queryLogs } from "@/lib/logger";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// GET /api/logs?levels=warn,error&category=upload&q=text&before=123&limit=100
export async function GET(req: NextRequest) {
  if (!(await isAuthenticated())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const q = req.nextUrl.searchParams;
  const before = Number(q.get("before")) || undefined;
  const result = queryLogs({
    levels: q.get("levels")?.split(",").filter(Boolean),
    category: q.get("category") || undefined,
    q: q.get("q")?.slice(0, 200) || undefined,
    before,
    limit: Number(q.get("limit")) || 100,
  });
  return NextResponse.json({ ...result, categories: logCategories() });
}

// 클라이언트(브라우저)가 겪은 오류 보고. 예: 업로드 중 ERR_CONNECTION_RESET
// 서버는 그 순간의 TCP 끊김을 알 수 없으므로, 브라우저 쪽 관측값(전송량, 경과 시간 등)이 진단에 필요함.
const ALLOWED = new Set(["upload.client_error", "upload.client_abort", "client.error"]);
let windowStart = 0, windowCount = 0;

export async function POST(req: NextRequest) {
  if (!(await isAuthenticated())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const origin = req.headers.get("origin");
  if (origin) {
    try { if (new URL(origin).host !== req.headers.get("host")) throw 0; } catch { return NextResponse.json({ error: "forbidden" }, { status: 403 }); }
  }
  // 분당 60건 제한 (로그 폭주 방지)
  const now = Date.now();
  if (now - windowStart > 60_000) { windowStart = now; windowCount = 0; }
  if (++windowCount > 60) return NextResponse.json({ error: "rate limited" }, { status: 429 });

  let b: { event?: string; message?: string; meta?: Record<string, unknown> };
  try { b = await req.json(); } catch { return NextResponse.json({ error: "invalid json" }, { status: 400 }); }
  const event = ALLOWED.has(b.event ?? "") ? b.event! : "client.error";
  const [cat, ev] = event.split(".");
  log("error", "client", ev === "client_error" ? "upload_error" : ev === "client_abort" ? "upload_abort" : "error",
    String(b.message ?? "").slice(0, 500), { req, meta: { source: cat, ...(typeof b.meta === "object" && b.meta ? b.meta : {}) } });
  return NextResponse.json({ ok: true });
}
