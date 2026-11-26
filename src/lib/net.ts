import "server-only";
import { timingSafeEqual } from "node:crypto";

// 내부망(LAN, 이더넷/집 WiFi 직결) / 외부망(WAN, 인터넷·Cloudflare 경유) 주소.
// 고정값을 쓰고, 필요할 때만 환경변수 AIRPORT_LAN_ORIGIN / AIRPORT_WAN_ORIGIN 으로 덮어씀
// ("scheme://host[:port]" 형태, 끝의 / 없이. 잘못된 값이면 전환 버튼이 숨겨짐)
const LAN_ORIGIN = "https://highway.ionya.ooo:31013";
const WAN_ORIGIN = "https://airport.ionya.ooo";
export type NetConfig = { lan: string | null; wan: string | null };

function toOrigin(raw: string | undefined): string | null {
  if (!raw) return null;
  try {
    const u = new URL(raw.trim());
    return u.protocol === "http:" || u.protocol === "https:" ? u.origin : null;
  } catch {
    return null;
  }
}

export function netConfig(): NetConfig {
  return { lan: toOrigin(process.env.AIRPORT_LAN_ORIGIN || LAN_ORIGIN), wan: toOrigin(process.env.AIRPORT_WAN_ORIGIN || WAN_ORIGIN) };
}

type HeaderLike = { headers: Headers };

// "host:port" → host (IPv6 "[::1]:80" 포함)
function hostnameOf(host: string | null | undefined): string | null {
  if (!host) return null;
  try {
    return new URL(`http://${host}`).hostname;
  } catch {
    return null;
  }
}

// 이 요청이 평문 HTTP 내부망 주소로 들어왔는가 (→ Secure 쿠키를 쓸 수 없음)
export function isPlainLanRequest(req: HeaderLike): boolean {
  const h = req.headers;
  const { lan, wan } = netConfig();
  if (!lan || !lan.startsWith("http:")) return false;
  const lanUrl = new URL(lan);
  const host = h.get("x-forwarded-host")?.split(",")[0].trim() || h.get("host");
  if (host === lanUrl.host) return true;
  // 리버스 프록시가 Host에서 포트를 떼어낸 경우($host): 외부망과 호스트 이름이 다를 때만 이름으로 판단
  const wanHost = wan ? new URL(wan).hostname : null;
  return hostnameOf(host) === lanUrl.hostname && wanHost !== lanUrl.hostname;
}

// CSRF 방어(SameSite=Strict에 더해): 변경 요청의 Origin이 이 서버 주소여야 함.
// 프록시가 Host의 포트를 떼어내도 통과하도록, 설정된 내부/외부 주소와 같은 호스트 이름이면 허용.
export function sameOrigin(req: HeaderLike): boolean {
  const origin = req.headers.get("origin");
  if (!origin) return true;
  try {
    const u = new URL(origin);
    const host = req.headers.get("host");
    if (u.host === host) return true;
    const { lan, wan } = netConfig();
    return (u.origin === lan || u.origin === wan) && u.hostname === hostnameOf(host);
  } catch {
    return false;
  }
}

// 핸드오프 후 돌아갈 경로: 같은 사이트 안의 절대 경로만 허용 (오픈 리다이렉트 방지)
export function safeReturnPath(raw: string | null): string {
  if (!raw || raw.length > 4096) return "/";
  if (!raw.startsWith("/") || raw.startsWith("//") || raw.startsWith("/\\") || /[\0-\x1f]/.test(raw)) return "/";
  if (raw.startsWith("/api/")) return "/";
  return raw;
}

// ───────── 내부망 클라이언트 인증서(mTLS) ─────────
// 내부망 nginx(deploy/nginx/highway-lan.conf)가 클라이언트 인증서를 강제하고, 통과한 요청에만
//   X-Airport-Proxy: <AIRPORT_PROXY_SECRET>   (nginx를 거쳤다는 증거)
//   X-Client-Verify: SUCCESS
//   X-Client-DN:     CN=<기기 이름>
// 을 붙여서 넘김. 비밀값이 맞을 때만 헤더를 믿음 → Cloudflare 경로나 41100 직접 접속으로 헤더를 위조해도 무시됨.
// AIRPORT_PROXY_SECRET 이 없거나 32자 미만이면 기능 전체가 꺼짐(항상 비밀번호 필요).
const PROXY_SECRET = process.env.AIRPORT_PROXY_SECRET ?? "";

function secretMatches(got: string | null): boolean {
  if (PROXY_SECRET.length < 32 || !got) return false;
  const a = Buffer.from(got), b = Buffer.from(PROXY_SECRET);
  return a.length === b.length && timingSafeEqual(a, b);
}

// 검증된 클라이언트 인증서로 들어온 요청이면 기기 이름(CN), 아니면 null
export function certDevice(h: Headers): string | null {
  if (!secretMatches(h.get("x-airport-proxy"))) return null;
  if (h.get("x-client-verify") !== "SUCCESS") return null;
  const dn = h.get("x-client-dn") ?? "";
  const cn = dn.match(/(?:^|,|\/)\s*CN=([^,/]+)/)?.[1]?.trim();
  return (cn || "device").slice(0, 64);
}
