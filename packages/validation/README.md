# @tsootr/validation

Schemas and validators with no dependencies. The API is close to Zod's. Every schema is a
[Standard Schema](https://standardschema.dev) and exports JSON Schema, so other tools and other kits can share one
contract. Error messages are translatable (ICU).

```ts
import { v } from '@tsootr/validation'

export const NewCustomerInput = v.object({
  name: v.string().trim().min(2).max(120),
  email: v.email(),
  phone: v.phone({ defaultCountry: 'KE' }).optional(), // stored as E.164: +254712345678
  currency: v.currency().default('KES'),
  employees: v.coerce.int().min(1).optional(),         // from a form field: '12' → 12
})
export type NewCustomerInput = v.infer<typeof NewCustomerInput>

NewCustomerInput.parse(body)          // the value, or throws a ValidationError (422 in @tsootr/http)
NewCustomerInput.safeParse(body)      // { success, data } or { success, issues }
NewCustomerInput.toJSONSchema()       // for OpenAPI, clients, other kits
```

| | |
|---|---|
| Primitives | `v.string()`, `number()`, `int()`, `bigint()`, `boolean()`, `date()` (`YYYY-MM-DD`), `datetime()`, `enum([...])`, `literal(x)`, `unknown()` |
| Strings | `email()`, `url()`, `uuid()`, `uuid7()`, `secret()` (redacted in logs and errors); `.trim()`, `.min()`, `.max()`, `.regex()` |
| Composites | `object(shape)`, `array(item)`, `record(value)`, `union([...])` |
| Domain | `phone({ defaultCountry })`, `country()`, `currency(only?)`, `money(currencies?)`, `amount()` (minor units), `file({ maxSize, types })` (sniffs the real type) |
| Modifiers | `.optional()`, `.nullable()`, `.default(x)`, `.refine(fn, { message })`, `.refineAsync()`, `.transform(fn)`, `.describe()` |
| Coercion | `v.coerce.int()`, `.number()`, `.boolean()`, `.date()`: for query strings and form fields |
| `ValidationError` | `new ValidationError({ 'lines.0.price': 'Enter a price' })`: field errors by path, for checks a schema cannot make |
| `Validator`, `validate()` | Several schemas and `after` hooks that see the whole value |
| `configure({ translate })` | Plug in a translator for the messages |

`@tsootr/validation/form` holds the browser-side helpers that `@tsootr/vue`'s `useForm` uses.
