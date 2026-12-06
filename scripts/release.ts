/**
 * Releasing the kit: every package at one version, packed and published in dependency order.
 *
 *   bun scripts/release.ts version 0.1.0          set the version of every package
 *   bun scripts/release.ts pack [--tag v0.1.0]    check the packages, pack them into dist/ (in publish order)
 *   bun scripts/release.ts smoke                  new apps from the tarballs, as npm users would get them: their tests
 *   bun scripts/release.ts publish [--dry-run] [--provenance]
 *                                                 npm publish the tarballs of dist/, skipping versions already on npm
 *
 * Packing is Bun's (`bun pm pack` turns `workspace:^` into `^<version>`); publishing is npm's, which signs the
 * provenance of each tarball in GitHub Actions. The release workflow (.github/workflows/release.yml) runs
 * pack → smoke → publish on a `v*` tag.
 */
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { parseArgs } from 'node:util'
import { npmName, topoOrder } from './package-graph'

const ROOT = join(import.meta.dir, '..')
const DIST = join(ROOT, 'dist')
const SEMVER = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/

type Manifest = { name: string; version: string; publishConfig?: { access?: string }; license?: string }
const manifestPath = (folder: string) => join(ROOT, 'packages', folder, 'package.json')
const manifest = (folder: string): Manifest => JSON.parse(readFileSync(manifestPath(folder), 'utf8'))

/** Run a command; its output goes to ours. Throws when it fails. */
async function run(cmd: string[], options: { cwd?: string; env?: Record<string, string | undefined> } = {}) {
  const proc = Bun.spawn(cmd, {
    cwd: options.cwd ?? ROOT,
    env: options.env ?? process.env,
    stdio: ['inherit', 'inherit', 'inherit'],
  })
  if ((await proc.exited) !== 0) throw new Error(`${cmd.join(' ')} failed`)
}

/** Every package has the same version (the tag's, when given), and what npm needs to publish it publicly. */
function verify(tag?: string): string {
  const versions = new Map(topoOrder().map((f) => [f, manifest(f).version]))
  const version = versions.get('core') as string
  const problems: string[] = []
  for (const [folder, v] of versions)
    if (v !== version) problems.push(`packages/${folder}: version ${v}, not ${version}`)
  if (tag && tag !== `v${version}`) problems.push(`the tag is ${tag}, the packages are at ${version}`)
  if (!SEMVER.test(version) || version === '0.0.0') problems.push(`${version} is not a version to publish`)
  for (const folder of topoOrder()) {
    const m = manifest(folder)
    if (m.publishConfig?.access !== 'public') problems.push(`packages/${folder}: publishConfig.access must be "public"`)
    if (!m.license) problems.push(`packages/${folder}: no license`)
    if (!existsSync(join(ROOT, 'packages', folder, 'README.md'))) problems.push(`packages/${folder}: no README.md`)
    if (readFileSync(join(ROOT, 'packages', folder, 'README.md'), 'utf8').includes('Status: placeholder'))
      problems.push(`packages/${folder}: the README is still a placeholder`)
  }
  if (problems.length) throw new Error(`Not ready to release:\n  ${problems.join('\n  ')}`)
  return version
}

/** The tarball file name `bun pm pack` gives a package: `@tsootr/http` → `tsootr-http-0.1.0.tgz`. */
const tarball = (name: string, version: string) => `${name.replace(/^@/, '').replace('/', '-')}-${version}.tgz`

async function pack(tag?: string) {
  const version = verify(tag)
  rmSync(DIST, { recursive: true, force: true })
  mkdirSync(DIST)
  const order: string[] = []
  for (const folder of topoOrder()) {
    const dir = join(ROOT, 'packages', folder)
    // the license goes in every tarball; the repository keeps one copy
    copyFileSync(join(ROOT, 'LICENSE'), join(dir, 'LICENSE'))
    try {
      await run(['bun', 'pm', 'pack', '--quiet', '--destination', DIST], { cwd: dir })
    } finally {
      rmSync(join(dir, 'LICENSE'))
    }
    const file = tarball(npmName(folder), version)
    if (!existsSync(join(DIST, file))) throw new Error(`bun pm pack did not write dist/${file}`)
    await checkPacked(join(DIST, file), dir, version)
    order.push(file)
  }
  // publish reads the order from here: dependencies before what depends on them
  writeFileSync(join(DIST, 'order.json'), `${JSON.stringify({ version, tarballs: order }, null, 2)}\n`)
  console.log(`✔ ${order.length} packages at ${version} in dist/`)
}

