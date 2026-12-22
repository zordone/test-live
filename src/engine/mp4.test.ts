import { describe, expect, it } from 'vitest';
import {
  box,
  buildFragment,
  buildWvttInit,
  codecOf,
  findBox,
  fullBox,
  inspectMedia,
  parseBoxes,
  patchMedia,
  splitInit,
  trackIdOf,
} from './mp4.ts';

const u32 = (n: number) => {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(n);
  return b;
};

describe('ISO-BMFF helpers', () => {
  it('builds a fragment that inspects back to the same timing', () => {
    const frag = buildFragment(7, 2, 123_456_789_012n, [
      { data: Buffer.alloc(10, 1), duration: 1024 },
      { data: Buffer.alloc(20, 2), duration: 1024 },
    ]);
    expect(inspectMedia(frag)).toEqual({ seq: 7, tfdt: 123_456_789_012n, samples: 2, duration: 2048 });
    // trun data_offset points at the first sample, right after the mdat header.
    const moof = findBox(frag, ['moof'])!;
    const trun = findBox(frag, ['moof', 'traf', 'trun'])!;
    expect(frag.readInt32BE(trun.start + 16)).toBe(moof.size + 8);
    expect(frag[moof.size + 8]).toBe(1);
  });

  it('patches mfhd and tfdt (rebuilt as 64-bit) and fixes the data offset', () => {
    // A v0 (32-bit) tfdt, as FFmpeg writes for t=0.
    const sample = Buffer.alloc(16, 9);
    const make = (dataOffset: number) =>
      box(
        'moof',
        fullBox('mfhd', 0, 0, u32(1)),
        box(
          'traf',
          fullBox('tfhd', 0, 0x020000, u32(1)),
          fullBox('tfdt', 0, 0, u32(0)),
          fullBox('trun', 0, 0x301, u32(1), u32(dataOffset), u32(3000), u32(16)),
        ),
      );
    const media = Buffer.concat([make(make(0).length + 8), box('mdat', sample)]);
    const patched = patchMedia(media, 42, 9_000_000_000n);
    expect(inspectMedia(patched)).toEqual({ seq: 42, tfdt: 9_000_000_000n, samples: 1, duration: 3000 });
    const moof = findBox(patched, ['moof'])!;
    const trun = findBox(patched, ['moof', 'traf', 'trun'])!;
    const offset = patched.readInt32BE(trun.start + 16);
    expect(offset).toBe(moof.size + 8);
    expect(patched.subarray(offset, offset + 16).equals(sample)).toBe(true);
  });

  it('splits init and media', () => {
    const ftyp = box('ftyp', Buffer.from('iso6'));
    const moov = box('moov', box('mvhd'));
    const moof = box('moof', fullBox('mfhd', 0, 0, u32(1)));
    const mdat = box('mdat', Buffer.alloc(4));
    const { init, media } = splitInit(Buffer.concat([ftyp, moov, moof, mdat]));
    expect(init.equals(Buffer.concat([ftyp, moov]))).toBe(true);
    expect(media.equals(Buffer.concat([moof, mdat]))).toBe(true);
    expect(() => splitInit(Buffer.concat([ftyp, moov]))).toThrow('no moof');
  });

  it('builds a parseable wvtt init segment', () => {
    const init = buildWvttInit('hun', 1000);
    expect(parseBoxes(init).map((b) => b.type)).toEqual(['ftyp', 'moov']);
    expect(findBox(init, ['moov', 'trak', 'mdia', 'minf', 'stbl', 'stsd', 'wvtt', 'vttC'])).not.toBeNull();
    expect(trackIdOf(init)).toBe(1);
  });

  it('reads codec strings from avcC and esds', () => {
    // avcC: version 1, then profile 0x42, compatibility 0xC0, level 0x1F.
    const avc = box('moov', box('avcC', Buffer.from([1, 0x42, 0xc0, 0x1f, 0xff])));
    expect(codecOf(avc)).toBe('avc1.42C01F');
    // esds: ES_Descriptor(3) → DecoderConfigDescriptor(4, 13 fixed bytes) → DecoderSpecificInfo(5) 0x11 0x90 (AOT 2).
    const dsi = Buffer.from([0x05, 0x02, 0x11, 0x90]);
    const dcd = Buffer.concat([Buffer.from([0x04, 13 + dsi.length, 0x40, 0x15]), Buffer.alloc(11), dsi]);
    const es = Buffer.concat([Buffer.from([0x03, 3 + dcd.length, 0x00, 0x01, 0x00]), dcd]);
    expect(codecOf(box('moov', fullBox('esds', 0, 0, es)))).toBe('mp4a.40.2');
    expect(() => codecOf(box('moov'))).toThrow('unknown codec');
  });
});
