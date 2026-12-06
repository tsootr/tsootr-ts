/**
 * @tsootr/vue: views and islands (RFC 0012). Pages are Vue components rendered on the server; a component used with
 * `hydrate="…"` becomes an island, hydrated in the browser on its own. Plus composables (`useT`, `useRequest`,
 * `useForm`…), `<Assets>`, `serialize()` / `Serialized<T>`, page files (`r.pages()`), error pages and the asset build.
 *
 * ```ts
 * // modules/bookings/handlers.ts
 * import { view } from '@tsootr/vue'
 * import ShowBooking from './views/show.vue'
 *
 * export async function showBooking(ctx: HttpContext) {
 *   return view(ShowBooking, { booking: await ctx.get(Bookings).find(ctx.params.id) })
 * }
 * ```
 */
/// <reference path="./env.d.ts" />
import './types'

export { buildAssets } from './build'
export { BuildCommand, TypecheckCommand, VUE_TSC, type VueConfig } from './commands'
export { type CompiledSfc, type CompileOptions, compileSfc, componentId, isIslandId, rewriteIslands } from './compiler'
export {
  formatDate,
  formatDuration,
  formatMoney,
  type RequestInfo,
  route,
  sharedData,
  useRequest,
  useRuntime,
  useT,
} from './composables'
export { errorPages } from './error-pages'
export { MakeComponentCommand, MakeViewCommand } from './generators'
export { registerVueLoader } from './loader'
export { mountIslands } from './mount-stub'
export { packageOf, type VuePackage, vuePackages } from './packages'
export { type PageContext, type PageFile, type PageLoader, pageRoutes, scanPages } from './pages'
export { VueProvider } from './provider'
export {
  type AssetManifest,
  Assets,
  type RenderListener,
  type RenderOptions,
  type RenderState,
  readManifest,
  type Sharer,
  TsootrIsland,
  type ViewInit,
  ViewResponse,
  Views,
  view,
} from './render'
export { type Serialized, serialize } from './serialize'
export {
  type ClientSchema,
  type Form,
  type FormCallbacks,
  type FormOptions,
  type SubmitOptions,
  useForm,
} from './shared/form'
export { csrfHeaders, type HttpResult, http, type Progress, type RequestOptions } from './shared/http'
export { defineStore } from './shared/store'
export { exportStatic, type StaticConfig, type StaticOptions, type StaticResult } from './static'
