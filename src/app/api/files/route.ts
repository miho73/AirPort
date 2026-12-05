import { NextRequest, NextResponse } from "next/server";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { ZipArchive, type ZipEntryData } from "archiver";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { isAuthenticated } from "@/lib/auth";
import { RAW_EXT, extractRawPreview } from "@/lib/dng";
import { errMeta, log, proxyMeta } from "@/lib/logger";
import { sameOrigin } from "@/lib/net";
import { DATA_DIR, TMP_DIR, resolvePath, safeName, safePath } from "@/lib/storage";
import { getConfig } from "@/lib/config";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const bad = (msg: string, status = 400) => NextResponse.json({ error: msg }, { status });
const unauthorized = (req: NextRequest) => {
  log("warn", "auth", "unauthorized", `${req.method} ${req.nextUrl.pathname} ${req.nextUrl.searchParams.get("name") ?? ""}`.trim(), { req });
  return NextResponse.json({ error: "unauthorized" }, { status: 401 });
};
// 로그/오류 메시지의 크기 표기도 Finder와 같은 10진 단위
const fmt = (n: number) => (n >= 1e9 ? `${(n / 1e9).toFixed(2)}GB` : n >= 1e6 ? `${(n / 1e6).toFixed(1)}MB` : n >= 1e3 ? `${Math.round(n / 1e3)}KB` : `${n}B`);


class TooLarge extends Error {}

// 미리보기(Quick Look) 허용 형식. HTML/SVG는 스크립트 실행 위험이 있어 제외.
const PREVIEW_MIME: Record<string, string> = {
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", avif: "image/avif", bmp: "image/bmp", ico: "image/x-icon",
  mp4: "video/mp4", m4v: "video/mp4", webm: "video/webm", mov: "video/quicktime",
  mp3: "audio/mpeg", wav: "audio/wav", m4a: "audio/mp4", ogg: "audio/ogg", flac: "audio/flac",
  pdf: "application/pdf",
  ...Object.fromEntries(
    "txt md json log csv tsv js jsx ts tsx css py java c h cpp go rs rb sh yml yaml toml ini conf env xml sql".split(" ").map((e) => [e, "text/plain; charset=utf-8"]),
  ),
};

// GET /api/files?path=dir   → 폴더 내용 (path 생략 시 루트)
// GET /api/files?name=a/b.x[&inline=1] → 파일 다운로드 / 미리보기 (폴더면 zip으로 압축하여 다운로드)
export async function GET(req: NextRequest) {
  if (!(await isAuthenticated())) return unauthorized(req);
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
    if (!st.isFile() && !st.isDirectory()) throw new Error();
  } catch {
    return bad("not found", 404);
  }
  const base = rel.split("/").pop()!;
  if (q.get("stats") === "1") {
    if (!st.isDirectory()) return bad("not a folder");
    return NextResponse.json(await cachedFolderStats(p));
  }
  if (st.isDirectory()) return zipFolder(req, p, rel, base);
  const ext = base.includes(".") ? base.split(".").pop()!.toLowerCase() : "";
  // RAW(DNG 등): 파일 안에 내장된 미리보기 JPEG를 꺼내 보여줌
  if (q.get("preview") === "1") {
    if (!RAW_EXT.has(ext)) return bad("preview not supported", 415);
    const jpeg = await extractRawPreview(p);
    if (!jpeg) return bad("내장 미리보기 이미지가 없습니다", 415);
    return new NextResponse(new Uint8Array(jpeg), {
      headers: {
        "Content-Type": "image/jpeg",
        "Content-Length": String(jpeg.length),
        "Cache-Control": "private, max-age=300",
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "sandbox",
      },
    });
  }
  const inline = q.get("inline") === "1";
  const mime = PREVIEW_MIME[ext];
  if (inline && !mime) return bad("preview not supported", 415);

  // Range 지원 (이어받기, 동영상 탐색)
  let start = 0, end = st.size - 1, status = 200;
  const range = req.headers.get("range");
  if (range) {
    const m = /^bytes=(\d*)-(\d*)$/.exec(range);
    const unsat = () => new NextResponse(null, { status: 416, headers: { "Content-Range": `bytes */${st.size}` } });
    if (!m || (m[1] === "" && m[2] === "")) return unsat();
    if (m[1] === "") start = Math.max(0, st.size - Number(m[2]));
    else { start = Number(m[1]); if (m[2] !== "") end = Math.min(end, Number(m[2])); }
    if (start > end || start >= st.size) return unsat();
    status = 206;
  }
  if (!inline && start === 0) log("info", "download", "start", `${rel} (${fmt(st.size)})`, { req });
  const stream = Readable.toWeb(st.size === 0 ? Readable.from([]) : fs.createReadStream(p, { start, end })) as ReadableStream;
  const headers: Record<string, string> = {
    "Content-Type": inline ? mime! : "application/octet-stream",
    "Content-Length": String(st.size === 0 ? 0 : end - start + 1),
    "Accept-Ranges": "bytes",
    "Content-Disposition": `${inline ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(base)}`,
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "sandbox; frame-ancestors 'none'",
    "X-Frame-Options": "DENY",
  };
  // PDF 미리보기: 브라우저 내장 PDF 뷰어는 sandbox 문서에서 동작하지 않고, 미리보기 창(iframe)에 띄우려면
  // 같은 사이트 안에서의 프레임 삽입을 허용해야 함. 형식은 application/pdf + nosniff 로 고정되어 HTML로 해석되지 않음
  if (inline && ext === "pdf") {
    headers["Content-Security-Policy"] = "frame-ancestors 'self'";
    headers["X-Frame-Options"] = "SAMEORIGIN";
  }
  if (status === 206) headers["Content-Range"] = `bytes ${start}-${end}/${st.size}`;
  return new NextResponse(stream, { status, headers });
}

