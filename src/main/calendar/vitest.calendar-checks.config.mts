import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    environment: 'node',
    include: ['src/main/calendar/calendar-checks.model.test.ts'],
  },
})
