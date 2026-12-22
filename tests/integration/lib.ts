// Shared helpers for the integration checks.
import type { ChannelState } from '../../src/engine/channel-runtime.ts';

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function get(
  url: string,
  init?: RequestInit,
): Promise<{ status: number; body: Buffer; headers: Headers }> {
  const r = await fetch(url, init);
  return { status: r.status, body: Buffer.from(await r.arrayBuffer()), headers: r.headers };
}
export const text = async (url: string) => (await get(url)).body.toString();

export type State = ChannelState;
export interface ControlResult {
  ok: boolean;
  error?: string;
  events?: { type: string; seg: number; program?: number }[];
  state: State;
}

/** API client for one channel. */
export function channelApi(base: string, id: string) {
  const ch = `${base}/ch/${id}`;
  const state = async () => JSON.parse(await text(`${base}/api/ch/${id}/state`)) as State;
  const control = async (action: 'program-change' | 'outage' | 'end' | 'go-live', at?: number) => {
    const r = await fetch(`${base}/api/ch/${id}/${action}${at === undefined ? '' : `?at=${at}`}`, { method: 'POST' });
    return { status: r.status, ...((await r.json()) as ControlResult) };
  };
  /** Polls the state until `pred` holds (or fails after `timeoutMs`). */
  const until = async (pred: (s: State) => boolean, what: string, timeoutMs = 120_000) => {
    const end = Date.now() + timeoutMs;
    while (Date.now() < end) {
      const s = await state();
      if (pred(s)) return s;
      await sleep(400);
    }
    throw new Error(`timeout waiting for ${what}`);
  };
  return { ch, state, control, until };
}

/** Expands the SegmentTimeline of the AdaptationSet with this contentType into segment start times. */
export function mpdTimes(mpd: string, contentType = 'video'): number[] {
  const as = mpd.split('<AdaptationSet').find((x) => x.includes(`contentType="${contentType}"`)) ?? '';
  const tl = /<SegmentTimeline>(.*?)<\/SegmentTimeline>/.exec(as)?.[1] ?? '';
  const out: number[] = [];
  let t = 0;
  for (const m of tl.matchAll(/<S( t="(\d+)")? d="(\d+)"( r="(\d+)")?\/>/g)) {
    if (m[2]) t = Number(m[2]);
    for (let i = 0; i <= Number(m[5] ?? 0); i++) {
      out.push(t);
      t += Number(m[3]);
    }
  }
  return out;
}

export type Verdict = 'PASS' | 'FAIL' | 'EXPECTED';

/** Collects check results; prints each line with a prefix as it happens. */
export class Report {
  readonly lines: string[] = [];
  failures = 0;
  readonly prefix: string;
  constructor(prefix: string) {
    this.prefix = prefix;
  }
  line(verdict: Verdict, msg: string) {
    const l = `${verdict.padEnd(8)} ${msg}`;
    this.lines.push(l);
    console.log(`[${this.prefix}] ${l}`);
    if (verdict === 'FAIL') this.failures++;
  }
  ok(cond: boolean, msg: string) {
    this.line(cond ? 'PASS' : 'FAIL', msg);
    return cond;
  }
  info(msg: string) {
    console.log(`[${this.prefix}]          ${msg}`);
  }
}
