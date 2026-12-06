/**
 * Compile a `.vue` SFC for the server (SSR) or the browser, with tsootr's island rewrite. Shared by the runtime
 * loader (server) and the `Bun.build` plugin (browser), so both sides compile identical input.
 */
import { existsSync, readFileSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, relative } from 'node:path'
import { pathToFileURL } from 'node:url'
import { compileScript, compileStyle, compileTemplate, MagicString, parse } from 'vue/compiler-sfc'
import { packageComponentId } from './packages'

export type CompiledSfc = { code: string; css: string; id: string }
export type CompileOptions = {
  /** The app root: `@/` resolves to it, and ids are relative to it (RFC 0012 §2). */
  root: string
  ssr: boolean
  /** Production: no dev-only checks. */
  production?: boolean
}

// Vue compiler-core AST node types (not exported by vue/compiler-sfc)
const ELEMENT = 1
const TEXT = 2
const COMMENT = 3
const COMPONENT = 1
const ATTRIBUTE = 6
const DIRECTIVE = 7

type AstNode = {
  type: number
  tag?: string
  tagType?: number
  isSelfClosing?: boolean
  content?: string
  loc: { start: { offset: number }; end: { offset: number } }
  props?: {
    type: number
    name: string
    value?: { content: string }
    arg?: { content: string }
    exp?: { content: string }
    loc: AstNode['loc']
  }[]
  children?: AstNode[]
}

const pascal = (tag: string) => tag.replace(/(^|-)(\w)/g, (_m, _d, c: string) => c.toUpperCase())

/**
 * `<X hydrate="visible" …/>` → `<TsootrIsland :island-component="X" island-hydrate="visible" …/>`, in the source,
 * before Vue compiles it (a compiler nodeTransform only reaches the browser build: the SSR compiler resolves
 * components first; see spikes/a-vue-islands). Slot content is an error, except a `#fallback` template, which
 * is shown until a `:ssr="false"` island mounts.
 */
export function rewriteIslands(source: string, filename: string): string {
  const { descriptor } = parse(source, { filename })
  const ast = descriptor.template?.ast as AstNode | undefined
  if (!ast) return source
  const out = new MagicString(source)
  const visit = (nodes: AstNode[]) => {
    for (const node of nodes) {
      if (node.type === ELEMENT && node.tagType === COMPONENT && node.tag && node.tag !== 'TsootrIsland') {
        const attr = node.props?.find((p) => p.type === ATTRIBUTE && p.name === 'hydrate')
        const bound = node.props?.find((p) => p.type === DIRECTIVE && p.name === 'bind' && p.arg?.content === 'hydrate')
        if (bound)
          throw new Error(
            `${filename}: <${node.tag} :hydrate> must be a literal (hydrate="visible"): the build needs to see it`,
          )
        if (attr) {
          const mode = attr.value?.content ?? 'load'
          if (!/^(load|idle|visible|none|media:.+)$/.test(mode)) {
            throw new Error(`${filename}: <${node.tag} hydrate="${mode}">: use load, idle, visible, none or media:(…)`)
          }
          const content = (node.children ?? []).filter(
            (c) => c.type !== COMMENT && !(c.type === TEXT && !c.content?.trim()),
          )
          const onlyFallback = content.every(
            (c) =>
              c.tag === 'template' &&
              c.props?.some((p) => p.type === DIRECTIVE && p.name === 'slot' && p.arg?.content === 'fallback'),
          )
          if (content.length && !onlyFallback) {
            throw new Error(
              `${filename}: <${node.tag} hydrate> cannot receive slot content (it would be lost when the island hydrates); pass props instead`,
            )
          }
          const start = node.loc.start.offset
          out.overwrite(start + 1, start + 1 + node.tag.length, 'TsootrIsland')
          out.overwrite(
            attr.loc.start.offset,
            attr.loc.end.offset,
            `:island-component="${pascal(node.tag)}" island-hydrate="${mode}"`,
          )
          if (!node.isSelfClosing) {
            const close = source.lastIndexOf(`</${node.tag}`, node.loc.end.offset)
            out.overwrite(close + 2, close + 2 + node.tag.length, 'TsootrIsland')
          }
        }
      }
      if (node.children) visit(node.children)
    }
  }
  visit(ast.children ?? [])
  return out.toString()
}

