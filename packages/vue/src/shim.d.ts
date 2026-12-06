/**
 * `.vue` imports for TypeScript 7, which does not read `.vue` files: reference it from the app
 * (`"types": ["@tsootr/vue/shim"]` in tsconfig.json). `tsootr typecheck` checks the real props with vue-tsc.
 */
declare module '*.vue' {
  import type { DefineComponent } from 'vue'

  const component: DefineComponent<Record<string, unknown>>
  export default component
}
