// Minimal ISO-BMFF (MP4) helpers: parse, patch and build the few boxes the engine needs.

export interface BoxRef {
  type: string;
  start: number;
  size: number;
  header: number;
}

export function parseBoxes(buf: Buffer, start = 0, end = buf.length): BoxRef[] {
  const out: BoxRef[] = [];
  let off = start;
  while (off + 8 <= end) {
    let size = buf.readUInt32BE(off);
    const type = buf.toString('latin1', off + 4, off + 8);
    let header = 8;
    if (size === 1) {
      size = Number(buf.readBigUInt64BE(off + 8));
      header = 16;
    } else if (size === 0) size = end - off;
    if (size < header || off + size > end) throw new Error(`bad box ${type} at ${off}`);
    out.push({ type, start: off, size, header });
    off += size;
  }
  return out;
}

/** Boxes whose children start after extra bytes (full-box header + entry count; sample entry fields). */
const CHILD_OFFSET = new Map<string, number>([
  ['stsd', 8],
  ['dref', 8],
  ['wvtt', 8],
]);

export function findBox(buf: Buffer, path: string[], start = 0, end = buf.length): BoxRef | null {
  for (const b of parseBoxes(buf, start, end)) {
    if (b.type !== path[0]) continue;
    if (path.length === 1) return b;
    const childStart = b.start + b.header + (CHILD_OFFSET.get(b.type) ?? 0);
    return findBox(buf, path.slice(1), childStart, b.start + b.size);
  }
  return null;
}

export function box(type: string, ...payload: Buffer[]): Buffer {
  const body = Buffer.concat(payload);
  const head = Buffer.alloc(8);
  head.writeUInt32BE(8 + body.length, 0);
  head.write(type, 4, 'latin1');
  return Buffer.concat([head, body]);
}

export function fullBox(type: string, version: number, flags: number, ...payload: Buffer[]): Buffer {
  const vf = Buffer.alloc(4);
  vf.writeUInt32BE((((version & 0xff) << 24) | (flags & 0xffffff)) >>> 0, 0);
  return box(type, vf, ...payload);
}

const u16 = (n: number) => {
  const b = Buffer.alloc(2);
  b.writeUInt16BE(n);
  return b;
};
const u32 = (n: number) => {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(n >>> 0);
  return b;
};
const u64 = (n: bigint) => {
  const b = Buffer.alloc(8);
  b.writeBigUInt64BE(n);
  return b;
};
const zeros = (n: number) => Buffer.alloc(n);

/** Split an FFmpeg fragmented-MP4 output into init (ftyp + moov) and media (every moof + mdat). */
export function splitInit(buf: Buffer): { init: Buffer; media: Buffer } {
  const boxes = parseBoxes(buf);
  const firstMoof = boxes.find((b) => b.type === 'moof');
  if (!firstMoof) throw new Error('no moof in output');
  const slice = (b: BoxRef) => buf.subarray(b.start, b.start + b.size);
  const init = Buffer.concat(boxes.filter((b) => b.type === 'ftyp' || b.type === 'moov').map(slice));
  const media = Buffer.concat(
    boxes.filter((b) => b.start >= firstMoof.start && (b.type === 'moof' || b.type === 'mdat')).map(slice),
  );
  return { init, media };
}

/**
 * Rewrite every moof of a media segment: the mfhd sequence number, and tfdt (always rebuilt as v1, 64-bit) set to
 * `baseDecodeTime`. Box sizes and the trun data_offset are fixed up for the size change. Needed because FFmpeg's
 * -output_ts_offset doesn't reach tfdt in fragmented MP4: every segment is rendered from t=0 and patched.
 */
export function patchMedia(media: Buffer, seq: number, baseDecodeTime: bigint): Buffer {
  const parts: Buffer[] = [];
  for (const b of parseBoxes(media)) {
    const raw = media.subarray(b.start, b.start + b.size);
    if (b.type !== 'moof') {
      parts.push(raw);
      continue;
    }
    const children: Buffer[] = [];
    for (const c of parseBoxes(raw, b.header, raw.length)) {
      const craw = raw.subarray(c.start, c.start + c.size);
      if (c.type === 'mfhd') children.push(fullBox('mfhd', 0, 0, u32(seq)));
      else if (c.type !== 'traf') children.push(craw);
      else {
        const kids = parseBoxes(craw, c.header, craw.length).map((t) =>
          t.type === 'tfdt'
            ? fullBox('tfdt', 1, 0, u64(baseDecodeTime))
            : Buffer.from(craw.subarray(t.start, t.start + t.size)),
        );
        children.push(box('traf', ...kids));
      }
    }
    const moof = box('moof', ...children);
    const delta = moof.length - raw.length;
    if (delta !== 0) fixTrunOffsets(moof, delta);
    parts.push(moof);
  }
  return Buffer.concat(parts);
}

