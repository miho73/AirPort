import "server-only"; // 클라이언트 번들에 import되면 빌드 실패
import bcrypt from "bcryptjs";
import { randomBytes } from "node:crypto";
import { cookies } from "next/headers";

// 비밀번호의 bcrypt 해시 (하드코딩). 기본 비밀번호: "changeme"
// 변경: npm run hash -- "새비밀번호"  → 출력된 해시로 아래 값을 교체
export const PASSWORD_HASH =
  "$2b$12$sKFseyCmvHqLvagJOM5nROmhyhIezfzIxtSefY7NYDRLDVqYqzc3e";

export const SESSION_TTL_MS = 4 * 60 * 60 * 1000; // 4시간
export const COOKIE_NAME = "airport_sid";

// 서버 메모리 세션 저장소 (재시작 시 모든 세션 만료)
const g = globalThis as unknown as {
  __sessions?: Map<string, number>;
  __attempts?: Map<string, { n: number; until: number }>;
};
const sessions = (g.__sessions ??= new Map<string, number>());
const attempts = (g.__attempts ??= new Map<string, { n: number; until: number }>());

function sweep() {
  const now = Date.now();
  for (const [id, exp] of sessions) if (exp <= now) sessions.delete(id);
}

export function createSession(): { id: string; expires: number } {
  sweep();
  const id = randomBytes(32).toString("base64url");
  const expires = Date.now() + SESSION_TTL_MS;
  sessions.set(id, expires);
  return { id, expires };
}

export function destroySession(id: string | undefined) {
  if (id) sessions.delete(id);
}

export function isValidSession(id: string | undefined): boolean {
  if (!id) return false;
  const exp = sessions.get(id);
  if (!exp) return false;
  if (exp <= Date.now()) {
    sessions.delete(id);
    return false;
  }
  return true;
}

// 남은 시간(ms). 유효하지 않으면 null
export function sessionRemaining(id: string | undefined): number | null {
  if (!isValidSession(id)) return null;
  return sessions.get(id!)! - Date.now();
}

// 인증 시간 연장: 지금부터 다시 SESSION_TTL_MS. 새 만료 시각을 반환(유효하지 않은 세션이면 null)
export function extendSession(id: string | undefined): number | null {
  if (!id || !isValidSession(id)) return null;
  const expires = Date.now() + SESSION_TTL_MS;
  sessions.set(id, expires);
  return expires;
}

export async function isAuthenticated(): Promise<boolean> {
  const jar = await cookies();
  return isValidSession(jar.get(COOKIE_NAME)?.value);
}

export async function verifyPassword(pw: string): Promise<boolean> {
  return bcrypt.compare(pw, PASSWORD_HASH);
}

export function cookieOptions(expires: number) {
  return {
    httpOnly: true,
    sameSite: "strict" as const,
    secure: process.env.COOKIE_SECURE !== "false", // 기본 켜짐 (HTTP 테스트 시에만 false)
    path: "/",
    expires: new Date(expires),
  };
}

// 로그인 무차별 대입 방지: 5회 실패 시 지수적으로 잠금
export function checkRateLimit(key: string): number {
  const a = attempts.get(key);
  if (a && a.until > Date.now()) return Math.ceil((a.until - Date.now()) / 1000);
  return 0;
}
export function recordFailure(key: string) {
  const a = attempts.get(key) ?? { n: 0, until: 0 };
  a.n += 1;
  if (a.n >= 5) a.until = Date.now() + Math.min(2 ** (a.n - 5) * 15_000, 15 * 60_000);
  attempts.set(key, a);
}
export function recordSuccess(key: string) {
  attempts.delete(key);
}
