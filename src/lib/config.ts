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
const TEMPLATE = `# Airport configuration
# Restart the container after changing values:  docker restart airport

# bcrypt hash of the login password. Do not edit by hand; set it with:
#   docker exec -it airport node set-password.mjs
password_hash: ""

# Internet (WAN) and LAN addresses. Leave empty to hide the LAN/WAN switch button.
#   e.g. wan_origin: "https://airport.example.com"
#        lan_origin: "https://lan.example.com:31013"
wan_origin: ""
lan_origin: ""

# Secret shared with the LAN nginx (32+ characters). Leave empty to disable device certificate login.
#   Generate: openssl rand -hex 32
proxy_secret: ""

# Secure attribute of the login cookie. auto: only over HTTPS / true: always / false: never
cookie_secure: auto

# Maximum size of a single file in bytes. Default 5GiB
max_upload_bytes: ${DEFAULT_MAX_UPLOAD}

# Days to keep logs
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
      console.log(`[airport] Created config file: ${CONFIG_PATH}`);
    }
    const parsed: unknown = YAML.parse(fs.readFileSync(CONFIG_PATH, "utf8"));
    if (parsed && typeof parsed === "object") raw = parsed as Record<string, unknown>;
  } catch (e) {
    console.error(`[airport] Could not read config file (${CONFIG_PATH}): ${(e as Error).message}`);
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
      ? `[airport] password_hash is not a valid bcrypt hash. Login is disabled.`
      : `[airport] No password is set. Run 'docker exec -it airport node set-password.mjs', then restart.`);
  }
  if (wanRaw && !cfg.wanOrigin) console.warn(`[airport] Ignoring invalid wan_origin: ${wanRaw}`);
  if (lanRaw && !cfg.lanOrigin) console.warn(`[airport] Ignoring invalid lan_origin: ${lanRaw}`);
  if (secret && !cfg.proxySecret) console.warn(`[airport] proxy_secret is shorter than 32 characters. Device certificate login is disabled.`);
  return cfg;
}

// 서버가 켜질 때 한 번 읽고 계속 사용 (instrumentation.ts 에서 시작 시 미리 읽음)
const g = globalThis as unknown as { __airportConfig?: AppConfig };
export function getConfig(): AppConfig {
  return (g.__airportConfig ??= load());
}
