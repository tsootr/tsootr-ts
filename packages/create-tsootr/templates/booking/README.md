# {{title}}

Appointments, made with [Tsootr Kit TS](https://github.com/tsootr/tsootr-ts): customers pick a service and a free
time, get a confirmation, and a reminder the day before.

```bash
docker compose up -d     # Postgres and Mailpit
bun install
bunx tsootr db:migrate
bunx tsootr db:seed      # three services
bunx tsootr dev          # web on :3000, worker and scheduler (tsootr.toml)
```

Open http://localhost:3000. The pages are rendered on the server. The booking form is an island (`hydrate`):
changing the day loads its free times without a reload. Without JavaScript, "Show times" reloads the page for that day.

## How it works

- **Time zone**: the business's, `timezone` in `config/app.ts` (`Africa/Nairobi`). Opening hours are wall-clock
  times in it (`BOOKINGS_OPENS`, `BOOKINGS_CLOSES`, the days in `config/app.ts`), and every page, island and mail shows
  times in it, wherever the server or the customer is. Times are stored as instants (`timestamptz`).
- **Free times** (`modules/bookings/slots.ts`): every service length from opening, ending by closing, after now,
  overlapping no booking, up to `daysAhead` days ahead. A plain function, tested on its own.
- **No double booking**: the service row is locked while the time is checked and the booking written. The second
  customer to pick a time is asked to pick another.
- **Status** is a state machine (`modules/bookings/states.ts`): `confirmed → cancelled`. A cancelled booking frees its
  time.
- **Mails**: a confirmation, queued with the booking, and a reminder the day before, queued hourly by
  `bookings.queue_reminders` and sent once. Local mails appear in Mailpit: http://localhost:8025.

## Layout

| Path | |
|---|---|
| `main.ts` | Builds the app: config, modules, providers |
| `config/` | `env.ts` checks the environment at start-up, `index.ts` turns it into config, `app.ts` holds the time zone and opening hours |
| `modules/bookings/` | Services and bookings: tables, free times, pages, the booking form island, mails and jobs |
| `ui/` | What every page shares: `layouts/`, `errors/` (error pages), `styles/`, and `client.ts`, the browser entry |
| `tsootr.toml` | The build, the processes (`web`, `worker`, `scheduler`), the add-ons and the release command |

## Commands

```bash
bunx tsootr test                      # the tests, with .env.test
bunx tsootr typecheck                 # TypeScript, and the .vue templates and props
bunx tsootr build                     # the browser assets, into public/build (tsootr dev does it for you)
bunx tsootr doctor                    # checks the manifest, the environment, the layout and the database
bunx tsootr mail:preview              # the mails, in the browser
bunx tsootr list                      # every command
```
