import { formatIcu, formatMessage, type Issue } from '@tsootr/validation'
import {
  type ClientSchema,
  type FormOptions as CoreOptions,
  createForm,
  type FormCallbacks,
  type FormState,
  type Method,
  type SubmitOptions,
  type ValidateCallbacks,
} from '@tsootr/validation/form'
import { reactive, type UnwrapRef } from 'vue'
import { pageData } from '../client/data'

export { csrfHeaders } from './http'
export type { ClientSchema, FormCallbacks, SubmitOptions, ValidateCallbacks }

/** `useForm(initial, options)`: the callbacks, and what live validation needs (see `@tsootr/validation/form`). */
export type FormOptions<R> = Omit<CoreOptions<R>, 'message'>

/** The form `useForm` returns: `createForm`'s state, reactive, with Vue's unwrapped data type. */
export type Form<F extends object, R> = Omit<FormState<UnwrapRef<F> & object, R>, 'transform' | 'data'> & {
  data: UnwrapRef<F>
  /** Change the data just before it is sent: `form.transform((d) => ({ ...d, remember: !!d.remember }))`. */
  transform(fn: (data: UnwrapRef<F>) => Record<string, unknown>): Form<F, R>
  submit(event: Event, options?: SubmitOptions<R>): Promise<boolean>
  submit(): Promise<boolean>
  submit(method: Method, url: string, options?: SubmitOptions<R>): Promise<boolean>
}

/** A validation message in the page's language: the `validation` namespace if the island loaded it, else English. */
const message = (issue: Issue) =>
  formatMessage(issue, (key, params) => {
    const data = pageData()
    const text = data.messages[key]
    return text === undefined ? undefined : formatIcu(text, params, data.locale)
  })

/**
 * Reactive form state that submits without reloading the page: JSON (or multipart with files) with the CSRF token,
 * 422 errors mapped to fields, callbacks, a server `redirect()` followed, and live validation. Built on
 * `createForm()` from `@tsootr/validation/form`.
 *
 * ```ts
 * const form = useForm({ title: '' }, { onSuccess: () => form.reset() })
 * // <form :action="route('todos.store')" method="post" @submit.prevent="form.submit">
 * ```
 */
// biome-ignore lint/suspicious/noExplicitAny: the response type defaults to what the caller reads
export function useForm<F extends object, R = any>(initial: F, options: FormOptions<R> = {}): Form<F, R> {
  return createForm(
    initial,
    { ...options, message },
    { reactive: (state) => reactive(state) as typeof state },
  ) as unknown as Form<F, R>
}
