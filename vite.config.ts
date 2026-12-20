import { defineConfig } from 'vite'
export default defineConfig({
  root: 'ui',
  base: './',
  build: {
    outDir: '../dist/ui',
    emptyOutDir: true,
    target: 'es2023',
    // Keep vendor code independent of the workspace. Large single chunks
    // force esbuild through a temporary file that Windows may lock.
    rollupOptions: {
      output: { manualChunks: { react: ['react', 'react-dom/client'], validation: ['zod'] } },
    },
  },
})
