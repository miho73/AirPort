import "server-only"; // 클라이언트 번들에 import되면 빌드 실패
import bcrypt from "bcryptjs";
import { randomBytes } from "node:crypto";
import { cookies, headers } from "next/headers";
import { getConfig } from "./config";
import { certDevice, isHttpsRequest } from "./net";

// 비밀번호의 bcrypt 해시: 설정 파일(config.yml)의 password_hash. 없거나 형식이 틀리면 모든 로그인이 거부됨
export const passwordConfigured = () => getConfig().passwordHash !== null;

export const SESSION_TTL_MS = 4 * 60 * 60 * 1000; // 4시간
export const COOKIE_NAME = "airport_sid";

// 서버 메모리 세션 저장소 (재시작 시 모든 세션 만료)
const g = globalThis as unknown as {
  __sessions?: Map<string, number>;
  __attempts?: Map<string, { n: number; until: number }>;
  __handoffs?: Map<string, { until: number; sessionExpires: number }>;
};
const sessions = (g.__sessions ??= new Map<string, number>());
const attempts = (g.__attempts ??= new Map<string, { n: number; until: number }>());
const handoffs = (g.__handoffs ??= new Map<string, { until: number; sessionExpires: number }>());

function sweep() {
  const now = Date.now();
  for (const [id, exp] of sessions) if (exp <= now) sessions.delete(id);
}

// expiresAt: 내부망↔외부망 이동처럼 기존 세션을 이어받을 때 원래 만료 시각을 유지
export function createSession(expiresAt?: number): { id: string; expires: number } {
  sweep();
  const id = randomBytes(32).toString("base64url");
  const expires = expiresAt ?? Date.now() + SESSION_TTL_MS;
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

// 내부망에서 클라이언트 인증서로 들어온 요청은 비밀번호/세션 없이 인증됨 (lib/net.ts certDevice 참고)
export async function isAuthenticated(): Promise<boolean> {
  if (certDevice(await headers())) return true;
  const jar = await cookies();
  return isValidSession(jar.get(COOKIE_NAME)?.value);
}

export async function verifyPassword(pw: string): Promise<boolean> {
  const hash = getConfig().passwordHash;
  if (!hash) return false;
  return bcrypt.compare(pw, hash);
}

function cookieSecure(req: { headers: Headers }): boolean {
  const mode = getConfig().cookieSecure;
  return mode === "auto" ? isHttpsRequest(req) : mode;
}

export function cookieOptions(expires: number, req: { headers: Headers }) {
  return {
    httpOnly: true,
    sameSite: "strict" as const,
    // cookie_secure: auto(기본) = HTTPS로 접속했을 때만 Secure / true = 항상 / false = 끔
    // (Secure 쿠키는 http:// 페이지에 저장되지 않으므로, 평문 HTTP로 접속하면 로그인이 안 됨)
    secure: cookieSecure(req),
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

// ───────── 내부망 ↔ 외부망 이동 시 로그인 이어받기 ─────────
// 두 주소는 서로 다른 사이트라 쿠키가 공유되지 않음. 로그인된 쪽에서 1회용 토큰(60초)을 받아
// 다른 주소의 /api/handoff 로 가져가면 같은 만료 시각의 새 세션을 만들어 줌.
// (세션은 서버 메모리에 있으므로 두 주소가 같은 서버 프로세스로 연결되어 있어야 함)
const HANDOFF_TTL_MS = 60_000;

// viaCert: 클라이언트 인증서로 인증된 요청(세션 없음) → 넘겨받는 쪽은 새 세션(전체 유효시간)으로 시작
export function createHandoff(sessionId: string | undefined, viaCert = false): string | null {
  const now = Date.now();
  let sessionExpires: number;
  if (sessionId && isValidSession(sessionId)) sessionExpires = sessions.get(sessionId)!;
  else if (viaCert) sessionExpires = now + SESSION_TTL_MS;
  else return null;
  for (const [t, h] of handoffs) if (h.until <= now) handoffs.delete(t);
  const token = randomBytes(32).toString("base64url");
  handoffs.set(token, { until: now + HANDOFF_TTL_MS, sessionExpires });
  return token;
}

// 토큰은 성공/실패와 관계없이 한 번만 쓸 수 있음. 유효하면 이어받을 세션 만료 시각을 반환
export function consumeHandoff(token: string | null): number | null {
  if (!token) return null;
  const h = handoffs.get(token);
  handoffs.delete(token);
  if (!h || h.until <= Date.now() || h.sessionExpires <= Date.now()) return null;
  return h.sessionExpires;
}
