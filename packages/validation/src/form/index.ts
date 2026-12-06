/**
 * @tsootr/validation/form: forms in the browser without a framework. `createForm()` submits (JSON, or multipart with
 * files), maps 422 errors to fields, and validates live: in the browser with the same `v` schema as the server, and
 * on the server with a validate-only request (`X-Tsootr-Validate`). `@tsootr/vue`'s `useForm` is built on it; any other
 * front end can use it directly (`form.subscribe(render)`).
 */
import { formatMessage, type Issue } from '../issue'
import { type HttpResult, type Progress, send } from './http'

export {
  csrfHeaders,
  type HttpResult,
  http,
  type Progress,
  REDIRECT_HEADER,
  REQUEST_HEADER,
  type RequestOptions,
  send,
  toFormData,
} from './http'

/** The callbacks of a submission, on the form and per call; the form's run first. */
export type FormCallbacks<R> = {
  /** Before sending; return `false` to cancel. */
  onBefore?: () => boolean | undefined | void
  onStart?: () => void
  /** Upload progress (requests with files). */
  onProgress?: (progress: Progress) => void
  /** A 2xx: the JSON response, and where the server redirects (the page goes there after the callbacks). */
  onSuccess?: (response: R, info: { redirect?: string }) => void
  /** A failure: `errors` per field for a 422 (else `{}`), and the status and message. */
  onError?: (errors: Record<string, string>, info: { status: number; message: string | null }) => void
  /** Cancelled by `cancel()` or a newer submission. */
  onCancel?: () => void
  /** After any outcome. */
  onFinish?: () => void
}

export type SubmitOptions<R> = FormCallbacks<R> & {
  /** Follow a server `redirect()` (default true); false leaves the page and gives `redirect` to `onSuccess`. */
  followRedirects?: boolean
  headers?: Record<string, string>
}

export type Method = 'get' | 'post' | 'put' | 'patch' | 'delete'

/** A schema `validate()` can check fields with in the browser (a `v` schema: the server's validator). */
export type ClientSchema = {
  safeParse(input: unknown): { success: true } | { success: false; error: { issues: Issue[] } }
}

/** Per call of `validate()`: told when the asked fields are valid, or not. */
export type ValidateCallbacks = {
  onSuccess?: () => void
  onValidationError?: (errors: Record<string, string>) => void
}

/** `createForm(initial, options)`: callbacks and what live validation needs. */
export type FormOptions<R> = FormCallbacks<R> & {
  /** Where `submit()` (without arguments) and server-side `validate()` send the form. */
  action?: string
  method?: Method
  /** Check fields in the browser with the same `v` schema as the server (no request). */
  schema?: ClientSchema
  /**
   * `client` (the schema, instantly), `server` (a validate-only request to the route, debounced: needs
   * `.validates(schema)` on it), or `both` (the server when the schema passes: unique emails…). Default: `client`
   * with a schema, else `server`.
   */
  validate?: 'client' | 'server' | 'both'
  /** Debounce of server-side validation, in ms (default 300). */
  validationTimeout?: number
  /** A message for an issue found in the browser (default: English; `@tsootr/vue` uses the page's translations). */
  message?: (issue: Issue) => string
}

/** How a front end makes the state observable: Vue passes `reactive`. Default: a plain object. */
export type FormAdapter = { reactive?: <T extends object>(state: T) => T }

