// The bridge between the sandboxed UI and the main process: `window.testLive` (TestLiveApi), nothing else.
// Sandboxed preload scripts must be CommonJS: electron.vite.config.ts builds this one as index.cjs.
import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import { IPC, type AppSnapshot, type TestLiveApi } from '../shared/ipc.ts';

const api: TestLiveApi = {
  getSnapshot: () => ipcRenderer.invoke(IPC.getSnapshot),
  onSnapshot: (listener) => {
    const wrapped = (_e: IpcRendererEvent, s: AppSnapshot) => listener(s);
    ipcRenderer.on(IPC.snapshot, wrapped);
    return () => ipcRenderer.off(IPC.snapshot, wrapped);
  },
  startChannel: (id) => ipcRenderer.invoke(IPC.startChannel, id),
  stopChannel: (id) => ipcRenderer.invoke(IPC.stopChannel, id),
  liveAction: (id, action) => ipcRenderer.invoke(IPC.liveAction, id, action),
  saveChannel: (preset, mode) => ipcRenderer.invoke(IPC.saveChannel, preset, mode),
  deleteChannel: (id) => ipcRenderer.invoke(IPC.deleteChannel, id),
  setSettings: (patch) => ipcRenderer.invoke(IPC.setSettings, patch),
  trustCa: () => ipcRenderer.invoke(IPC.trustCa),
  untrustCa: () => ipcRenderer.invoke(IPC.untrustCa),
  retry: () => ipcRenderer.invoke(IPC.retry),
  copyText: (text) => ipcRenderer.invoke(IPC.copyText, text),
};

contextBridge.exposeInMainWorld('testLive', api);
