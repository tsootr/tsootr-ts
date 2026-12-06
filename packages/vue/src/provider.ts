import { ServiceProvider } from '@tsootr/core'
import { ExceptionHandler, HttpProvider, PAGE_RESOLVER, type PageSet, Router } from '@tsootr/http'
import { assetConfig, BuildCommand, TypecheckCommand } from './commands'
import { liveRoute, startDev } from './dev'
import { errorPages } from './error-pages'
import { MakeComponentCommand, MakeViewCommand } from './generators'
import { registerVueLoader } from './loader'
import { pageRoutes } from './pages'
import { Views } from './render'

/**
 * Views and islands (RFC 0012). Registers the `.vue` loader (before the HTTP provider imports routes, handlers and
 * views), binds `Views`, turns `r.pages()` folders into routes, answers browsers' errors with `ui/errors/*.vue`, and
 * adds `build`, `typecheck`, `make:view` and `make:component`.
 *
 * Under `tsootr dev`, which sets `TSOOTR_DEV=1` for the processes that serve HTTP, it also builds the assets, rebuilds
 * them on change, and serves live reload and HMR (`TSOOTR_HMR=0` turns HMR off). Never in production.
 */
export class VueProvider extends ServiceProvider {
  static dependsOn = [HttpProvider]
  private stopDev?: () => void

  register() {
    this.commands([BuildCommand, TypecheckCommand, MakeViewCommand, MakeComponentCommand])
    registerVueLoader(this.app.rootDir, { production: this.production })
    this.app.singleton(Views, () => new Views(this.app))
    // HttpProvider hands this to the Router before it compiles the routes
    this.app.singleton(PAGE_RESOLVER, () => (set: PageSet) => pageRoutes(this.app.rootDir, set))
  }

  async boot() {
    // when no error handler answered a browser
    if (this.app.has(ExceptionHandler)) this.app.resolve(ExceptionHandler).pages(errorPages(this.app.rootDir))
    if (process.env.TSOOTR_DEV !== '1' || this.production) return
    this.app.resolve(Router).load(liveRoute)
    this.stopDev = await startDev(this.app, {
      root: this.app.rootDir,
      dev: true,
      hmr: process.env.TSOOTR_HMR !== '0',
      ...assetConfig(this.app),
    })
  }

  shutdown() {
    this.stopDev?.()
  }

  private get production(): boolean {
    return this.app.config('app.env') === 'production'
  }
}