// ───────── 폴더 통계(전체 용량·파일 수) ─────────
// 폴더를 선택/미리보기할 때 한 번만 계산. 부담을 제한하기 위해 시간·항목 수 상한을 두고(넘으면 "이상"으로 표시),
// 같은 폴더는 30초간 캐시하며 동시에 들어온 같은 요청은 하나로 합칩니다. 파일을 바꾸는 작업이 있으면 캐시를 비웁니다.
const STATS_BUDGET_MS = Number(process.env.STATS_BUDGET_MS) || 4000;
const STATS_MAX_ENTRIES = Number(process.env.STATS_MAX_ENTRIES) || 500_000;
type FolderStats = { files: number; folders: number; bytes: number; truncated: boolean };
const gs = globalThis as unknown as { __fstats?: Map<string, { t: number; v: Promise<FolderStats> }> };
const statsCache = (gs.__fstats ??= new Map());

async function computeFolderStats(root: string): Promise<FolderStats> {
  const t0 = Date.now();
  const out: FolderStats = { files: 0, folders: 0, bytes: 0, truncated: false };
  const stack = [root];
  while (stack.length) {
    if (Date.now() - t0 > STATS_BUDGET_MS || out.files + out.folders >= STATS_MAX_ENTRIES) { out.truncated = true; break; }
    const dir = stack.pop()!;
    let ents: fs.Dirent[];
    try { ents = await fsp.readdir(dir, { withFileTypes: true }); } catch { continue; }
    const files: string[] = [];
    for (const e of ents) {
      if (e.isDirectory()) { out.folders++; stack.push(path.join(dir, e.name)); }
      else if (e.isFile()) files.push(path.join(dir, e.name)); // 심볼릭 링크 등은 제외(따라가지 않음)
    }
    for (let i = 0; i < files.length; i += 64) { // 동시 stat 수를 제한해 디스크/이벤트 루프 부담 억제
      const sizes = await Promise.all(files.slice(i, i + 64).map((f) => fsp.lstat(f).then((st) => st.size).catch(() => 0)));
      out.files += sizes.length;
      for (const n of sizes) out.bytes += n;
    }
  }
  return out;
}

function cachedFolderStats(abs: string): Promise<FolderStats> {
  const hit = statsCache.get(abs);
  if (hit && Date.now() - hit.t < 30_000) return hit.v;
  if (statsCache.size > 200) statsCache.clear();
  const v = computeFolderStats(abs);
  statsCache.set(abs, { t: Date.now(), v });
  return v;
}

// 이미 압축된 형식은 다시 압축해도 이득이 없으므로 저장(STORE)만 함 → CPU 절약, 속도 향상
const NO_DEFLATE = new Set("zip gz tgz bz2 xz 7z rar mp4 m4v mov mkv avi webm mp3 m4a aac flac ogg jpg jpeg png gif webp avif heic pdf".split(" "));

