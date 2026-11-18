"use client";

import React, { useEffect, useState } from "react";

export type Entry = { name: string; type: "dir" | "file"; size: number; modified: number };
export type Item = { file: File; rel: string }; // rel: 현재 폴더 기준 상대 경로

export const MAX_FILE_SIZE = 5 * 1024 ** 3; // 서버와 동일: 5GiB

// macOS Finder와 같은 10진 단위(1 KB = 1000 B, 1 MB = 1,000,000 B). 1024 기반으로 계산하면 같은 파일이 Finder보다 작게 표시됨
export function fmtSize(n: number) {
  const u = ["B", "KB", "MB", "GB", "TB"];
  let i = 0;
  while (n >= 1000 && i < u.length - 1) { n /= 1000; i++; }
  return `${n.toFixed(i <= 1 ? 0 : i === 2 ? 1 : 2)} ${u[i]}`;
}
export function fmtTime(s: number) {
  if (!isFinite(s) || s < 0) return "–";
  s = Math.round(s);
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60);
  return h ? `${h}시간 ${m}분` : m ? `${m}분 ${s % 60}초` : `${s}초`;
}
export const fmtDate = (ms: number) =>
  new Date(ms).toLocaleString("ko-KR", { year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "2-digit" });
export const extOf = (n: string) => (n.includes(".") && !n.startsWith(".") ? n.split(".").pop()!.toLowerCase() : "");
// 알려진 파일 형식 이름 (Finder의 "종류" 열처럼). 목록에 없으면 "확장자 문서"
const KINDS: Record<string, string> = {
  dng: "Adobe DNG 원시 사진", cr2: "Canon RAW 이미지", nef: "Nikon RAW 이미지", nrw: "Nikon RAW 이미지", arw: "Sony RAW 이미지",
  orf: "Olympus RAW 이미지", pef: "Pentax RAW 이미지", srw: "Samsung RAW 이미지", rw2: "Panasonic RAW 이미지",
  jpg: "JPEG 이미지", jpeg: "JPEG 이미지", png: "PNG 이미지", gif: "GIF 이미지", webp: "WebP 이미지", avif: "AVIF 이미지", heic: "HEIC 이미지", bmp: "BMP 이미지", tif: "TIFF 이미지", tiff: "TIFF 이미지", svg: "SVG 이미지", ico: "아이콘 이미지",
  mp4: "MPEG-4 동영상", m4v: "MPEG-4 동영상", mov: "QuickTime 동영상", mkv: "Matroska 동영상", avi: "AVI 동영상", webm: "WebM 동영상",
  mp3: "MP3 오디오", wav: "WAV 오디오", m4a: "MPEG-4 오디오", aac: "AAC 오디오", flac: "FLAC 오디오", ogg: "Ogg 오디오",
  pdf: "PDF 문서", txt: "텍스트 문서", md: "Markdown 문서", csv: "CSV 문서", json: "JSON 문서", zip: "ZIP 압축 파일", gz: "GZ 압축 파일", "7z": "7-Zip 압축 파일", rar: "RAR 압축 파일",
  doc: "Word 문서", docx: "Word 문서", xls: "Excel 문서", xlsx: "Excel 문서", ppt: "PowerPoint 문서", pptx: "PowerPoint 문서", hwp: "한글 문서", hwpx: "한글 문서",
};
// 동영상/사진은 "<형식> 동영상", "<형식> 사진"으로 표시 (Finder의 종류 열처럼)
const VIDEO_KINDS: Record<string, string> = {
  mp4: "MPEG-4", m4v: "MPEG-4", mov: "QuickTime", avi: "AVI", mkv: "Matroska", webm: "WebM", wmv: "Windows Media", flv: "Flash", ogv: "Ogg",
  hevc: "HEVC", h265: "HEVC", "265": "HEVC", h264: "H.264", "264": "H.264", mpg: "MPEG", mpeg: "MPEG", mpe: "MPEG", vob: "DVD", "3gp": "3GP", "3g2": "3GP2",
  mts: "AVCHD", m2ts: "AVCHD", mxf: "MXF", braw: "Blackmagic RAW", insv: "Insta360", lrv: "GoPro 저해상도", asf: "ASF", f4v: "Flash",
};
const PHOTO_KINDS: Record<string, string> = {
  jpg: "JPEG", jpeg: "JPEG", jpe: "JPEG", jfif: "JPEG", png: "PNG", bmp: "BMP", heic: "HEIC", heif: "HEIF", gif: "GIF", webp: "WebP", avif: "AVIF",
  tif: "TIFF", tiff: "TIFF", jp2: "JPEG 2000", jxl: "JPEG XL", psd: "Photoshop", raf: "Fujifilm RAW", cr3: "Canon RAW", rw2: "Panasonic RAW",
};
export const kindOf = (e: Entry) => (e.type === "dir" ? "폴더" : VIDEO_KINDS[extOf(e.name)] ? `${VIDEO_KINDS[extOf(e.name)]} 동영상` : PHOTO_KINDS[extOf(e.name)] ? `${PHOTO_KINDS[extOf(e.name)]} 사진` : KINDS[extOf(e.name)] ?? (extOf(e.name) ? `${extOf(e.name).toUpperCase()} 문서` : "문서"));
export const href = (p: string) => "/" + p.split("/").filter(Boolean).map(encodeURIComponent).join("/");

