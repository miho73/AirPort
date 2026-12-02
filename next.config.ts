import type { NextConfig } from "next";

const securityHeaders = [
  { key: "X-Frame-Options", value: "DENY" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "no-referrer" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
  { key: "Strict-Transport-Security", value: "max-age=31536000; includeSubDomains" },
  {
    key: "Content-Security-Policy",
    value:
      "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
  },
  { key: "Cache-Control", value: "no-store" },
];

const nextConfig: NextConfig = {
  output: "standalone",
  poweredByHeader: false,
  serverExternalPackages: ["archiver"],
  async headers() {
    // 파일 미리보기(?inline=1) 응답은 X-Frame-Options / CSP 를 라우트(api/files)가 파일 형식에 맞게 직접 정함
    // (PDF는 미리보기 창 iframe 에 띄워야 하므로). 여기서 같은 헤더를 주면 라우트 값을 덮어씀
    const perFile = new Set(["X-Frame-Options", "Content-Security-Policy"]);
    return [
      { source: "/:path*", missing: [{ type: "query", key: "inline" }], headers: securityHeaders },
      { source: "/api/files", has: [{ type: "query", key: "inline" }], headers: securityHeaders.filter((h) => !perFile.has(h.key)) },
    ];
  },
};

export default nextConfig;
