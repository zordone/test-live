import react from '@vitejs/plugin-react';
import { defineConfig } from 'electron-vite';

// Entries: src/main/index.ts (main process), src/preload/index.ts (the IPC bridge) and src/renderer/index.html (UI).
export default defineConfig({
  main: {},
  preload: {
    // Sandboxed preload scripts can't be ES modules: build CommonJS (out/preload/index.cjs).
    build: { rolldownOptions: { output: { format: 'cjs' } } },
  },
  renderer: {
    plugins: [react()],
  },
});
