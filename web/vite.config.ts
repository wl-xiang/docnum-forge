import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// Chrome 84 baseline: es2019 syntax, cssTarget chrome84, no modulepreload polyfill
// (polyfill is injected as an inline script which CSP script-src 'self' forbids).
export default defineConfig({
  plugins: [react()],
  base: '/',
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: false,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:8080',
        changeOrigin: false,
      },
    },
  },
  build: {
    target: ['chrome84', 'es2019'],
    cssTarget: 'chrome84',
    modulePreload: { polyfill: false },
    outDir: '../dist',
    emptyOutDir: true,
    sourcemap: false,
    chunkSizeWarningLimit: 1200,
  },
})
