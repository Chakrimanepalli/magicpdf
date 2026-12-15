import { defineConfig } from 'vite';
export default defineConfig({
  base: './',
  build: { target: 'es2019', outDir: 'dist', chunkSizeWarningLimit: 3000 },
});
