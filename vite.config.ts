import { defineConfig } from 'vite';

// 浏览器端三维地质建模系统。开发服务器固定 5173 端口(验收录屏使用)。
export default defineConfig({
  base: './',
  server: {
    host: '0.0.0.0',
    port: 5173,
    strictPort: false,
    open: false
  },
  preview: {
    host: '0.0.0.0',
    port: 4173,
    strictPort: false
  },
  build: {
    target: 'es2020',
    chunkSizeWarningLimit: 2500,
    sourcemap: false
  }
});
