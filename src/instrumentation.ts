// 서버가 시작될 때 설정 파일(config.yml)을 읽음. 없으면 기본 파일을 만들고, 문제가 있으면 로그로 알림
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { getConfig } = await import("./lib/config");
    getConfig();
  }
}
