/**
 * Verifies that packages match the package graph in scripts/package-graph.ts (ported from cslug):
 * - every packages/* folder is in the graph, and vice versa
 * - package.json peers match the graph exactly (@tsootr peers as `workspace:^`); no runtime `dependencies`
 * - source files only import allowed @tsootr packages, no deep imports, no undeclared third-party packages
 * - a line that names an optional peer follows a `// @ts-ignore` line: apps type-check the packages' source, and
 *   need not install every optional peer (the type is `any` then)
 * - the graph has no cycles
 *
 * Usage: bun scripts/check-graph.ts   (exit code 1 on problems)
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { graph, npmName, topoOrder } from './package-graph'

/** Documented subpath exports; anything else under @tsootr/<pkg>/… is a deep import. */
const ALLOWED_SUBPATHS = new Set(['@tsootr/core/internal', '@tsootr/http/middleware', '@tsootr/validation/form'])

type PackageJson = {
  name?: string
  dependencies?: Record<string, string>
  peerDependencies?: Record<string, string>
  peerDependenciesMeta?: Record<string, { optional?: boolean }>
}

export function checkGraph(root: string): string[] {
  const problems: string[] = []
  const packagesDir = join(root, 'packages')
  const folders = readdirSync(packagesDir).filter((f) => statSync(join(packagesDir, f)).isDirectory())

  for (const f of folders) if (!graph[f]) problems.push(`packages/${f} is not in scripts/package-graph.ts`)
  for (const name of Object.keys(graph))
    if (!folders.includes(name)) problems.push(`graph lists "${name}" but packages/${name} is missing`)

  try {
    topoOrder()
  } catch (e) {
    problems.push((e as Error).message)
  }

  for (const name of folders) {
    const spec = graph[name]
    if (!spec) continue
    const pkg = JSON.parse(readFileSync(join(packagesDir, name, 'package.json'), 'utf8')) as PackageJson
    const where = `packages/${name}/package.json`

    if (pkg.name !== npmName(name)) problems.push(`${where}: name must be "${npmName(name)}"`)
    if (pkg.dependencies && Object.keys(pkg.dependencies).length > 0) {
      problems.push(`${where}: runtime "dependencies" are not allowed (use peerDependencies)`)
    }

    const expected = new Map<string, boolean>() // peer → optional?
    for (const r of spec.requires) expected.set(`@tsootr/${r}`, false)
    for (const o of spec.optional ?? []) expected.set(`@tsootr/${o}`, true)
    for (const [ext, v] of Object.entries(spec.externalPeers ?? {})) expected.set(ext, v.optional === true)

    const peers = pkg.peerDependencies ?? {}
    const meta = pkg.peerDependenciesMeta ?? {}
    for (const [peer, optional] of expected) {
      if (!(peer in peers)) problems.push(`${where}: missing peer "${peer}"`)
      else if ((meta[peer]?.optional === true) !== optional) {
        problems.push(`${where}: peer "${peer}" must be ${optional ? 'optional' : 'required'}`)
      }
    }
    for (const peer of Object.keys(peers)) if (!expected.has(peer)) problems.push(`${where}: unexpected peer "${peer}"`)
    // packed, `workspace:^` becomes `^<version>`: any 0.1.x works with any 0.1.x (exact pins would not)
    for (const [peer, range] of Object.entries(peers))
      if (peer.startsWith('@tsootr/') && range !== 'workspace:^')
        problems.push(`${where}: peer "${peer}" must be "workspace:^", not "${range}"`)

    // imports in source files
    const allowedKit = new Set([...spec.requires, ...(spec.optional ?? [])].map((p) => `@tsootr/${p}`))
    const allowedExternal = new Set(Object.keys(spec.externalPeers ?? {}))
    const optionalPeers = [
      ...(spec.optional ?? []).map(npmName),
      ...Object.entries(spec.externalPeers ?? {})
        .filter(([, p]) => p.optional)
        .map(([n]) => n),
    ]
    for (const file of sourceFiles(join(packagesDir, name, 'src'))) {
      const rel = file.slice(root.length + 1)
      problems.push(...unguardedOptionalPeers(rel, readFileSync(file, 'utf8'), optionalPeers))
      for (const spec of importSpecifiers(readFileSync(file, 'utf8'))) {
        if (spec.startsWith('.') || spec.startsWith('node:') || spec === 'bun' || spec.startsWith('bun:')) continue
        if (spec.startsWith('@tsootr/')) {
          const base = spec.split('/').slice(0, 2).join('/')
          if (base === `@tsootr/${name}`)
            problems.push(`${rel}: imports its own package "${spec}"; use a relative import`)
          else if (!allowedKit.has(base)) problems.push(`${rel}: imports "${spec}", which ${name} may not depend on`)
          else if (spec !== base && !ALLOWED_SUBPATHS.has(spec)) problems.push(`${rel}: deep import "${spec}"`)
          continue
        }
        const base = spec.startsWith('@') ? spec.split('/').slice(0, 2).join('/') : (spec.split('/')[0] ?? spec)
        if (!allowedExternal.has(base))
          problems.push(`${rel}: imports third-party "${spec}", not declared as an allowed peer`)
      }
    }
  }
  return problems
}

/**
 * Lines where TypeScript resolves an optional peer (`from '@tsootr/queue'`, `import('@tsootr/queue')`) without a
 * `@ts-ignore` line above. A name passed to a loader (`peer('@tsootr/queue')`) is not resolved, so it is fine.
 */
const resolves = (peer: string) =>
  new RegExp(`(from\\s+|import\\s*\\(\\s*|import\\s+)['"]${peer.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}(/[^'"]*)?['"]`)

export function unguardedOptionalPeers(rel: string, source: string, peers: readonly string[]): string[] {
  const lines = source.split('\n')
  const problems: string[] = []
  lines.forEach((line, i) => {
    if (/^\s*(\/\/|\*|\/\*)/.test(line)) return
    for (const peer of peers)
      if (resolves(peer).test(line) && !lines[i - 1]?.includes('@ts-ignore'))
        problems.push(`${rel}:${i + 1}: names the optional peer "${peer}" without "// @ts-ignore: optional peer" above`)
  })
  return problems
}

function sourceFiles(dir: string): string[] {
  if (!existsSync(dir)) return []
  const out: string[] = []
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry)
    if (statSync(full).isDirectory()) out.push(...sourceFiles(full))
    else if (/\.(ts|tsx|vue)$/.test(entry)) out.push(full)
  }
  return out
}

/** Remove block and line comments (so examples in doc comments are not imports). Keeps `//` inside URLs. */
export function stripComments(code: string): string {
  return code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1')
}

/** Static and dynamic import/export-from specifiers. Type-only imports count too: types must follow the graph. */
export function importSpecifiers(source: string): string[] {
  const code = stripComments(source)
  const specs: string[] = []
  const re =
    /(?:import|export)\s[^'"]*?from\s*['"]([^'"]+)['"]|import\s*\(\s*['"]([^'"]+)['"]\s*\)|import\s+['"]([^'"]+)['"]/g
  for (const m of code.matchAll(re)) specs.push((m[1] ?? m[2] ?? m[3]) as string)
  return specs
}

if (import.meta.main) {
  const problems = checkGraph(join(import.meta.dir, '..'))
  if (problems.length > 0) {
    console.error(`✖ Package graph check failed (${problems.length}):`)
    for (const p of problems) console.error(`  - ${p}`)
    process.exit(1)
  }
  console.log(`✔ Package graph OK (${Object.keys(graph).length} packages; publish order: ${topoOrder().join(' → ')})`)
}
