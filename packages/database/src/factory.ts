import type { Application, Clock } from '@tsootr/core'
import { currentContext } from '@tsootr/core/internal'
import { currentClock } from './clock'
import { Database } from './database'
import { Fake } from './fake'
import { Repository } from './repository'
import type { NewRow, Row, Table } from './table'

export type FactoryContext = { seq: number; fake: Fake; clock: Clock }

/** Attribute values; a function is called at build time (and may be async, e.g. to create a parent row). */
export type FactoryValues<T extends Table> = {
  [K in keyof NewRow<T>]?: NewRow<T>[K] | (() => NewRow<T>[K] | Promise<NewRow<T>[K]>)
}
type Definition<T extends Table> = FactoryValues<T> | ((ctx: FactoryContext) => FactoryValues<T>)

const sequences = new Map<string, number>()
const fake = new Fake()

/**
 * Test data for a table:
 *
 * ```ts
 * export const OperatorFactory = factory(operators, ({ seq, fake }) => ({ companyName: `Operator ${seq}`, phone: fake.phone('MG') }))
 *   .state('verified', { verificationStatus: 'verified' })
 * await OperatorFactory.state('verified').createMany(12)
 * await TodoFactory.for({ userId: me.id }).create({ title: 'Buy bread' })
 * ```
 */
export class Factory<T extends Table> {
  constructor(
    readonly table: T,
    private readonly base: Definition<T>,
    private readonly states: ReadonlyMap<string, Definition<T>> = new Map(),
    private readonly applied: readonly Definition<T>[] = [],
    private readonly database?: Database,
  ) {}

  /** `state(name, values)` defines a state; `state(name)` applies it. States combine. */
  state(name: string, definition?: Definition<T>): Factory<T> {
    if (definition !== undefined) {
      return new Factory(
        this.table,
        this.base,
        new Map([...this.states, [name, definition]]),
        this.applied,
        this.database,
      )
    }
    const found = this.states.get(name)
    if (!found)
      throw new Error(
        `${this.table.name} factory has no state "${name}" (defined: ${[...this.states.keys()].join(', ') || 'none'})`,
      )
    return new Factory(this.table, this.base, this.states, [...this.applied, found], this.database)
  }

  /** Insert through `db` instead of the current unit of work's database. */
  using(db: Database): Factory<T> {
    return new Factory(this.table, this.base, this.states, this.applied, db)
  }

  /** Fixed attributes for every row: `.for({ userId: me.id })`. */
  for(values: FactoryValues<T>): Factory<T> {
    return new Factory(this.table, this.base, this.states, [...this.applied, values], this.database)
  }

  /** Use a specific database instead of the current app's. */
  on(db: Database): Factory<T> {
    return new Factory(this.table, this.base, this.states, this.applied, db)
  }

  /** Build the attributes without saving. */
  async make(overrides: FactoryValues<T> = {}): Promise<NewRow<T>> {
    const seq = (sequences.get(this.table.name) ?? 0) + 1
    sequences.set(this.table.name, seq)
    const ctx: FactoryContext = { seq, fake, clock: currentClock() }
    const layers = [this.base, ...this.applied, overrides].map((d) => (typeof d === 'function' ? d(ctx) : d))
    const merged: Record<string, unknown> = Object.assign({}, ...layers)
    for (const [k, v] of Object.entries(merged)) if (typeof v === 'function') merged[k] = await (v as () => unknown)()
    return merged as NewRow<T>
  }

  async create(overrides: FactoryValues<T> = {}): Promise<Row<T>> {
    return this.repository().create(await this.make(overrides))
  }

  async createMany(count: number, overrides: FactoryValues<T> = {}): Promise<Row<T>[]> {
    const rows: Row<T>[] = []
    for (let i = 0; i < count; i++) rows.push(await this.create(overrides))
    return rows
  }

  private repository() {
    const db = this.database ?? ambientDatabase()
    const Repo = Repository(this.table)
    const repo = Object.create((Repo as unknown as { prototype: object }).prototype) as InstanceType<typeof Repo>
    Object.assign(repo, { table: this.table, db })
    return repo
  }
}

/**
 * Factories are test and seed tooling: nested definitions (`userId: () => UserFactory.create()`) would be clumsy
 * if each took the database. Without `using(db)` they use the database of the current unit of work, which the test
 * kit and `db:seed` always provide.
 */
function ambientDatabase(): Database {
  const scope = currentContext()?.scope
  if (!scope)
    throw new Error('A factory needs a database: call it inside a test app or db:seed, or pass one with .using(db)')
  return scope.resolve(Database)
}

/** `factory(users, ({ seq, fake }) => ({ … }))`: builds and inserts test rows (guide 09). */
export const factory = <T extends Table>(table: T, definition: Definition<T>) => new Factory(table, definition)

/**
 * Seeders: `export default seeder(async (app) => { … })`, run by `tsootr db:seed` in a transaction. `app` gives the
 * module's services (`app.resolve(PlaceRepository)`), for data that factories don't make, such as reference rows
 * upserted by slug.
 */
export const SEEDER: unique symbol = Symbol('tsootr.seeder')
export type Seeder = { [SEEDER]: true; run: (app: Application) => Promise<void> | void }
export const seeder = (run: (app: Application) => Promise<void> | void): Seeder => ({ [SEEDER]: true, run })
export const isSeeder = (value: unknown): value is Seeder =>
  typeof value === 'object' && value !== null && SEEDER in value
