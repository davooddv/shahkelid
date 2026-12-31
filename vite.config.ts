import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  root: 'web',
  plugins: [react()],
  build: { outDir: '../dist', emptyOutDir: true,
    // Older targets turn :dir(rtl) into a list of page languages, which does not follow a Persian chat inside an English panel.
    cssTarget: ['chrome120', 'edge120', 'firefox121', 'safari16.4'] },
  server: { port: 4318, proxy: { '/api': 'http://127.0.0.1:4317' } },
});
