/**
 * Development only (`tsootr dev` builds; dropped from production bundles): expose the page's Vue and @tsootr/vue to
 * the hot modules the dev server builds, so an updated component shares the running instances instead of loading
 * a second copy.
 */
import * as vue from 'vue'
import * as tsootr from './index'

;(globalThis as unknown as { __tsootr_hmr?: Record<string, unknown> }).__tsootr_hmr = { vue, '@tsootr/vue': tsootr }
