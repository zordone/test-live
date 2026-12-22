import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

// Unit tests live next to the code (*.test.ts / *.test.tsx). Integration checks (tests/integration/,
// from M1) need FFmpeg and Chrome and run separately with `yarn test:integration`.
export default defineConfig({
  plugins: [react()],
  test: {
    include: ['src/**/*.test.{ts,tsx}', 'scripts/**/*.test.ts'],
    environment: 'node',
  },
});
