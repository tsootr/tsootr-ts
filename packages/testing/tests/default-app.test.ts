import { describe, expect, test } from 'bun:test'
import { join } from 'node:path'
import { testApp } from '../src'

// no `create`: testApp() finds main.ts above the current folder (RFC 0002); no database, no HTTP state needed
const cwd = process.cwd()
process.chdir(join(import.meta.dir, 'fixture/modules/notes'))

describe('testApp() without options', () => {
  const t = testApp({ database: false, migrate: false })

  test('builds the app from the nearest main.ts', () => {
    process.chdir(cwd)
    expect(t.app.config('app.name')).toBe('Notes')
    expect(t.app.modules.map((m) => m.name)).toEqual(['notes'])
  })
})