/**
 * The id of a `.vue` file (RFC 0012 §2). Components, the only files that can be islands:
 * `modules/<module>/components/<path>.vue` → `<module>/<path>`, `ui/components/<path>.vue` → `ui/<path>`, and a file
 * of another package → `pkg:<package>/<path>`. Any other file (views, layouts, error pages) keeps its path with the
 * extension (`modules/trips/views/show.vue`), so it never collides with an island id.
 */
export function componentId(filename: string, root: string): string {
  const path = relative(root, filename).replace(/\\/g, '/')
  if (path.startsWith('../') || path.startsWith('node_modules/')) {
    const id = packageComponentId(filename, root)
    if (id) return id
  }
  const island = /^(?:modules\/([^/]+)|(ui))\/components\/(.+)\.vue$/.exec(path)
  return island ? `${island[1] ?? island[2]}/${island[3]}` : path
}

/** Whether an id names a component that can be an island (not a view, a layout or an error page). */
export const isIslandId = (id: string): boolean => !id.endsWith('.vue')

/** SCSS → CSS with `sass` (optional peer), `@/` resolving to the app root. */
export function compileScss(source: string, filename: string, root: string): string {
  // @ts-ignore: optional peer, `any` when not installed (scripts/check-graph.ts)
  let sass: typeof import('sass')
  try {
    sass = createRequire(join(root, 'package.json'))('sass')
  } catch {
    throw new Error(`${filename}: <style lang="scss"> needs the sass package: bun add -d sass`)
  }
  return sass.compileString(source, {
    url: pathToFileURL(filename),
    loadPaths: [root],
    importers: [
      {
        findFileUrl: (url: string) => (url.startsWith('@/') ? new URL(pathToFileURL(join(root, url.slice(2)))) : null),
      },
    ],
  }).css
}

