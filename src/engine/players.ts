// "Players connected": distinct IP + user agent that fetched from a channel recently. The app's own preview marks its
// requests (PREVIEW_HEADER) and is not counted, so an open window doesn't count as watching for Keep awake.
import { PLAYER_ACTIVE_MS } from './constants.ts';

export class PlayerTracker {
  private readonly lastSeen = new Map<string, number>();
  private readonly activeMs: number;

  constructor(activeMs = PLAYER_ACTIVE_MS) {
    this.activeMs = activeMs;
  }

  seen(ip: string, userAgent: string, now: number, preview = false): void {
    if (preview) return;
    this.lastSeen.set(`${ip}\n${userAgent}`, now);
  }

  count(now: number): number {
    let n = 0;
    for (const [key, t] of this.lastSeen) {
      if (now - t <= this.activeMs) n++;
      else this.lastSeen.delete(key);
    }
    return n;
  }
}