function fixTrunOffsets(moof: Buffer, delta: number): void {
  for (const c of parseBoxes(moof, 8, moof.length)) {
    if (c.type !== 'traf') continue;
    for (const t of parseBoxes(moof, c.start + c.header, c.start + c.size)) {
      if (t.type !== 'trun') continue;
      const flags = moof.readUInt32BE(t.start + 8) & 0xffffff;
      if (flags & 0x1) moof.writeInt32BE(moof.readInt32BE(t.start + 16) + delta, t.start + 16);
    }
  }
}

export interface MediaInfo {
  seq: number;
  tfdt: bigint;
  samples: number;
  /** Sum of sample durations of the first traf, in the track timescale. */
  duration: number;
}

/** Read mfhd, tfdt and the sample count/duration of the first traf (for continuity checks). */
export function inspectMedia(media: Buffer): MediaInfo {
  const need = (path: string[]) => {
    const b = findBox(media, path);
    if (!b) throw new Error(`no ${path.join('/')}`);
    return b;
  };
  const seq = media.readUInt32BE(need(['moof', 'mfhd']).start + 12);
  const tfdtB = need(['moof', 'traf', 'tfdt']);
  const tfdt =
    media.readUInt8(tfdtB.start + 8) === 1
      ? media.readBigUInt64BE(tfdtB.start + 12)
      : BigInt(media.readUInt32BE(tfdtB.start + 12));
  const tfhd = need(['moof', 'traf', 'tfhd']);
  const tfFlags = media.readUInt32BE(tfhd.start + 8) & 0xffffff;
  let p = tfhd.start + 16; // after track_ID
  if (tfFlags & 0x1) p += 8;
  if (tfFlags & 0x2) p += 4;
  const defaultDuration = tfFlags & 0x8 ? media.readUInt32BE(p) : 0;
  const trun = need(['moof', 'traf', 'trun']);
  const flags = media.readUInt32BE(trun.start + 8) & 0xffffff;
  const count = media.readUInt32BE(trun.start + 12);
  let q = trun.start + 16;
  if (flags & 0x1) q += 4;
  if (flags & 0x4) q += 4;
  let duration = 0;
  for (let i = 0; i < count; i++) {
    if (flags & 0x100) {
      duration += media.readUInt32BE(q);
      q += 4;
    } else duration += defaultDuration;
    if (flags & 0x200) q += 4;
    if (flags & 0x400) q += 4;
    if (flags & 0x800) q += 4;
  }
  return { seq, tfdt, samples: count, duration };
}

/** One fragment: moof(mfhd, traf(tfhd, tfdt, trun)) + mdat, samples with explicit durations and sizes. */
export function buildFragment(
  seq: number,
  trackId: number,
  baseDecodeTime: bigint,
  samples: { data: Buffer; duration: number }[],
): Buffer {
  const trunFlags = 0x1 | 0x100 | 0x200;
  const entries = samples.map((s) => Buffer.concat([u32(s.duration), u32(s.data.length)]));
  const build = (dataOffset: number) =>
    box(
      'moof',
      fullBox('mfhd', 0, 0, u32(seq)),
      box(
        'traf',
        fullBox('tfhd', 0, 0x020000, u32(trackId)), // default-base-is-moof
        fullBox('tfdt', 1, 0, u64(baseDecodeTime)),
        fullBox('trun', 0, trunFlags, u32(samples.length), u32(dataOffset), ...entries),
      ),
    );
  const moof = build(build(0).length + 8);
  return Buffer.concat([moof, box('mdat', ...samples.map((s) => s.data))]);
}

/** track_ID of the first track in an init segment. */
export function trackIdOf(init: Buffer): number {
  const tkhd = findBox(init, ['moov', 'trak', 'tkhd']);
  if (!tkhd) throw new Error('no tkhd in init segment');
  const version = init.readUInt8(tkhd.start + 8);
  return init.readUInt32BE(tkhd.start + 12 + (version === 1 ? 16 : 8));
}

/**
 * RFC 6381 codec string of the first track in an init segment: `avc1.PPCCLL` from avcC, or `mp4a.40.<AOT>` from the
 * esds AudioSpecificConfig.
 */
export function codecOf(init: Buffer): string {
  const avcc = init.indexOf(Buffer.from('avcC', 'latin1'));
  if (avcc >= 0)
    return (
      'avc1.' +
      init
        .subarray(avcc + 5, avcc + 8)
        .toString('hex')
        .toUpperCase()
    );
  const esds = init.indexOf(Buffer.from('esds', 'latin1'));
  if (esds >= 0) {
    const aot = audioObjectType(init, esds + 8); // after type + version/flags
    if (aot !== null) return `mp4a.40.${aot}`;
  }
  throw new Error('unknown codec in init segment');
}

