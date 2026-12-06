import { afterAll, expect, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadEnvFiles, parseEnvFile } from '../src'

const root = mkdtempSync(join(tmpdir(), 'tsootr-env-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))
writeFileSync(join(root, '.env'), 'A=from-env\nB=from-env\nC=from-env\n')
writeFileSync(join(root, '.env.test'), 'B=from-env-test\n')

test('parseEnvFile: export, comments, quotes, escapes', () => {
  expect(
    parseEnvFile('# c\nexport A=1\nB = "two words" \nC=\'raw\\n\'\nD="a\\nb"\nE=x # trailing\nnot a line'),
  ).toEqual({ A: '1', B: 'two words', C: 'raw\\n', D: 'a\nb', E: 'x' })
})

test('RFC 0003 §2: .env, then .env.<TSOOTR_ENV>, then the process environment wins', () => {
  const env: Record<string, string | undefined> = { TSOOTR_ENV: 'test', C: 'from-process' }
  expect(loadEnvFiles(root, env)).toEqual(['.env', '.env.test'])
  expect([env.A, env.B, env.C]).toEqual(['from-env', 'from-env-test', 'from-process'])
})

test('production reads no .env file', () => {
  const env: Record<string, string | undefined> = { TSOOTR_ENV: 'production' }
  expect(loadEnvFiles(root, env)).toEqual([])
  expect(env.A).toBeUndefined()
})