/** Compile one `.vue` file to a module (server or client build), with its scoped CSS. */
export function compileSfc(filename: string, options: CompileOptions): CompiledSfc {
  const source = rewriteIslands(readFileSync(filename, 'utf8'), filename)
  const id = componentId(filename, options.root)
  const hash = Bun.hash(id).toString(16).slice(0, 8)
  const { descriptor, errors } = parse(source, { filename })
  if (errors.length)
    throw new Error(`${filename}: ${errors.map((e) => (e instanceof Error ? e.message : String(e))).join('; ')}`)
  if (!descriptor.script && !descriptor.scriptSetup && !descriptor.template)
    throw new Error(`${filename}: empty component`)

  const scoped = descriptor.styles.some((s) => s.scoped)
  const scopeId = `data-v-${hash}`
  // development in the browser: the render function stays separate from setup, so a template-only change can be
  // swapped in without losing the component's state (HMR)
  const hot = !options.ssr && !options.production
  let code: string
  if ((descriptor.script || descriptor.scriptSetup) && hot) {
    const script = compileScript(descriptor, {
      id: hash,
      inlineTemplate: false,
      genDefaultAs: '_sfc_main',
      isProd: false,
      fs: { fileExists: existsSync, readFile: (f) => readFileSync(f, 'utf8') },
    })
    code = script.content
    if (descriptor.template) {
      const lang = descriptor.scriptSetup?.lang ?? descriptor.script?.lang
      const t = compileTemplate({
        source: descriptor.template.content,
        filename,
        id: hash,
        scoped,
        compilerOptions: {
          scopeId: scoped ? scopeId : undefined,
          bindingMetadata: script.bindings,
          isTS: lang === 'ts',
          expressionPlugins: lang === 'ts' ? ['typescript'] : [],
        },
      })
      if (t.errors.length) throw new Error(`${filename}: ${t.errors.join('; ')}`)
      code += `\n${t.code.replace(/^export function render/m, 'function render')}\n_sfc_main.render = render`
    }
  } else if (descriptor.script || descriptor.scriptSetup) {
    code = compileScript(descriptor, {
      id: hash,
      inlineTemplate: true,
      genDefaultAs: '_sfc_main',
      isProd: options.production,
      fs: { fileExists: existsSync, readFile: (f) => readFileSync(f, 'utf8') },
      templateOptions: { ssr: options.ssr, ssrCssVars: [], compilerOptions: { scopeId: scoped ? scopeId : undefined } },
    }).content
  } else {
    // template only: compile it alone
    const t = compileTemplate({
      source: descriptor.template?.content ?? '',
      filename,
      id: hash,
      ssr: options.ssr,
      ssrCssVars: [],
      scoped,
      compilerOptions: { scopeId: scoped ? scopeId : undefined },
    })
    if (t.errors.length) throw new Error(`${filename}: ${t.errors.join('; ')}`)
    code = `${t.code}\nconst _sfc_main = { ${options.ssr ? 'ssrRender' : 'render'} }`
  }

  const css = descriptor.styles
    .map((s) => {
      const lang = s.lang ?? 'css'
      if (lang !== 'css' && lang !== 'scss')
        throw new Error(`${filename}: <style lang="${lang}"> is not supported (use css or scss)`)
      const plain = lang === 'scss' ? compileScss(s.content, filename, options.root) : s.content
      const out = compileStyle({ source: plain, filename, id: scopeId, scoped: s.scoped, isProd: options.production })
      if (out.errors.length) throw new Error(`${filename}: ${out.errors.map((e) => e.message).join('; ')}`)
      return out.code
    })
    .join('\n')

  const lines = [
    code,
    `_sfc_main.__tsootrId = ${JSON.stringify(id)}`,
    scoped ? `_sfc_main.__scopeId = ${JSON.stringify(scopeId)}` : '',
    options.production ? '' : `_sfc_main.__file = ${JSON.stringify(filename)}`,
    // HMR: Vue tracks instances by __hmrId; the registry holds the first definition loaded on the page, the one
    // every instance (and every later hot module importing this component) shares
    hot ? `_sfc_main.__hmrId = ${JSON.stringify(id)}` : '',
    hot ? `;(globalThis.__tsootr_components ??= {})[${JSON.stringify(id)}] ??= _sfc_main` : '',
  ]
  // server: record that this component rendered (its CSS goes into the page) and which namespaces islands need
  if (options.ssr) {
    lines.push(
      `import { useSSRContext as __tsootrCtx } from 'vue'`,
      `const __tsootrSetup = _sfc_main.setup`,
      `_sfc_main.setup = function (props, ctx) { const s = __tsootrCtx(); if (s && s.modules) s.modules.add(${JSON.stringify(id)}); return __tsootrSetup ? __tsootrSetup.call(this, props, ctx) : undefined }`,
    )
  }
  lines.push('export default _sfc_main')
  return { code: lines.filter(Boolean).join('\n'), css, id }
}

/** Compiled results by file, reused while the file is unchanged. */
export class SfcCache {
  private readonly entries = new Map<string, { mtime: number; size: number; result: CompiledSfc }>()
  /** Forget every result (development: a stylesheet a component `@use`s changed). */
  clear(): void {
    this.entries.clear()
  }
  get(filename: string, options: CompileOptions): CompiledSfc {
    const key = `${options.ssr ? 's' : 'c'}:${filename}`
    // the size too: a file written twice within the same millisecond (truncate, then write) keeps its mtime
    const { mtimeMs: mtime, size } = statSync(filename)
    const hit = this.entries.get(key)
    if (hit && hit.mtime === mtime && hit.size === size) return hit.result
    const result = compileSfc(filename, options)
    this.entries.set(key, { mtime, size, result })
    return result
  }
}
