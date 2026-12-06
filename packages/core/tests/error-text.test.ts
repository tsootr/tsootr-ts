import { expect, test } from 'bun:test'
import { errorText } from '../src'

test('errorText: the stack as is when it starts with "Name: message"', () => {
  const error = new TypeError('bad input')
  expect(errorText(error)).toBe(error.stack as string)
})

test('errorText: puts the message back when the stack lost it (a Bun quirk), keeping the frames', () => {
  const error = new Error('always')
  error.stack = 'Error\n    at handle (/app/jobs.ts:3:9)\n    at process (/kit/worker.ts:182:23)'
  expect(errorText(error)).toBe(
    'Error: always\n    at handle (/app/jobs.ts:3:9)\n    at process (/kit/worker.ts:182:23)',
  )
})

test('errorText: no stack, or no message', () => {
  const noStack = new RangeError('too big')
  noStack.stack = undefined
  expect(errorText(noStack)).toBe('RangeError: too big')
  expect(errorText(new Error())).toMatch(/^Error\n\s+at /)
})
