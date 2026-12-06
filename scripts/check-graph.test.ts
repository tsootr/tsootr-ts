import { describe, expect, test } from 'bun:test'
import { join } from 'node:path'
import { checkGraph, importSpecifiers } from './check-graph'
import { graph, topoOrder } from './package-graph'

describe('package graph', () => {
  test('the repository matches the graph', () => {
    expect(checkGraph(join(import.meta.dir, '..'))).toEqual([])
  })

  test('core stays small (The Tsootr Way #10)', () => {
    expect(Object.keys(graph).length).toBeLessThanOrEqual(15)
  })

  test('publish order puts dependencies first', () => {
    const order = topoOrder()
    for (const [name, spec] of Object.entries(graph)) {
      for (const dep of [...spec.requires, ...(spec.optional ?? [])]) {
        expect(order.indexOf(dep)).toBeLessThan(order.indexOf(name))
      }
    }
  })
})

describe('importSpecifiers', () => {
  test('finds static, dynamic, side-effect and re-export imports, ignoring comments', () => {
    const src = `
      import { a } from '@tsootr/core'
      import type { B } from "./b"
      export * from '@tsootr/validation'
      import 'side-effect'
      const m = await import('@tsootr/http')
      // import { nope } from 'commented'
      /* import { nope2 } from 'block' */
    `
    expect(importSpecifiers(src)).toEqual(['@tsootr/core', './b', '@tsootr/validation', 'side-effect', '@tsootr/http'])
  })
})