export type FormState<F extends object, R> = {
  data: F
  /** First message per field (a 422, or live validation); cleared on the next submit. */
  errors: Partial<Record<keyof F & string, string>> & Record<string, string | undefined>
  readonly hasErrors: boolean
  /** A message for failures that are not field errors (network, 403, 419, 500). */
  error: string | null
  processing: boolean
  /** Upload progress of the request in flight (requests with files), else null. */
  progress: Progress | null
  /** The data differs from its defaults (the initial values, or the last `defaults()`). */
  readonly isDirty: boolean
  wasSuccessful: boolean
  /** True for 2 seconds after a success (a "Saved" message). */
  recentlySuccessful: boolean
  /** Parsed JSON of the last successful response. */
  response: R
  /** A server-side validation is in flight (any field). */
  validating: boolean
  /** The fields a server-side validation is checking now. */
  validatingFields: Record<string, true>
  /**
   * Check fields now (default: the touched ones), in the browser or on the server, and set or clear their errors.
   * `event` (an input's blur) gives the `<form>` to validate against; or pass callbacks. Resolves to true when valid.
   * A newer check of the server replaces an older one still in flight: an old answer never overwrites a new one.
   */
  validate(fields?: string | string[], how?: Event | ValidateCallbacks): Promise<boolean>
  /** Mark fields as touched (what `validate()` without fields checks). */
  touch(...fields: string[]): void
  touched(field?: string): boolean
  /** Touched, validated and without an error. */
  valid(field: string): boolean
  /** Has an error (from validation or a submission). */
  invalid(field: string): boolean
  /** Is a server-side validation checking this field now? */
  isValidating(field: string): boolean
  /** Send files with validate-only requests too (multipart), so file rules run live. Default: files are left out. */
  validateFiles(on?: boolean): FormState<F, R>
  /** Change the debounce of server-side validation (ms). */
  setValidationTimeout(ms: number): FormState<F, R>
  submit(event: Event, options?: SubmitOptions<R>): Promise<boolean>
  submit(): Promise<boolean>
  submit(method: Method, url: string, options?: SubmitOptions<R>): Promise<boolean>
  get(url: string, options?: SubmitOptions<R>): Promise<boolean>
  post(url: string, options?: SubmitOptions<R>): Promise<boolean>
  put(url: string, options?: SubmitOptions<R>): Promise<boolean>
  patch(url: string, options?: SubmitOptions<R>): Promise<boolean>
  delete(url: string, options?: SubmitOptions<R>): Promise<boolean>
  /** Abort the submission in flight (`onCancel`). */
  cancel(): void
  /** Change the data just before it is sent: `form.transform((d) => ({ ...d, remember: !!d.remember }))`. */
  transform(fn: (data: F) => Record<string, unknown>): FormState<F, R>
  setError(field: string | Record<string, string>, message?: string): void
  clearErrors(...fields: string[]): void
  /** Back to the defaults: every field, or the ones named. Errors are cleared too. */
  reset(...fields: (keyof F & string)[]): void
  defaults(field?: keyof F & string, value?: unknown): void
  /** Set one field (a plain-JS front end: it also notifies subscribers). */
  set(field: keyof F & string, value: unknown): void
  /** Be told after any change (a plain-JS front end re-renders); returns the unsubscribe function. */
  subscribe(fn: () => void): () => void
}

const RECENT_MS = 2000

const matches = (path: string, field: string) => path === field || path.startsWith(`${field}.`)
const isFile = (v: unknown) => typeof Blob !== 'undefined' && v instanceof Blob
/** The data without files: validate-only requests do not upload unless `validateFiles()`. */
const withoutFiles = (value: unknown): unknown =>
  Array.isArray(value)
    ? value.filter((v) => !isFile(v)).map(withoutFiles)
    : value && typeof value === 'object' && !(value instanceof Date)
      ? Object.fromEntries(
          Object.entries(value)
            .filter(([, v]) => !isFile(v))
            .map(([k, v]) => [k, withoutFiles(v)]),
        )
      : value

/** A deep copy that also reads reactive proxies (structuredClone cannot) and keeps files and dates. */
function clone<T>(value: T): T {
  if (Array.isArray(value)) return value.map(clone) as T
  if (value instanceof Date) return new Date(value.getTime()) as T
  if (isFile(value)) return value
  if (value && typeof value === 'object')
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, clone(v)])) as T
  return value
}

const isEvent = (v: unknown): v is Event =>
  typeof v === 'object' && v !== null && ('target' in v || 'currentTarget' in v || 'preventDefault' in v)

