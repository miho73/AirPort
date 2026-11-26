import { NextRequest, NextResponse } from "next/server";
import { COOKIE_NAME, consumeHandoff, cookieOptions, createHandoff, createSession } from "@/lib/auth";
import { log } from "@/lib/logger";
import { certDevice, safeReturnPath, sameOrigin } from "@/lib/net";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const noStore = { "Cache-Control": "no-store" };

// POST /api/handoff → 지금 로그인된 세션을 다른 주소(내부망↔외부망)로 넘길 1회용 토큰 발급
export async function POST(req: NextRequest) {
  if (!sameOrigin(req)) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  const token = createHandoff(req.cookies.get(COOKIE_NAME)?.value, certDevice(req.headers) !== null);
  if (!token) return NextResponse.json({ error: "unauthorized" }, { status: 401, headers: noStore });
  log("info", "auth", "handoff_issued", "network switch token issued", { req });
  return NextResponse.json({ token }, { headers: noStore });
}

// GET /api/handoff?t=<token>&to=/경로 → 토큰이 유효하면 같은 만료 시각의 세션을 이 주소에 만들고 원래 경로로 이동.
// 무효(만료/재사용/다른 서버)면 세션 없이 이동 → 로그인 화면이 보임
export async function GET(req: NextRequest) {
  const q = req.nextUrl.searchParams;
  const to = safeReturnPath(q.get("to"));
  // 상대 경로 Location: 프록시 뒤에서도 브라우저가 보고 있는 주소 기준으로 이동
  const res = new NextResponse(null, { status: 303, headers: { Location: to, ...noStore } });
  const expires = consumeHandoff(q.get("t"));
  if (expires === null) {
    log("warn", "auth", "handoff_invalid", "network switch token invalid or expired", { req });
    return res;
  }
  const s = createSession(expires);
  res.cookies.set(COOKIE_NAME, s.id, cookieOptions(s.expires, req));
  log("info", "auth", "handoff", `session carried over (${req.headers.get("host") ?? "?"})`, { req });
  return res;
}
