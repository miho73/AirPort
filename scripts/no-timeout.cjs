// Disables the HTTP server timeouts so large uploads are not cut off by Node's default requestTimeout (300s).
// Usage: node -r ./no-timeout.cjs server.js
const http = require("node:http");
const orig = http.createServer;
http.createServer = function (...args) {
  const server = orig.apply(this, args);
  server.requestTimeout = 0;
  server.timeout = 0;
  return server;
};
