import { NextRequest, NextResponse } from "next/server";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { isAuthenticated } from "@/lib/auth";
import { DATA_DIR, MAX_FILE_SIZE, TMP_DIR, resolvePath, safePath } from "@/lib/storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const unauthorized = () => NextResponse.json({ error: "unauthorized" }, { status: 401 });
const bad = (msg: string, status = 400) => NextResponse.json({ error: msg }, { status });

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

class TooLarge extends Error {}

function limiter(max: number) {
  let n = 0;
  return new Transform({
    transform(chunk, _enc, cb) {
      n += chunk.length;
      if (n > max) cb(new TooLarge());
      else cb(null, chunk);
    },
  });
}

// GET /api/files?path=dir   → 폴더 내용 (path 생략 시 루트)
// GET /api/files?name=a/b.x → 파일 다운로드
export async function GET(req: NextRequest) {
  if (!(await isAuthenticated())) return unauthorized();
  await fsp.mkdir(DATA_DIR, { recursive: true });

  const q = req.nextUrl.searchParams;
  const nameParam = q.get("name");

  if (nameParam === null) {
    const dirParam = q.get("path") ?? "";
    const rel = dirParam === "" ? "" : safePath(dirParam);
    if (rel === null) return bad("invalid path");
    const dir = rel === "" ? DATA_DIR : resolvePath(rel);
    let dirents;
    try {
      dirents = await fsp.readdir(dir, { withFileTypes: true });
    } catch {
      return bad("not found", 404);
    }
    const entries = (
      await Promise.all(
        dirents
          .filter((e) => (e.isFile() || e.isDirectory()) && !e.name.startsWith("."))
          .map(async (e) => {
            const st = await fsp.stat(path.join(dir, e.name));
            return {
              name: e.name,
              type: e.isDirectory() ? ("dir" as const) : ("file" as const),
              size: e.isDirectory() ? 0 : st.size,
              modified: st.mtimeMs,
            };
          }),
      )
    ).sort((a, b) =>
      a.type !== b.type ? (a.type === "dir" ? -1 : 1) : a.name.localeCompare(b.name, "ko"),
    );
    return NextResponse.json({ path: rel, entries });
  }

  const rel = safePath(nameParam);
  if (!rel) return bad("invalid name");
  const p = resolvePath(rel);
  let st;
  try {
    st = await fsp.stat(p);
    if (!st.isFile()) throw new Error();
  } catch {
    return bad("not found", 404);
  }
  const base = rel.split("/").pop()!;
  const stream = Readable.toWeb(fs.createReadStream(p)) as ReadableStream;
  return new NextResponse(stream, {
    headers: {
      "Content-Type": "application/octet-stream",
      "Content-Length": String(st.size),
      "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(base)}`,
      "X-Content-Type-Options": "nosniff",
    },
  });
}

// PUT /api/files?name=a/b/c.txt (본문: 원시 바이트) → 상위 폴더 자동 생성, 디스크로 스트리밍
export async function PUT(req: NextRequest) {
  if (!(await isAuthenticated())) return unauthorized();
  if (!sameOrigin(req)) return bad("forbidden", 403);
  const rel = safePath(req.nextUrl.searchParams.get("name"));
  if (!rel) return bad("invalid name");
  if (!req.body) return bad("empty body");

  const len = Number(req.headers.get("content-length"));
  if (Number.isFinite(len) && len > MAX_FILE_SIZE) return bad("file too large (max 5GB)", 413);

  const dest = resolvePath(rel);
  try {
    await fsp.mkdir(path.dirname(dest), { recursive: true });
    await fsp.mkdir(TMP_DIR, { recursive: true });
  } catch {
    return bad("cannot create folder (name conflict)", 409);
  }
  const tmp = path.join(TMP_DIR, `${Date.now()}-${Math.random().toString(36).slice(2)}`);
  try {
    await pipeline(
      Readable.fromWeb(req.body as import("node:stream/web").ReadableStream),
      limiter(MAX_FILE_SIZE),
      fs.createWriteStream(tmp, { flags: "wx" }),
    );
    // 같은 이름의 폴더가 있으면 덮어쓰지 않음
    const existing = await fsp.stat(dest).catch(() => null);
    if (existing?.isDirectory()) throw new Error("is a directory");
    await fsp.rename(tmp, dest);
  } catch (e) {
    await fsp.rm(tmp, { force: true });
    if (e instanceof TooLarge) return bad("file too large (max 5GB)", 413);
    return bad("upload failed", 500);
  }
  return NextResponse.json({ ok: true });
}

// DELETE /api/files?name=a/b → 파일 또는 폴더(재귀) 삭제
export async function DELETE(req: NextRequest) {
  if (!(await isAuthenticated())) return unauthorized();
  if (!sameOrigin(req)) return bad("forbidden", 403);
  const rel = safePath(req.nextUrl.searchParams.get("name"));
  if (!rel) return bad("invalid name");
  try {
    await fsp.rm(resolvePath(rel), { recursive: true });
  } catch {
    return bad("not found", 404);
  }
  return NextResponse.json({ ok: true });
}
