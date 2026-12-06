import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'node:path';

export default defineConfig({
  base: './',
  plugins: [react()],
  resolve: {
    alias: { '@sdk': path.resolve(__dirname, '../sdk') },
    dedupe: ['poseidon-lite', '@zk-kit/baby-jubjub', '@noble/post-quantum', 'snarkjs', 'near-api-js'],
  },
  define: { global: 'globalThis' },
  server: { fs: { allow: ['..'] } },
  build: { outDir: 'site', chunkSizeWarningLimit: 4000, target: 'es2022' },
  optimizeDeps: { esbuildOptions: { target: 'es2022' } },
});
