import { NextRequest, NextResponse } from "next/server";
import { log } from "@/lib/logger";
import { COOKIE_NAME, destroySession } from "@/lib/auth";

export const runtime = "nodejs";

export async function POST(req: NextRequest) {
  destroySession(req.cookies.get(COOKIE_NAME)?.value);
  log("info", "auth", "logout", "logout", { req });
  const res = NextResponse.json({ ok: true });
  res.cookies.delete(COOKIE_NAME);
  return res;
}
