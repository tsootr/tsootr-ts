import { join } from 'node:path'
import { arg, COMMANDS, Command, type CommandClass, flag, names, parseArgs } from '@tsootr/core'
import { HttpKernel, type TlsFiles } from './kernel'
import { Router } from './router'

const STUBS = join(import.meta.dir, '../stubs')

/** `tsootr serve`: the HTTP server; SIGTERM drains in-flight requests (`http.shutdownTimeout`), then exits. */
export class ServeCommand extends Command {
  static signature = 'serve'
  static description = 'Start the HTTP server'
  static longRunning = true
  static args = {
    port: flag.number().optional().describe('Port (default: PORT, else config http.port, else 3000)'),
    host: flag.string().optional().describe('Interface to bind (default: all)'),
    reusePort: flag
      .boolean()
      .describe('Share the port between several processes (tsootr start with web instances > 1)'),
    tlsCert: flag.string().optional().describe('HTTPS: certificate (PEM; default: config http.tls.cert, TLS_CERT)'),
    tlsKey: flag.string().optional().describe('HTTPS: private key (PEM; default: config http.tls.key, TLS_KEY)'),
    withWorker: flag.boolean().describe('Also run queue:work in this process (needs @tsootr/queue)'),
    withScheduler: flag.boolean().describe('Also run schedule:run in this process (needs QueueProvider)'),
  }

  async handle({
    port,
    host,
    reusePort,
    tlsCert,
    tlsKey,
    withWorker,
    withScheduler,
  }: Command.Args<typeof ServeCommand>) {
    const tls = tlsFiles(this.app.config<Partial<TlsFiles> | undefined>('http.tls'), { cert: tlsCert, key: tlsKey })
    if (typeof tls === 'string') {
      this.error(tls)
      return 1
    }
    // http does not import the queue: the other roles run through their own commands, found by signature
    const roles = [withWorker && 'queue:work', withScheduler && 'schedule:run'].filter((r): r is string => !!r)
    const found = this.app.taggedTokens(COMMANDS) as CommandClass[]
    for (const signature of roles) {
      if (!found.some((c) => c.signature === signature)) {
        this.error(
          `--with-${signature === 'queue:work' ? 'worker' : 'scheduler'}: no ${signature} command (is its provider listed?)`,
        )
        return 1
      }
    }
    const envPort = process.env.PORT ? Number(process.env.PORT) : undefined
    const server = this.app.resolve(HttpKernel).listen({ port: port ?? envPort, hostname: host, reusePort, tls })
    this.log.info('http.listening', { url: server.url.toString() })
    if (process.stdout.isTTY) this.info(`Listening on ${server.url}`)
    for (const signature of roles) {
      const cmd = found.find((c) => c.signature === signature) as CommandClass
      const instance = this.app.createScope().build(cmd as never) as { handle(args: unknown): unknown }
      await instance.handle(parseArgs(cmd.args ?? {}, []))
    }
    return 0
  }
}

/**
 * The certificate for `serve`: the flags, else `http.tls`, else `TLS_CERT` / `TLS_KEY` (written by `tsootr dev:cert`).
 * The first source that names either file must name both; otherwise the returned string is the error.
 */
export function tlsFiles(
  config: Partial<TlsFiles> | undefined,
  flags: { cert?: string; key?: string } = {},
  env: Record<string, string | undefined> = process.env,
): TlsFiles | string | undefined {
  const sources = [
    ['--tls-cert / --tls-key', flags.cert, flags.key],
    ['http.tls', config?.cert, config?.key],
    ['TLS_CERT / TLS_KEY', env.TLS_CERT, env.TLS_KEY],
  ] as const
  for (const [where, cert, key] of sources) {
    if (!cert && !key) continue
    if (!cert || !key)
      return `HTTPS needs a certificate and a key: ${where} gives only the ${cert ? 'certificate' : 'key'}`
    return { cert, key }
  }
  return undefined
}

/** `tsootr routes`: every route with its name and middleware. */
export class RoutesCommand extends Command {
  static signature = 'routes'
  static description = 'List the routes'
  static args = {
    json: flag.boolean(),
    all: flag.boolean().describe('Also the page files an explicit route shadows'),
    filter: arg.string().optional().describe('Only paths or names containing this'),
  }

  handle({ json, all, filter }: Command.Args<typeof RoutesCommand>) {
    const router = this.app.resolve(Router)
    const rows = [...routeRows(router), ...(all ? routeRows(router, router.shadowed, true) : [])].filter(
      (r) => !filter || r.path.includes(filter) || r.name.includes(filter),
    )
    if (json) this.line(JSON.stringify(rows))
    else this.table(rows.map((r) => ({ ...r, middleware: r.middleware.join(', ') })))
  }
}

/** The routes as `tsootr routes` and `tsootr describe routes` show them. */
export const routeRows = (router: Router, routes = router.routes, shadowed = false) =>
  routes.map((r) => ({
    method: r.method,
    path: `${r.domain ? `//${r.domain}` : ''}${r.path}`,
    name: r.name ?? '',
    // a page file: where it is (and when an explicit route shadows it)
    action: r.meta.page ? `page ${String(r.meta.page)}${shadowed ? ' (shadowed)' : ''}` : actionName(r.action),
    middleware: r.middleware.map((m) => (typeof m === 'function' ? m.name || 'fn' : String(m))),
  }))

const actionName = (action: unknown): string => {
  if (Array.isArray(action)) return `${(action[0] as { name?: string })?.name}.${String(action[1])}`
  return typeof action === 'function' ? action.name || 'closure' : 'closure'
}

const makeArgs = {
  module: arg.string().describe('e.g. invoices'),
  name: arg.string().describe('e.g. CreateInvoice'),
  force: flag.boolean(),
}

/** `make:<kind> <module> <name>`: one file in `modules/<module>/<role>/` (RFC 0002), from `stubs/<kind>.stub`. */
const make = (kind: string, role: string, description: string, hint?: (n: ReturnType<typeof names>) => string) =>
  class extends Command {
    static signature = `make:${kind}`
    static description = description
    static boot = false
    static args = makeArgs
    handle({ module, name, force }: Command.Args<{ args: typeof makeArgs }>) {
      if (!this.requireModule(module)) return 1
      const n = names(name, kind)
      const ok = this.generate(STUBS, `${kind}.stub`, `modules/${module}/${role}/${n.file}.ts`, n, force)
      if (ok && hint) this.line(`  ${hint(n)}`)
      return ok ? 0 : 1
    }
  }

export const httpCommands = [
  ServeCommand,
  RoutesCommand,
  make(
    'handler',
    'handlers',
    'Create a request handler (authorize, validate, handle)',
    (n) => `route: r.post('/${n.kebab}', ${n.class})`,
  ),
  make('validator', 'schemas', 'Create a validator class (schema, then after() checks that may use services)'),
  make('middleware', 'middleware', 'Create a middleware class'),
  make(
    'exception',
    'errors',
    'Create an error handler: its own page and JSON for some errors (list it in http.errorHandlers)',
  ),
]
