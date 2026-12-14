import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const apiPort = process.env.AGC_PORT || '7788';
const webPort = Number(process.env.AGC_WEB_PORT || 5178);

export default defineConfig({
  plugins: [react()],
  server: {
    port: webPort,
    proxy: Object.fromEntries(['/api', '/manifest.webmanifest', '/icon.svg', '/icon-192.png', '/icon-512.png', '/icon-maskable-512.png', '/apple-touch-icon.png'].map((path) => [path, { target: `http://127.0.0.1:${apiPort}`, changeOrigin: false }])),
    fs: { allow: ['..'] },
  },
  build: { outDir: 'dist', emptyOutDir: true },
});
