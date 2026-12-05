import { NextRequest, NextResponse } from "next/server";
import { log } from "@/lib/logger";
import {
  COOKIE_NAME, checkRateLimit, cookieOptions, createSession, passwordConfigured,
  recordFailure, recordSuccess, verifyPassword,
} from "@/lib/auth";

export const runtime = "nodejs";

export async function POST(req: NextRequest) {
  // 서버에 비밀번호가 설정되지 않음: 시도 횟수에 넣지 않고 바로 알림
  if (!passwordConfigured()) {
    log("error", "auth", "no_password", "password_hash is not set in config.yml", { req });
    return NextResponse.json({ error: "서버에 비밀번호가 설정되지 않았습니다. 관리자에게 문의하십시오." }, { status: 503 });
  }
  const ip = req.headers.get("x-forwarded-for")?.split(",")[0].trim() || "local";
  const wait = checkRateLimit(ip);
  if (wait > 0) {
    log("warn", "auth", "login_locked", `locked, ${wait}s left`, { req });
    return NextResponse.json(
      { error: `시도 횟수 초과. ${wait}초 후 다시 시도하세요.` },
      { status: 429 },
    );
  }

  let password = "";
  try {
    const body = await req.json();
    password = typeof body?.password === "string" ? body.password : "";
  } catch {}

  if (!password || password.length > 256 || !(await verifyPassword(password))) {
    recordFailure(ip);
    log("warn", "auth", "login_failed", "wrong password", { req });
    return NextResponse.json({ error: "비밀번호가 올바르지 않습니다." }, { status: 401 });
  }

  recordSuccess(ip);
  const { id, expires } = createSession();
  log("info", "auth", "login", "login ok", { req });
  const res = NextResponse.json({ ok: true });
  res.cookies.set(COOKIE_NAME, id, cookieOptions(expires, req));
  return res;
}
