import { NextRequest, NextResponse } from "next/server";
import {
  COOKIE_NAME, checkRateLimit, cookieOptions, createSession,
  recordFailure, recordSuccess, verifyPassword,
} from "@/lib/auth";

export const runtime = "nodejs";

export async function POST(req: NextRequest) {
  const ip = req.headers.get("x-forwarded-for")?.split(",")[0].trim() || "local";
  const wait = checkRateLimit(ip);
  if (wait > 0) {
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
    return NextResponse.json({ error: "비밀번호가 올바르지 않습니다." }, { status: 401 });
  }

  recordSuccess(ip);
  const { id, expires } = createSession();
  const res = NextResponse.json({ ok: true });
  res.cookies.set(COOKIE_NAME, id, cookieOptions(expires));
  return res;
}
