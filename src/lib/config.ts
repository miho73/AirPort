import "server-only";
import fs from "node:fs";
import path from "node:path";
import YAML from "yaml";
import { DATA_DIR } from "./storage";

// 설정 파일(config.yml)과 로그 DB(airport.db)를 두는 폴더. Docker 에서는 /config 볼륨, 개발 시 DATA_DIR/.config
export const CONFIG_DIR = process.env.CONFIG_DIR ? path.resolve(process.env.CONFIG_DIR) : path.join(DATA_DIR, ".config");
export const CONFIG_PATH = path.join(CONFIG_DIR, "config.yml");

export type AppConfig = {
  passwordHash: string | null;   // bcrypt 해시. 없으면 로그인 불가
  wanOrigin: string | null;      // 외부망 주소 (전환 버튼용)
  lanOrigin: string | null;      // 내부망 주소
  proxySecret: string | null;    // 내부망 nginx 와 공유하는 비밀값 (32자 이상일 때만 사용)
  cookieSecure: "auto" | boolean;
  maxUploadBytes: number;
  logRetentionDays: number;
};

const DEFAULT_MAX_UPLOAD = 5 * 1024 ** 3;
const DEFAULT_RETENTION_DAYS = 90;

// 처음 실행할 때 만들어 주는 설정 파일
const TEMPLATE = `# Airport 설정 파일
# 값을 바꾼 뒤에는 컨테이너를 재시작해야 적용됩니다:  docker restart airport

# 로그인 비밀번호의 bcrypt 해시. 직접 쓰지 말고 아래 명령으로 설정하십시오.
#   docker exec -it airport node set-password.mjs
password_hash: ""

# 외부망(인터넷)과 내부망 주소. 비워 두면 내부망/외부망 전환 버튼이 숨겨집니다.
#   예) wan_origin: "https://airport.example.com"
#       lan_origin: "https://lan.example.com:31013"
wan_origin: ""
lan_origin: ""

# 내부망 nginx 와 공유하는 비밀값 (32자 이상). 비워 두면 기기 인증서 로그인이 꺼집니다.
#   만들기: openssl rand -hex 32
proxy_secret: ""

# 로그인 쿠키의 Secure 속성. auto: HTTPS 로 접속했을 때만 / true: 항상 / false: 끔
cookie_secure: auto

# 파일 하나의 최대 크기 (바이트). 기본 5GiB
max_upload_bytes: ${DEFAULT_MAX_UPLOAD}

# 로그 보관 일수
log_retention_days: ${DEFAULT_RETENTION_DAYS}
`;

const BCRYPT_RE = /^\$2[aby]\$\d{2}\$[./A-Za-z0-9]{53}$/;

function toOrigin(raw: string): string | null {
  if (!raw) return null;
  try {
    const u = new URL(raw);
    return u.protocol === "http:" || u.protocol === "https:" ? u.origin : null;
  } catch {
    return null;
  }
}

function load(): AppConfig {
  let raw: Record<string, unknown> = {};
  try {
    if (!fs.existsSync(CONFIG_PATH)) {
      fs.mkdirSync(CONFIG_DIR, { recursive: true });
      fs.writeFileSync(CONFIG_PATH, TEMPLATE, { mode: 0o600 });
      console.log(`[airport] 설정 파일을 만들었습니다: ${CONFIG_PATH}`);
    }
    const parsed: unknown = YAML.parse(fs.readFileSync(CONFIG_PATH, "utf8"));
    if (parsed && typeof parsed === "object") raw = parsed as Record<string, unknown>;
  } catch (e) {
    console.error(`[airport] 설정 파일을 읽지 못했습니다 (${CONFIG_PATH}): ${(e as Error).message}`);
  }

  const str = (k: string) => (typeof raw[k] === "string" || typeof raw[k] === "number" ? String(raw[k]).trim() : "");
  const num = (k: string, def: number) => {
    const n = Number(raw[k]);
    return Number.isFinite(n) && n > 0 ? n : def;
  };

  const hash = str("password_hash");
  const wanRaw = str("wan_origin"), lanRaw = str("lan_origin");
  const secret = str("proxy_secret");
  const cs = raw.cookie_secure;

  const cfg: AppConfig = {
    passwordHash: BCRYPT_RE.test(hash) ? hash : null,
    wanOrigin: toOrigin(wanRaw),
    lanOrigin: toOrigin(lanRaw),
    proxySecret: secret.length >= 32 ? secret : null,
    cookieSecure: cs === true || cs === "true" ? true : cs === false || cs === "false" ? false : "auto",
    maxUploadBytes: num("max_upload_bytes", DEFAULT_MAX_UPLOAD),
    logRetentionDays: num("log_retention_days", DEFAULT_RETENTION_DAYS),
  };

  // 잘못된 값은 서버 로그로 알려 줌 (docker logs airport)
  if (!cfg.passwordHash) {
    console.warn(hash
      ? `[airport] password_hash 가 bcrypt 해시 형식이 아닙니다. 로그인할 수 없습니다.`
      : `[airport] 비밀번호가 설정되지 않았습니다. 'docker exec -it airport node set-password.mjs' 로 설정한 뒤 재시작하십시오.`);
  }
  if (wanRaw && !cfg.wanOrigin) console.warn(`[airport] wan_origin 형식이 올바르지 않아 무시합니다: ${wanRaw}`);
  if (lanRaw && !cfg.lanOrigin) console.warn(`[airport] lan_origin 형식이 올바르지 않아 무시합니다: ${lanRaw}`);
  if (secret && !cfg.proxySecret) console.warn(`[airport] proxy_secret 이 32자보다 짧아 기기 인증서 로그인을 끕니다.`);
  return cfg;
}

// 서버가 켜질 때 한 번 읽고 계속 사용 (instrumentation.ts 에서 시작 시 미리 읽음)
const g = globalThis as unknown as { __airportConfig?: AppConfig };
export function getConfig(): AppConfig {
  return (g.__airportConfig ??= load());
}