export const IMG = new Set(["png", "jpg", "jpeg", "gif", "webp", "avif", "bmp", "ico"]);
export const VID = new Set(["mp4", "m4v", "webm", "mov"]);
export const AUD = new Set(["mp3", "wav", "m4a", "ogg", "flac"]);
export const TXT = new Set("txt md json log csv tsv js jsx ts tsx css py java c h cpp go rs rb sh yml yaml toml ini conf env xml sql".split(" "));
// RAW(DNG 등): 파일에 내장된 JPEG 미리보기를 서버가 꺼내서 보여줌
export const RAW = new Set(["dng", "cr2", "nef", "nrw", "arw", "orf", "pef", "srw"]);
export const previewKind = (name: string): "image" | "raw" | "video" | "audio" | "text" | null => {
  const e = extOf(name);
  return RAW.has(e) ? "raw" : IMG.has(e) ? "image" : VID.has(e) ? "video" : AUD.has(e) ? "audio" : TXT.has(e) ? "text" : null;
};

// 드래그앤드롭된 폴더 트리를 재귀적으로 읽기 (webkitGetAsEntry)
function readAll(reader: FileSystemDirectoryReader): Promise<FileSystemEntry[]> {
  return new Promise((resolve, reject) => {
    const all: FileSystemEntry[] = [];
    const next = () =>
      reader.readEntries((batch) => {
        if (!batch.length) return resolve(all);
        all.push(...batch);
        next();
      }, reject);
    next();
  });
}
export async function walk(entry: FileSystemEntry, prefix: string, out: Item[]) {
  if (entry.isFile) {
    const file = await new Promise<File>((res, rej) => (entry as FileSystemFileEntry).file(res, rej));
    out.push({ file, rel: prefix + entry.name });
  } else if (entry.isDirectory) {
    const children = await readAll((entry as FileSystemDirectoryEntry).createReader());
    for (const c of children) await walk(c, `${prefix}${entry.name}/`, out);
  }
}

// 미리보기 URL: 일반 형식은 inline, RAW는 내장 JPEG 추출
export const previewUrl = (fullPath: string, name: string) =>
  `/api/files?name=${encodeURIComponent(fullPath)}&${RAW.has(extOf(name)) ? "preview" : "inline"}=1`;

