import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

/**
 * Vite configuration for Atlassian Forge Custom UI.
 * `base: './'` is mandatory so compiled JS/CSS bundle paths resolve relatively
 * inside Forge's sandboxed iframe after `forge deploy`.
 */
export default defineConfig({
  plugins: [react(), tailwindcss()],
  base: './',
  worker: {
    format: 'es',
  },
  optimizeDeps: {
    exclude: ['phonon-tts'],
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    sourcemap: false,
  },
});
