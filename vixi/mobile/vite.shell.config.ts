import { resolve } from 'node:path'
import { defineConfig } from 'vite'
import { buildDefine } from './vite.config.ts'

// The agent-page shell script: one self-contained file (dist/shell.js) that native code injects
// into allowlisted pages. No imports at runtime, no code splitting.
export default defineConfig({
  define: buildDefine(),
  build: {
    outDir: 'dist',
    emptyOutDir: false,
    target: ['safari16', 'chrome110'],
    minify: true,
    lib: {
      entry: resolve(import.meta.dirname, 'src/shell/main.ts'),
      formats: ['iife'],
      name: 'VixiShellScript',
      fileName: () => 'shell.js',
    },
    rolldownOptions: { output: { codeSplitting: false } },
  },
})
