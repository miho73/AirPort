import { NextRequest, NextResponse } from "next/server";
import fs from "node:fs";
import fsp from "node:fs/promises";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { isAuthenticated } from "@/lib/auth";
import { DATA_DIR, filePath, safeName } from "@/lib/storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const unauthorized = () => NextResponse.json({ error: "unauthorized" }, { status: 401 });

// CSRF 방어(SameSite=Strict에 더해): 변경 요청의 Origin이 Host와 같아야 함
function sameOrigin(req: NextRequest): boolean {
  const origin = req.headers.get("origin");
  if (!origin) return true;
  try {
    return new URL(origin).host === req.headers.get("host");
  } catch {
    return false;
  }
}

// GET /api/files            → 목록
// GET /api/files?name=x     → 다운로드
export async function GET(req: NextRequest) {
  if (!(await isAuthenticated())) return unauthorized();
  await fsp.mkdir(DATA_DIR, { recursive: true });

  const rawName = req.nextUrl.searchParams.get("name");
  if (rawName === null) {
    const entries = await fsp.readdir(DATA_DIR, { withFileTypes: true });
    const files = (
      await Promise.all(
        entries
          .filter((e) => e.isFile() && safeName(e.name))
          .map(async (e) => {
            const st = await fsp.stat(filePath(e.name));
            return { name: e.name, size: st.size, modified: st.mtimeMs };
          }),
      )
    ).sort((a, b) => b.modified - a.modified);
    return NextResponse.json({ files });
  }

  const name = safeName(rawName);
  if (!name) return NextResponse.json({ error: "invalid name" }, { status: 400 });
  const p = filePath(name);
  let st;
  try {
    st = await fsp.stat(p);
    if (!st.isFile()) throw new Error();
  } catch {
    return NextResponse.json({ error: "not found" }, { status: 404 });
  }
  const stream = Readable.toWeb(fs.createReadStream(p)) as ReadableStream;
  return new NextResponse(stream, {
    headers: {
      "Content-Type": "application/octet-stream",
      "Content-Length": String(st.size),
      "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(name)}`,
      "X-Content-Type-Options": "nosniff",
    },
  });
}

// PUT /api/files?name=x  (본문: 원시 바이트 스트림) → 디스크로 스트리밍 저장
export async function PUT(req: NextRequest) {
  if (!(await isAuthenticated())) return unauthorized();
  if (!sameOrigin(req)) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  const name = safeName(req.nextUrl.searchParams.get("name"));
  if (!name) return NextResponse.json({ error: "invalid name" }, { status: 400 });
  if (!req.body) return NextResponse.json({ error: "empty body" }, { status: 400 });

  await fsp.mkdir(DATA_DIR, { recursive: true });
  const dest = filePath(name);
  const tmp = filePath(`.upload-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  try {
    await pipeline(
      Readable.fromWeb(req.body as import("node:stream/web").ReadableStream),
      fs.createWriteStream(tmp),
    );
    await fsp.rename(tmp, dest);
  } catch (e) {
    await fsp.rm(tmp, { force: true });
    return NextResponse.json({ error: "upload failed" }, { status: 500 });
  }
  return NextResponse.json({ ok: true });
}

// DELETE /api/files?name=x
export async function DELETE(req: NextRequest) {
  if (!(await isAuthenticated())) return unauthorized();
  if (!sameOrigin(req)) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  const name = safeName(req.nextUrl.searchParams.get("name"));
  if (!name) return NextResponse.json({ error: "invalid name" }, { status: 400 });
  try {
    await fsp.unlink(filePath(name));
  } catch {
    return NextResponse.json({ error: "not found" }, { status: 404 });
  }
  return NextResponse.json({ ok: true });
}
