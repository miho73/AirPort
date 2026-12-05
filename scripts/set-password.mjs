// 로그인 비밀번호를 설정합니다. bcrypt 해시를 만들어 config.yml 의 password_hash 에 저장합니다.
//   Docker:  docker exec -it airport node set-password.mjs   → 그다음 docker restart airport
//   개발:    npm run set-password
// 표준 입력으로 넘길 수도 있습니다:  printf '%s' '비밀번호' | docker exec -i airport node set-password.mjs
import fs from "node:fs";
import path from "node:path";
import bcrypt from "bcryptjs";
import YAML from "yaml";

const DATA_DIR = path.resolve(process.env.DATA_DIR ?? "./data");
const CONFIG_DIR = process.env.CONFIG_DIR ? path.resolve(process.env.CONFIG_DIR) : path.join(DATA_DIR, ".config");
const CONFIG_PATH = path.join(CONFIG_DIR, "config.yml");

const fail = (msg) => { console.error(msg); process.exit(1); };

// 입력한 글자를 화면에 보이지 않게 읽기
function readHidden(prompt) {
  return new Promise((resolve) => {
    const stdin = process.stdin;
    process.stdout.write(prompt);
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding("utf8");
    let s = "";
    const onData = (chunk) => {
      for (const c of chunk) {
        if (c === "\r" || c === "\n") {
          stdin.setRawMode(false); stdin.pause(); stdin.off("data", onData);
          process.stdout.write("\n");
          return resolve(s);
        }
        if (c === "\u0003") { process.stdout.write("\n"); process.exit(130); } // Ctrl+C
        if (c === "\u007f" || c === "\b") { s = s.slice(0, -1); continue; }
        s += c;
      }
    };
    stdin.on("data", onData);
  });
}

if (!fs.existsSync(CONFIG_PATH)) fail(`설정 파일이 없습니다: ${CONFIG_PATH}\n서버를 한 번 실행하면 만들어집니다.`);

let pw;
if (process.stdin.isTTY) {
  pw = await readHidden("새 비밀번호 (8자 이상): ");
  const again = await readHidden("한 번 더: ");
  if (pw !== again) fail("두 비밀번호가 다릅니다.");
} else {
  pw = fs.readFileSync(0, "utf8").replace(/\r?\n$/, "");
}
if (pw.length < 8) fail("비밀번호는 8자 이상이어야 합니다.");

// 주석과 다른 값은 그대로 두고 password_hash 만 바꿈
const doc = YAML.parseDocument(fs.readFileSync(CONFIG_PATH, "utf8"));
if (doc.errors.length) fail(`config.yml 을 읽지 못했습니다: ${doc.errors[0].message}`);
doc.set("password_hash", bcrypt.hashSync(pw, 12));
fs.writeFileSync(CONFIG_PATH, doc.toString());
console.log("비밀번호를 저장했습니다. 적용하려면 서버를 재시작하십시오 (docker restart airport).");
