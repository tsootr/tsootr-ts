# {{title}}

A shop, made with [Tsootr Kit TS](https://github.com/tsootr/tsootr-ts): products, orders with stock held while the
customer pays, and unpaid orders cancelled after a day.

```bash
docker compose up -d     # Postgres and Mailpit
bun install
bunx tsootr db:migrate
bunx tsootr db:seed      # three products
bunx tsootr dev          # web on :3000, worker and scheduler (tsootr.toml)
```

Open http://localhost:3000. The pages are rendered on the server. The order form on a product page is an island
(`hydrate`): the total follows the quantity as you type, and the form still works without JavaScript.

## How it works

- **Money** is in minor units (`bigint`) with its currency, never a float: `Money.of(price, 'KES').multiply(2)`.
  Prices show in the visitor's locale with `formatMoney()`. The shop's currency is `SHOP_CURRENCY` (default `KES`).
- **Stock** is taken in the same transaction as the order is written, with the product row locked
  (`ProductRepository.take`): two customers cannot buy the last basket. Not enough stock is a validation error the form
  shows on the quantity.
- **Order status** is a state machine (`modules/orders/states.ts`): `pending → paid → shipped`, or `cancelled`.
  Anything else is refused with a 409.
- **Paying**: connect your payment provider (M-Pesa, cards…) to `POST /api/orders/<ref>/paid`. It accepts only calls
  with the `X-Payments-Secret` header set to `SHOP_PAYMENTS_SECRET`; replace that with the provider's own signature
  check.
- **Unpaid orders** are cancelled after 24 hours by `orders.cancel_unpaid`, which the scheduler runs hourly, and
  their stock goes back on sale.
- **Confirmation mails** are queued in the order's transaction, so no mail goes out for an order that failed. Local
  mails appear in Mailpit: http://localhost:8025.

## Layout

| Path | |
|---|---|
| `main.ts` | Builds the app: config, modules, providers |
| `config/` | `env.ts` checks the environment at start-up, `index.ts` turns it into config, `app.ts` holds the shop's own settings |
| `modules/catalog/` | Products: table, repository (stock), pages, and the order form island in `components/` |
| `modules/orders/` | Orders: placing, paying, cancelling; the order page, the confirmation mail, the hourly job |
| `ui/` | What every page shares: `layouts/`, `errors/` (error pages), `styles/`, and `client.ts`, the browser entry |
| `tsootr.toml` | The build, the processes (`web`, `worker`, `scheduler`), the add-ons and the release command |

A module uses another only through its `index.ts`: orders imports `ProductRepository` from `modules/catalog`, and the
catalog's form reaches orders by route name (`orders.place`).

## Commands

```bash
bunx tsootr test                      # the tests, with .env.test
bunx tsootr typecheck                 # TypeScript, and the .vue templates and props
bunx tsootr build                     # the browser assets, into public/build (tsootr dev does it for you)
bunx tsootr doctor                    # checks the manifest, the environment, the layout and the database
bunx tsootr mail:preview              # the mails, in the browser
bunx tsootr list                      # every command
```
