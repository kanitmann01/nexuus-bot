import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    environment: 'node',
    include: ['src/main/inbox/inbox-look-receipts.model.test.ts'],
  },
})