export function FolderIcon({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size * 0.82} viewBox="0 0 64 52" aria-hidden className="ico">
      <path d="M4 10a6 6 0 0 1 6-6h14l6 6h24a6 6 0 0 1 6 6v28a6 6 0 0 1-6 6H10a6 6 0 0 1-6-6z" fill="#3b9de8" />
      <path d="M4 18a6 6 0 0 1 6-6h44a6 6 0 0 1 6 6v26a6 6 0 0 1-6 6H10a6 6 0 0 1-6-6z" fill="#5ec1fb" />
    </svg>
  );
}
export function FileIcon({ size = 18, ext = "" }: { size?: number; ext?: string }) {
  return (
    <svg width={size * 0.8} height={size} viewBox="0 0 52 64" aria-hidden className="ico">
      <path d="M6 2h28l14 14v42a4 4 0 0 1-4 4H6a4 4 0 0 1-4-4V6a4 4 0 0 1 4-4z" fill="#fff" stroke="#b9bcc3" strokeWidth="2" />
      <path d="M34 2v10a4 4 0 0 0 4 4h10" fill="#e3e5ea" stroke="#b9bcc3" strokeWidth="2" />
      {size > 30 && ext && <text x="26" y="48" textAnchor="middle" fontSize="11" fontWeight="700" fill="#6b7280">{ext.toUpperCase().slice(0, 4)}</text>}
    </svg>
  );
}
const Svg = ({ children }: { children: React.ReactNode }) => (
  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden>{children}</svg>
);
export const HomeIcon = () => <Svg><path d="M2 8l6-5.5L14 8M3.5 7v6.5h9V7" /></Svg>;
export const GridIcon = () => <Svg><rect x="2" y="2" width="5" height="5" rx="1" /><rect x="9" y="2" width="5" height="5" rx="1" /><rect x="2" y="9" width="5" height="5" rx="1" /><rect x="9" y="9" width="5" height="5" rx="1" /></Svg>;
export const ColumnsIcon = () => <Svg><rect x="2" y="3" width="3.5" height="10" rx="1" /><rect x="6.25" y="3" width="3.5" height="10" rx="1" /><rect x="10.5" y="3" width="3.5" height="10" rx="1" /></Svg>;
export const ListIcon = () => <Svg><path d="M5 4h9M5 8h9M5 12h9M2 4h.01M2 8h.01M2 12h.01" /></Svg>;
export const TrashIcon = () => <Svg><path d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.6 8.5h5.8l.6-8.5M7 7v4M9 7v4" /></Svg>;
export const NewFolderIcon = () => <Svg><path d="M2 4.5a1 1 0 0 1 1-1h3l1.5 1.5H13a1 1 0 0 1 1 1V12a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1zM8 7v4M6 9h4" /></Svg>;
export const UploadIcon = () => <Svg><path d="M8 11V3M5 6l3-3 3 3M3 11v2h10v-2" /></Svg>;
export const LogIcon = () => <Svg><path d="M3 2.5h10v11H3zM5.5 6h5M5.5 8.5h5M5.5 11h3" /></Svg>;
export const RefreshIcon = () => <Svg><path d="M13.5 8a5.5 5.5 0 1 1-1.6-3.9M13.5 2.5v3h-3" /></Svg>;
export const SearchIcon = () => <Svg><circle cx="7" cy="7" r="4" /><path d="M10 10l3.5 3.5" /></Svg>;

export type FolderStats = { files: number; folders: number; bytes: number; truncated: boolean };

// 폴더의 전체 용량/파일 수. 선택이 잠깐 머무를 때만 요청(방향키로 훑을 때 서버 부담 방지)하고, 선택이 바뀌면 취소
export function useFolderStats(path: string | null): FolderStats | "loading" | "error" | null {
  const [s, setS] = useState<FolderStats | "loading" | "error" | null>(null);
  useEffect(() => {
    if (!path) { setS(null); return; }
    setS("loading");
    const ac = new AbortController();
    const t = setTimeout(() => {
      fetch(`/api/files?name=${encodeURIComponent(path)}&stats=1`, { signal: ac.signal, cache: "no-store" })
        .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
        .then((j: FolderStats) => setS(j))
        .catch(() => { if (!ac.signal.aborted) setS("error"); });
    }, 250);
    return () => { clearTimeout(t); ac.abort(); };
  }, [path]);
  return s;
}

// "1,234개 파일 · 5.2 GB" (상한을 넘으면 "이상")
export function fmtStats(s: FolderStats | "loading" | "error" | null): string {
  if (s === null) return "";
  if (s === "loading") return "계산 중…";
  if (s === "error") return "계산 실패";
  const more = s.truncated ? " 이상" : "";
  return `${s.files.toLocaleString("ko-KR")}${more}개 파일${s.folders ? `, 폴더 ${s.folders.toLocaleString("ko-KR")}${more}개` : ""} · ${fmtSize(s.bytes)}${more}`;
}

// 남은 시간 h:mm:ss
export function fmtHMS(ms: number) {
  const t = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), sec = t % 60;
  return `${h}:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}`;
}