/**
 * Form state that submits without reloading the page and validates live.
 *
 * ```ts
 * const form = createForm({ email: '' }, { action: '/register', schema: RegisterSchema, validate: 'both' })
 * form.subscribe(render)
 * input.addEventListener('input', () => form.set('email', input.value))
 * input.addEventListener('blur', () => form.validate('email'))
 * ```
 */
// biome-ignore lint/suspicious/noExplicitAny: the response type defaults to what the caller reads
export function createForm<F extends object, R = any>(
  initial: F,
  options: FormOptions<R> = {},
  adapter: FormAdapter = {},
): FormState<F, R> {
  let defaults = clone(initial)
  let target: [string, string] | undefined = options.action ? [options.method ?? 'post', options.action] : undefined
  let timeout = options.validationTimeout ?? 300
  let sendFiles = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let waiting: { fields: Set<string>; resolvers: ((valid: boolean) => void)[] } = { fields: new Set(), resolvers: [] }
  let transform: ((data: F) => Record<string, unknown>) | undefined
  let controller: AbortController | undefined
  /** The server-side validation in flight: a newer round aborts it. */
  let checking: AbortController | undefined
  let round = 0
  let recent: ReturnType<typeof setTimeout> | undefined
  const listeners = new Set<() => void>()
  let scheduled = false
  const notify = () => {
    if (scheduled || !listeners.size) return
    scheduled = true
    queueMicrotask(() => {
      scheduled = false
      for (const fn of [...listeners]) fn()
    })
  }
  const message = options.message ?? ((issue: Issue) => formatMessage(issue))

  /** Stop any server-side validation: the timer, and the request in flight (its promises resolve to false). */
  const stopValidation = () => {
    clearTimeout(timer)
    for (const r of waiting.resolvers) r(false)
    waiting = { fields: new Set(), resolvers: [] }
    checking?.abort()
    checking = undefined
    round++
    form.validating = false
    form.validatingFields = {}
  }

  const run = async (method: string, url: string, call: SubmitOptions<R> = {}): Promise<boolean> => {
    const each = <K extends keyof FormCallbacks<R>>(name: K, ...args: Parameters<NonNullable<FormCallbacks<R>[K]>>) =>
      [options[name], call[name]].map((fn) => (fn as ((...a: unknown[]) => unknown) | undefined)?.(...args))
    if (each('onBefore').includes(false)) return false
    target = [method, url]
    controller?.abort() // a newer submission replaces the one in flight
    stopValidation() // and a late validation answer must not overwrite what the submit returns
    const own = new AbortController()
    controller = own
    form.processing = true
    form.progress = null
    form.wasSuccessful = false
    form.clearErrors()
    each('onStart')
    notify()
    let result: HttpResult<R>
    try {
      result = await send<R>(method, url, payload(), {
        signal: own.signal,
        ...(call.headers ? { headers: call.headers } : {}),
        onProgress: (p) => {
          form.progress = p
          each('onProgress', p)
          notify()
        },
      })
    } finally {
      if (controller === own) {
        form.processing = false
        controller = undefined
      }
    }
    notify()
    if (result.cancelled) {
      each('onCancel')
      each('onFinish')
      return false
    }
    if (result.ok) {
      form.response = result.data
      form.wasSuccessful = true
      form.recentlySuccessful = true
      clearTimeout(recent)
      recent = setTimeout(() => {
        form.recentlySuccessful = false
        notify()
      }, RECENT_MS)
      each('onSuccess', result.data, result.redirect ? { redirect: result.redirect } : {})
      each('onFinish')
      if (result.redirect && call.followRedirects !== false && typeof window !== 'undefined')
        window.location.assign(result.redirect)
      return true
    }
    form.errors = result.errors as never
    form.error = result.error
    each('onError', result.errors, { status: result.status, message: result.error })
    each('onFinish')
    return false
  }

  const payload = () => (transform ? transform(form.data) : (form.data as Record<string, unknown>))

  /** Replace the errors of `fields` (and their nested paths) with `errors`. */
  const setFieldErrors = (fields: string[], errors: Record<string, string>) => {
    for (const key of Object.keys(form.errors)) if (fields.some((f) => matches(key, f))) delete form.errors[key]
    for (const [key, text] of Object.entries(errors)) if (fields.some((f) => matches(key, f))) form.errors[key] = text
    for (const f of fields) form.validatedFields[f] = true
    notify()
  }

  const inBrowser = (fields: string[]): Record<string, string> => {
    const result = (options.schema as ClientSchema).safeParse(payload())
    if (result.success) return {}
    const errors: Record<string, string> = {}
    for (const issue of result.error.issues) {
      const path = issue.path.join('.')
      if (fields.some((f) => matches(path, f)) && errors[path] === undefined) errors[path] = message(issue)
    }
    return errors
  }

  /** Debounced validate-only requests: fields asked for within the timeout go in one request; one round at a time. */
  const onServer = (fields: string[]): Promise<boolean> => {
    if (!target)
      throw new Error(
        'form.validate() needs the route: { action: route(…) } in the options, form.validate(field, $event) from an input, or a first submit',
      )
    const [method, url] = target
    for (const f of fields) waiting.fields.add(f)
    clearTimeout(timer)
    return new Promise((resolve) => {
      waiting.resolvers.push(resolve)
      timer = setTimeout(async () => {
        const batch = waiting
        waiting = { fields: new Set(), resolvers: [] }
        const names = [...batch.fields]
        checking?.abort() // the previous round's answer would be older than this one
        const own = new AbortController()
        checking = own
        const mine = ++round
        form.validating = true
        form.validatingFields = Object.fromEntries(names.map((n) => [n, true as const]))
        notify()
        const data = sendFiles ? payload() : (withoutFiles(payload()) as Record<string, unknown>)
        const result = await send(method, url, data, {
          headers: { 'x-tsootr-validate': names.join(',') },
          signal: own.signal,
        })
        if (mine !== round) {
          // replaced by a newer round or a submit: this answer is stale
          for (const r of batch.resolvers) r(false)
          return
        }
        checking = undefined
        form.validating = false
        form.validatingFields = {}
        if (result.ok || result.status === 422) setFieldErrors(names, result.errors)
        else if (!result.cancelled) form.error = result.error
        notify()
        for (const r of batch.resolvers) r(result.ok)
      }, timeout)
    })
  }

  const fromForm = (el: HTMLFormElement): [string, string] => {
    const override = (el.querySelector?.('input[name="_method"]') as HTMLInputElement | null)?.value
    return [override || el.getAttribute('method') || 'get', el.getAttribute('action') || window.location.href]
  }
  const fromEvent = (event: Event): [string, string] => {
    const el = (event.currentTarget ?? event.target) as HTMLFormElement | null
    if (!el || typeof el.getAttribute !== 'function')
      throw new Error('submit(event) needs the submit event of a <form>: @submit.prevent="form.submit"')
    event.preventDefault?.()
    return fromForm(el)
  }

  const state = {
    data: clone(initial),
    errors: {} as Record<string, string | undefined>,
    error: null as string | null,
    processing: false,
    progress: null as Progress | null,
    wasSuccessful: false,
    recentlySuccessful: false,
    response: undefined as unknown,
    validating: false,
    validatingFields: {} as Record<string, true>,
    touchedFields: {} as Record<string, true>,
    validatedFields: {} as Record<string, true>,
    async validate(fields?: string | string[], how?: Event | ValidateCallbacks): Promise<boolean> {
      const event = isEvent(how) ? how : undefined
      const callbacks = isEvent(how) ? undefined : how
      const element = (event?.target as HTMLInputElement | null)?.form
      if (element) target = fromForm(element)
      const names = fields === undefined ? Object.keys(form.touchedFields) : Array.isArray(fields) ? fields : [fields]
      if (!names.length) return true
      form.touch(...names)
      const mode = options.validate ?? (options.schema ? 'client' : 'server')
      let valid: boolean
      if (mode !== 'server' && options.schema) {
        const errors = inBrowser(names)
        setFieldErrors(names, errors)
        valid = !Object.keys(errors).length
        if (mode === 'client' || !valid) {
          if (valid) callbacks?.onSuccess?.()
          else callbacks?.onValidationError?.(errors)
          return valid
        }
      }
      valid = await onServer(names)
      if (valid) callbacks?.onSuccess?.()
      else {
        const errors = Object.fromEntries(
          Object.entries(form.errors).filter(([k, v]) => v && names.some((n) => matches(k, n))),
        ) as Record<string, string>
        if (Object.keys(errors).length) callbacks?.onValidationError?.(errors)
      }
      return valid
    },
    touch(...fields: string[]) {
      for (const f of fields) form.touchedFields[f] = true
      notify()
    },
    touched(field?: string) {
      return field === undefined ? Object.keys(form.touchedFields).length > 0 : !!form.touchedFields[field]
    },
    valid(field: string) {
      return !!form.touchedFields[field] && !!form.validatedFields[field] && !form.invalid(field)
    },
    invalid(field: string) {
      return Object.entries(form.errors).some(([key, text]) => !!text && matches(key, field))
    },
    isValidating(field: string) {
      return !!form.validatingFields[field]
    },
    validateFiles(on = true) {
      sendFiles = on
      return form
    },
    setValidationTimeout(ms: number) {
      timeout = ms
      return form
    },
    get hasErrors(): boolean {
      return Object.values(this.errors).some(Boolean)
    },
    get isDirty(): boolean {
      return JSON.stringify(this.data) !== JSON.stringify(defaults)
    },
    submit(how?: Event | Method, url?: string | SubmitOptions<R>, call?: SubmitOptions<R>) {
      if (how === undefined) {
        if (!options.action) throw new Error('submit() without arguments needs { action } in the options')
        return run(options.method ?? 'post', options.action)
      }
      if (typeof how === 'string') return run(how, url as string, call)
      const [method, action] = fromEvent(how)
      return run(method, action, url as SubmitOptions<R> | undefined)
    },
    get: (url: string, call?: SubmitOptions<R>) => run('GET', url, call),
    post: (url: string, call?: SubmitOptions<R>) => run('POST', url, call),
    put: (url: string, call?: SubmitOptions<R>) => run('PUT', url, call),
    patch: (url: string, call?: SubmitOptions<R>) => run('PATCH', url, call),
    delete: (url: string, call?: SubmitOptions<R>) => run('DELETE', url, call),
    cancel() {
      controller?.abort()
    },
    transform(fn: (data: F) => Record<string, unknown>) {
      transform = fn
      return form
    },
    setError(field: string | Record<string, string>, text?: string) {
      Object.assign(form.errors, typeof field === 'string' ? { [field]: text ?? '' } : field)
      notify()
    },
    clearErrors(...fields: string[]) {
      if (!fields.length) {
        form.errors = {}
        form.error = null
      } else for (const f of fields) delete form.errors[f]
      notify()
    },
    reset(...fields: string[]) {
      const fresh = clone(defaults) as Record<string, unknown>
      if (!fields.length) form.data = fresh as never
      else for (const f of fields) (form.data as Record<string, unknown>)[f] = fresh[f]
      form.clearErrors(...fields)
    },
    defaults(field?: string, value?: unknown) {
      if (field === undefined) defaults = clone(form.data) as F
      else
        (defaults as Record<string, unknown>)[field] =
          value === undefined ? clone((form.data as Record<string, unknown>)[field]) : value
    },
    set(field: string, value: unknown) {
      ;(form.data as Record<string, unknown>)[field] = value
      notify()
    },
    subscribe(fn: () => void) {
      listeners.add(fn)
      return () => {
        listeners.delete(fn)
      }
    },
  }
  const form = (adapter.reactive ? adapter.reactive(state) : state) as typeof state
  return form as unknown as FormState<F, R>
}