// 폴더 다운로드: 디스크에 임시 zip을 만들지 않고 생성하면서 바로 스트리밍 (대용량 폴더도 메모리/디스크 부담 없음)
function zipFolder(req: NextRequest, abs: string, rel: string, base: string) {
  const t0 = Date.now();
  const archive = new ZipArchive({ zlib: { level: 6 } });
  let files = 0;
  log("info", "download", "zip_start", `${rel}/ (folder)`, { req });
  archive.on("entry", () => { files++; });
  archive.on("warning", (w: Error) => log("warn", "download", "zip_warning", `${rel}: ${w.message}`, { req }));
  archive.on("error", (e: Error) => log("error", "download", "zip_error", `${rel}: ${e.message}`, { req, meta: errMeta(e) }));
  archive.on("end", () =>
    log("info", "download", "zip_done", `${rel}.zip (${files} files, ${fmt(archive.pointer())}, ${((Date.now() - t0) / 1000).toFixed(1)}s)`, {
      req, meta: { name: rel, files, bytes: archive.pointer(), ms: Date.now() - t0 },
    }));
  // 클라이언트가 중간에 취소하면 압축 중단
  req.signal.addEventListener("abort", () => {
    if (!archive.destroyed) {
      archive.abort();
      log("warn", "download", "zip_aborted", `${rel}: client closed after ${fmt(archive.pointer())}`, { req });
    }
  });
  archive.directory(abs, base, (entry) => {
    const ext = entry.name.includes(".") ? entry.name.split(".").pop()!.toLowerCase() : "";
    if (NO_DEFLATE.has(ext)) (entry as ZipEntryData).store = true;
    return entry;
  });
  void archive.finalize();
  return new NextResponse(Readable.toWeb(archive) as ReadableStream, {
    headers: {
      "Content-Type": "application/zip",
      "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(base + ".zip")}`,
      "X-Content-Type-Options": "nosniff",
    },
  });
}

// PUT /api/files?name=a/b/c.txt (본문: 원시 바이트) → 상위 폴더 자동 생성, 디스크로 스트리밍
export async function PUT(req: NextRequest) {
  if (!(await isAuthenticated())) return unauthorized(req);
  statsCache.clear();
  const raw = req.nextUrl.searchParams.get("name");
  const len = req.headers.get("content-length") === null ? null : Number(req.headers.get("content-length"));
  const reject = (reason: string, msg: string, status: number) => {
    log("warn", "upload", "rejected", `${raw ?? "?"}: ${reason}`, { req, meta: { status, ...proxyMeta(req) } });
    return bad(msg, status);
  };

  if (!sameOrigin(req)) return reject("origin mismatch", "forbidden", 403);
  const rel = safePath(raw);
  if (!rel) return reject("invalid name", "invalid name", 400);
  if (!req.body) return reject("empty body", "empty body", 400);
  if (len !== null && Number.isFinite(len) && len > getConfig().maxUploadBytes) return reject(`too large ${len}`, `file too large (max ${fmt(getConfig().maxUploadBytes)})`, 413);

  if (req.nextUrl.searchParams.get("uploadId") !== null) return putChunk(req, rel);

  const dest = resolvePath(rel);
  try {
    await fsp.mkdir(path.dirname(dest), { recursive: true });
    await fsp.mkdir(TMP_DIR, { recursive: true });
  } catch (e) {
    log("error", "upload", "mkdir_failed", `${rel}: ${(e as Error).message}`, { req, meta: errMeta(e) });
    return bad("cannot create folder (name conflict or permission)", 409);
  }

  const tmp = path.join(TMP_DIR, `${Date.now()}-${Math.random().toString(36).slice(2)}`);
  const t0 = Date.now();
  let received = 0;
  log("info", "upload", "start", `${rel} (${len !== null ? fmt(len) : "size unknown"})`, { req, meta: { name: rel, size: len, ...proxyMeta(req) } });

  const counter = new Transform({
    transform(chunk, _enc, cb) {
      received += chunk.length;
      if (received > getConfig().maxUploadBytes) cb(new TooLarge());
      else cb(null, chunk);
    },
  });

  try {
    await pipeline(
      Readable.fromWeb(req.body as import("node:stream/web").ReadableStream),
      counter,
      fs.createWriteStream(tmp, { flags: "wx" }),
    );
    // 연결이 중간에 끊겨도 스트림이 "정상 종료"처럼 끝날 수 있으므로 크기로 무결성 확인
    if (len !== null && Number.isFinite(len) && received !== len) {
      const err = new Error(`incomplete body: ${received}/${len}`) as NodeJS.ErrnoException;
      err.code = "INCOMPLETE";
      throw err;
    }
    if ((await fsp.stat(dest).catch(() => null))?.isDirectory()) throw Object.assign(new Error("is a directory"), { code: "EISDIR" });
    await fsp.rename(tmp, dest);
    const ms = Date.now() - t0;
    log("info", "upload", "ok", `${rel} (${fmt(received)}, ${(ms / 1000).toFixed(1)}s)`, {
      req, meta: { name: rel, bytes: received, ms, mbps: Number((received / 1048576 / Math.max(ms / 1000, 0.001)).toFixed(2)) },
    });
    return NextResponse.json({ ok: true });
  } catch (e) {
    await fsp.rm(tmp, { force: true });
    const code = (e as NodeJS.ErrnoException).code;
    const meta = { file: rel, received, expected: len, ms: Date.now() - t0, ...errMeta(e) };
    if (e instanceof TooLarge) {
      log("warn", "upload", "too_large", `${rel}: exceeded 5GB`, { req, meta });
      return bad(`file too large (max ${fmt(getConfig().maxUploadBytes)})`, 413);
    }
    // 연결 끊김 계열: 클라이언트/프록시가 먼저 끊은 경우
    if (code === "ECONNRESET" || code === "ERR_STREAM_PREMATURE_CLOSE" || code === "ABORT_ERR" || code === "INCOMPLETE" || (e as Error).name === "AbortError" || /aborted/i.test((e as Error).message)) {
      log("warn", "upload", "aborted", `${rel}: connection closed after ${fmt(received)}${len ? ` of ${fmt(len)}` : ""}`, { req, meta: { ...meta, ...proxyMeta(req) } });
      return bad("upload interrupted", 400);
    }
    log("error", "upload", "error", `${rel}: ${(e as Error).message}`, { req, meta });
    return bad(code === "ENOSPC" ? "서버 디스크 공간이 부족합니다" : code === "EACCES" ? "서버에 쓰기 권한이 없습니다" : "upload failed", 500);
  }
}

