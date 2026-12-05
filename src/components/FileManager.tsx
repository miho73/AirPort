"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { useRouter } from "next/navigation";
import {
  ColumnsIcon, Entry, FileIcon, FolderIcon, GridIcon, HomeIcon, Item, ListIcon, LogIcon, NewFolderIcon, SearchIcon,
  RefreshIcon, TrashIcon, UploadIcon, extOf, fmtDate, fmtHMS, fmtSize, fmtStats, fmtTime, href, kindOf, previewKind, previewUrl, useFolderStats, walk,
} from "./fm/util";
import { ContextMenu, InfoDialog, MenuItem, PreviewImg, QuickLook } from "./fm/Overlays";
import NetSwitch, { type NetConfig } from "./NetSwitch";
import { Certificate, Gauge } from "lucide-react";

type Progress = {
  totalBytes: number; doneBytes: number; fileCount: number; fileIndex: number;
  current: string; curLoaded: number; curSize: number; startedAt: number; errors: string[]; finished: boolean;
};
type SortKey = "name" | "modified" | "size";
// 이동 후 선택할 항목 이름. 페이지 이동 시 컴포넌트가 다시 마운트될 수 있어 모듈 수준에 보관
const pending: { current: string | null } = { current: null };
const DND = "application/x-airport";
const CHUNK_SIZE = 32 * 1024 * 1024; // 조각 크기 (이보다 큰 파일만 조각 업로드, Cloudflare 100MB 제한 아래)
const CHUNK_PARALLEL = 4; // 동시에 보내는 조각 수
const newUploadId = () => (globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}${Math.random().toString(36).slice(2)}`).slice(0, 64);

// 단 보기에서 새 단은 오른쪽에서 들어오고, 사라지는 단은 오른쪽으로 빠짐
const colV = {
  enter: { opacity: 0, x: 26 },
  center: { opacity: 1, x: 0 },
  exit: { opacity: 0, x: 26 },
};

// 목록이 도착하기 전 자리 표시(스켈레톤). 120ms 뒤에야 보이므로 빠른 응답에서는 깜빡이지 않음
function Skeleton() {
  return (
    <div className="skel" aria-hidden>
      {[62, 80, 48, 70, 56, 76, 44].map((w, i) => <i key={i} style={{ width: `${w}%`, animationDelay: `${i * 60}ms` }} />)}
    </div>
  );
}

// 세로 구분선 드래그로 너비 조절 (포인터 캡처 → 빠르게 움직여도 놓치지 않음)
function dragResize(e: React.PointerEvent, start: number, min: number, max: number, set: (w: number) => void, done: (w: number) => void) {
  e.preventDefault();
  e.stopPropagation();
  const el = e.currentTarget as HTMLElement;
  el.setPointerCapture(e.pointerId);
  const x0 = e.clientX;
  let last = start;
  const move = (ev: PointerEvent) => { last = Math.max(min, Math.min(max, Math.round(start + ev.clientX - x0))); set(last); };
  const up = () => {
    el.removeEventListener("pointermove", move);
    el.removeEventListener("pointerup", up);
    el.removeEventListener("pointercancel", up);
    done(last);
  };
  el.addEventListener("pointermove", move);
  el.addEventListener("pointerup", up);
  el.addEventListener("pointercancel", up);
}
const LIST_DEFAULT = [360, 170, 90, 150]; // 이름, 수정일, 크기, 종류
const LIST_MIN = [120, 90, 60, 70];
const COLW_DEFAULT = 240;
const lsSet = (k: string, v: unknown) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} };

// 폴더 이동용 링크: 새로고침 없이 클라이언트에서 처리 (⌘/Ctrl/휠 클릭은 브라우저 기본 동작 유지)
function NavLink({ to, onNav, className, children, ...rest }: { to: string; onNav: (p: string) => void } & React.AnchorHTMLAttributes<HTMLAnchorElement>) {
  return (
    <a
      href={href(to)} className={className}
      onClick={(e) => { if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return; e.preventDefault(); onNav(to); }}
      {...rest}
    >{children}</a>
  );
}

export default function FileManager({ cwd: initialCwd, net, maxUpload }: { cwd: string; net: NetConfig; maxUpload: number }) {
  // 현재 폴더는 클라이언트 상태로 관리하고 history API로 URL만 바꿈 → 서버 재렌더/깜빡임 없음
  const [cwd, setCwd] = useState(initialCwd);
  useEffect(() => { setCwd(initialCwd); }, [initialCwd]);
  const router = useRouter();
  const nav = useCallback((p: string, replace = false) => {
    if (p === cwd && !replace) return;
    if (replace) window.history.replaceState(null, "", href(p)); else window.history.pushState(null, "", href(p));
    setCwd(p);
  }, [cwd]);
  useEffect(() => {
    const h = () => {
      let p = "";
      try { p = decodeURIComponent(location.pathname).replace(/^\/+|\/+$/g, ""); } catch {}
      if (p === "system-logs") return; // 다른 페이지로의 이동은 Next가 처리
      setCwd(p);
    };
    window.addEventListener("popstate", h);
    return () => window.removeEventListener("popstate", h);
  }, []);
  const [rootDirs, setRootDirs] = useState<string[]>([]);
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [anchor, setAnchor] = useState<string | null>(null);
  const [view, setView] = useState<"list" | "icon" | "column">("list");
  const [lcols, setLcols] = useState<number[]>(LIST_DEFAULT); // 목록 보기 열 너비
  const [colW, setColW] = useState(COLW_DEFAULT); // 단 보기 한 단의 너비
  const colsRef = useRef<HTMLDivElement>(null);
  const [sort, setSort] = useState<{ key: SortKey; asc: boolean }>({ key: "name", asc: true });
  const [query, setQuery] = useState("");
  const [renaming, setRenaming] = useState<string | null>(null);
  const [renameVal, setRenameVal] = useState("");
  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuItem[] } | null>(null);
  const [ql, setQl] = useState<string | null>(null);
  const [qlFrom, setQlFrom] = useState({ dx: 0, dy: 24 }); // Quick Look이 커져 나올 시작 위치(선택한 항목 위치 − 화면 중앙)
  const [info, setInfo] = useState<string | null>(null);
  const openQl = (name: string | null) => {
    if (name) {
      const el = document.querySelector(`[data-fname="${CSS.escape(name)}"]`);
      if (el) { const r = el.getBoundingClientRect(); setQlFrom({ dx: r.left + r.width / 2 - window.innerWidth / 2, dy: r.top + r.height / 2 - window.innerHeight / 2 }); }
    }
    setQl(name);
  };
  const [clip, setClip] = useState<string[]>([]);
  const [toast, setToast] = useState("");
  const [dropKey, setDropKey] = useState<string | null>(null);
  const [drag, setDrag] = useState(false);
  const [prog, setProg] = useState<Progress | null>(null);
  const [now, setNow] = useState(Date.now());
  const fileInput = useRef<HTMLInputElement>(null);
  const dirInput = useRef<HTMLInputElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const xhrRef = useRef<Set<XMLHttpRequest>>(new Set()); // 진행 중인 요청들 (취소용)
  const cancelled = useRef(false);
  const uploading = prog !== null && !prog.finished;

  const full = useCallback((n: string) => (cwd ? `${cwd}/${n}` : n), [cwd]);
  const parent = cwd.split("/").slice(0, -1).join("/");
  const crumbs = cwd ? cwd.split("/") : [];
  // 단 보기: 루트부터 현재 폴더 바로 위까지의 폴더들 (목록은 캐시에서)
  const ancPaths = view === "column" && cwd ? ["", ...crumbs.slice(0, -1).map((_, i) => crumbs.slice(0, i + 1).join("/"))] : [];

  const notify = useCallback((m: string) => {
    setToast(m);
    setTimeout(() => setToast((t) => (t === m ? "" : t)), 4000);
  }, []);

  // ───────── 데이터 로딩 (캐시 + 미리 가져오기) ─────────
  // 폴더 이동이 끊겨 보이는 원인은 "목록 요청 → 응답 → 표시" 지연입니다. 이를 가리기 위해
  //  ① 이미 본 폴더는 캐시로 즉시 표시하고 뒤에서 갱신(stale-while-revalidate)
  //  ② 폴더 위에 마우스를 올리면 미리 가져옴(prefetch)
  //  ③ 아직 없으면 이전 화면을 흐리게 유지하고 얇은 진행선을 보이다가, 도착하면 애니메이션으로 전환
  const [data, setData] = useState<{ path: string | null; entries: Entry[] }>({ path: null, entries: [] });
  const cache = useRef(new Map<string, { t: number; entries: Entry[] }>());
  const inflight = useRef(new Map<string, Promise<Entry[] | "missing" | null>>());
  const [, bumpCache] = useState(0);
  const cwdRef = useRef(cwd);
  cwdRef.current = cwd;

  const fetchList = useCallback((path: string, fresh = false): Promise<Entry[] | "missing" | null> => {
    const hit = cache.current.get(path);
    if (!fresh && hit && Date.now() - hit.t < 15_000) return Promise.resolve(hit.entries);
    const key = path + (fresh ? "\0fresh" : "");
    const running = inflight.current.get(key);
    if (running) return running;
    const p = fetch(`/api/files?path=${encodeURIComponent(path)}`, { cache: "no-store" })
      .then(async (res): Promise<Entry[] | "missing" | null> => {
        if (res.status === 401) { router.refresh(); return null; } // 세션 만료 → 로그인 화면
        if (res.status === 404 || res.status === 400) return "missing";
        if (!res.ok) return null;
        const entries = (await res.json()).entries as Entry[];
        cache.current.set(path, { t: Date.now(), entries });
        if (cache.current.size > 200) cache.current.delete(cache.current.keys().next().value!);
        bumpCache((n) => n + 1);
        return entries;
      })
      .catch(() => null)
      .finally(() => inflight.current.delete(key));
    inflight.current.set(key, p);
    return p;
  }, [router]);

  const load = useCallback(async (swr = false) => {
    const at = cwd;
    if (!swr) cache.current.forEach((v) => { v.t = 0; }); // 파일을 바꾼 뒤: 캐시는 일단 보여주되 오래된 것으로 표시 → 다시 가져옴
    const cached = swr ? cache.current.get(at) : undefined;
    if (cached) setData({ path: at, entries: cached.entries }); // 캐시가 있으면 즉시 표시
    if (!(cached && Date.now() - cached.t < 3000)) {
      const r = await fetchList(at, true);
      if (cwdRef.current !== at) return; // 그 사이 다른 폴더로 이동함
      if (r === "missing") return nav("", true);
      if (r) setData({ path: at, entries: r });
    }
    if (view === "column" && at) { // 단 보기: 상위 폴더 목록도 확보
      const parts = at.split("/");
      ["", ...parts.slice(0, -1).map((_, i) => parts.slice(0, i + 1).join("/"))].forEach((p) => { fetchList(p); });
    }
  }, [cwd, view, nav, fetchList]);
  const loadRoot = useCallback(async () => {
    const r = await fetchList("", true);
    if (Array.isArray(r)) setRootDirs(r.filter((e) => e.type === "dir").map((e) => e.name));
  }, [fetchList]);
  useEffect(() => { load(true); }, [load]);
  useEffect(() => { loadRoot(); }, [loadRoot]);

  // 폴더 위에 마우스를 잠시 올리면 목록을 미리 가져옴
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hoverProps = (path: string) => ({
    onPointerEnter: () => {
      if (path === cwd) return;
      if (hoverTimer.current) clearTimeout(hoverTimer.current);
      hoverTimer.current = setTimeout(() => { fetchList(path); }, 80);
    },
    onPointerLeave: () => { if (hoverTimer.current) clearTimeout(hoverTimer.current); },
  });

  // 지금 폴더의 목록: 로드된 것 → 캐시 → (없으면) 이전 폴더 목록을 흐리게 유지
  const hit = cache.current.get(cwd);
  const current = data.path === cwd ? data.entries : hit?.entries ?? null;
  const ready = current !== null;
  const entries = current ?? data.entries;
  const listKey = ready ? cwd : data.path ?? "·";
  const anc = ancPaths.map((p) => ({ path: p, entries: cache.current.get(p)?.entries ?? null }));

  // 이동 방향(들어가기 +1 / 올라가기 -1 / 그 외 0)에 따라 슬라이드 방향 결정
  const reduceMotion = useReducedMotion();
  const lastCwd = useRef(cwd);
  const dirRef = useRef(0);
  if (lastCwd.current !== cwd) {
    const was = lastCwd.current;
    dirRef.current = cwd !== was && cwd.startsWith(was ? was + "/" : "") ? 1 : was.startsWith(cwd ? cwd + "/" : "") ? -1 : 0;
    lastCwd.current = cwd;
  }
  const SLIDE = reduceMotion ? 0 : 22;
  const pageV = {
    enter: (d: number) => ({ opacity: 0, x: d * SLIDE }),
    center: { opacity: 1, x: 0 },
    exit: (d: number) => ({ opacity: 0, x: -d * SLIDE * 0.6 }),
  };
  const pageT = { duration: reduceMotion ? 0 : 0.2, ease: [0.22, 1, 0.36, 1] as [number, number, number, number] };
  useEffect(() => {
    const p = pending.current; pending.current = null;
    setSel(new Set(p ? [p] : [])); setAnchor(p); setQuery(""); openQl(null); setRenaming(null);
  }, [cwd]);
  useEffect(() => {
    try { const v = localStorage.getItem("airport_view"); if (v === "icon" || v === "list" || v === "column") setView(v); } catch {}
  }, []);
  useEffect(() => {
    try {
      const l = JSON.parse(localStorage.getItem("airport_list_cols") ?? "null");
      if (Array.isArray(l) && l.length === 4 && l.every((n) => typeof n === "number")) setLcols(l);
      const c = Number(JSON.parse(localStorage.getItem("airport_col_w") ?? "null"));
      if (c >= 140 && c <= 600) setColW(c);
    } catch {}
  }, []);
  const resizeListCol = (e: React.PointerEvent, i: number) =>
    dragResize(e, lcols[i], LIST_MIN[i], 1200, (w) => setLcols((p) => p.map((x, j) => (j === i ? w : x))), (w) => {
      const n = lcols.map((x, j) => (j === i ? w : x)); lsSet("airport_list_cols", n);
    });
  const resetListCol = (i: number) => setLcols((p) => { const n = p.map((x, j) => (j === i ? LIST_DEFAULT[i] : x)); lsSet("airport_list_cols", n); return n; });
  const colGrip = (
    <i className="vgrip" title="드래그하여 단 너비 조절 · 더블클릭하면 초기화"
      onClick={(e) => e.stopPropagation()}
      onPointerDown={(e) => dragResize(e, colW, 140, 600, setColW, (w) => lsSet("airport_col_w", w))}
      onDoubleClick={() => { setColW(COLW_DEFAULT); lsSet("airport_col_w", COLW_DEFAULT); }} />
  );
  const changeView = (v: "list" | "icon" | "column") => { setView(v); try { localStorage.setItem("airport_view", v); } catch {} };

  const shown = useMemo(() => {
    const dir = sort.asc ? 1 : -1;
    const q = query.trim().toLowerCase();
    return entries
      .filter((e) => !q || e.name.toLowerCase().includes(q))
      .sort((a, b) => {
        if (a.type !== b.type) return a.type === "dir" ? -1 : 1; // 폴더 우선
        const c = sort.key === "name" ? a.name.localeCompare(b.name, "ko", { numeric: true })
          : sort.key === "size" ? a.size - b.size : a.modified - b.modified;
        return c * dir;
      });
  }, [entries, sort, query]);
  const sortList = (list: Entry[]) => {
    const dir = sort.asc ? 1 : -1;
    return [...list].sort((a, b) => {
      if (a.type !== b.type) return a.type === "dir" ? -1 : 1;
      const c = sort.key === "name" ? a.name.localeCompare(b.name, "ko", { numeric: true }) : sort.key === "size" ? a.size - b.size : a.modified - b.modified;
      return c * dir;
    });
  };
  const byName = useMemo(() => new Map(entries.map((e) => [e.name, e])), [entries]);
  const selected = [...sel].map((n) => byName.get(n)).filter((e): e is Entry => !!e);
  const one = selected.length === 1 ? selected[0] : null;
  const oneStats = useFolderStats(one?.type === "dir" ? full(one.name) : null); // 폴더 하나만 선택했을 때 전체 용량/파일 수

  // ───────── 서버 작업 ─────────
  async function op(body: Record<string, unknown>): Promise<boolean> {
    const res = await fetch("/api/files", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    if (res.status === 401) { router.refresh(); return false; }
    if (!res.ok) {
      const j = await res.json().catch(() => ({}));
      notify(j.error ?? `작업 실패 (${res.status})`);
      return false;
    }
    return true;
  }
  const refresh = () => { load(); loadRoot(); };
  const [refreshing, setRefreshing] = useState(false);
  const refreshAll = async () => {
    setRefreshing(true);
    await Promise.all([load(), loadRoot()]);
    setTimeout(() => setRefreshing(false), 350);
  };

  // ───────── 로그인 세션 남은 시간 / 연장 ─────────
  const [remaining, setRemaining] = useState<number | null>(null);
  const [certName, setCertName] = useState<string | null>(null); // 내부망 클라이언트 인증서로 접속한 기기 이름 (세션 만료 없음)
  const expiresAt = useRef<number | null>(null); // 클라이언트 시계 기준 만료 시각 (서버가 준 남은 시간으로 계산 → 시계 오차 무관)
  const syncSession = useCallback(async (extend = false) => {
    const r = await fetch("/api/session", { method: extend ? "POST" : "GET", cache: "no-store" }).catch(() => null);
    if (!r) return;
    if (r.status === 401) return router.refresh(); // 만료 → 로그인 화면
    if (!r.ok) return;
    const j = await r.json();
    if (j.cert) { setCertName(j.cert); expiresAt.current = null; setRemaining(null); return; }
    expiresAt.current = Date.now() + j.remainingMs;
    setRemaining(j.remainingMs);
    if (extend) notify(`인증 시간이 ${fmtHMS(j.remainingMs)}로 연장되었습니다`);
  }, [router, notify]);
  useEffect(() => { syncSession(); }, [syncSession]);
  useEffect(() => {
    const tick = setInterval(() => {
      if (expiresAt.current === null) return;
      const left = expiresAt.current - Date.now();
      setRemaining(left);
      if (left <= 0) router.refresh();
    }, 1000);
    // 백그라운드 탭은 타이머가 느려지므로 다시 보일 때 서버와 동기화
    const vis = () => { if (document.visibilityState === "visible") syncSession(); };
    document.addEventListener("visibilitychange", vis);
    return () => { clearInterval(tick); document.removeEventListener("visibilitychange", vis); };
  }, [router, syncSession]);

  async function remove(list: Entry[]) {
    if (!list.length) return;
    const msg = list.length === 1
      ? (list[0].type === "dir" ? `폴더 "${list[0].name}"와 안의 모든 파일을 삭제할까요?` : `"${list[0].name}" 파일을 삭제할까요?`)
      : `선택한 ${list.length}개 항목을 삭제할까요? (되돌릴 수 없습니다)`;
    if (!confirm(msg)) return;
    for (const e of list) {
      const res = await fetch(`/api/files?name=${encodeURIComponent(full(e.name))}`, { method: "DELETE" });
      if (res.status === 401) return router.refresh();
      if (!res.ok) notify(`"${e.name}" 삭제 실패`);
    }
    setSel(new Set());
    refresh();
  }

  async function newFolder() {
    const names = new Set(entries.map((e) => e.name));
    let name = "새로운 폴더", i = 2;
    while (names.has(name)) name = `새로운 폴더 ${i++}`;
    if (!(await op({ op: "mkdir", path: full(name) }))) return;
    await load(); loadRoot();
    setSel(new Set([name])); setAnchor(name);
    startRename(name);
  }

  function startRename(name: string) {
    setRenaming(name);
    setRenameVal(name);
    setTimeout(() => {
      const el = document.getElementById("rename-input") as HTMLInputElement | null;
      if (!el) return;
      el.focus();
      const dot = name.lastIndexOf(".");
      el.setSelectionRange(0, dot > 0 && byName.get(name)?.type !== "dir" ? dot : name.length); // 확장자 제외 선택
    }, 0);
  }
  async function commitRename() {
    const from = renaming, to = renameVal.trim();
    setRenaming(null);
    if (!from || !to || to === from) return;
    if (await op({ op: "rename", from: full(from), name: to })) {
      await load(); loadRoot();
      setSel(new Set([to])); setAnchor(to);
    }
  }

  async function paste(move: boolean, target = cwd) {
    if (!clip.length) return;
    if (await op({ op: move ? "move" : "copy", from: clip, to: target })) {
      if (move) setClip([]);
      refresh();
    }
  }
  async function duplicate(list: Entry[]) {
    if (!list.length) return;
    if (await op({ op: "copy", from: list.map((e) => full(e.name)), to: cwd })) refresh();
  }

  function open(e: Entry) {
    if (e.type === "dir") nav(full(e.name));
    else window.location.assign(`/api/files?name=${encodeURIComponent(full(e.name))}`);
  }
  function download(e: Entry) {
    window.location.assign(`/api/files?name=${encodeURIComponent(full(e.name))}`);
  }

  // ───────── 선택 ─────────
  function clickItem(e: React.MouseEvent, name: string) {
    e.stopPropagation();
    if (e.metaKey || e.ctrlKey) {
      setSel((s) => { const n = new Set(s); n.has(name) ? n.delete(name) : n.add(name); return n; });
      setAnchor(name);
    } else if (e.shiftKey && anchor) {
      const a = shown.findIndex((x) => x.name === anchor), b = shown.findIndex((x) => x.name === name);
      if (a >= 0 && b >= 0) setSel(new Set(shown.slice(Math.min(a, b), Math.max(a, b) + 1).map((x) => x.name)));
    } else {
      setSel(new Set([name]));
      setAnchor(name);
    }
  }

  // ───────── 드래그로 이동 (Option: 복사) ─────────
  function dragStart(e: React.DragEvent, name: string) {
    const names = sel.has(name) ? [...sel] : [name];
    if (!sel.has(name)) { setSel(new Set([name])); setAnchor(name); }
    e.dataTransfer.setData(DND, JSON.stringify(names.map(full)));
    e.dataTransfer.effectAllowed = "copyMove";
  }
  const dropProps = (target: string, key: string) => ({
    onDragOver: (e: React.DragEvent) => {
      if (!e.dataTransfer.types.includes(DND)) return;
      e.preventDefault(); e.stopPropagation();
      e.dataTransfer.dropEffect = e.altKey ? "copy" : "move";
      setDropKey(key);
    },
    onDragLeave: () => setDropKey((k) => (k === key ? null : k)),
    onDrop: async (e: React.DragEvent) => {
      const raw = e.dataTransfer.getData(DND);
      if (!raw) return;
      e.preventDefault(); e.stopPropagation();
      setDropKey(null);
      const from: string[] = JSON.parse(raw);
      if (from.some((f) => f === target)) return;
      if (await op({ op: e.altKey ? "copy" : "move", from, to: target })) { setSel(new Set()); refresh(); }
    },
  });

  // ───────── 업로드 ─────────
  const report = useCallback((message: string, meta: Record<string, unknown>) => {
    fetch("/api/logs", {
      method: "POST", headers: { "Content-Type": "application/json" }, keepalive: true,
      body: JSON.stringify({ event: "upload.client_error", message, meta: { ...meta, online: navigator.onLine, page: location.pathname } }),
    }).catch(() => {});
  }, []);

  // 한 번의 XHR PUT. 결과를 {status, text} 또는 {kind}(network/timeout/abort)로 돌려줌
  function xhrPut(url: string, body: Blob, onProgress: (loaded: number) => void) {
    return new Promise<{ status: number; text: string; kind?: undefined } | { kind: "network" | "timeout" | "abort"; status: number; text: string }>((resolve) => {
      const xhr = new XMLHttpRequest();
      xhrRef.current.add(xhr);
      const done = <T,>(v: T) => { xhrRef.current.delete(xhr); resolve(v as never); };
      xhr.open("PUT", url);
      xhr.upload.onprogress = (e) => onProgress(e.loaded);
      xhr.onload = () => done({ status: xhr.status, text: xhr.responseText });
      xhr.onerror = () => done({ kind: "network", status: 0, text: "" });
      xhr.ontimeout = () => done({ kind: "timeout", status: 0, text: "" });
      xhr.onabort = () => done({ kind: "abort", status: 0, text: "" });
      xhr.send(body);
    });
  }

  // 큰 파일은 조각으로 나눠 전송: 프록시/CDN의 요청당 크기 제한(Cloudflare 100MB 등)과 연결 끊김에 강함.
  // 조각이 실패하면 같은 위치부터 자동 재시도(최대 5회, 점점 길게 대기).
  async function sendOne(item: Item, onProgress: (loaded: number) => void): Promise<string | null> {
    const name = full(item.rel);
    const size = item.file.size;
    const t0 = Date.now();
    const base = `/api/files?name=${encodeURIComponent(name)}`;
    const errMsg = (text: string, status: number) => { try { return JSON.parse(text).error ?? `업로드 실패 (${status})`; } catch { return `업로드 실패 (${status})`; } };

    if (size <= CHUNK_SIZE) {
      const r = await xhrPut(base, item.file, onProgress);
      if (r.kind === "abort") return "취소됨";
      if (r.status === 200) return null;
      if (r.status === 401) router.refresh();
      if (r.kind) { report(`${r.kind}: ${name}`, { name, size, elapsedMs: Date.now() - t0, kind: r.kind }); return "연결이 끊겼습니다. 시스템 로그에서 원인을 확인하세요"; }
      return errMsg(r.text, r.status);
    }

    // 조각을 병렬(CHUNK_PARALLEL개)로 전송: 순차 전송은 조각마다 TCP 연결/응답 대기로 속도가 크게 떨어짐
    const postJson = (body: Record<string, unknown>) =>
      fetch("/api/files", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).catch(() => null);
    const fail = async (r: Response | null, fallback: string) => {
      if (r?.status === 401) { router.refresh(); return "세션이 만료되었습니다"; }
      if (!r) return "서버에 연결할 수 없습니다";
      return (await r.json().catch(() => ({}))).error ?? `${fallback} (${r.status})`;
    };

    const id = newUploadId();
    const initRes = await postJson({ op: "chunk_init", name, total: size, uploadId: id });
    if (!initRes?.ok) return fail(initRes, "업로드 시작 실패");

    const offsets: number[] = [];
    for (let o = 0; o < size; o += CHUNK_SIZE) offsets.push(o);
    const loaded = new Array<number>(offsets.length).fill(0);
    const sum = () => loaded.reduce((a, b) => a + b, 0);
    let next = 0;
    let failure: string | null = null;

    const worker = async () => {
      while (!failure && !cancelled.current) {
        const i = next++;
        if (i >= offsets.length) return;
        const offset = offsets[i], end = Math.min(size, offset + CHUNK_SIZE);
        for (let attempt = 0; ; attempt++) {
          const r = await xhrPut(`${base}&uploadId=${id}&offset=${offset}&total=${size}`, item.file.slice(offset, end), (l) => { loaded[i] = l; onProgress(sum()); });
          if (r.kind === "abort" || cancelled.current || failure) return;
          if (r.status === 200) { loaded[i] = end - offset; onProgress(sum()); break; }
          loaded[i] = 0;
          if (r.status === 401) { router.refresh(); failure = "세션이 만료되었습니다"; return; }
          const retryable = !!r.kind || r.status >= 500 || r.status === 400 || r.status === 408 || r.status === 429;
          const msg = r.kind ? "연결이 끊겼습니다" : errMsg(r.text, r.status);
          report(`chunk_failed: ${name}`, { name, size, offset, chunk: end - offset, attempt: attempt + 1, status: r.status, kind: r.kind ?? "http", elapsedMs: Date.now() - t0 });
          if (!retryable || attempt >= 5) { failure = `${msg} (${fmtSize(offset)} 지점에서 ${attempt + 1}회 실패)`; return; }
          await new Promise((res) => setTimeout(res, 1000 * 2 ** attempt)); // 1s,2s,4s,8s,16s
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(CHUNK_PARALLEL, offsets.length) }, worker));
    if (cancelled.current) { xhrRef.current.forEach((x) => x.abort()); return "취소됨"; }
    if (failure) { xhrRef.current.forEach((x) => x.abort()); return failure; }

    const fin = await postJson({ op: "chunk_finish", name, uploadId: id });
    if (!fin?.ok) return fail(fin, "업로드 마무리 실패");
    onProgress(size);
    return null;
  }

  async function upload(items: Item[]) {
    if (!items.length || uploading) return;
    cancelled.current = false;
    const p: Progress = {
      totalBytes: items.reduce((s, i) => s + i.file.size, 0), doneBytes: 0, fileCount: items.length, fileIndex: 0,
      current: "", curLoaded: 0, curSize: 0, startedAt: Date.now(), errors: [], finished: false,
    };
    setProg({ ...p });
    let last = 0;
    for (let i = 0; i < items.length; i++) {
      if (cancelled.current) break;
      const it = items[i];
      p.fileIndex = i + 1; p.current = it.rel; p.curLoaded = 0; p.curSize = it.file.size;
      setProg({ ...p });
      let err: string | null = null;
      if (it.file.size > maxUpload) err = `${fmtSize(maxUpload)} 초과`;
      // 큰 파일은 보내기 전에 서버 상태(권한/공간/세션)를 확인: 본문 전송 중 서버가 거부하면 브라우저엔 ERR_CONNECTION_RESET으로만 보임
      if (!err && it.file.size >= 8 * 1024 * 1024) {
        const r = await fetch("/api/files", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ op: "preflight", name: full(it.rel), size: it.file.size }),
        }).catch(() => null);
        if (!r) err = "서버에 연결할 수 없습니다";
        else if (r.status === 401) { router.refresh(); err = "세션이 만료되었습니다"; }
        else if (!r.ok) err = (await r.json().catch(() => ({}))).error ?? `사전 확인 실패 (${r.status})`;
      }
      if (!err) err = await sendOne(it, (loaded) => {
        p.curLoaded = loaded;
        const t = performance.now();
        if (t - last > 100) { last = t; setProg({ ...p }); }
      });
      if (err) p.errors.push(`${it.rel}: ${err}`);
      p.doneBytes += it.file.size;
      p.curLoaded = 0;
      setProg({ ...p });
      if (i % 20 === 19) load();
    }
    p.finished = true; p.current = "";
    setProg({ ...p });
    if (fileInput.current) fileInput.current.value = "";
    if (dirInput.current) dirInput.current.value = "";
    refresh();
  }
  useEffect(() => {
    if (!uploading) return;
    const t = setInterval(() => setNow(Date.now()), 500);
    const h = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", h);
    return () => { clearInterval(t); window.removeEventListener("beforeunload", h); };
  }, [uploading]);

  function fromInput(list: FileList | null) {
    if (!list) return;
    upload(Array.from(list).map((file) => ({
      file, rel: (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name, // 폴더 선택 시 "폴더/하위/파일"
    })));
  }
  async function onDrop(e: React.DragEvent) {
    setDrag(false);
    if (e.dataTransfer.types.includes(DND)) return;
    e.preventDefault();
    const ents = Array.from(e.dataTransfer.items).map((i) => i.webkitGetAsEntry()).filter((x): x is FileSystemEntry => !!x); // 비동기 전에 동기적으로 확보
    const items: Item[] = [];
    for (const en of ents) await walk(en, "", items);
    upload(items);
  }

  async function logout() {
    await fetch("/api/logout", { method: "POST" });
    router.refresh();
  }

  // ───────── 컨텍스트 메뉴 ─────────
  function itemMenu(ev: React.MouseEvent, e: Entry) {
    ev.preventDefault(); ev.stopPropagation();
    let targets = selected;
    if (!sel.has(e.name)) { setSel(new Set([e.name])); setAnchor(e.name); targets = [e]; }
    const single = targets.length === 1 ? targets[0] : null;
    setMenu({
      x: ev.clientX, y: ev.clientY,
      items: [
        { label: "열기", hint: "⌘↓", disabled: !single, onClick: () => single && open(single) },
        { label: "미리보기", hint: "Space", disabled: !single, onClick: () => single && openQl(single.name) },
        { label: single?.type === "dir" ? "압축하여 다운로드 (.zip)" : "다운로드", disabled: !single, onClick: () => single && download(single) },
        "sep",
        { label: "이름 변경", hint: "↩", disabled: !single, onClick: () => single && startRename(single.name) },
        { label: "복제", hint: "⌘D", onClick: () => duplicate(targets) },
        { label: "복사", hint: "⌘C", onClick: () => setClip(targets.map((t) => full(t.name))) },
        { label: "정보 가져오기", hint: "⌘I", disabled: !single, onClick: () => single && setInfo(single.name) },
        "sep",
        { label: `삭제${targets.length > 1 ? ` (${targets.length}개)` : ""}`, hint: "⌫", danger: true, onClick: () => remove(targets) },
      ],
    });
  }
  function bgMenu(ev: React.MouseEvent) {
    ev.preventDefault();
    setSel(new Set());
    setMenu({
      x: ev.clientX, y: ev.clientY,
      items: [
        { label: "새로운 폴더", hint: "⇧⌘N", onClick: newFolder },
        { label: "파일 업로드…", onClick: () => fileInput.current?.click() },
        { label: "폴더 업로드…", onClick: () => dirInput.current?.click() },
        "sep",
        { label: `붙여넣기${clip.length ? ` (${clip.length}개)` : ""}`, hint: "⌘V", disabled: !clip.length, onClick: () => paste(false) },
        { label: "여기로 이동", hint: "⌥⌘V", disabled: !clip.length, onClick: () => paste(true) },
        "sep",
        { label: "모두 선택", hint: "⌘A", onClick: () => setSel(new Set(shown.map((s) => s.name))) },
      ],
    });
  }

  // ───────── 키보드 단축키 (Finder 방식) ─────────
  useEffect(() => {
    const h = (ev: KeyboardEvent) => {
      const t = ev.target as HTMLElement | null;
      if (t?.closest("input,textarea,select")) return;
      if (!ready || info || ev.defaultPrevented) return; // Quick Look 등이 이미 처리한 키는 무시
      if (ev.repeat && ev.key === " ") return; // 스페이스를 누르고 있을 때 깜빡이며 열리고 닫히는 것 방지
      const mod = ev.metaKey || ev.ctrlKey;
      const key = ev.key.toLowerCase();
      if (ql !== null) return; // Quick Look이 자체 처리
      const idx = shown.findIndex((x) => x.name === [...sel][sel.size - 1]);
      const go = (n: number) => {
        const x = shown[Math.max(0, Math.min(shown.length - 1, n))];
        if (!x) return;
        if (ev.shiftKey && anchor) {
          const a = shown.findIndex((s) => s.name === anchor), b = shown.indexOf(x);
          setSel(new Set(shown.slice(Math.min(a, b), Math.max(a, b) + 1).map((s) => s.name)));
        } else { setSel(new Set([x.name])); setAnchor(x.name); }
      };
      if (view === "column" && key === "arrowright" && one?.type === "dir") { ev.preventDefault(); open(one); }
      else if (view === "column" && key === "arrowleft" && cwd) { ev.preventDefault(); pending.current = crumbs[crumbs.length - 1]; nav(parent); }
      else if (mod && key === "arrowdown" && one) { ev.preventDefault(); open(one); }
      else if (mod && key === "arrowup") { ev.preventDefault(); if (cwd) nav(parent); }
      else if (key === "arrowdown" || (key === "arrowright" && view === "icon")) { ev.preventDefault(); go(idx < 0 ? 0 : idx + 1); }
      else if (key === "arrowup" || (key === "arrowleft" && view === "icon")) { ev.preventDefault(); go(idx < 0 ? 0 : idx - 1); }
      else if (key === "enter" && one) { ev.preventDefault(); startRename(one.name); }
      else if (key === " " && one) { ev.preventDefault(); openQl(one.name); }
      else if ((key === "delete" || key === "backspace") && selected.length) { ev.preventDefault(); remove(selected); }
      else if (mod && key === "a") { ev.preventDefault(); setSel(new Set(shown.map((s) => s.name))); }
      else if (mod && key === "c" && selected.length) { ev.preventDefault(); setClip(selected.map((s) => full(s.name))); notify(`${selected.length}개 항목 복사됨`); }
      else if (mod && key === "v") { ev.preventDefault(); paste(ev.altKey); }
      else if (mod && key === "d" && selected.length) { ev.preventDefault(); duplicate(selected); }
      else if (mod && key === "i" && one) { ev.preventDefault(); setInfo(one.name); }
      else if (mod && ev.shiftKey && key === "n") { ev.preventDefault(); newFolder(); }
      else if (mod && key === "f") { ev.preventDefault(); searchRef.current?.focus(); }
      else if (key === "escape") { setSel(new Set()); setMenu(null); }
    };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  });

  // ───────── 렌더 ─────────
  const sent = prog ? prog.doneBytes + prog.curLoaded : 0;
  const pct = prog && prog.totalBytes ? Math.min(100, (sent / prog.totalBytes) * 100) : 100;
  const curPct = prog && prog.curSize ? Math.min(100, (prog.curLoaded / prog.curSize) * 100) : 0;
  const speed = prog && now > prog.startedAt ? sent / ((now - prog.startedAt) / 1000) : 0;
  const title = crumbs.length ? crumbs[crumbs.length - 1] : "홈";
  const arrow = (k: SortKey) => (sort.key === k ? (sort.asc ? " ▲" : " ▼") : "");
  const sortBy = (k: SortKey) => setSort((s) => (s.key === k ? { key: k, asc: !s.asc } : { key: k, asc: true }));
  const qlEntry = ql ? byName.get(ql) ?? null : null;
  useEffect(() => {
    if (view !== "column") return;
    colsRef.current?.scrollTo({ left: colsRef.current.scrollWidth, behavior: "smooth" });
  }, [view, cwd, anc.length, one?.name]);
  const qlStep = (d: number) => {
    const i = shown.findIndex((x) => x.name === ql);
    const n = shown[Math.max(0, Math.min(shown.length - 1, i + d))];
    if (n) { openQl(n.name); setSel(new Set([n.name])); setAnchor(n.name); }
  };

  const nameCell = (f: Entry, size: number) =>
    renaming === f.name ? (
      <input
        id="rename-input" className="rename" value={renameVal}
        onChange={(e) => setRenameVal(e.target.value)}
        onBlur={commitRename}
        onClick={(e) => e.stopPropagation()}
        onDoubleClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); else if (e.key === "Escape") { setRenaming(null); } e.stopPropagation(); }}
      />
    ) : <span className="nm">{f.name}</span>;
  const itemDnD = (f: Entry) => ({
    draggable: renaming !== f.name,
    onDragStart: (e: React.DragEvent) => dragStart(e, f.name),
    onDragEnd: () => setDropKey(null),
    ...(f.type === "dir" ? dropProps(full(f.name), "row:" + f.name) : {}),
  });

  return (
    <div
      className="finder"
      onDragOver={(e) => { if (e.dataTransfer.types.includes("Files")) { e.preventDefault(); setDrag(true); } }}
      onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setDrag(false); }}
      onDrop={onDrop}
    >
      <aside className="sidebar">
        <div className="side-title">즐겨찾기</div>
        <NavLink to="" onNav={nav} className={`side-item ${cwd === "" ? "active" : ""} ${dropKey === "side:" ? "drop" : ""}`} {...dropProps("", "side:")} {...hoverProps("")}>
          <HomeIcon /> 홈
        </NavLink>
        {rootDirs.length > 0 && <div className="side-title">폴더</div>}
        {rootDirs.map((d) => (
          <NavLink key={d} to={d} onNav={nav} className={`side-item ${cwd === d || cwd.startsWith(d + "/") ? "active" : ""} ${dropKey === "side:" + d ? "drop" : ""}`} {...dropProps(d, "side:" + d)} {...hoverProps(d)}>
            <FolderIcon size={16} /> <span>{d}</span>
          </NavLink>
        ))}
        <div className="side-title">시스템</div>
        <Link href="/system-logs" className="side-item"><LogIcon /> 로그</Link>
        <Link href="/system-speed" className="side-item"><Gauge size={16} strokeWidth={1.5} /> 속도 측정</Link>
      </aside>

      <section className="main">
        <div className="toolbar">
          <div className="nav">
            <button className="tb" title="뒤로" onClick={() => window.history.back()}>‹</button>
            <button className="tb" title="앞으로" onClick={() => window.history.forward()}>›</button>
          </div>
          <div className="win-title"><FolderIcon size={18} /> <span>{title}</span></div>
          <div className="tools">
            <button className={`tb ${refreshing ? "spin" : ""}`} title="새로고침" onClick={refreshAll}><RefreshIcon /></button>
            <div className="seg">
              <button className={view === "icon" ? "on" : ""} title="아이콘으로 보기" onClick={() => changeView("icon")}><GridIcon /></button>
              <button className={view === "list" ? "on" : ""} title="목록으로 보기" onClick={() => changeView("list")}><ListIcon /></button>
              <button className={view === "column" ? "on" : ""} title="단으로 보기" onClick={() => changeView("column")}><ColumnsIcon /></button>
            </div>
            <select className="sortsel" value={`${sort.key}:${sort.asc ? 1 : 0}`} onChange={(e) => { const [k, a] = e.target.value.split(":"); setSort({ key: k as SortKey, asc: a === "1" }); }} title="정렬">
              <option value="name:1">이름 ↑</option><option value="name:0">이름 ↓</option>
              <option value="modified:0">최신순</option><option value="modified:1">오래된순</option>
              <option value="size:0">큰 순</option><option value="size:1">작은 순</option>
            </select>
            <button className="tb" title="새로운 폴더 (⇧⌘N)" onClick={newFolder}><NewFolderIcon /></button>
            <button className="tb" title="파일 업로드" disabled={uploading} onClick={() => fileInput.current?.click()}><UploadIcon /></button>
            <button className="tb text" disabled={uploading} onClick={() => dirInput.current?.click()}>폴더 업로드</button>
            <button className="tb text" title="다운로드 (폴더는 zip으로)" disabled={!one} onClick={() => one && download(one)}>다운로드</button>
            <button className="tb" title="삭제 (⌫)" disabled={!selected.length} onClick={() => remove(selected)}><TrashIcon /></button>
            <label className="search-box"><SearchIcon /><input ref={searchRef} placeholder="검색" value={query} onChange={(e) => setQuery(e.target.value)} /></label>
            {certName !== null ? (
              // 내부망 클라이언트 인증서 접속: 세션 만료/연장/로그아웃이 의미 없으므로 기기 이름만 표시
              <span className="sess" title="내부망 클라이언트 인증서로 인증됨 (비밀번호·세션 만료 없음)">
                <Certificate size={15} strokeWidth={1.75} />{certName}
              </span>
            ) : remaining !== null && (
              <span className={`sess ${remaining < 10 * 60_000 ? "warn" : ""}`} title="로그인 세션 남은 시간 (만료되면 로그인 화면으로 돌아갑니다)">
                세션 {fmtHMS(remaining)}
              </span>
            )}
            <NetSwitch net={net} variant="toolbar" authed />
            {certName === null && (
              <>
                <button className="tb text" title="남은 시간을 다시 4시간으로" onClick={() => syncSession(true)}>인증시간 늘리기</button>
                <button className="tb text" onClick={logout}>로그아웃</button>
              </>
            )}
          </div>
          <input ref={fileInput} type="file" multiple hidden onChange={(e) => fromInput(e.target.files)} />
          <input
            ref={dirInput} type="file" hidden
            // @ts-expect-error webkitdirectory는 비표준 속성
            webkitdirectory=""
            onChange={(e) => fromInput(e.target.files)}
          />
        </div>

        <div className={`content ${ready ? "" : "loading"}`} onClick={() => setSel(new Set())} onContextMenu={bgMenu}>
          {/* 느린 요청일 때만(120ms 뒤) 위쪽에 얇은 진행선 */}
          <AnimatePresence>
            {!ready && (
              <motion.div
                className="loadbar" key="loadbar"
                initial={{ opacity: 0, scaleX: 0 }} animate={{ opacity: 1, scaleX: 0.85 }} exit={{ opacity: 0, scaleX: 1 }}
                transition={{ opacity: { delay: 0.12, duration: 0.15 }, scaleX: { duration: 1.4, ease: "easeOut" } }}
              />
            )}
          </AnimatePresence>

          {view === "column" ? (
            <div className="cols" ref={colsRef} style={{ ["--colw" as string]: `${colW}px` }}>
              <AnimatePresence initial={false} mode="popLayout" custom={dirRef.current}>
                {[
                  ...anc.map((col, k) => {
                    const child = crumbs[k]; // 이 단에서 현재 경로가 지나가는 항목
                    return (
                      <motion.div className="colwrap" key={col.path || "/"} custom={dirRef.current} variants={colV} initial="enter" animate="center" exit="exit" transition={pageT}>
                        <div className="col">
                          {col.entries === null ? <Skeleton /> : sortList(col.entries).map((f) => {
                            const fp = col.path ? `${col.path}/${f.name}` : f.name;
                            return (
                              <div
                                key={f.name}
                                className={`citem ${f.name === child ? "path" : ""} ${dropKey === "row:" + fp ? "drop" : ""}`}
                                onClick={(e) => { e.stopPropagation(); if (f.type === "dir") nav(fp); else { pending.current = f.name; nav(col.path); } }}
                                onDoubleClick={() => f.type === "file" && window.location.assign(`/api/files?name=${encodeURIComponent(fp)}`)}
                                onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); }}
                                {...(f.type === "dir" ? { ...dropProps(fp, "row:" + fp), ...hoverProps(fp) } : {})}
                              >
                                {f.type === "dir" ? <FolderIcon size={16} /> : <FileIcon size={16} />}
                                <span className="nm">{f.name}</span>
                                {f.type === "dir" && <span className="chev">›</span>}
                              </div>
                            );
                          })}
                        </div>
                        {colGrip}
                      </motion.div>
                    );
                  }),
                  <motion.div className="colwrap" key={cwd || "/"} custom={dirRef.current} variants={colV} initial="enter" animate="center" exit="exit" transition={pageT}>
                    <div className="col active">
                      {!ready ? <Skeleton /> : shown.map((f) => (
                        <div
                          key={f.name}
                          data-fname={f.name}
                          className={`citem ${sel.has(f.name) ? "sel" : ""} ${dropKey === "row:" + f.name ? "drop" : ""}`}
                          onClick={(e) => { if (f.type === "dir" && !e.metaKey && !e.ctrlKey && !e.shiftKey) { e.stopPropagation(); open(f); } else clickItem(e, f.name); }}
                          onDoubleClick={() => f.type === "file" && open(f)}
                          onContextMenu={(e) => itemMenu(e, f)}
                          {...itemDnD(f)}
                          {...(f.type === "dir" ? hoverProps(full(f.name)) : {})}
                        >
                          {f.type === "dir" ? <FolderIcon size={16} /> : <FileIcon size={16} />}
                          {nameCell(f, 16)}
                          {f.type === "dir" && <span className="chev">›</span>}
                        </div>
                      ))}
                      {ready && shown.length === 0 && <div className="col-empty">{query ? "검색 결과 없음" : "비어 있음"}</div>}
                    </div>
                    {colGrip}
                  </motion.div>,
                ]}
              </AnimatePresence>
              <AnimatePresence initial={false}>
                {ready && one && one.type === "file" && (
                  <motion.div
                    className="col preview" key="preview" onClick={(e) => e.stopPropagation()}
                    initial={{ opacity: 0, x: reduceMotion ? 0 : 16 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0 }} transition={{ duration: reduceMotion ? 0 : 0.16 }}
                  >
                    {previewKind(one.name) === "image" || previewKind(one.name) === "raw"
                      ? <PreviewImg src={previewUrl(full(one.name), one.name)} name={one.name} />
                      : <FileIcon size={96} ext={extOf(one.name)} />}
                    <strong className="pv-name">{one.name}</strong>
                    <div className="muted">{kindOf(one)} — {fmtSize(one.size)}</div>
                    <dl>
                      <div><dt>수정일</dt><dd>{fmtDate(one.modified)}</dd></div>
                      <div><dt>위치</dt><dd>/{cwd}</dd></div>
                    </dl>
                    <div className="pv-actions">
                      <button className="tb text" onClick={() => openQl(one.name)}>미리보기</button>
                      <button className="tb text" onClick={() => download(one)}>다운로드</button>
                    </div>
                  </motion.div>
                )}
              </AnimatePresence>
            </div>
          ) : (
            <AnimatePresence initial={false} mode="popLayout" custom={dirRef.current}>
              {view === "list" ? (
                <motion.div
                  key={`list:${listKey}`} className="list" custom={dirRef.current} variants={pageV} initial="enter" animate="center" exit="exit" transition={pageT}
                  style={{ ["--lcols" as string]: lcols.map((w) => `${w}px`).join(" "), ["--ltotal" as string]: `${lcols.reduce((a, b) => a + b, 0) + 3 * 8 + 24}px` }}
                >
                  <div className="row head">
                    {(["name", "modified", "size", "kind"] as const).map((k, i) => (
                      <span key={k} className="hc">
                        {k === "kind"
                          ? <span className={`c-${k}`}>종류</span>
                          : <button className={k === "modified" ? "c-date" : `c-${k}`} onClick={(e) => { e.stopPropagation(); sortBy(k); }}>{k === "name" ? "이름" : k === "modified" ? "수정일" : "크기"}{arrow(k)}</button>}
                        <i className="vgrip" title="드래그하여 열 너비 조절 · 더블클릭하면 초기화" onClick={(e) => e.stopPropagation()} onPointerDown={(e) => resizeListCol(e, i)} onDoubleClick={() => resetListCol(i)} />
                      </span>
                    ))}
                  </div>
                  {cwd && (
                    <div className={`row item ${dropKey === "row:.." ? "drop" : ""}`} onDoubleClick={() => nav(parent)} {...dropProps(parent, "row:..")} {...hoverProps(parent)}>
                      <span className="c-name"><FolderIcon size={18} /><span className="nm">..</span></span>
                      <span className="c-date" /><span className="c-size" /><span className="c-kind">상위 폴더</span>
                    </div>
                  )}
                  {shown.map((f, i) => (
                    <div
                      key={f.name}
                      data-fname={f.name}
                      className={`row item ${sel.has(f.name) ? "sel" : ""} ${i % 2 ? "odd" : ""} ${dropKey === "row:" + f.name ? "drop" : ""}`}
                      onClick={(e) => clickItem(e, f.name)}
                      onDoubleClick={() => open(f)}
                      onContextMenu={(e) => itemMenu(e, f)}
                      {...itemDnD(f)}
                      {...(f.type === "dir" ? hoverProps(full(f.name)) : {})}
                    >
                      <span className="c-name">{f.type === "dir" ? <FolderIcon size={18} /> : <FileIcon size={18} />}{nameCell(f, 18)}</span>
                      <span className="c-date">{fmtDate(f.modified)}</span>
                      <span className="c-size">{f.type === "dir" ? "--" : fmtSize(f.size)}</span>
                      <span className="c-kind">{kindOf(f)}</span>
                    </div>
                  ))}
                </motion.div>
              ) : (
                <motion.div key={`grid:${listKey}`} className="grid" custom={dirRef.current} variants={pageV} initial="enter" animate="center" exit="exit" transition={pageT}>
                  {cwd && (
                    <div className={`tile ${dropKey === "row:.." ? "drop" : ""}`} onDoubleClick={() => nav(parent)} {...dropProps(parent, "row:..")} {...hoverProps(parent)}>
                      <FolderIcon size={56} /><span className="lbl">..</span>
                    </div>
                  )}
                  {shown.map((f) => (
                    <div
                      key={f.name}
                      data-fname={f.name}
                      className={`tile ${sel.has(f.name) ? "sel" : ""} ${dropKey === "row:" + f.name ? "drop" : ""}`}
                      onClick={(e) => clickItem(e, f.name)}
                      onDoubleClick={() => open(f)}
                      onContextMenu={(e) => itemMenu(e, f)}
                      {...itemDnD(f)}
                      {...(f.type === "dir" ? hoverProps(full(f.name)) : {})}
                    >
                      {f.type === "dir" ? <FolderIcon size={56} /> : <FileIcon size={56} ext={extOf(f.name)} />}
                      <span className="lbl">{nameCell(f, 56)}</span>
                    </div>
                  ))}
                </motion.div>
              )}
            </AnimatePresence>
          )}
          {ready && shown.length === 0 && view !== "column" && (
            <div className="empty">{query ? "검색 결과가 없습니다" : "이 폴더는 비어 있습니다"}<br /><small>{query ? "" : "파일이나 폴더를 끌어다 놓으세요 (파일당 최대 5GB)"}</small></div>
          )}
        </div>

        <footer className="statusbar">
          <nav className="pathbar">
            <NavLink to="" onNav={nav} className={`crumb ${dropKey === "crumb:" ? "drop" : ""}`} {...dropProps("", "crumb:")} {...hoverProps("")}><HomeIcon /> 홈</NavLink>
            {crumbs.map((c, i) => {
              const p = crumbs.slice(0, i + 1).join("/");
              return (
                <span key={p} className="crumb-wrap">
                  <span className="sep">›</span>
                  <NavLink to={p} onNav={nav} className={`crumb ${dropKey === "crumb:" + p ? "drop" : ""}`} {...dropProps(p, "crumb:" + p)} {...hoverProps(p)}><FolderIcon size={14} /> {c}</NavLink>
                </span>
              );
            })}
          </nav>
          <div className="count">
            {selected.length === 1 ? `"${selected[0].name}" 선택됨${selected[0].type === "file" ? ` — ${fmtSize(selected[0].size)}` : oneStats ? ` — ${fmtStats(oneStats)}` : ""}`
              : selected.length > 1 ? `${selected.length}개 선택됨 (${entries.length}개 중)` : `${entries.length}개 항목`}
            {clip.length > 0 && ` · 복사됨 ${clip.length}`}
          </div>
        </footer>
      </section>

      {drag && <div className="drop-overlay"><div>여기에 놓아서 업로드<small>파일당 최대 5GB · 폴더도 가능</small></div></div>}

      {prog && (
        <div className="prog">
          <div className="p-head">
            <strong>{prog.finished ? (cancelled.current ? "업로드 취소됨" : prog.errors.length ? "업로드 완료 (오류 있음)" : "업로드 완료") : `업로드 중 (${prog.fileIndex}/${prog.fileCount})`}</strong>
            <span>{pct.toFixed(0)}%</span>
          </div>
          <div className="bar"><div style={{ width: `${pct}%` }} /></div>
          <div className="p-line muted">
            <span>{fmtSize(sent)} / {fmtSize(prog.totalBytes)}</span>
            {!prog.finished && <span>{fmtSize(speed)}/s · {fmtTime(speed > 0 ? (prog.totalBytes - sent) / speed : Infinity)}</span>}
          </div>
          {!prog.finished && prog.current && (
            <>
              <div className="p-line"><span className="nm">{prog.current}</span><span>{curPct.toFixed(0)}%</span></div>
              <div className="bar thin"><div style={{ width: `${curPct}%` }} /></div>
            </>
          )}
          {prog.errors.length > 0 && (
            <ul className="errors">{prog.errors.slice(0, 5).map((m, i) => <li key={i}>{m}</li>)}{prog.errors.length > 5 && <li>…외 {prog.errors.length - 5}건</li>}</ul>
          )}
          <div className="p-actions">
            {!prog.finished
              ? <button className="tb text" onClick={() => { cancelled.current = true; xhrRef.current.forEach((x) => x.abort()); }}>취소</button>
              : <>{prog.errors.length > 0 && <Link href="/system-logs" className="tb text">로그 보기</Link>}<button className="tb text" onClick={() => setProg(null)}>닫기</button></>}
          </div>
        </div>
      )}

      {menu && <ContextMenu x={menu.x} y={menu.y} items={menu.items} onClose={() => setMenu(null)} />}
      <AnimatePresence>
        {qlEntry && <QuickLook key="ql" from={qlFrom} entry={qlEntry} path={full(qlEntry.name)} url={previewUrl(full(qlEntry.name), qlEntry.name)} onClose={() => openQl(null)} onPrev={() => qlStep(-1)} onNext={() => qlStep(1)} />}
      </AnimatePresence>
      <AnimatePresence>
        {info && byName.get(info) && <InfoDialog key="info" entry={byName.get(info)!} path={full(info)} onClose={() => setInfo(null)} />}
      </AnimatePresence>
      {toast && <div className="toast">{toast}</div>}
    </div>
  );
}
