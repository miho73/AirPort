import { NextRequest, NextResponse } from "next/server";
import { COOKIE_NAME, SESSION_TTL_MS, cookieOptions, extendSession, sessionRemaining } from "@/lib/auth";
import { log } from "@/lib/logger";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const noStore = { "Cache-Control": "no-store" };

// GET /api/session → 남은 인증 시간
export async function GET(req: NextRequest) {
  const left = sessionRemaining(req.cookies.get(COOKIE_NAME)?.value);
  if (left === null) return NextResponse.json({ error: "unauthorized" }, { status: 401, headers: noStore });
  return NextResponse.json({ remainingMs: left, ttlMs: SESSION_TTL_MS }, { headers: noStore });
}

// POST /api/session → 인증 시간 연장 (남은 시간을 다시 전체 유효시간으로)
export async function POST(req: NextRequest) {
  const origin = req.headers.get("origin");
  if (origin) {
    try { if (new URL(origin).host !== req.headers.get("host")) throw 0; } catch { return NextResponse.json({ error: "forbidden" }, { status: 403 }); }
  }
  const id = req.cookies.get(COOKIE_NAME)?.value;
  const expires = extendSession(id);
  if (expires === null) return NextResponse.json({ error: "unauthorized" }, { status: 401, headers: noStore });
  log("info", "auth", "session_extended", `session extended by ${Math.round(SESSION_TTL_MS / 3_600_000)}h`, { req });
  const res = NextResponse.json({ remainingMs: expires - Date.now(), ttlMs: SESSION_TTL_MS }, { headers: noStore });
  res.cookies.set(COOKIE_NAME, id!, cookieOptions(expires)); // 쿠키 만료도 함께 갱신
  return res;
}