// ───────── 조각(chunk) 업로드 ─────────
// 큰 파일을 한 번의 요청으로 보내면 프록시/CDN(예: Cloudflare 무료·Pro는 요청당 100MB)이 연결을 끊어
// ERR_CONNECTION_RESET이 납니다. 클라이언트가 파일을 조각으로 나눠 "병렬로" 보내고(속도 확보),
// 서버는 미리 크기를 잡아 둔 임시 파일의 offset 위치에 각 조각을 씁니다. 실패한 조각은 같은 offset을 다시 보내면 덮어씁니다.
//   1) POST {op:"chunk_init", name, total, uploadId}   임시 파일 생성
//   2) PUT  ?name&uploadId&offset&total (본문=조각)     조각 기록 (순서 무관)
//   3) POST {op:"chunk_finish", name, uploadId}        모든 조각이 빠짐없이 도착했는지 확인 후 최종 파일로 확정
const CHUNK_MAX = 64 * 1024 * 1024;
const STALE_MS = 24 * 3600 * 1000;
const ID_RE = /^[A-Za-z0-9-]{8,64}$/;

type Session = { rel: string; total: number; got: Map<number, number>; t0: number; touched: number };
const gu = globalThis as unknown as { __uploads?: Map<string, Session> };
const sessions = (gu.__uploads ??= new Map<string, Session>());
const tmpOf = (id: string) => path.join(TMP_DIR, `chunk-${id}`);

async function cleanStaleTmp() {
  try {
    for (const [id, s] of sessions) if (Date.now() - s.touched > STALE_MS) sessions.delete(id);
    for (const f of await fsp.readdir(TMP_DIR)) {
      const p = path.join(TMP_DIR, f);
      const st = await fsp.stat(p).catch(() => null);
      if (st && Date.now() - st.mtimeMs > STALE_MS) await fsp.rm(p, { force: true });
    }
  } catch {}
}

