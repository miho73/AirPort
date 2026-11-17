import path from "node:path";

export const DATA_DIR = path.resolve(process.env.DATA_DIR ?? "./data");

// 파일명 검증: 경로 구분자, 상위 경로, 제어문자 차단 (평면 구조)
export function safeName(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const name = raw.normalize("NFC");
  if (name.length > 255 || Buffer.byteLength(name) > 255) return null;
  if (name === "." || name === "..") return null;
  if (/[\/\\\0-\x1f]/.test(name)) return null;
  if (name.startsWith(".")) return null; // 숨김/임시 파일 차단
  return name;
}

export function filePath(name: string): string {
  const p = path.join(DATA_DIR, name);
  if (path.dirname(p) !== DATA_DIR) throw new Error("invalid path");
  return p;
}
