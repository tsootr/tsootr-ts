# {{title}}

A [Tsootr Kit TS](https://github.com/tsootr/tsootr-ts) app.

```bash
docker compose up -d     # Postgres and Mailpit
bun install
bunx tsootr db:migrate
bunx tsootr db:seed      # a few demo todos
bunx tsootr dev          # web on :3000, worker and scheduler (tsootr.toml)
```

Open http://localhost:3000: the todos page, rendered on the server. Its form is an island (`hydrate`), so it
works with or without JavaScript. Edits show up in the open page as you save. The same todos are a JSON API:

```bash
curl localhost:3000/todos
curl -X POST localhost:3000/todos -H 'content-type: application/json' -d '{"title":"Call the bank","dueOn":"2027-03-01"}'
```

Mails sent locally appear in Mailpit: http://localhost:8025.

## Layout

| Path | |
|---|---|
| `main.ts` | Builds the app: config, modules, providers |
| `config/` | `env.ts` checks the environment at start-up, `index.ts` turns it into config, `app.ts` holds this app's own settings |
| `modules/index.ts` | The modules, listed in order |
| `modules/todos/` | One feature: `routes`, `handlers`, `schemas`, `tables`, `repositories`, `jobs`, `schedule`, `mail`, `migrations/`, `factories`, `seeders`, `tests/` |
| `modules/todos/views/` | Its pages (Vue, rendered on the server); `components/`: its components, islands where used with `hydrate` |
| `ui/` | What every page shares: `layouts/`, `errors/` (error pages), `styles/`, and `client.ts`, the browser entry |
| `tsootr.toml` | The build, the processes (`web`, `worker`, `scheduler`), the add-ons and the release command, for `tsootr dev` and deployment |

## Commands

```bash
bunx tsootr list                      # every command
bunx tsootr test                      # the tests, with .env.test
bunx tsootr build                     # the browser assets, into public/build (tsootr dev does it for you)
bunx tsootr typecheck                 # TypeScript, and the .vue templates and props
bunx tsootr doctor                    # checks the manifest, the environment, the layout and the database
bunx tsootr make:module invoices      # a new module, listed in modules/index.ts
bunx tsootr make:migration invoices create_invoices
bunx tsootr make:view invoices show   # a page: modules/invoices/views/show.vue
bunx tsootr mail:preview              # the mails, in the browser
```