async function chunkInit(req: NextRequest, b: Record<string, unknown>) {
  const rel = safePath(b.name as string);
  const total = Number(b.total);
  const id = String(b.uploadId ?? "");
  if (!rel || !ID_RE.test(id) || !Number.isSafeInteger(total) || total <= 0) return bad("invalid upload");
  if (total > getConfig().maxUploadBytes) return bad(`file too large (max ${fmt(getConfig().maxUploadBytes)})`, 413);
  const dest = resolvePath(rel);
  if ((await fsp.stat(dest).catch(() => null))?.isDirectory()) return bad("같은 이름의 폴더가 있습니다", 409);
  await fsp.mkdir(path.dirname(dest), { recursive: true });
  await fsp.mkdir(TMP_DIR, { recursive: true });
  await cleanStaleTmp();
  await fsp.writeFile(tmpOf(id), "");
  await fsp.truncate(tmpOf(id), total); // 희소(sparse) 파일로 크기만 확보
  sessions.set(id, { rel, total, got: new Map(), t0: Date.now(), touched: Date.now() });
  log("info", "upload", "start", `${rel} (${fmt(total)}, chunked)`, { req, meta: { name: rel, size: total, chunked: true, ...proxyMeta(req) } });
  return NextResponse.json({ ok: true });
}

async function chunkFinish(req: NextRequest, b: Record<string, unknown>) {
  const id = String(b.uploadId ?? "");
  const s = ID_RE.test(id) ? sessions.get(id) : undefined;
  if (!s) return bad("업로드 세션이 없습니다. 처음부터 다시 시도하세요", 409);
  // 조각이 겹치거나 빠짐없이 [0, total)을 덮는지 확인
  let expect = 0;
  for (const [o, l] of [...s.got].sort((x, y) => x[0] - y[0])) {
    if (o !== expect) break;
    expect += l;
  }
  if (expect !== s.total) {
    log("warn", "upload", "incomplete", `${s.rel}: ${fmt(expect)} of ${fmt(s.total)} contiguous`, { req, meta: { file: s.rel, contiguous: expect, total: s.total, chunks: s.got.size } });
    return bad("일부 조각이 도착하지 않았습니다", 409);
  }
  const tmp = tmpOf(id);
  const st = await fsp.stat(tmp);
  if (st.size !== s.total) return bad("size mismatch", 409);
  const dest = resolvePath(s.rel);
  if ((await fsp.stat(dest).catch(() => null))?.isDirectory()) return bad("같은 이름의 폴더가 있습니다", 409);
  await fsp.mkdir(path.dirname(dest), { recursive: true });
  await fsp.rename(tmp, dest);
  sessions.delete(id);
  const ms = Date.now() - s.t0;
  log("info", "upload", "ok", `${s.rel} (${fmt(s.total)}, chunked, ${(ms / 1000).toFixed(1)}s)`, {
    req, meta: { name: s.rel, bytes: s.total, ms, chunks: s.got.size, mbps: Number((s.total / 1048576 / Math.max(ms / 1000, 0.001)).toFixed(2)), chunked: true },
  });
  return NextResponse.json({ ok: true });
}

async function putChunk(req: NextRequest, rel: string) {
  const q = req.nextUrl.searchParams;
  const id = q.get("uploadId") ?? "";
  const offset = Number(q.get("offset"));
  const total = Number(q.get("total"));
  const lenHeader = req.headers.get("content-length");
  const len = lenHeader === null ? NaN : Number(lenHeader);
  const reject = (reason: string, msg: string, status: number) => {
    log("warn", "upload", "rejected", `${rel}: ${reason}`, { req, meta: { status, offset, total, len: lenHeader, ...proxyMeta(req) } });
    return bad(msg, status);
  };
  if (!ID_RE.test(id)) return reject("bad uploadId", "invalid uploadId", 400);
  if (![offset, total, len].every(Number.isSafeInteger) || offset < 0 || len <= 0 || total <= 0) return reject("bad chunk params", "invalid chunk", 400);
  if (len > CHUNK_MAX || offset + len > total) return reject("chunk out of range", "invalid chunk", 400);
  const sess = sessions.get(id);
  if (!sess || sess.rel !== rel || sess.total !== total) return reject("unknown upload session", "업로드 세션이 없습니다. 처음부터 다시 시도하세요", 409);
  sess.touched = Date.now();

  const t0 = Date.now();
  let received = 0;
  try {
    const counter = new Transform({
      transform(chunk, _e, cb) {
        received += chunk.length;
        cb(received > len ? new TooLarge() : null, received > len ? undefined : chunk);
      },
    });
    await pipeline(
      Readable.fromWeb(req.body as import("node:stream/web").ReadableStream),
      counter,
      fs.createWriteStream(tmpOf(id), { flags: "r+", start: offset }),
    );
    if (received !== len) throw Object.assign(new Error(`incomplete chunk: ${received}/${len}`), { code: "INCOMPLETE" });
    sess.got.set(offset, len); // 재시도로 같은 offset이 다시 오면 덮어씀(멱등)
    return NextResponse.json({ ok: true });
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    const meta = { file: rel, offset, chunkLen: len, received, total, ms: Date.now() - t0, ...errMeta(e) };
    if (code === "ECONNRESET" || code === "ERR_STREAM_PREMATURE_CLOSE" || code === "ABORT_ERR" || code === "INCOMPLETE" || (e as Error).name === "AbortError" || /aborted/i.test((e as Error).message)) {
      log("warn", "upload", "chunk_aborted", `${rel}: chunk @${fmt(offset)} closed after ${fmt(received)} of ${fmt(len)}`, { req, meta: { ...meta, ...proxyMeta(req) } });
      return bad("chunk interrupted", 400);
    }
    log("error", "upload", "chunk_error", `${rel}: ${(e as Error).message}`, { req, meta });
    return bad(code === "ENOSPC" ? "서버 디스크 공간이 부족합니다" : code === "EACCES" ? "서버에 쓰기 권한이 없습니다" : "upload failed", 500);
  }
}

