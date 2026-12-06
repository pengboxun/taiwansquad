import { defineConfig } from 'vite';

// base './' so the built site works from any sub-path (GitHub Pages project sites).
export default defineConfig({
  base: './',
  server: { host: true, port: 5173 },
  preview: { host: true, port: 4173 },
  build: {
    target: 'es2022',
    sourcemap: false,
    // Rapier (wasm inlined as base64, ~2 MB) is dynamically imported in Physics.ts,
    // so it lands in its own chunk automatically.
    chunkSizeWarningLimit: 4500,
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            { name: 'three', test: /node_modules[\\/]three[\\/]/, priority: 20 },
            { name: 'post', test: /node_modules[\\/](postprocessing|n8ao)[\\/]/, priority: 10 },
          ],
        },
      },
    },
  },
  optimizeDeps: {
    exclude: ['@dimforge/rapier3d-compat'],
  },
});