/** Every file under `dir`, relative to it, but tests, dependencies, dot files and `docs/` (for the repository). */
function packageFiles(dir: string, under = dir): string[] {
  return readdirSync(under, { withFileTypes: true }).flatMap((e) => {
    if (e.name.startsWith('.') || ['node_modules', 'tests', 'docs'].includes(e.name)) return []
    const path = join(under, e.name)
    return e.isDirectory() ? packageFiles(dir, path) : [relative(dir, path)]
  })
}

/**
 * What a tarball must hold, checked before anything is published:
 * - every file of the package: a `files` list or a name the packer skips (`bunfig.toml`) can leave one out, and the
 *   workspace tests, which read the source tree, would not notice;
 * - @tsootr peers at `^<version>`: Bun takes the workspace versions from bun.lock, and a lockfile not refreshed since
 *   `version` would publish peers on the previous release.
 */
async function checkPacked(file: string, dir: string, version: string) {
  const list = Bun.spawn(['tar', 'tzf', file], { stdout: 'pipe' })
  const packedFiles = new Set(
    (await new Response(list.stdout).text()).split('\n').map((f) => f.replace(/^package\//, '')),
  )
  const missing = packageFiles(dir).filter((f) => !packedFiles.has(f))
  if (missing.length) throw new Error(`${file} lacks ${missing.join(', ')} (see "files" in its package.json)`)
  if (!packedFiles.has('LICENSE')) throw new Error(`${file} has no LICENSE`)

  const manifest = Bun.spawn(['tar', 'xzOf', file, 'package/package.json'], { stdout: 'pipe' })
  const m = JSON.parse(await new Response(manifest.stdout).text()) as { peerDependencies?: Record<string, string> }
  for (const [peer, range] of Object.entries(m.peerDependencies ?? {}))
    if (peer.startsWith('@tsootr/') && range !== `^${version}`)
      throw new Error(`${file}: peer ${peer} is "${range}", not "^${version}" (run \`bun install\`, then pack again)`)
}

const packed = (): { version: string; tarballs: string[] } => {
  if (!existsSync(join(DIST, 'order.json'))) throw new Error('Nothing packed: run `bun scripts/release.ts pack` first')
  return JSON.parse(readFileSync(join(DIST, 'order.json'), 'utf8'))
}

/**
 * Create an app per starter with the packed create-tsootr, install the packed packages into it (overrides point
 * every `@tsootr/*` at its tarball), and run its type check and tests: what someone installing 0.x from npm gets.
 * Needs DATABASE_URL (a server where test databases may be created), like the kit's own tests.
 */
async function smoke(starters: string[]) {
  const { version, tarballs } = packed()
  const work = join(DIST, 'smoke')
  rmSync(work, { recursive: true, force: true })
  mkdirSync(work, { recursive: true })
  const overrides = Object.fromEntries(
    topoOrder().map((f) => [npmName(f), `file:${join(DIST, tarball(npmName(f), version))}`]),
  )
  // the packed create-tsootr, unpacked: its bin is what `bun create tsootr` runs
  await run(['tar', 'xzf', join(DIST, tarballs.at(-1) as string), '-C', work])
  for (const starter of starters) {
    const app = join(work, `smoke-${starter}`)
    await run(['bun', join(work, 'package/src/bin.ts'), app, '--template', starter, '--no-install', '--no-git'])
    const pkg = JSON.parse(readFileSync(join(app, 'package.json'), 'utf8'))
    for (const deps of [pkg.dependencies, pkg.devDependencies])
      for (const name of Object.keys(deps)) if (overrides[name]) deps[name] = overrides[name]
    pkg.overrides = overrides // the packages' peers on each other, too
    writeFileSync(join(app, 'package.json'), JSON.stringify(pkg, null, 2))
    await run(['bun', 'install'], { cwd: app })
    await run(['bunx', 'tsootr', 'typecheck'], { cwd: app })
    // a database of its own: the URL's database name gets the starter's name
    const url = new URL(process.env.DATABASE_URL ?? '')
    url.pathname = `/tsootr_smoke_${starter}_${process.pid}`
    const admin = new Bun.SQL(Object.assign(new URL(url), { pathname: '/postgres' }).toString(), { max: 1 })
    await admin.unsafe(`create database "${url.pathname.slice(1)}"`)
    try {
      await run(['bunx', 'tsootr', 'test'], {
        cwd: app,
        env: { ...process.env, DATABASE_URL: url.toString(), TSOOTR_ENV: undefined },
      })
      await run(['bunx', 'tsootr', 'build'], { cwd: app })
    } finally {
      await admin.unsafe(`drop database if exists "${url.pathname.slice(1)}" with (force)`)
      await admin.close()
    }
    console.log(`✔ the ${starter} starter, installed from the tarballs, passes its tests`)
  }
}

/** Is this version of the package already on npm? (A re-run after a partial publish skips it.) */
async function published(name: string, version: string): Promise<boolean> {
  const proc = Bun.spawn(['npm', 'view', `${name}@${version}`, 'version'], { stdout: 'pipe', stderr: 'ignore' })
  return (await new Response(proc.stdout).text()).trim() === version
}

async function publish(options: { dryRun: boolean; provenance: boolean }) {
  const { version, tarballs } = packed()
  const order = topoOrder()
  for (const [i, file] of tarballs.entries()) {
    const name = npmName(order[i] as string)
    if (!options.dryRun && (await published(name, version))) {
      console.log(`- ${name}@${version} is already on npm`)
      continue
    }
    await run([
      'npm',
      'publish',
      join(DIST, file),
      '--access',
      'public',
      // a pre-release (0.2.0-rc.1) must not become `latest`
      ...(version.includes('-') ? ['--tag', 'next'] : []),
      ...(options.provenance ? ['--provenance'] : []),
      ...(options.dryRun ? ['--dry-run'] : []),
    ])
  }
  console.log(`✔ ${options.dryRun ? 'dry run of ' : ''}${tarballs.length} packages at ${version}`)
}

function setVersion(version: string) {
  if (!SEMVER.test(version)) throw new Error(`"${version}" is not a version (1.2.3 or 1.2.3-rc.1)`)
  for (const folder of topoOrder()) {
    const text = readFileSync(manifestPath(folder), 'utf8')
    writeFileSync(manifestPath(folder), text.replace(/"version": "[^"]+"/, `"version": "${version}"`))
  }
  console.log(`✔ ${topoOrder().length} packages at ${version}`)
}

/** `version`, then refresh bun.lock: `bun pm pack` reads the workspace versions from it. */
async function bump(version: string) {
  setVersion(version)
  await run(['bun', 'install'])
}

if (import.meta.main) {
  const { values, positionals } = parseArgs({
    args: Bun.argv.slice(2),
    allowPositionals: true,
    options: {
      tag: { type: 'string' },
      'dry-run': { type: 'boolean', default: false },
      provenance: { type: 'boolean', default: false },
      starters: { type: 'string', default: 'default,shop,booking,invoicing' },
    },
  })
  const [command, arg] = positionals
  try {
    if (command === 'version' && arg) await bump(arg)
    else if (command === 'pack') await pack(values.tag)
    else if (command === 'smoke') await smoke(values.starters.split(','))
    else if (command === 'publish') await publish({ dryRun: values['dry-run'], provenance: values.provenance })
    else {
      console.log(
        'Usage: bun scripts/release.ts version <x.y.z> | pack [--tag vX] | smoke | publish [--dry-run] [--provenance]',
      )
      process.exit(2)
    }
  } catch (error) {
    console.error(`✗ ${(error as Error).message}`)
    process.exit(1)
  }
}
