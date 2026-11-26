import path from "node:path";

export const DATA_DIR = path.resolve(process.env.DATA_DIR ?? "./data");
export const TMP_DIR = path.join(DATA_DIR, ".tmp");

// 단일 파일 최대 크기: 5GiB (테스트용으로 MAX_UPLOAD_BYTES 환경변수로 재정의 가능)
export const MAX_FILE_SIZE = Number(process.env.MAX_UPLOAD_BYTES) || 5 * 1024 ** 3;

const MAX_DEPTH = 32;
const RESERVED_TOP = new Set(["system-logs", "system-speed"]);

// 경로 한 조각(파일/폴더 이름) 검증: 구분자, 상위 경로, 제어문자, 숨김 이름 차단
export function safeName(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const name = raw.normalize("NFC");
  if (Buffer.byteLength(name) > 255) return null;
  if (name === "." || name === "..") return null;
  if (/[\/\\\0-\x1f]/.test(name)) return null;
  if (name.startsWith(".")) return null;
  return name;
}

// 상대 경로("a/b/c.txt") 검증. 모든 조각이 안전해야 함. 빈 문자열은 null.
export function safePath(raw: string | null | undefined): string | null {
  if (!raw || raw.length > 4096) return null;
  const parts = raw.split("/");
  if (parts.length > MAX_DEPTH) return null;
  if (RESERVED_TOP.has(parts[0])) return null; // /system-logs 등 앱 전용 URL과 충돌 방지
  const out: string[] = [];
  for (const p of parts) {
    const n = safeName(p);
    if (!n) return null;
    out.push(n);
  }
  return out.join("/");
}

// 검증된 상대 경로 → 절대 경로 (DATA_DIR 밖으로 나가면 예외)
export function resolvePath(rel: string): string {
  const p = path.join(DATA_DIR, ...rel.split("/"));
  if (!p.startsWith(DATA_DIR + path.sep)) throw new Error("invalid path");
  return p;
}
