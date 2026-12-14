import { resolve } from 'node:path'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  resolve: { alias: { '@shared': resolve('src/shared') } },
  // tests/renderer: window code, type-checked with the renderer's settings (tsconfig.web.json).
  test: { include: ['tests/unit/**/*.test.ts', 'tests/renderer/**/*.test.ts'], environment: 'node' }
})
