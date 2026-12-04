import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const proxyConfig = {
  '/api': {
    target: 'http://127.0.0.1:8001',
    changeOrigin: true,
  },
  '/.well-known': {
    target: 'http://127.0.0.1:8001',
    changeOrigin: true,
  },
  '/health': {
    target: 'http://127.0.0.1:8001',
    changeOrigin: true,
  },
};

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
  server: {
    host: '127.0.0.1',
    port: 5173,
    proxy: proxyConfig,
  },
  preview: {
    host: '127.0.0.1',
    port: 5173,
    proxy: proxyConfig,
  },
});