/** ES_Descriptor (tag 3) → DecoderConfigDescriptor (tag 4) → DecoderSpecificInfo (tag 5): first 5 bits = AOT. */
function audioObjectType(buf: Buffer, p: number): number | null {
  const descriptor = (at: number) => {
    const tag = buf[at]!;
    let len = 0;
    let q = at + 1;
    for (let k = 0; k < 4; k++) {
      const b = buf[q++]!;
      len = (len << 7) | (b & 0x7f);
      if (!(b & 0x80)) break;
    }
    return { tag, body: q, len };
  };
  const es = descriptor(p);
  if (es.tag !== 0x03) return null;
  const esFlags = buf[es.body + 2]!;
  let q = es.body + 3;
  if (esFlags & 0x80) q += 2; // dependsOn_ES_ID
  if (esFlags & 0x40) q += 1 + buf[q]!; // URL
  if (esFlags & 0x20) q += 2; // OCR_ES_ID
  const dc = descriptor(q);
  if (dc.tag !== 0x04) return null;
  const dsi = descriptor(dc.body + 13);
  if (dsi.tag !== 0x05 || dsi.len < 2) return null;
  return buf[dsi.body]! >> 3;
}

const MATRIX = Buffer.concat([
  u32(0x00010000),
  u32(0),
  u32(0),
  u32(0),
  u32(0x00010000),
  u32(0),
  u32(0),
  u32(0),
  u32(0x40000000),
]);

function langCode(lang3: string): Buffer {
  const c = [...lang3].map((ch) => ch.charCodeAt(0) - 0x60);
  return u16(((c[0]! & 31) << 10) | ((c[1]! & 31) << 5) | (c[2]! & 31));
}

/** CMAF init segment for a WebVTT-in-MP4 ('wvtt', ISO/IEC 14496-30) text track. FFmpeg can't write these. */
export function buildWvttInit(lang3: string, timescale: number): Buffer {
  const ftyp = box('ftyp', Buffer.from('iso6', 'latin1'), u32(0), Buffer.from('iso6cmfcdash', 'latin1'));
  const mvhd = fullBox(
    'mvhd',
    0,
    0,
    u32(0),
    u32(0),
    u32(timescale),
    u32(0),
    u32(0x00010000),
    u16(0x0100),
    zeros(10),
    MATRIX,
    zeros(24),
    u32(2),
  );
  const tkhd = fullBox(
    'tkhd',
    0,
    0x3,
    u32(0),
    u32(0),
    u32(1),
    u32(0),
    u32(0),
    zeros(8),
    u16(0),
    u16(0),
    u16(0),
    u16(0),
    MATRIX,
    u32(0),
    u32(0),
  );
  const mdhd = fullBox('mdhd', 0, 0, u32(0), u32(0), u32(timescale), u32(0), langCode(lang3), u16(0));
  const hdlr = fullBox(
    'hdlr',
    0,
    0,
    u32(0),
    Buffer.from('text', 'latin1'),
    zeros(12),
    Buffer.from('WebVTT\0', 'latin1'),
  );
  const dinf = box('dinf', fullBox('dref', 0, 0, u32(1), fullBox('url ', 0, 1)));
  const wvtt = box('wvtt', zeros(6), u16(1), box('vttC', Buffer.from('WEBVTT', 'utf8')));
  const stbl = box(
    'stbl',
    fullBox('stsd', 0, 0, u32(1), wvtt),
    fullBox('stts', 0, 0, u32(0)),
    fullBox('stsc', 0, 0, u32(0)),
    fullBox('stsz', 0, 0, u32(0), u32(0)),
    fullBox('stco', 0, 0, u32(0)),
  );
  const minf = box('minf', fullBox('nmhd', 0, 0), dinf, stbl);
  const trak = box('trak', tkhd, box('mdia', mdhd, hdlr, minf));
  const mvex = box('mvex', fullBox('trex', 0, 0, u32(1), u32(1), u32(0), u32(0), u32(0)));
  return Buffer.concat([ftyp, box('moov', mvhd, trak, mvex)]);
}

/** A wvtt media segment: one sample (vttc/payl) per cue, contiguous cues covering the segment. */
export function buildWvttSegment(seq: number, baseTime: bigint, cues: { duration: number; text: string }[]): Buffer {
  const samples = cues.map((c) => ({
    data: box('vttc', box('payl', Buffer.from(c.text, 'utf8'))),
    duration: c.duration,
  }));
  return buildFragment(seq, 1, baseTime, samples);
}
