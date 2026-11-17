// 대용량 업로드가 Node 기본 requestTimeout(300초)에 끊기지 않도록 HTTP 서버 타임아웃을 해제.
// 사용: node -r ./no-timeout.cjs server.js
const http = require("node:http");
const orig = http.createServer;
http.createServer = function (...args) {
  const server = orig.apply(this, args);
  server.requestTimeout = 0;
  server.timeout = 0;
  return server;
};
