# {{title}}

Invoicing, made with [Tsootr Kit TS](https://github.com/tsootr/tsootr-ts): customers, invoices with line items,
numbers without gaps, a link for the customer, a downloadable file, and reminders when an invoice is overdue.

```bash
docker compose up -d     # Postgres and Mailpit
bun install
bunx tsootr db:migrate
bunx tsootr db:seed      # a user (owner@example.test, password "password") and two customers
bunx tsootr dev          # web on :3000, worker and scheduler (tsootr.toml)
```

Open http://localhost:3000 and sign in. In production, make the first user with
`bunx tsootr accounts:create-user you@example.com --name "Your Name"`, which prints a random password once.

## How it works

- **Signing in** (`modules/accounts`): email and password with @tsootr/auth. Passwords are hashed with argon2id,
  attempts are throttled, and every invoicing page needs a signed-in user.
- **Line items**: the new invoice form is an island (`hydrate`). Rows are added and removed, and the totals follow as
  you type. Without JavaScript it posts three rows (`lines[0][description]`…) and the server drops the blank ones.
- **Money** is in minor units (`bigint`) with its currency, never a float: what people type (`1500.50`) becomes
  `150050` exactly (`modules/invoices/amounts.ts`). The currency is `INVOICES_CURRENCY` (default `KES`).
- **Numbers**: a draft has none. Sending it gives the next number of the year (`INV-2027-0001`), with no gap: the
  counter is taken in the transaction that sends the invoice.
- **Status** is a state machine (`modules/invoices/states.ts`): `draft → sent → paid`, or `void`.
- **The customer's link** is signed (`/i/<id>?signature=…`): no account needed, and it cannot be guessed or altered.
- **Download**: one HTML file with the styles inside and no script, to keep, mail or print to PDF.
- **Reminders**: every day at 08:00 (in `timezone`, `config/app.ts`), each overdue invoice gets one reminder mail.
  Local mails appear in Mailpit: http://localhost:8025.

## Layout

| Path | |
|---|---|
| `main.ts` | Builds the app: config, modules, providers (with `AuthProvider`) |
| `config/` | `env.ts` checks the environment at start-up, `index.ts` turns it into config, `app.ts` holds the time zone, the currency and who may sign in |
| `modules/accounts/` | Users, signing in and out, `accounts:create-user` |
| `modules/customers/` | Customers |
| `modules/invoices/` | Invoices and their lines, the pages, the line items island, the customer's view, the file, mails and jobs |
| `ui/` | What every page shares: `layouts/` (with the navigation), `errors/`, `styles/`, and `client.ts`, the browser entry |
| `tsootr.toml` | The build, the processes (`web`, `worker`, `scheduler`), the add-ons and the release command |

## Commands

```bash
bunx tsootr test                      # the tests, with .env.test
bunx tsootr typecheck                 # TypeScript, and the .vue templates and props
bunx tsootr build                     # the browser assets, into public/build (tsootr dev does it for you)
bunx tsootr accounts:create-user <email> --name <name>
bunx tsootr mail:preview              # the mails, in the browser
bunx tsootr list                      # every command
```