// DELETE /api/files?name=a/b → 파일 또는 폴더(재귀) 삭제
export async function DELETE(req: NextRequest) {
  if (!(await isAuthenticated())) return unauthorized(req);
  statsCache.clear();
  if (!sameOrigin(req)) return bad("forbidden", 403);
  const rel = safePath(req.nextUrl.searchParams.get("name"));
  if (!rel) return bad("invalid name");
  try {
    await fsp.rm(resolvePath(rel), { recursive: true });
  } catch (e) {
    log("warn", "file", "delete_failed", rel, { req, meta: errMeta(e) });
    return bad("not found", 404);
  }
  log("info", "file", "delete", rel, { req });
  return NextResponse.json({ ok: true });
}

// 이름이 겹치지 않는 경로 만들기: "a.txt" → "a 복사본.txt" → "a 복사본 2.txt"
async function uniqueDest(dir: string, base: string, isDir: boolean): Promise<string> {
  const dot = !isDir && base.lastIndexOf(".") > 0 ? base.lastIndexOf(".") : -1;
  const stem = dot > 0 ? base.slice(0, dot) : base;
  const ext = dot > 0 ? base.slice(dot) : "";
  for (let i = 0; i < 1000; i++) {
    const name = i === 0 ? base : `${stem} 복사본${i > 1 ? ` ${i}` : ""}${ext}`;
    const p = path.join(dir, name);
    if (!(await fsp.lstat(p).catch(() => null))) return p;
  }
  throw new Error("no free name");
}

const dirArg = (v: unknown): string | null => (v === "" ? "" : typeof v === "string" ? safePath(v) : null);
const absOf = (rel: string) => (rel === "" ? DATA_DIR : resolvePath(rel));

