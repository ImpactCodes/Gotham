/// <reference types="vitest/config" />
import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';

export default defineConfig({
  plugins: [react()],
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  clearScreen: false,
  server: { port: 1420, strictPort: true, host: '127.0.0.1', watch: { ignored: ['**/target/**', '**/crates/**', '**/src-tauri/**', '**/.devdata/**', '**/docs/**'] } },
  worker: { format: 'es' },
  build: { target: 'es2023', sourcemap: false, chunkSizeWarningLimit: 1600 },
  optimizeDeps: {
    exclude: ['onnxruntime-web'],
    // sonst lädt der Dev-Server beim ersten Dokumentimport, Graphen oder Diagramm neu
    include: [
      'pdfjs-dist', 'pdfjs-dist/build/pdf.worker.mjs', 'mammoth', 'jszip', 'tesseract.js', 'maplibre-gl',
      'sigma', 'graphology', 'echarts/core', 'echarts/charts', 'echarts/components', 'echarts/renderers',
    ],
  },
  test: { environment: 'jsdom', include: ['tests/unit/**/*.test.ts', 'tests/unit/**/*.test.tsx', 'src/**/*.test.ts', 'src/**/*.test.tsx'], setupFiles: ['tests/unit/setup.ts'] },
});
