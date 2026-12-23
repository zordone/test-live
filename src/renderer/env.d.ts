import type { TestLiveApi } from '../shared/ipc.ts';

declare global {
  interface Window {
    /** The main process, through the preload script (src/preload/index.ts). */
    testLive: TestLiveApi;
  }
}
