// Sets the login password. Stores its bcrypt hash as password_hash in config.yml.
//   Docker:  docker exec -it airport node set-password.mjs   then docker restart airport
//   Dev:     npm run set-password
// The password can also be piped in:  printf '%s' 'password' | docker exec -i airport node set-password.mjs
import fs from "node:fs";
import path from "node:path";
import bcrypt from "bcryptjs";
import YAML from "yaml";

const DATA_DIR = path.resolve(process.env.DATA_DIR ?? "./data");
const CONFIG_DIR = process.env.CONFIG_DIR ? path.resolve(process.env.CONFIG_DIR) : path.join(DATA_DIR, ".config");
const CONFIG_PATH = path.join(CONFIG_DIR, "config.yml");

const fail = (msg) => { console.error(msg); process.exit(1); };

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

if (!fs.existsSync(CONFIG_PATH)) fail(`Config file not found: ${CONFIG_PATH}\nStart the container once to create it.`);

let pw;
if (process.stdin.isTTY) {
  pw = await readHidden("New password (8+ characters): ");
  const again = await readHidden("Confirm password: ");
  if (pw !== again) fail("Passwords do not match.");
} else {
  pw = fs.readFileSync(0, "utf8").replace(/\r?\n$/, "");
}
if (pw.length < 8) fail("Password must be at least 8 characters.");

// Replace only password_hash; keep comments and other values as they are
const doc = YAML.parseDocument(fs.readFileSync(CONFIG_PATH, "utf8"));
if (doc.errors.length) fail(`Could not read config.yml: ${doc.errors[0].message}`);
doc.set("password_hash", bcrypt.hashSync(pw, 12));
fs.writeFileSync(CONFIG_PATH, doc.toString());
console.log("Password saved. Restart to apply: docker restart airport");
