import react from '@vitejs/plugin-react';
import { defineConfig } from 'electron-vite';

// Entries: src/main/index.ts (main process) and src/renderer/index.html (UI).
// A preload script arrives with the IPC contract (M3).
export default defineConfig({
  main: {},
  renderer: {
    plugins: [react()],
  },
});
