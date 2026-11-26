"use client";

import { useEffect, useState } from "react";
import { ArrowRight, EthernetPort, Globe } from "lucide-react";

// 서버(lib/net.ts)가 넘겨주는 내부망/외부망 주소
export type NetConfig = { lan: string | null; wan: string | null };
type Mode = "lan" | "wan";

// 사설/로컬 주소인지 (설정과 다른 내부 주소로 접속한 경우의 보조 판단)
function isPrivateHost(h: string): boolean {
  if (h === "localhost" || h.endsWith(".localhost") || h.endsWith(".local") || h === "[::1]") return true;
  const m = h.match(/^(\d+)\.(\d+)\.\d+\.\d+$/);
  if (!m) return /^\[(fc|fd|fe80)/i.test(h);
  const [a, b] = [Number(m[1]), Number(m[2])];
  return a === 10 || a === 127 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31) || (a === 169 && b === 254);
}

// 지금 브라우저 주소(도메인)로 내부망/외부망을 판단하고, 반대쪽 주소를 돌려줌
function detect(cfg: NetConfig): { mode: Mode; target: string | null } {
  const { origin, hostname } = window.location;
  let mode: Mode;
  if (origin === cfg.lan) mode = "lan";
  else if (origin === cfg.wan) mode = "wan";
  else if (cfg.lan && hostname === new URL(cfg.lan).hostname && hostname !== (cfg.wan && new URL(cfg.wan).hostname)) mode = "lan";
  else mode = isPrivateHost(hostname) ? "lan" : "wan";
  const target = mode === "lan" ? cfg.wan : cfg.lan;
  return { mode, target: target && target !== origin ? target : null };
}

const LABEL: Record<Mode, { short: string; long: string; go: string; tip: string }> = {
  lan: { short: "내부망", long: "내부망", go: "외부망", tip: "내부망: 같은 네트워크에서 서버와 직접 연결 중" },
  wan: { short: "외부망", long: "외부망", go: "내부망", tip: "외부망: 인터넷을 거쳐 연결 중" },
};

async function go(target: string, authed: boolean) {
  const here = window.location.pathname + window.location.search;
  if (authed) {
    // 로그인 상태를 넘겨받을 1회용 토큰 → 상대 주소의 /api/handoff 가 세션을 만들고 같은 폴더로 이동
    const r = await fetch("/api/handoff", { method: "POST", cache: "no-store" }).catch(() => null);
    const j = r?.ok ? await r.json().catch(() => null) : null;
    if (j?.token) {
      window.location.assign(`${target}/api/handoff?t=${encodeURIComponent(j.token)}&to=${encodeURIComponent(here)}`);
      return;
    }
  }
  window.location.assign(target + here);
}

export default function NetSwitch({ net, variant, authed }: { net: NetConfig; variant: "toolbar" | "card"; authed: boolean }) {
  // 주소는 브라우저에서만 알 수 있으므로 마운트 후 판단 (서버 렌더와의 불일치 방지)
  const [st, setSt] = useState<{ mode: Mode; target: string | null } | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { setSt(detect(net)); }, [net]);
  if (!st) return null;

  const L = LABEL[st.mode];
  const icon = <span className="net-ico" aria-hidden>{st.mode === "lan" ? <EthernetPort size={16} strokeWidth={1.75} /> : <Globe size={16} strokeWidth={1.75} />}</span>;
  const targetTip = st.target
    ? `${new URL(st.target).host} 로 이동${st.mode === "wan" ? " (서버와 같은 네트워크에 있을 때만 접속됩니다)" : ""}`
    : undefined;
  const btn = st.target && (
    <button
      type="button" disabled={busy} title={targetTip}
      onClick={async () => { setBusy(true); await go(st.target!, authed); setTimeout(() => setBusy(false), 4000); }}
    >
      {busy ? "이동 중…" : <>{L.go}<ArrowRight size={14} strokeWidth={2} /></>}
    </button>
  );

  if (variant === "card") {
    return (
      <div className={`net-card ${st.mode}`} title={L.tip}>
        <span>{icon}{L.long}으로 접속 중</span>
        {btn}
      </div>
    );
  }
  return (
    <div className={`net ${st.mode}`} title={L.tip}>
      <span className="net-state">{icon}{L.short}</span>
      {btn}
    </div>
  );
}
