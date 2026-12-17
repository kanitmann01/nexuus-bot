import { resolve } from 'node:path'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  resolve: {
    alias: [
      {
        find: /^\.\/csv-worker-host$/,
        replacement: resolve('src/main/workbook/csv-worker-host.test-double.ts'),
      },
    ],
  },
  plugins: [react()],
  test: {
    environment: 'jsdom',
    include: ['ask-progress.model.test.mts'],
    setupFiles: ['./src/renderer/src/test-setup.ts'],
  },
})
