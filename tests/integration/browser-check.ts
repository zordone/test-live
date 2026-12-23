// Port of the POC's scripts/browser-check.ts (the POC is in git history): plays a channel in headless Chrome
// (DevTools protocol) with hls.js, Shaka (DASH and HLS) and dash.js 4 / 5, on the app's test page (/player.html) with
// the libraries the app bundles. Every player runs in its own window during the same scenario, so each outage is
// triggered once for all of them.
// Chrome gets no internet (every host name but localhost fails to resolve) and trusts the test certificate by its
// public key (--ignore-certificate-errors-spki-list), so nothing is installed in the Mac's keychain.
//
// Known player limitations (docs/engine.md, "Player behavior") are reported as EXPECTED, not as failures:
//   dash.js 4/5 sit at a hole at the live edge (outage mid-playback, join during an outage): 5 forever, 4 for ~30 s
//   dash.js 5 stops at the hole when seeking back across a gap
//   Shaka + HLS stalls when it joins with a gap near the live edge (seen in the POC; doesn't reproduce in the app)
// Shaka (DASH and HLS) recovers from an outage slowly (up to ~1 min) and then plays further behind: no live catch-up.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Report } from './lib.ts';
import { channelApi, sleep, type State } from './lib.ts';

const CHROME = process.env.CHROME_PATH ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const CDP_PORT = 9333;
const CASE_TIMEOUT = Number(process.env.CASE_TIMEOUT ?? 300) * 1000;

interface Player {
  name: string;
  q: string;
  /** Scenarios where this player is known to fail (the POC's findings). */
  knownFailures: Scenario[];
}
type Scenario = 'basic' | 'outage-aligned' | 'outage-unaligned' | 'join-outage' | 'join-gap' | 'dvr-seek';

const ALL_PLAYERS: Player[] = [
  { name: 'hls.js + HLS', q: 'fmt=hls&lib=hlsjs', knownFailures: [] },
  { name: 'Shaka + DASH', q: 'fmt=dash&lib=shaka', knownFailures: [] },
  {
    name: 'dash.js 4 + DASH',
    q: 'fmt=dash&lib=dashjs',
    knownFailures: ['outage-aligned', 'outage-unaligned', 'join-outage'],
  },
  {
    name: 'dash.js 5 + DASH',
    q: 'fmt=dash&lib=dashjs&djsv=5',
    knownFailures: ['outage-aligned', 'outage-unaligned', 'join-outage', 'dvr-seek'],
  },
  { name: 'Shaka + HLS', q: 'fmt=hls&lib=shaka', knownFailures: ['join-outage', 'join-gap'] },
];
/** PLAYERS=<substring>|<substring>: only the matching players (e.g. PLAYERS=Shaka). */
const PLAYERS = ALL_PLAYERS.filter(
  (p) => !process.env.PLAYERS || process.env.PLAYERS.split('|').some((f) => p.name.includes(f)),
);

interface PlayerReport {
  currentTime: number;
  paused: boolean;
  readyState: number;
  videoHeight: number;
  seekable: [number, number] | null;
  subtitleLabels: string[];
  textTracks: string[];
  buffered: string[];
  subtitleRequests: string[];
  foreignRequests: string[];
  controlsVisible: boolean;
  activeCues: string[];
  log: string[];
  errors: string[];
  warnings: string[];
}
interface Page {
  player: Player;
  evaluate: <T>(expr: string) => Promise<T>;
  close: () => Promise<void>;
}

function within<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: NodeJS.Timeout;
  return Promise.race([
    p,
    new Promise<T>((_, rej) => (timer = setTimeout(() => rej(new Error(`timeout after ${ms / 1000} s: ${what}`)), ms))),
  ]).finally(() => clearTimeout(timer));
}

export interface BrowserCheckOptions {
  /** Scenario filter (`basic|outage`). */
  only?: string;
  /** SHA256 of the server certificate's (and CA's) SubjectPublicKeyInfo, base64: Chrome accepts those. */
  spki?: string[];
  /** The test page via the Mac's LAN address: the live controls must be hidden there. */
  lanBase?: string;
}

