#!/usr/bin/env bun
/** `bun create tsootr <dir> [--template <starter>] [--no-install] [--no-git]`: a new Tsootr Kit TS app. */
import { parseArgs } from 'node:util'
import { STARTERS, type Starter, scaffold, VERSION } from './scaffold'

const USAGE = `Usage: bun create tsootr <dir> [options]

  -t, --template the starter: ${STARTERS.join(', ')} (default: a todo list)
  --no-install   do not run bun install
  --no-git       do not run git init
  -h, --help     show this help`

const { values, positionals } = parseArgs({
  args: Bun.argv.slice(2),
  allowPositionals: true,
  allowNegative: true,
  options: {
    template: { type: 'string', short: 't', default: 'default' },
    install: { type: 'boolean', default: true },
    git: { type: 'boolean', default: true },
    help: { type: 'boolean', short: 'h' },
  },
})

const dir = positionals[0]
if (values.help || !dir || positionals.length > 1) {
  console.log(USAGE)
  process.exit(values.help ? 0 : 2) // RFC 0009: 2 is a usage error
}

try {
  const files = await scaffold({ dir, template: values.template as Starter })
  console.log(`✔ ${dir}: ${files.length} files, starter ${values.template} (Tsootr Kit TS ${VERSION})`)
} catch (error) {
  console.error(`✗ ${(error as Error).message}`)
  process.exit(1)
}

const run = async (cmd: string[]) =>
  (await Bun.spawn(cmd, { cwd: dir, stdout: 'inherit', stderr: 'inherit' }).exited) === 0
if (values.install && !(await run(['bun', 'install']))) console.error('✗ bun install failed: run it in the app')
if (values.git) await run(['git', 'init', '--quiet'])

console.log(
  [
    '\nNext:',
    `  cd ${dir}`,
    '  docker compose up -d',
    !values.install && '  bun install',
    '  bunx tsootr db:migrate',
    '  bunx tsootr dev',
  ]
    .filter(Boolean)
    .join('\n'),
)
