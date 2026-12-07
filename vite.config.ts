import { defineConfig } from 'vite';

export default defineConfig({
  // サブディレクトリに置いても動くように相対パスで出力する
  base: './',
  build: { chunkSizeWarningLimit: 1200 },
});
