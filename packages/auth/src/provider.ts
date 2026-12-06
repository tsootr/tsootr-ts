import { join } from 'node:path'
import {
  type Application,
  arg,
  Clock,
  Command,
  Encrypter,
  EventBus,
  flag,
  Logger,
  names,
  RateLimiter,
  ServiceProvider,
  Translator,
  TsootrError,
  token,
} from '@tsootr/core'
import { addMigrations, Database } from '@tsootr/database'
import { API_MIDDLEWARE, type MiddlewareFn, WEB_MIDDLEWARE } from '@tsootr/http'
import { type AuthConfig, isClass, type UserSource } from './config'
import { Hash } from './hash'
import { AUTH_DEPS, authenticate } from './middleware'
import { Otp } from './otp'
import { Gate } from './policy'
import { Tokens } from './tokens'
import { TwoFactor } from './two-factor'

const AUTHENTICATE = token<MiddlewareFn>('tsootr.auth.authenticate')

/** The users repository of `config/auth.ts` (`users`: a class, or a function importing it lazily). */
export async function userSource(app: Application): Promise<UserSource> {
  const users = app.config<AuthConfig | undefined>('auth')?.users
  if (!users) throw new TsootrError('auth.no_users', 'config/auth.ts must set `users` (your users repository)')
  const Repo = isClass(users) ? users : await (users as () => Promise<typeof users>)()
  return app.resolve(Repo as never) as UserSource
}

/**
 * Binds `Hash`, `Gate`, `Tokens`, `TwoFactor` and `Otp`, adds `authenticate()` to the web and api groups, and
 * registers the auth migration. With `@tsootr/notification` listed, one-time codes go out by SMS or WhatsApp.
 * Config: `config/auth.ts`.
 */
export class AuthProvider extends ServiceProvider {
  register() {
    this.commands([MakePolicyCommand, PruneOtpCommand])
    const config = this.config()
    addMigrations(join(import.meta.dir, '../migrations'), 'auth')

    let source: Promise<UserSource> | undefined
    const users = () => {
      source ??= userSource(this.app)
      return source
    }
    this.app.singleton(Hash, () => new Hash(config.passwords))
    this.app.singleton(Gate, () => new Gate())
    this.app.singleton(
      TwoFactor,
      (c) =>
        new TwoFactor(
          () => c.resolve(Database),
          () => c.resolve(Clock),
          () => c.resolve(EventBus),
          { ...config.twoFactor, issuer: config.twoFactor?.issuer ?? String(this.app.config('app.name') ?? 'Tsootr') },
        ),
    )
    this.app.singleton(
      Otp,
      (c) =>
        new Otp(
          c.resolve(Database),
          c.resolve(Clock),
          c.resolve(Encrypter),
          c.resolve(RateLimiter),
          c.resolve(EventBus),
          c.resolve(Logger),
          { ...config.otp, production: this.app.config('app.env') === 'production' },
        ),
    )
    this.app.instance(AUTHENTICATE, authenticate())
    this.app.tag([AUTHENTICATE], WEB_MIDDLEWARE)
    this.app.tag([AUTHENTICATE], API_MIDDLEWARE)
    this.app.instance(AUTH_DEPS, {
      config,
      users,
      hash: () => this.app.resolve(Hash),
      tokens: () => this.app.resolve(Tokens),
      twoFactor: () => this.app.resolve(TwoFactor),
      otp: () => this.app.resolve(Otp),
    })
  }

  async boot() {
    // optional peer: codes over the notification channels when @tsootr/notification is installed and listed
    const sender = await import('./otp-sender').catch(() => undefined)
    if (!sender || !this.app.has(sender.Notifier)) return
    const translator = this.app.resolve(Translator)
    const t = (key: string, params: object, locale?: string) =>
      translator.translate(key, params as Record<string, unknown>, locale) ?? defaultSms(params as never)
    this.app.resolve(Otp).useSender(sender.notificationSender(this.app.resolve(sender.Notifier), t))
  }

  private config(): AuthConfig {
    const config = this.app.config<AuthConfig | undefined>('auth')
    if (!config?.users)
      throw new TsootrError('auth.no_users', 'config/auth.ts must set `users` (your users repository)')
    return config
  }
}

/** The SMS text when the app has no `auth.otp.sms` translation. */
const defaultSms = ({ code, minutes }: { code: string; minutes: number }) =>
  `Your code is ${code}. It expires in ${minutes} minutes. Do not share it.`

const makeArgs = {
  module: arg.string().describe('e.g. invoices'),
  name: arg.string().describe('e.g. Invoice'),
  force: flag.boolean(),
}

/** `tsootr make:policy <module> <Name>`: `modules/<module>/policies/<name>-policy.ts`. */
export class MakePolicyCommand extends Command {
  static signature = 'make:policy'
  static description = 'Create a policy'
  static boot = false
  static args = makeArgs
  handle({ module, name, force }: Command.Args<{ args: typeof makeArgs }>) {
    if (!this.requireModule(module)) return 1
    const n = names(name, 'policy')
    const target = `modules/${module}/policies/${n.kebab}-policy.ts`
    return this.generate(join(import.meta.dir, '../stubs'), 'policy.stub', target, n, force) ? 0 : 1
  }
}

/** `tsootr auth:prune-otp`: delete one-time codes that expired over a day ago (schedule it daily). */
export class PruneOtpCommand extends Command {
  static signature = 'auth:prune-otp'
  static description = 'Delete expired one-time codes'
  async handle() {
    const n = await this.app.resolve(Otp).prune()
    this.io.write(`Deleted ${n} expired code(s)\n`)
    return 0
  }
}
