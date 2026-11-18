// 알려진 파일 형식 → Finder "종류" 열에 표시할 이름. 확장자는 공백으로 묶어 같은 이름을 공유.
// 목록에 없는 확장자는 호출하는 쪽에서 "XXX 문서"로 처리.
const K: Record<string, string> = {};
const add = (suffix: string, groups: Record<string, string>) => {
  for (const [exts, name] of Object.entries(groups)) for (const e of exts.split(" ")) K[e] = !suffix ? name : name ? `${name} ${suffix}` : suffix;
};

add("동영상", {
  "mp4 m4v": "MPEG-4", mov: "QuickTime", avi: "AVI", mkv: "Matroska", webm: "WebM", "wmv asf": "Windows Media", "flv f4v": "Flash", ogv: "Ogg",
  "hevc h265 265": "HEVC", "h264 264": "H.264", "mpg mpeg mpe m2v": "MPEG", vob: "DVD", "3gp 3gpp": "3GP", "3g2": "3GP2", "mts m2ts": "AVCHD",
  mxf: "MXF", braw: "Blackmagic RAW", insv: "Insta360", lrv: "GoPro 저해상도", "divx xvid": "DivX", rm: "RealMedia", rmvb: "RealMedia", ts: "", mjpeg: "Motion JPEG", dv: "DV", prores: "ProRes",
});
delete K.ts; // .ts는 TypeScript와 충돌하므로 동영상으로 보지 않음
add("사진", {
  "jpg jpeg jpe jfif": "JPEG", png: "PNG", bmp: "BMP", "heic heics": "HEIC", "heif heifs": "HEIF", gif: "GIF", webp: "WebP", avif: "AVIF", "tif tiff": "TIFF",
  jp2: "JPEG 2000", jxl: "JPEG XL", dds: "DirectX", tga: "TGA", exr: "OpenEXR", hdr: "Radiance HDR", pcx: "PCX", ppm: "PPM", pgm: "PGM", pbm: "PBM",
  dng: "Adobe DNG 원시", cr2: "Canon RAW", cr3: "Canon RAW", crw: "Canon RAW", "nef nrw": "Nikon RAW", arw: "Sony RAW", srf: "Sony RAW", sr2: "Sony RAW", orf: "Olympus RAW", pef: "Pentax RAW",
  srw: "Samsung RAW", rw2: "Panasonic RAW", raf: "Fujifilm RAW", "3fr": "Hasselblad RAW", fff: "Hasselblad RAW", iiq: "Phase One RAW", rwl: "Leica RAW", erf: "Epson RAW", kdc: "Kodak RAW", mrw: "Minolta RAW", x3f: "Sigma RAW",
});
add("이미지", { psd: "Photoshop", psb: "Photoshop 대형", svg: "SVG 벡터", ico: "아이콘", icns: "macOS 아이콘", cur: "커서", wmf: "Windows 메타파일", emf: "Windows 메타파일", eps: "EPS", ai: "Adobe Illustrator", xcf: "GIMP", kra: "Krita", sketch: "Sketch", fig: "Figma", xd: "Adobe XD", indd: "Adobe InDesign" });
add("오디오", {
  mp3: "MP3", wav: "WAV", flac: "FLAC", aac: "AAC", m4a: "MPEG-4", m4b: "오디오북", ogg: "Ogg Vorbis", oga: "Ogg", opus: "Opus", wma: "Windows Media", "aif aiff aifc": "AIFF",
  "mid midi": "MIDI", amr: "AMR", ape: "Monkey's", wv: "WavPack", ac3: "Dolby AC-3", dts: "DTS", caf: "Core Audio", mka: "Matroska", ra: "RealAudio", au: "Sun", "m3u m3u8": "재생목록", pls: "재생목록",
});
add("문서", {
  pdf: "PDF", "doc dot": "Word 97-2003", "docx docm dotx": "Word", odt: "OpenDocument 텍스트", rtf: "RTF", pages: "Pages", hwp: "한글", hwpx: "한글", txt: "텍스트", md: "Markdown", markdown: "Markdown",
  "xls xlt": "Excel 97-2003", "xlsx xlsm xltx": "Excel", ods: "OpenDocument 스프레드시트", numbers: "Numbers", csv: "CSV", tsv: "TSV",
  "ppt pps pot": "PowerPoint 97-2003", "pptx pptm ppsx potx": "PowerPoint", odp: "OpenDocument 프레젠테이션", key: "Keynote", "gul": "굴", "show": "한컴 쇼", cell: "한컴 셀",
  epub: "EPUB", mobi: "Mobi", azw3: "Kindle", djvu: "DjVu", xps: "XPS", tex: "LaTeX", bib: "BibTeX", vcf: "연락처", ics: "캘린더", eml: "이메일", msg: "Outlook 메시지", mbox: "메일함", log: "로그",
  json: "JSON", jsonl: "JSON Lines", xml: "XML", "html htm xhtml": "HTML", yaml: "YAML", yml: "YAML", toml: "TOML", ini: "INI 설정", lrc: "가사", nfo: "정보",
});
add("소스 코드", {
  js: "JavaScript", mjs: "JavaScript", cjs: "JavaScript", jsx: "JSX", ts: "TypeScript", tsx: "TSX", py: "Python", ipynb: "Jupyter 노트북", java: "Java", kt: "Kotlin", kts: "Kotlin", scala: "Scala",
  c: "C", h: "C 헤더", "cpp cc cxx": "C++", "hpp hh hxx": "C++ 헤더", cs: "C#", go: "Go", rs: "Rust", rb: "Ruby", php: "PHP", swift: "Swift", m: "Objective-C", mm: "Objective-C++",
  sh: "셸 스크립트", bash: "Bash 스크립트", zsh: "Zsh 스크립트", ps1: "PowerShell", bat: "배치", cmd: "배치", lua: "Lua", pl: "Perl", r: "R", dart: "Dart", sql: "SQL", vue: "Vue", svelte: "Svelte",
  gradle: "Gradle", cmake: "CMake", makefile: "Makefile", dockerfile: "Dockerfile", proto: "Protocol Buffers", graphql: "GraphQL", wasm: "WebAssembly",
});
add("스타일 시트", { css: "CSS", scss: "Sass", sass: "Sass", less: "Less" });
add("자막 파일", { srt: "SRT", vtt: "WebVTT", smi: "SAMI", ass: "ASS", ssa: "SSA", sub: "" });
add("", { "url webloc": "인터넷 바로가기", torrent: "BitTorrent 파일", conf: "설정 파일", cfg: "설정 파일", env: "환경 변수 파일", "plist": "속성 목록(plist)", gitignore: "Git 무시 목록" });
add("압축 파일", {
  zip: "ZIP", rar: "RAR", "7z": "7-Zip", tar: "TAR", gz: "GZip", tgz: "TAR.GZ", bz2: "BZip2", tbz2: "TAR.BZ2", xz: "XZ", txz: "TAR.XZ", zst: "Zstandard", lz: "LZip", lzma: "LZMA", z: "Unix", cab: "CAB", arj: "ARJ", alz: "알집", egg: "이집", jar: "Java JAR", war: "Java WAR",
});
add("디스크 이미지", { dmg: "macOS", iso: "ISO", img: "", vmdk: "VMware", vdi: "VirtualBox", vhd: "Hyper-V", vhdx: "Hyper-V", qcow2: "QEMU", bin: "BIN", cue: "CUE" });
add("설치 파일", { pkg: "macOS", mpkg: "macOS", msi: "Windows", deb: "Debian", rpm: "RPM", apk: "Android", aab: "Android 번들", ipa: "iOS 앱", appx: "Windows 앱", msix: "Windows 앱", snap: "Snap", flatpak: "Flatpak", appimage: "AppImage" });
add("응용 프로그램", { exe: "Windows", app: "macOS", dll: "Windows 라이브러리", so: "공유 라이브러리", dylib: "macOS 라이브러리", sys: "Windows 시스템", com: "DOS", lnk: "Windows 바로가기" });
add("글꼴", { ttf: "TrueType", otf: "OpenType", ttc: "TrueType 컬렉션", woff: "WOFF", woff2: "WOFF2", eot: "EOT", pfb: "Type 1", dfont: "macOS" });
add("데이터베이스", { "sqlite sqlite3 db3": "SQLite", db: "", mdb: "Access", accdb: "Access", dbf: "dBase", parquet: "Parquet", avro: "Avro", feather: "Feather", h5: "HDF5", hdf5: "HDF5", npy: "NumPy", npz: "NumPy", pkl: "Pickle", rdb: "Redis" });
add("3D 모델", { obj: "Wavefront", fbx: "FBX", stl: "STL", blend: "Blender", glb: "glTF 바이너리", gltf: "glTF", dae: "Collada", "3ds": "3DS", usdz: "USDZ", usd: "USD", ply: "PLY", step: "STEP", stp: "STEP", dwg: "AutoCAD", dxf: "AutoCAD DXF", skp: "SketchUp", max: "3ds Max", c4d: "Cinema 4D" });
add("", { "pem crt cer der": "인증서", "p12 pfx": "PKCS#12 인증서", pub: "공개 키", asc: "PGP 파일", gpg: "GPG 파일", kdbx: "KeePass 암호 DB", csr: "인증서 서명 요청", jks: "Java 키스토어" });
add("파일", { tmp: "임시", bak: "백업", swp: "임시 저장", part: "미완성 다운로드", crdownload: "미완성 다운로드", download: "미완성 다운로드", ds_store: "Finder 정보", lock: "잠금", pid: "프로세스 ID", map: "소스맵", dat: "데이터", sav: "저장", dump: "덤프" });

export function kindName(ext: string): string | undefined {
  return K[ext];
}
