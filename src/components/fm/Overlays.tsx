"use client";

import { useEffect, useState } from "react";
import { Entry, FileIcon, FolderIcon, extOf, fmtDate, fmtSize, fmtStats, kindOf, previewKind, useFolderStats } from "./util";

// 이미지 미리보기. 불러오지 못하면(예: 내장 미리보기가 없는 RAW) 아이콘으로 대체
export function PreviewImg({ src, name, iconSize = 96, className }: { src: string; name: string; iconSize?: number; className?: string }) {
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [src]);
  if (failed) return <FileIcon size={iconSize} ext={extOf(name)} />;
  // eslint-disable-next-line @next/next/no-img-element
  return <img src={src} alt={name} className={className} onError={() => setFailed(true)} />;
}

export type MenuItem = { label: string; hint?: string; onClick: () => void; disabled?: boolean; danger?: boolean } | "sep";

export function ContextMenu({ x, y, items, onClose }: { x: number; y: number; items: MenuItem[]; onClose: () => void }) {
  useEffect(() => {
    const close = () => onClose();
    const key = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("click", close);
    window.addEventListener("blur", close);
    window.addEventListener("keydown", key);
    window.addEventListener("scroll", close, true);
    return () => {
      window.removeEventListener("click", close);
      window.removeEventListener("blur", close);
      window.removeEventListener("keydown", key);
      window.removeEventListener("scroll", close, true);
    };
  }, [onClose]);
  // 화면 밖으로 나가지 않도록 보정
  const left = Math.min(x, window.innerWidth - 230);
  const top = Math.min(y, window.innerHeight - items.length * 26 - 16);
  return (
    <div className="ctx" style={{ left, top }} onClick={(e) => e.stopPropagation()} onContextMenu={(e) => e.preventDefault()}>
      {items.map((it, i) =>
        it === "sep" ? <div key={i} className="sep" /> : (
          <button key={i} disabled={it.disabled} className={it.danger ? "danger" : ""} onClick={() => { onClose(); it.onClick(); }}>
            <span>{it.label}</span>{it.hint && <kbd>{it.hint}</kbd>}
          </button>
        ),
      )}
    </div>
  );
}

// Quick Look: 스페이스바로 이미지/영상/음성/텍스트 미리보기
export function QuickLook({ entry, url, path, onClose, onPrev, onNext }: { entry: Entry; url: string; path: string; onClose: () => void; onPrev: () => void; onNext: () => void }) {
  const stats = useFolderStats(entry.type === "dir" ? path : null);
  const kind = entry.type === "file" ? previewKind(entry.name) : null;
  const [text, setText] = useState<string | null>(null);
  useEffect(() => {
    setText(null);
    if (kind !== "text") return;
    let alive = true;
    fetch(url, { headers: { Range: "bytes=0-102399" } })
      .then((r) => r.text())
      .then((t) => alive && setText(t))
      .catch(() => alive && setText("(미리보기를 불러오지 못했습니다)"));
    return () => { alive = false; };
  }, [url, kind]);
  useEffect(() => {
    // 스페이스바/Esc로 닫기. 같은 키 이벤트를 아래의 메인 단축키 처리기가 다시 받으면
    // (닫히자마자 다시 열림) 안 되므로 전파를 막고, 키를 누르고 있을 때의 반복 입력은 무시
    const k = (e: KeyboardEvent) => {
      const handled = ["Escape", " ", "ArrowLeft", "ArrowUp", "ArrowRight", "ArrowDown"].includes(e.key);
      if (!handled) return;
      e.preventDefault();
      e.stopPropagation();
      if (e.repeat && (e.key === " " || e.key === "Escape")) return;
      if (e.key === "Escape" || e.key === " ") onClose();
      else if (e.key === "ArrowLeft" || e.key === "ArrowUp") onPrev();
      else onNext();
    };
    window.addEventListener("keydown", k, true);
    return () => window.removeEventListener("keydown", k, true);
  }, [onClose, onPrev, onNext]);
  return (
    <div className="ql-back" onClick={onClose}>
      <div className="ql" onClick={(e) => e.stopPropagation()}>
        <div className="ql-title">
          <button className="ql-x" onClick={onClose} aria-label="닫기" />
          <span>{entry.name}</span>
        </div>
        <div className="ql-body">
          {(kind === "image" || kind === "raw") && <PreviewImg src={url} name={entry.name} />}
          {kind === "video" && <video src={url} controls autoPlay />}
          {kind === "audio" && <audio src={url} controls autoPlay />}
          {kind === "text" && <pre>{text ?? "불러오는 중…"}</pre>}
          {!kind && (
            <div className="ql-none">
              {entry.type === "dir" ? <FolderIcon size={96} /> : <FileIcon size={96} ext={extOf(entry.name)} />}
              <p>{kindOf(entry)}{entry.type === "file" ? ` — ${fmtSize(entry.size)}` : ""}</p>
              {entry.type === "dir"
                ? <p className="muted">{fmtStats(stats)}</p>
                : <p className="muted">이 형식은 미리볼 수 없습니다</p>}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export function InfoDialog({ entry, path, onClose }: { entry: Entry; path: string; onClose: () => void }) {
  const stats = useFolderStats(entry.type === "dir" ? path : null);
  useEffect(() => {
    const k = (e: KeyboardEvent) => (e.key === "Escape" || e.key === "Enter") && onClose();
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [onClose]);
  const rows: [string, string][] = [
    ["종류", kindOf(entry)],
    ["크기", entry.type === "dir"
      ? (stats && typeof stats === "object" ? `${fmtSize(stats.bytes)}${stats.truncated ? " 이상" : ""} (${stats.bytes.toLocaleString("ko-KR")} 바이트)` : fmtStats(stats) || "--")
      : `${fmtSize(entry.size)} (${entry.size.toLocaleString("ko-KR")} 바이트)`],
    ...(entry.type === "dir" ? ([["내용", stats && typeof stats === "object" ? fmtStats({ ...stats, bytes: 0 }).split(" · ")[0] : fmtStats(stats) || "--"]] as [string, string][]) : []),
    ["위치", "/" + path.split("/").slice(0, -1).join("/")],
    ["수정일", fmtDate(entry.modified)],
  ];
  return (
    <div className="ql-back" onClick={onClose}>
      <div className="infobox" onClick={(e) => e.stopPropagation()}>
        <div className="info-head">
          {entry.type === "dir" ? <FolderIcon size={48} /> : <FileIcon size={48} ext={extOf(entry.name)} />}
          <div><strong>{entry.name}</strong><div className="muted">{kindOf(entry)}{entry.type === "file" ? ` — ${fmtSize(entry.size)}` : stats && typeof stats === "object" ? ` — ${fmtSize(stats.bytes)}${stats.truncated ? " 이상" : ""}` : ""}</div></div>
        </div>
        <dl>{rows.map(([k, v]) => (<div key={k}><dt>{k}</dt><dd>{v}</dd></div>))}</dl>
        <div className="info-actions"><button className="tb text" onClick={onClose}>확인</button></div>
      </div>
    </div>
  );
}
