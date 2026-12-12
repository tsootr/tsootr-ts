# @tsootr/cli

The `tsootr` command of the TS kit: the verbs of RFC 0009, with the same names, flags and exit codes in every kit.

```bash
tsootr make:module invoices          # modules/invoices/index.ts, listed in modules/index.ts
tsootr make:handler invoices CreateInvoice
tsootr db:migrate
tsootr dev                           # every [processes.*] of tsootr.toml, restarted on change
tsootr start                         # the same in production, in one container, under a supervisor
tsootr doctor --json                 # manifest, config, layout, database
```

**How it finds the app:**
- It walks up from the current folder to the first folder with a `tsootr.toml` or a `main.ts`.
- It builds the app with `main.ts`, which exports `createApp()` (RFC 0002).
- It loads `.env`, then `.env.<TSOOTR_ENV>`, and the process environment wins (RFC 0003 §2). No `.env` file is read in production. Bun's own `.env` loading is turned off so that only this order applies.

```ts
// main.ts
export function createApp() {
  return new Application({ root: import.meta.dir, modules, configs }).useProviders([HttpProvider, DatabaseProvider])
}

// modules/invoices/index.ts: what the module contributes, listed, never discovered
export const invoices = defineModule({ name: 'invoices', routes, jobs: [sendReminder], schedule, commands: [ExportInvoicesCommand] })
```

**Commands** come from three places, and nothing is discovered from files:
- the built-in verbs below;
- the providers' commands (`db:*`, `queue:*`, `serve`, `make:handler`…);
- the modules' `commands`.

| Verb | |
|---|---|
| `list`, `about` (`--version`) | The commands, and the kit, Bun and environment versions |
| `doctor [--json]` | Checks `tsootr.toml` (RFC 0004), the app key, the layout (modules listed against `modules/*`, roles), the database connection and pending migrations. Read-only. Exits 1 if a check fails. The JSON shape is shared by every kit (RFC 0009 §5) |
| `dev [--only web,worker]` | Runs each `[processes.<name>]`. `tsootr …` commands run under `bun --watch`; anything else through the shell. Each process gets `TSOOTR_PROCESS` (and `PORT`), and its output is prefixed with its name. A crashed process restarts with backoff. Ctrl-C stops every process gracefully |
| `start [--only web,worker]` | For hosts that run one container (a single Railway or Render service): every `[processes.<name>]` under a supervisor, `scale.min` instances each (at least one; the scheduler exactly one; several web instances share the port with `--reuse-port`). The platform's `PORT` replaces the manifest's port. A crashed process restarts with backoff (1 s … 30 s); SIGTERM is forwarded and the processes drain. Off a terminal the output is not prefixed, so JSON log lines stay JSON. `TSOOTR_ENV` defaults to `production` |
| `dev:cert <hosts> [--no-install] [--no-app-url]` | Local HTTPS: a certificate from mkcert's local CA for the hosts (`myapp.test,*.myapp.test`; localhost is added) in `storage/certs/`, and `TLS_CERT`, `TLS_KEY`, `TSOOTR_APP_URL` set in `.env` |
| `test [paths…] [--filter]` | `bun test` with `TSOOTR_ENV=test`, so `.env.test` applies |
| `key:generate [--show] [--force]` | A new `TSOOTR_APP_KEY` in `.env` |
| `make:module <name>` | `modules/<name>/index.ts`, plus its entry in `modules/index.ts`. A hand-edited list is left alone, and the command prints what to add |
| `make:command\|provider\|event\|schema\|test <module> <Name>` | One file in the module. The other generators come from the packages: `make:handler`, `make:job`, `make:migration`, `make:table`, `make:repository`, `make:factory`, `make:seeder`, `make:mail`, `make:notification`, `make:policy`… |

**Every verb accepts:**
- `--env <name>` sets `TSOOTR_ENV` for the run.
- `--json` gives machine-readable output, where the command has one.
- `--help` shows the command's help.

**Exit codes:** `0` ok, `1` failure, `2` usage error, `3` configuration error, `4` pending or conflicting migrations, `130` interrupted.

Generators never overwrite a file without `--force`, and they print every path they create. An app's `stubs/<kind>.stub` takes precedence over the package's stub.
