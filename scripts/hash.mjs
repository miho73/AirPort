// 사용법: npm run hash -- "새비밀번호"
import bcrypt from "bcryptjs";
const pw = process.argv[2];
if (!pw) { console.error('usage: npm run hash -- "password"'); process.exit(1); }
console.log(bcrypt.hashSync(pw, 12));
