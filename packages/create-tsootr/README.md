# create-tsootr

Creates a [Tsootr Kit TS](../../README.md) app.

```bash
bun create tsootr my-shop          # then: cd my-shop && docker compose up -d && bunx tsootr db:migrate && bunx tsootr dev
bun create tsootr my-shop --no-install --no-git
```

The new app is a working example to build on:
- **`todos` module:** a JSON API with validation, a table, a repository, a migration, a factory and a seeder.
- **Background work:** a reminder job that sends a mail, and a daily schedule that queues it.
- **Tests** written with `@tsootr/testing`.
- **`tsootr.toml`** declares three processes (`web`, `worker`, `scheduler`), Postgres, and `db:migrate` as the release command (RFC 0004).
- **Configuration:** `config/env.ts` checks the environment at start-up (RFC 0003). `.env` gets a fresh `TSOOTR_APP_KEY`, and `.env.test` points at a separate test database.
- **Local services:** `docker-compose.yml` runs Postgres (with the test database) and Mailpit.
- **`AGENTS.md`** sets out the app's conventions for people and coding agents.

The app depends on every `@tsootr/*` package at this package's exact version.

## For the kit's developers

The template is `templates/default`:
- `{{name}}`, `{{title}}`, `{{db}}` and `{{testKey}}` are filled in.
- A leading `_` becomes a dot (`_gitignore` → `.gitignore`), because npm never publishes dot files like these.
- `.tpl` is dropped from the end of file names (`api.test.ts.tpl`), so the template's tests don't run in the kit's own suite.

`tests/scaffold.test.ts` checks the template end to end. It scaffolds an app inside the workspace and links its `@tsootr/*` to these packages. Then it type-checks the app, runs `doctor`, `db:migrate`, `db:seed` and the app's own tests against a throwaway database, and starts `serve`.
