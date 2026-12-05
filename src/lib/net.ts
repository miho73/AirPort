import "server-only";
import { timingSafeEqual } from "node:crypto";
import { getConfig } from "./config";

// 내부망(LAN, 이더넷/집 WiFi 직결) / 외부망(WAN, 인터넷·Cloudflare 경유) 주소: config.yml 의 lan_origin / wan_origin
// 없거나 잘못된 값이면 해당 쪽으로의 전환 버튼이 숨겨짐
export type NetConfig = { lan: string | null; wan: string | null };

export function netConfig(): NetConfig {
  const c = getConfig();
  return { lan: c.lanOrigin, wan: c.wanOrigin };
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

// 브라우저가 이 서버에 HTTPS로 접속했는가. 앱 앞의 리버스 프록시(nginx, cloudflared 등)가 붙여 주는 헤더로 판단
export function isHttpsRequest(req: HeaderLike): boolean {
  const xfp = req.headers.get("x-forwarded-proto")?.split(",")[0].trim().toLowerCase();
  if (xfp) return xfp === "https";
  return (req.headers.get("cf-visitor") ?? "").includes('"https"');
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
// 내부망 nginx(README의 "내부망 접속" 설정)가 클라이언트 인증서를 강제하고, 통과한 요청에만
//   X-Airport-Proxy: <config.yml 의 proxy_secret>   (nginx를 거쳤다는 증거)
//   X-Client-Verify: SUCCESS
//   X-Client-DN:     CN=<기기 이름>
// 을 붙여서 넘김. 비밀값이 맞을 때만 헤더를 믿음 → Cloudflare 경로나 41100 직접 접속으로 헤더를 위조해도 무시됨.
// proxy_secret 이 없거나 32자 미만이면 기능 전체가 꺼짐(항상 비밀번호 필요).

function secretMatches(got: string | null): boolean {
  const secret = getConfig().proxySecret;
  if (!secret || !got) return false;
  const a = Buffer.from(got), b = Buffer.from(secret);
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