export async function browserCheck(
  base: string,
  channelId: string,
  report: Report,
  opts: BrowserCheckOptions = {},
): Promise<void> {
  const { only, spki = [], lanBase } = opts;
  if (!fs.existsSync(CHROME)) {
    report.line('FAIL', `Chrome not found at ${CHROME} (set CHROME_PATH)`);
    return;
  }
  const { state, control, until } = channelApi(base, channelId);
  const s0 = await state();
  const SEG = s0.segmentDuration;
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'tl-chrome-'));
  const chrome = spawn(
    CHROME,
    [
      '--headless=new',
      `--remote-debugging-port=${CDP_PORT}`,
      `--user-data-dir=${profile}`,
      '--autoplay-policy=no-user-gesture-required',
      '--mute-audio',
      '--no-first-run',
      '--disable-background-timer-throttling',
      '--disable-backgrounding-occluded-windows',
      '--disable-renderer-backgrounding',
      // No internet: the page must work with the app's bundled player libraries alone. The rule also catches IP
      // literals, so the hosts this check uses are excluded.
      `--host-resolver-rules=MAP * ~NOTFOUND, ${[base, lanBase]
        .filter((u): u is string => !!u)
        .map((u) => `EXCLUDE ${new URL(u).hostname}`)
        .join(', ')}`,
      ...(spki.length ? [`--ignore-certificate-errors-spki-list=${spki.join(',')}`] : []),
      'about:blank',
    ],
    { stdio: 'ignore' },
  );
  const pages = new Set<Page>();

  /** A DevTools protocol connection: `send` resolves with the response to one command. */
  async function cdp(wsUrl: string) {
    const ws = new WebSocket(wsUrl);
    await new Promise((r) => ws.addEventListener('open', r, { once: true }));
    let id = 0;
    const pending = new Map<number, (v: unknown) => void>();
    ws.addEventListener('message', (m) => {
      const d = JSON.parse(String(m.data)) as { id?: number };
      if (d.id && pending.has(d.id)) {
        pending.get(d.id)!(d);
        pending.delete(d.id);
      }
    });
    const send = (method: string, params: object) =>
      new Promise<unknown>((r) => {
        const i = ++id;
        pending.set(i, r);
        ws.send(JSON.stringify({ id: i, method, params }));
      });
    return { ws, send };
  }

  let browser: Awaited<ReturnType<typeof cdp>> | null = null;
  async function connectBrowser() {
    for (let i = 0; i < 50 && !browser; i++) {
      try {
        const v = (await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/version`)).json()) as {
          webSocketDebuggerUrl: string;
        };
        browser = await cdp(v.webSocketDebuggerUrl);
      } catch {
        await sleep(200);
      }
    }
    if (!browser) throw new Error('cannot connect to Chrome');
    return browser;
  }
  const disconnectBrowser = () => browser?.ws.close();

  /**
   * Each player gets its own window: Chrome defers media loading in background tabs, so in one window with several
   * tabs only the front tab would play.
   */
  async function open(player: Player, extra = '', pageBase = base): Promise<Page> {
    const url = `${pageBase}/player.html?ch=${channelId}&${player.q}${extra}&autoplay=1`;
    const b = await connectBrowser();
    const created = (await b.send('Target.createTarget', { url, newWindow: true })) as {
      result?: { targetId: string };
    };
    const targetId = created.result?.targetId;
    if (!targetId) throw new Error(`cannot open a window for ${player.name}`);
    const { ws, send } = await cdp(`ws://127.0.0.1:${CDP_PORT}/devtools/page/${targetId}`);
    const page: Page = {
      player,
      evaluate: async <T>(expr: string) => {
        const res = (await within(
          send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true }),
          15000,
          `evaluate ${expr.slice(0, 40)}`,
        )) as { result?: { result?: { value?: T } } };
        return res.result?.result?.value as T;
      },
      close: async () => {
        pages.delete(page);
        ws.close();
        await b.send('Target.closeTarget', { targetId }).catch(() => {});
      },
    };
    pages.add(page);
    return page;
  }

  const playerReport = (p: Page) => p.evaluate<PlayerReport>('window.__report()');
  const fmt = (r: PlayerReport) =>
    `t=${r.currentTime.toFixed(1)} ${r.videoHeight}p rs=${r.readyState}${r.paused ? ' paused' : ''}`;
  /** Media time (s since the epoch) of the live edge = end of the last listed segment. */
  const liveEdgeTime = (s: State) => (s.liveEdge + 1) * SEG;
  /**
   * Player position in epoch seconds. DASH players use the MPD timeline (= epoch seconds); HLS players may start
   * their timeline near 0, so map those through the seekable end (= the last listed segment's end).
   */
  const epochBased = (r: PlayerReport, s: State) => !r.seekable || Math.abs(r.seekable[1] - liveEdgeTime(s)) < 120;
  const epochPos = (r: PlayerReport, s: State) =>
    epochBased(r, s) ? r.currentTime : liveEdgeTime(s) - (r.seekable![1] - r.currentTime);
  const toPlayerTime = (epochSec: number, r: PlayerReport, s: State) =>
    epochBased(r, s) ? epochSec : r.seekable![1] - (liveEdgeTime(s) - epochSec);

  function verdict(scenario: Scenario, p: Page, good: boolean, detail: string) {
    const known = p.player.knownFailures.includes(scenario);
    if (good)
      report.line(
        'PASS',
        `${p.player.name} · ${scenario}: ${detail}${known ? ' (known failure did not reproduce)' : ''}`,
      );
    else
      report.line(
        known ? 'EXPECTED' : 'FAIL',
        `${p.player.name} · ${scenario}: ${detail}${known ? ' (known player limitation, docs/engine.md "Player behavior")' : ''}`,
      );
  }

  /** Playing = time advances ≥ 4 s within 6 s, no fatal error, a video frame; optionally near live and with cues. */
  async function checkPlaying(p: Page, scenario: Scenario, opts: { maxBehind?: number; cues?: boolean } = {}) {
    const a = await playerReport(p);
    await sleep(6000);
    const b = await playerReport(p);
    const s = await state();
    const lag = liveEdgeTime(s) - epochPos(b, s);
    const advancing = b.currentTime > a.currentTime + 4;
    const nearLive = opts.maxBehind === undefined || lag <= opts.maxBehind;
    const hasCue = (r: PlayerReport) => r.activeCues.some((t) => /\[(EN|HU)\] \d\d:\d\d:\d\d · Program \d+/.test(t));
    // Some players fetch subtitle segments lazily: give the first cue up to 10 s more.
    let cueOk = !opts.cues || hasCue(b);
    for (let i = 0; !cueOk && i < 10; i++) {
      await sleep(1000);
      const c = await playerReport(p);
      if (hasCue(c)) {
        cueOk = true;
        b.activeCues = c.activeCues;
      }
    }
    const good = advancing && nearLive && cueOk && b.errors.length === 0 && b.videoHeight > 0;
    verdict(
      scenario,
      p,
      good,
      `${fmt(a)} → ${fmt(b)}, ${lag.toFixed(1)} s behind the live edge${opts.cues ? `, cues ${JSON.stringify(b.activeCues)}` : ''}${b.errors.length ? `, errors ${JSON.stringify(b.errors)}` : ''}`,
    );
    if (!good)
      report.info(
        `${p.player.name}: log ${JSON.stringify(b.log.slice(0, 4))}, buffered ${JSON.stringify(b.buffered)}, text tracks ${JSON.stringify(b.textTracks)}, last subtitle requests ${JSON.stringify(b.subtitleRequests)}`,
      );
  }

  /**
   * Waits (up to 90 s) until the player plays past the hole that ends at segment `resume`, and returns how long that
   * took. Shaka stretches the segment before a SegmentTimeline hole over the hole, so its maximum segment duration
   * (and with it its live delay) grows by the outage length, and it only jumps the gap once its seek range reaches
   * the far side: about 55 s after a 30 s outage.
   */
  async function awaitRecovery(p: Page, resume: number) {
    const start = Date.now();
    while (Date.now() - start < 90_000) {
      const r = await playerReport(p);
      if (r.readyState >= 3 && epochPos(r, await state()) >= resume * SEG) return (Date.now() - start) / 1000;
      await sleep(2000);
    }
    return null;
  }
  /** After an outage: wait for recovery, then check playback; the live delay may grow by the outage length. */
  async function checkAfterOutage(ps: Page[], scenario: Scenario, at: number, off: number) {
    await sleep(6000); // time for the players to refresh their manifests
    await Promise.all(
      ps.map(async (p) => {
        const took = await awaitRecovery(p, off);
        report.info(
          `${p.player.name} · ${scenario}: ${took === null ? 'no recovery within 90 s' : `past the hole after ${took.toFixed(0)} s`}`,
        );
        await checkPlaying(p, scenario, { maxBehind: 45 + (off - at) * SEG });
      }),
    );
  }

  const openAll = (extra = '') => Promise.all(PLAYERS.map((pl) => open(pl, extra)));
  const closeAll = () => Promise.all([...pages].map((p) => p.close()));
  /** Waits for the first boundary with the wanted alignment, then schedules the outage there. */
  async function outageAt(aligned: boolean | null) {
    const s = await state();
    let at = s.nextBoundary + 1;
    while (aligned !== null && (at % 4 === 0) !== aligned) at++;
    const on = await control('outage', at);
    if (on.status !== 200) throw new Error(`outage rejected: ${on.error}`);
    return at;
  }
  async function outageOff() {
    const off = await control('outage');
    return off.events![0]!.seg;
  }

  const scenarios: { name: string; run: () => Promise<void> }[] = [
    {
      name: 'basic',
      run: async () => {
        const ps = await Promise.all(PLAYERS.map((pl) => open(pl, `&sub=${pl.q.includes('dash') ? 'en' : 'hu'}`)));
        await sleep(18000);
        await Promise.all(ps.map((p) => checkPlaying(p, 'basic', { maxBehind: 40, cues: true })));
        for (const p of ps) {
          const r = await playerReport(p);
          report.ok(
            r.foreignRequests.length === 0 && r.controlsVisible,
            `${p.player.name}: test page loaded nothing from other origins ${JSON.stringify(r.foreignRequests)}, live controls shown on this Mac`,
          );
        }
        if (lanBase) {
          // As a phone sees it: the network URL plays, the live controls are hidden (the API answers 403).
          const hls = PLAYERS.find((pl) => pl.name === 'hls.js + HLS') ?? PLAYERS[0]!;
          const remote = await open({ ...hls, name: `${hls.name} via ${lanBase}` }, '', lanBase);
          await sleep(15000);
          await checkPlaying(remote, 'basic', { maxBehind: 40 });
          const r = await playerReport(remote);
          report.ok(!r.controlsVisible, `${remote.player.name}: live controls hidden on the network URL`);
        }
        const shaka = ps.find((p) => p.player.name === 'Shaka + DASH');
        if (!shaka) return;
        const labels = (await playerReport(shaka)).subtitleLabels;
        report.ok(
          labels.includes('English (en)') && labels.includes('Magyar (hu)'),
          `Shaka + DASH shows the subtitle labels from <Label>: ${JSON.stringify(labels)}`,
        );
      },
    },
    ...([true, false] as const).map((aligned) => ({
      name: aligned ? 'outage-aligned' : 'outage-unaligned',
      run: async () => {
        const scenario: Scenario = aligned ? 'outage-aligned' : 'outage-unaligned';
        const ps = await openAll();
        await sleep(15000);
        const at = await outageAt(aligned);
        report.info(`${scenario}: outage from #${at} (mod 4 = ${at % 4}), ~24 s`);
        await until((s) => s.currentSeg >= at + Math.ceil(24 / SEG), 'outage running');
        const off = await outageOff();
        await until((s) => s.liveEdge >= off, 'segments after the outage');
        await checkAfterOutage(ps, scenario, at, off);
      },
    })),
    {
      name: 'join-outage',
      run: async () => {
        const at = await outageAt(null);
        await until((s) => s.currentSeg >= at + 2, 'outage running');
        const ps = await openAll();
        await sleep(12000);
        const off = await outageOff();
        await until((s) => s.liveEdge >= off, 'segments after the outage');
        await checkAfterOutage(ps, 'join-outage', at, off);
      },
    },
    {
      name: 'join-gap',
      run: async () => {
        // An outage of ~18–24 s (about the default live delay) ends right before the players join.
        const at = await outageAt(null);
        await until((s) => s.currentSeg >= at + Math.ceil(18 / SEG), 'outage running');
        const off = await outageOff();
        await until((s) => s.liveEdge >= off, 'first segment after the gap');
        const ps = await openAll();
        await sleep(15000);
        await Promise.all(ps.map((p) => checkPlaying(p, 'join-gap', { maxBehind: 45 })));
        // DVR: seek back to 10 s before the gap and play across it.
        const target = at * SEG - 10;
        await Promise.all(
          ps.map(async (p) => {
            const r0 = await playerReport(p);
            const s0 = await state();
            await p.evaluate(
              `(() => { const v = document.getElementById('v'); v.currentTime = ${toPlayerTime(target, r0, s0)}; v.play(); })()`,
            );
            await sleep(3000);
            const crossBy = Date.now() + (10 + (off - at) * SEG + 20) * 1000;
            let after = await playerReport(p);
            let pos = 0;
            while (Date.now() < crossBy) {
              await sleep(2000);
              after = await playerReport(p);
              pos = epochPos(after, await state());
              if (pos > off * SEG + 3) break;
            }
            const crossed = pos > off * SEG + 3 && after.errors.length === 0;
            verdict(
              'dvr-seek',
              p,
              crossed,
              `seek to ${target} (gap ${at * SEG}–${off * SEG}, epoch s) → now at ${pos.toFixed(1)}; ${fmt(after)}`,
            );
          }),
        );
      },
    },
  ];

  try {
    for (const sc of scenarios) {
      if (only && !only.split('|').some((o) => sc.name.includes(o))) continue;
      report.info(`== ${sc.name} (${PLAYERS.length} players side by side)`);
      try {
        await within(sc.run(), CASE_TIMEOUT, sc.name);
      } catch (e) {
        report.line('FAIL', `${sc.name}: UNVERIFIED (${(e as Error).message})`);
        const st = await state().catch(() => null);
        if (st?.status === 'outage') await control('outage'); // never leave an outage running for the next scenario
      } finally {
        await closeAll();
      }
    }
  } finally {
    disconnectBrowser();
    chrome.kill();
    await sleep(500);
    fs.rmSync(profile, { recursive: true, force: true });
  }
}