// POST /api/files  { op: "preflight" | "mkdir" | "rename" | "move" | "copy", ... }
export async function POST(req: NextRequest) {
  if (!(await isAuthenticated())) return unauthorized(req);
  if (!sameOrigin(req)) return bad("forbidden", 403);
  statsCache.clear();
  let b: Record<string, unknown>;
  try {
    b = await req.json();
  } catch {
    return bad("invalid json");
  }

  try {
    // 큰 파일을 보내기 전에 인증/권한/공간을 확인.
    // (본문을 다 읽지 않고 오류 응답을 보내면 브라우저에는 ERR_CONNECTION_RESET으로만 보이므로 사전에 걸러냄)
    if (b.op === "preflight") {
      const rel = safePath(b.name as string);
      const size = Number(b.size);
      if (!rel || !Number.isFinite(size) || size < 0) return bad("invalid name");
      if (size > getConfig().maxUploadBytes) return bad(`file too large (max ${fmt(getConfig().maxUploadBytes)})`, 413);
      const dest = resolvePath(rel);
      await fsp.mkdir(TMP_DIR, { recursive: true });
      // 폴더를 미리 만들지 않고, 가장 가까운 기존 상위 폴더에 쓰기 가능한지만 확인
      let anc = path.dirname(dest);
      while (anc !== DATA_DIR && !(await fsp.stat(anc).catch(() => null))) anc = path.dirname(anc);
      if (!(await fsp.stat(anc)).isDirectory()) return bad("상위 경로가 폴더가 아닙니다", 409);
      await fsp.access(anc, fs.constants.W_OK);
      if ((await fsp.stat(dest).catch(() => null))?.isDirectory()) return bad("같은 이름의 폴더가 있습니다", 409);
      const probe = path.join(TMP_DIR, `probe-${Date.now()}`);
      await fsp.writeFile(probe, "");
      await fsp.rm(probe, { force: true });
      const fs2 = await fsp.statfs(DATA_DIR);
      const free = fs2.bavail * fs2.bsize;
      if (free < size + 64 * 1024 ** 2) {
        log("warn", "upload", "preflight_failed", `${rel}: not enough disk (${fmt(free)} free, need ${fmt(size)})`, { req, meta: { free, size } });
        return bad(`서버 디스크 공간이 부족합니다 (여유 ${fmt(free)})`, 507);
      }
      return NextResponse.json({ ok: true, free });
    }

    if (b.op === "chunk_init") return await chunkInit(req, b);
    if (b.op === "chunk_finish") return await chunkFinish(req, b);

    if (b.op === "mkdir") {
      const rel = safePath(b.path as string);
      if (!rel) return bad("invalid name");
      await fsp.mkdir(resolvePath(rel)); // 상위 폴더가 없으면 ENOENT, 이미 있으면 EEXIST
      log("info", "file", "mkdir", rel, { req });
      return NextResponse.json({ ok: true });
    }

    if (b.op === "rename") {
      const from = safePath(b.from as string);
      const name = safeName(b.name as string);
      if (!from || !name) return bad("invalid name");
      const src = resolvePath(from);
      const dest = path.join(path.dirname(src), name);
      if (dest !== src) {
        const [a, d] = await Promise.all([fsp.lstat(src), fsp.lstat(dest).catch(() => null)]);
        if (d && !(d.ino === a.ino && d.dev === a.dev)) return bad("이미 같은 이름의 항목이 있습니다", 409); // 대소문자만 바꾸는 경우는 허용
        await fsp.rename(src, dest);
        log("info", "file", "rename", `${from} → ${name}`, { req });
      }
      return NextResponse.json({ ok: true });
    }

    if (b.op === "move" || b.op === "copy") {
      const to = dirArg(b.to);
      const froms = Array.isArray(b.from) ? (b.from as unknown[]).map((f) => safePath(f as string)) : null;
      if (to === null || !froms || froms.length === 0 || froms.length > 1000 || froms.some((f) => !f)) return bad("invalid path");
      const toAbs = absOf(to);
      if (!(await fsp.stat(toAbs).catch(() => null))?.isDirectory()) return bad("destination not found", 404);

      for (const from of froms as string[]) {
        const src = resolvePath(from);
        const st = await fsp.lstat(src);
        if (st.isDirectory() && (to === from || to.startsWith(from + "/"))) return bad("폴더를 자기 자신 안으로 옮길 수 없습니다");
        const base = path.basename(src);
        if (b.op === "move") {
          const dest = path.join(toAbs, base);
          if (dest === src) continue;
          if (await fsp.lstat(dest).catch(() => null)) return bad(`"${base}" 이름이 대상 폴더에 이미 있습니다`, 409);
          await fsp.rename(src, dest);
        } else {
          await fsp.cp(src, await uniqueDest(toAbs, base, st.isDirectory()), { recursive: true, errorOnExist: true, force: false });
        }
      }
      log("info", "file", b.op as string, `${(froms as string[]).join(", ")} → /${to}`, { req });
      return NextResponse.json({ ok: true });
    }
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    log(code === "EEXIST" || code === "ENOENT" ? "warn" : "error", "file", `op_${String(b.op)}_failed`, (e as Error).message, { req, meta: errMeta(e) });
    if (code === "EEXIST") return bad("이미 같은 이름의 항목이 있습니다", 409);
    if (code === "ENOENT") return bad("not found", 404);
    if (code === "EACCES" || code === "EPERM") return bad("서버에 쓰기 권한이 없습니다", 500);
    if (code === "ENOTDIR") return bad("상위 경로가 폴더가 아닙니다", 409);
    return bad("operation failed", 500);
  }
  return bad("unknown op");
}
