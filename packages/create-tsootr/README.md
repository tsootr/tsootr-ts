# create-tsootr

Creates a [Tsootr Kit TS](../../README.md) app.

```bash
bun create tsootr my-shop          # then: cd my-shop && docker compose up -d && bunx tsootr db:migrate && bunx tsootr dev
bun create tsootr my-shop --template shop    # or booking, invoicing
bun create tsootr my-shop --no-install --no-git
```

| Starter | What it is | What it shows |
|---|---|---|
| `default` | A todo list | A page with a form island, a JSON API, a job, a schedule, a mail |
| `shop` | Products and orders | `Money`, stock taken under a row lock, an order state machine, a payment callback, unpaid orders cancelled |
| `booking` | Appointments | Opening hours and free times in the business's time zone, no double booking, reminders the day before |
| `invoicing` | Customers and invoices | Sign-in (`@tsootr/auth`), a line-items island, gap-free numbers, a signed link for the customer, a downloadable file, overdue reminders |

Every starter is a working example to build on. The default one has:
- **`todos` module:** a page rendered on the server with a form island that also works without JavaScript (RFC 0012), and a JSON API with validation, a table, a repository, a migration, a factory and a seeder.
- **`ui/`:** the layout, error pages, Sass styles and the browser entry; `tsootr build` bundles them.
- **Background work:** a reminder job that sends a mail, and a daily schedule that queues it.
- **Tests** written with `@tsootr/testing`.
- **`tsootr.toml`** declares the build (`tsootr build`), three processes (`web`, `worker`, `scheduler`), Postgres, and `db:migrate` as the release command (RFC 0004).
- **Configuration:** `config/env.ts` checks the environment at start-up (RFC 0003). `.env` gets a fresh `TSOOTR_APP_KEY`, and `.env.test` points at a separate test database.
- **Local services:** `docker-compose.yml` runs Postgres (with the test database) and Mailpit.
- **`AGENTS.md`** sets out the app's conventions for people and coding agents.

The app depends on the `@tsootr/*` packages it uses, at this package's exact version.

## For the kit's developers

A starter is `templates/base` (config, `main.ts`, `ui/`, `tsootr.toml`, local services: what every app has) with
`templates/<starter>` over it: its modules, `config/app.ts` (its time zone, environment and config), its README, and
any base file it replaces (invoicing's `main.ts` adds `AuthProvider`). In every file:
- `{{name}}`, `{{title}}`, `{{db}}` and `{{testKey}}` are filled in.
- A leading `_` becomes a dot (`_gitignore` → `.gitignore`), because npm never publishes dot files like these.
- `.tpl` is dropped from the end of file names (`api.test.ts.tpl`), so the template's tests don't run in the kit's own suite. `bunfig.toml` is `bunfig.toml.tpl` too, because the packer leaves that name out of the tarball.

`tests/scaffold.test.ts` checks every starter end to end. It scaffolds each one inside the workspace and links its `@tsootr/*` to these packages. Then it type-checks the app, runs `doctor`, `db:migrate`, `db:seed` and the app's own tests against a throwaway database, and starts `serve` to load the home page with the seeded data.
