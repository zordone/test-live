import { useEffect, useState } from 'react';
import type { AppSnapshot } from '../shared/ipc.ts';

/** The app state from the main process: pushed after every change and once a second. */
export function useSnapshot(): AppSnapshot | null {
  const [snapshot, setSnapshot] = useState<AppSnapshot | null>(null);
  useEffect(() => {
    let active = true;
    const off = window.testLive.onSnapshot((s) => setSnapshot(s));
    void window.testLive.getSnapshot().then((s) => {
      if (active) setSnapshot((prev) => prev ?? s);
    });
    return () => {
      active = false;
      off();
    };
  }, []);
  return snapshot;
}
