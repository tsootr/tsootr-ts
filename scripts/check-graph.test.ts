import { describe, expect, test } from 'bun:test'
import { join } from 'node:path'
import { checkGraph, importSpecifiers, unguardedOptionalPeers } from './check-graph'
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

describe('unguardedOptionalPeers', () => {
  const peers = ['@tsootr/queue', 'sass']
  const found = (src: string) => unguardedOptionalPeers('a.ts', src, peers).length

  test('an import TypeScript resolves needs a @ts-ignore line above it', () => {
    expect(found(`import { Queue } from '@tsootr/queue'`)).toBe(1)
    expect(found(`const q = await import('@tsootr/queue/x')`)).toBe(1)
    expect(found(`type Sass = typeof import('sass')`)).toBe(1)
    expect(found(`// @ts-ignore: optional peer\nimport { Queue } from '@tsootr/queue'`)).toBe(0)
  })

  test('a name given to a loader, another package, or a comment is fine', () => {
    expect(found(`await peer('@tsootr/queue')`)).toBe(0)
    expect(found(`import { X } from '@tsootr/queues'`)).toBe(0)
    expect(found(`import { X } from '@tsootrXqueue'`)).toBe(0)
    expect(found(`// import { Queue } from '@tsootr/queue'`)).toBe(0)
  })
})
