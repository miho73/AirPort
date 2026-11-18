import "server-only";
import fsp from "node:fs/promises";

// DNG(및 TIFF 기반 RAW: CR2/NEF/ARW/ORF/PEF 등)는 브라우저가 직접 표시할 수 없지만,
// 대부분 파일 안에 "미리보기 JPEG"가 들어 있습니다. TIFF IFD를 따라가며 가장 큰 일반(손실) JPEG를 찾아 꺼냅니다.
// (RAW 센서 데이터도 compression=7이지만 무손실 JPEG(SOF3)라서 SOF 종류와 photometric으로 걸러냄)
export const RAW_EXT = new Set(["dng", "cr2", "nef", "nrw", "arw", "orf", "pef", "srw", "rw2"]);

const TYPE_SIZE: Record<number, number> = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 6: 1, 7: 1, 8: 2, 9: 4, 10: 8, 11: 4, 12: 8, 13: 4, 16: 8 };
const MAX_PREVIEW = 60 * 1024 * 1024;

type Cand = { offset: number; length: number; w: number; h: number };

export async function extractRawPreview(abs: string): Promise<Buffer | null> {
  const fh = await fsp.open(abs, "r");
  try {
    const size = (await fh.stat()).size;
    const read = async (pos: number, len: number) => {
      if (pos < 0 || len < 0 || pos + len > size) throw new Error("out of range");
      const b = Buffer.alloc(len);
      await fh.read(b, 0, len, pos);
      return b;
    };
    const head = await read(0, 8);
    const le = head.toString("ascii", 0, 2) === "II";
    if (!le && head.toString("ascii", 0, 2) !== "MM") return null;
    const u16 = (b: Buffer, o: number) => (le ? b.readUInt16LE(o) : b.readUInt16BE(o));
    const u32 = (b: Buffer, o: number) => (le ? b.readUInt32LE(o) : b.readUInt32BE(o));
    if (u16(head, 2) !== 42) return null; // RW2(0x55) 등은 미지원

    const cands: Cand[] = [];
    const queue: number[] = [u32(head, 4)];
    const seen = new Set<number>();

    while (queue.length && seen.size < 64) {
      const ifd = queue.shift()!;
      if (!ifd || seen.has(ifd)) continue;
      seen.add(ifd);
      let n: number;
      try { n = u16(await read(ifd, 2), 0); } catch { continue; }
      if (n === 0 || n > 512) continue;
      const buf = await read(ifd, 2 + n * 12 + 4).catch(() => null);
      if (!buf) continue;

      const tags = new Map<number, number[]>();
      for (let i = 0; i < n; i++) {
        const o = 2 + i * 12;
        const tag = u16(buf, o), type = u16(buf, o + 2), count = u32(buf, o + 4);
        const sz = TYPE_SIZE[type];
        if (!sz || count === 0 || count > 4096) continue;
        const total = sz * count;
        let raw: Buffer;
        try { raw = total <= 4 ? buf.subarray(o + 8, o + 8 + total) : await read(u32(buf, o + 8), total); } catch { continue; }
        const vals: number[] = [];
        for (let k = 0; k < count; k++) {
          if (sz === 1) vals.push(raw[k]);
          else if (sz === 2) vals.push(u16(raw, k * 2));
          else if (sz === 4) vals.push(u32(raw, k * 4));
        }
        if (vals.length) tags.set(tag, vals);
      }
      const nextIfd = u32(buf, 2 + n * 12);
      if (nextIfd) queue.push(nextIfd);
      for (const sub of tags.get(330) ?? []) queue.push(sub); // SubIFDs (여기에 큰 미리보기/RAW가 있음)

      const comp = tags.get(259)?.[0];
      const photo = tags.get(262)?.[0];
      let offset: number | undefined, length: number | undefined;
      if (comp === 7 && tags.get(273)?.length === 1 && tags.get(279)?.length === 1) { offset = tags.get(273)![0]; length = tags.get(279)![0]; }
      else if ((comp === 6 || comp === undefined) && tags.get(513) && tags.get(514)) { offset = tags.get(513)![0]; length = tags.get(514)![0]; }
      if (offset === undefined || !length || length > MAX_PREVIEW) continue;
      if (photo !== undefined && ![1, 2, 6].includes(photo)) continue; // CFA(32803)/LinearRaw(34892) 등 센서 데이터 제외

      const dim = await lossyJpegDims(read, offset, length);
      if (dim) cands.push({ offset, length, w: dim.w, h: dim.h });
    }

    if (!cands.length) return null;
    cands.sort((a, b) => b.w * b.h - a.w * a.h);
    return await read(cands[0].offset, cands[0].length);
  } catch {
    return null;
  } finally {
    await fh.close();
  }
}

// JPEG 시작을 읽어 SOF 마커로 크기를 얻고, 손실 압축(baseline/extended/progressive)일 때만 인정
async function lossyJpegDims(read: (p: number, l: number) => Promise<Buffer>, offset: number, length: number) {
  try {
    const b = await read(offset, Math.min(length, 131072));
    if (b[0] !== 0xff || b[1] !== 0xd8) return null;
    let i = 2;
    while (i + 9 < b.length) {
      if (b[i] !== 0xff) { i++; continue; }
      const m = b[i + 1];
      if (m === 0xff) { i++; continue; }
      if (m === 0xd8 || (m >= 0xd0 && m <= 0xd7) || m === 0x01) { i += 2; continue; }
      const len = b.readUInt16BE(i + 2);
      if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) {
        if (m !== 0xc0 && m !== 0xc1 && m !== 0xc2) return null; // SOF3 = 무손실(RAW 데이터) 등
        return { h: b.readUInt16BE(i + 5), w: b.readUInt16BE(i + 7) };
      }
      i += 2 + len;
    }
  } catch {}
  return null;
}
